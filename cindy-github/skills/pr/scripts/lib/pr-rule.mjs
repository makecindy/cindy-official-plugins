import { createHash } from 'node:crypto';
import { runLocalRule } from './actions-rule.mjs';

export const PR_RULES = ['default', 'author_replies', 'final', 'custom'];
const sameLogin = (a, b) => typeof a === 'string' && !!a && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
export const authorIsViewer = (snap) => sameLogin(snap.author, snap.viewer);
// The gate tags remarks by source; rule inputs keep their documented kind names.
const REMARK_KINDS = { comment: 'comment', review: 'review', thread: 'inline-reply' };
export const remarkKind = (r) => REMARK_KINDS[r?.source] ?? null;
const idFor = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 24);

// GitHub never renders mentions in code, HTML comments or URLs. It still
// notifies for quoted and escaped ones, but those cite earlier text or show the
// writer chose not to ping, so they do not wake either. Fences go line by line.
function mentionText(body) {
  const lines = [];
  let fence = null;
  for (const line of String(body ?? '').replace(/<!--[\s\S]*?(?:-->|$)/g, ' ').split(/\r?\n/)) {
    const open = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (open && open[1][0] === fence[0] && open[1].length >= fence.length && /^ {0,3}[`~]+\s*$/.test(line)) fence = null;
      continue;
    }
    if (open) { fence = open[1]; continue; }
    if (/^ {0,3}>/.test(line)) continue;
    lines.push(line);
  }
  // Inline code spans end at a blank line.
  return lines.join('\n').replace(/(?<!`)(`+)(?:(?!\n[ \t]*\n)[\s\S])*?[^`]\1(?!`)/g, ' ');
}

/** Whether the body directly @-mentions this login (see mentionText for what is skipped). */
export function mentionsLogin(body, login) {
  if (typeof login !== 'string' || !/^[A-Za-z0-9-]+$/.test(login)) return false;
  // Not inside a word, e-mail, URL path or escape; not an org/team handle.
  return new RegExp(`(^|[^A-Za-z0-9_\\-/\\\\.@])@${login}(?![A-Za-z0-9_-]|[./][A-Za-z0-9])`, 'i').test(mentionText(body));
}

const MEMBER_ASSOCIATIONS = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);
const MAX_MENTION_IDS = 200;

// A person (not a GitHub App bot, not the viewer) who is the PR author or has
// a repository role, mentioning the viewer. Accounts that run automation as a
// normal user are indistinguishable here and accepted as noise.
function wakesOnMention(r, snap) {
  return !r.authorIsBot && !!r.author && !sameLogin(r.author, snap.viewer) &&
    (sameLogin(r.author, snap.author) || MEMBER_ASSOCIATIONS.has(r.authorAssociation)) &&
    mentionsLogin(r.body, snap.viewer);
}

// final and author_replies also wake on a mention, once per remark ID: editing
// a remark that already woke the assistant does not wake it again.
function selectRemarks(events, snap, previous, keep) {
  const woken = Array.isArray(previous?.watch?.mentionIds) ? previous.watch.mentionIds : [];
  const seen = new Set(woken);
  const added = [];
  const out = events.filter(e => e.kind === 'remarks').map(e => ({
    ...e, remarks: e.remarks.filter(r => {
      if (keep(r)) return true;
      if (seen.has(r.id) || !wakesOnMention(r, snap)) return false;
      seen.add(r.id);
      added.push(r.id);
      return true;
    }),
  })).filter(e => e.remarks.length > 0);
  return { events: out, ...(added.length ? { mentionIds: [...woken, ...added].slice(-MAX_MENTION_IDS) } : {}) };
}

// Keep the gate event shape for its reports and ack keys. A mixed remarks
// batch is split so a rule can allow a user's reply without releasing others.
export function selectPrEvents(rule, ruleFile, snap, events, previous, now, headMoved) {
  if (rule === 'final') return snap.viewer ? selectRemarks(events, snap, previous, () => false) : { events: [] };
  if (rule === 'author_replies') {
    if (authorIsViewer(snap)) return { events: [], issue: 'author-is-viewer' };
    if (!snap.author || !snap.viewer) return { events: [], issue: 'author-unverified', retain: true };
    return selectRemarks(events, snap, previous, r => !r.authorIsBot && sameLogin(r.author, snap.author) &&
      (r.source !== 'review' || r.body.trim().length > 0));
  }
  if (rule !== 'custom') return { events };

  const rows = new Map();
  function add(id, candidate, event) { rows.set(id, { candidate: { id, ...candidate }, event }); }
  for (const e of events) {
    if (e.kind === 'remarks') {
      for (const r of e.remarks) {
        add(idFor(remarkKind(r), r.id, r.at), {
          kind: remarkKind(r), author: r.author ?? null, authorIsBot: r.authorIsBot,
          isPrAuthor: sameLogin(r.author, snap.author), authorAssociation: r.authorAssociation ?? null,
          mentionsViewer: mentionsLogin(r.body, snap.viewer), url: r.url,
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
