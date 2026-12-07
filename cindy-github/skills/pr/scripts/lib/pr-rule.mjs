import { createHash } from 'node:crypto';
import { runLocalRule } from './actions-rule.mjs';

export const PR_RULES = ['default', 'author_replies', 'final', 'custom'];
const sameLogin = (a, b) => typeof a === 'string' && !!a && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
export const authorIsViewer = (snap) => sameLogin(snap.author, snap.viewer);
// The gate tags remarks by source; rule inputs keep their documented kind names.
const REMARK_KINDS = { comment: 'comment', review: 'review', thread: 'inline-reply' };
export const remarkKind = (r) => REMARK_KINDS[r?.source] ?? null;
const idFor = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 24);

// Keep the gate event shape for its reports and ack keys. A mixed remarks
// batch is split so a rule can allow a user's reply without releasing others.
export function selectPrEvents(rule, ruleFile, snap, events, previous, now, headMoved) {
  if (rule === 'final') return { events: [] };
  if (rule === 'author_replies') {
    if (authorIsViewer(snap)) return { events: [], issue: 'author-is-viewer' };
    if (!snap.author || !snap.viewer) return { events: [], issue: 'author-unverified', retain: true };
    return { events: events.filter(e => e.kind === 'remarks').map(e => ({
      ...e, remarks: e.remarks.filter(r => !r.authorIsBot && sameLogin(r.author, snap.author) &&
        (r.source !== 'review' || r.body.trim().length > 0)),
    })).filter(e => e.remarks.length > 0) };
  }
  if (rule !== 'custom') return { events };

  const rows = new Map();
  function add(id, candidate, event) { rows.set(id, { candidate: { id, ...candidate }, event }); }
  for (const e of events) {
    if (e.kind === 'remarks') {
      for (const r of e.remarks) {
        add(idFor(remarkKind(r), r.id, r.at), {
          kind: remarkKind(r), author: r.author ?? null, authorIsBot: r.authorIsBot,
          isPrAuthor: sameLogin(r.author, snap.author), url: r.url,
          path: r.path, body: r.body, at: r.at,
        }, { kind: 'remarks', remarks: [r] });
      }
    } else {
      add(idFor(snap.latestCommitOid, e), {
        kind: e.kind, ...(e.failed ? { failedChecks: e.failed.map(c => ({
          name: c.name, workflowName: c.workflowName ?? null, url: c.detailsUrl ?? null,
        })) } : {}),
      }, e);
    }
  }
  if (headMoved && snap.latestCommitOid) {
    add(idFor('head-changed', snap.latestCommitOid), { kind: 'head-changed', headSha: snap.latestCommitOid }, { kind: 'head-changed', sha: snap.latestCommitOid });
  }
  const prior = previous?.ruleState;
  // Restore events that disappeared while the script was unavailable. An
  // obtained verdict for a candidate survives retries until the watch advances.
  const old = new Map((prior?.entries ?? []).map(row => [row.candidate.id, row]));
  for (const [id, row] of old) {
    if (!rows.has(id) && row.allow !== false) rows.set(id, row);
  }
  const unknown = [...rows.values()].filter(row => old.get(row.candidate.id)?.allow === undefined);
  try {
    if (prior?.retryAt > now) return failed(prior.attempts, prior.retryAt);
    // Validate even on a quiet first read, so an unbound custom rule is visible.
    const allowed = unknown.length || prior?.attempts || !previous?.watch
      ? new Set(runLocalRule(ruleFile, {
        schemaVersion: 1, repo: snap.repo, pr: snap.number, author: snap.author ?? null,
        viewer: snap.viewer ?? null, headSha: snap.latestCommitOid ?? null, events: unknown.map(row => row.candidate),
      }, 'pr-rules')) : new Set();
    const entries = [...rows.values()].map(row => ({
      ...row, allow: old.get(row.candidate.id)?.allow ?? allowed.has(row.candidate.id),
    }));
    const selected = entries.filter(row => row.allow).map(row => row.event);
    const remarks = selected.filter(row => row.kind === 'remarks').flatMap(row => row.remarks);
    return {
      events: [...selected.filter(row => row.kind !== 'remarks'), ...(remarks.length ? [{ kind: 'remarks', remarks }] : [])],
      state: { entries },
    };
  } catch {
    const attempts = Math.min(8, (prior?.attempts ?? 0) + 1);
    return failed(attempts, now + Math.min(60, 5 * 2 ** (attempts - 1)) * 60_000);
  }

  function failed(attempts, retryAt) {
    // Persist only the current candidate batch and unresolved prior candidates,
    // never the script path or child output.
    const entries = [...rows.values()].map(row => old.get(row.candidate.id)?.allow === undefined
      ? row : old.get(row.candidate.id));
    return { events: [], issue: 'rule-failed', retain: true, state: { entries, attempts, retryAt } };
  }
}
