'use strict';
// Pure-Node Gmail REST API worker. Receives only the Host-injected short-lived
// access token for the selected account; never runs external binaries or stores tokens.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const readline = require('node:readline');
const { TextDecoder } = require('node:util');
const {
  workerMessage,
  gmailRateLimitMessage,
  updateRichDraft,
  buildMime,
  keyFor,
  isAttachmentPart,
  referencedContentIds,
  gmailJson,
  decodeMimeBody,
  draftBodyErrorMessage,
  loadMessageBodies,
  verifyDraftAttachmentBytes,
  collectAttachments,
  imageType,
  header,
} = require('./mailMime.cjs');

const MAX_BYTES = 25 * 1024 * 1024;
const MAX_ATTACHMENT_BYTES = 16 * 1024 * 1024;
const MAX_RAW_BYTES = 35 * 1024 * 1024;
const MAX_RECIPIENTS = 100;
const HEX_ID_RE = /^[a-f0-9]{8,32}$/i;
const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const ATTACHMENT_ID_RE = /^[A-Za-z0-9_-]{1,512}$/;
const LABEL_ID_RE = /^[A-Za-z0-9_][A-Za-z0-9_/-]{0,127}$/;

function failure(message, execution = 'not_executed') {
  return { ok: false, execution, message };
}
function safeError(message) {
  return Object.assign(new Error(message), { safe: true });
}
function digest(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}
function normalizeNewlines(text) {
  return String(text || '').replace(/\r\n?/g, '\n');
}
function escapeHtml(text) {
  return String(text || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function mailBodyHtml(text) {
  const escaped = escapeHtml(normalizeNewlines(text));
  return '<div dir="ltr" style="font-family:Arial,Helvetica,sans-serif;font-size:small">'
    + escaped.split('\n').map(line => '<div>' + (line || '<br>') + '</div>').join('') + '</div>';
}
function stripScripts(html) {
  const lower = html.toLowerCase();
  const blocked = new Set(['script', 'style', 'title', 'textarea', 'iframe', 'object', 'embed', 'template']);
  let out = '';
  let index = 0;
  while (index < html.length) {
    const lt = html.indexOf('<', index);
    if (lt < 0) { out += html.slice(index); break; }
    out += html.slice(index, lt);
    if (lower.startsWith('<!--', lt)) {
      const end = lower.indexOf('-->', lt + 4);
      index = end < 0 ? html.length : end + 3;
      continue;
    }
    let cursor = lt + 1;
    let quote = '';
    while (cursor < html.length) {
      const ch = html[cursor];
      if (quote) { if (ch === quote) quote = ''; }
      else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '>') break;
      cursor++;
    }
    if (cursor >= html.length) { out += html.slice(lt); break; }
    const tag = /^<\/?\s*([a-z][a-z0-9:-]*)/i.exec(html.slice(lt, cursor + 1));
    const name = tag ? tag[1].toLowerCase() : '';
    const closing = /^<\//.test(html.slice(lt, cursor + 1));
    if (name && blocked.has(name) && !closing) {
      const endTag = lower.indexOf('</' + name, cursor + 1);
      if (endTag < 0) break;
      const end = lower.indexOf('>', endTag + name.length + 2);
      if (end < 0) break;
      index = end + 1;
      continue;
    }
    out += html.slice(lt, cursor + 1);
    index = cursor + 1;
  }
  return out;
}
function stripTags(html) {
  let out = '';
  let index = 0;
  while (index < html.length) {
    const lt = html.indexOf('<', index);
    if (lt < 0) { out += html.slice(index); break; }
    out += html.slice(index, lt);
    let cursor = lt + 1;
    let quote = '';
    while (cursor < html.length) {
      const ch = html[cursor];
      if (quote) { if (ch === quote) quote = ''; }
      else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '>') break;
      cursor++;
    }
    if (cursor >= html.length) { out += html.slice(lt); break; }
    index = cursor + 1;
  }
  return out;
}
function htmlFragment(html) {
  const cleaned = stripScripts(String(html || ''));
  const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body\s*>/i.exec(cleaned);
  return (bodyMatch ? bodyMatch[1] : cleaned).trim();
}
function decodeEntities(text) {
  return text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(nbsp|amp|lt|gt|quot|apos));?/gi, (all, hex, dec, name) => {
    if (name) return ({ nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[name.toLowerCase()];
    const code = parseInt(hex || dec, hex ? 16 : 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });
}
function htmlToText(html) {
  const stripped = stripScripts(String(html || ''))
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|tr|li|h[1-6]|blockquote)\s*>/gi, '\n')
  const text = stripTags(stripped);
  return normalizeNewlines(decodeEntities(text)).replace(/\n{3,}/g, '\n\n').trim();
}
function encodeHeader(value) {
  const text = String(value || '');
  if (/[\r\n\0]/.test(text)) throw safeError('Header values cannot contain line breaks');
  return text;
}
function encodeWords(value) {
  const clean = encodeHeader(value);
  if (!/[^\x20-\x7e]/.test(clean) && clean.length <= 60) return clean;
  const chunks = [];
  let chunk = '';
  for (const character of clean) {
    if (Buffer.byteLength(chunk + character) > 42) { chunks.push(chunk); chunk = ''; }
    chunk += character;
  }
  if (chunk) chunks.push(chunk);
  return chunks.map(item => '=?UTF-8?B?' + Buffer.from(item, 'utf8').toString('base64') + '?=').join('\r\n ');
}
function wrapBase64(data) {
  return Buffer.from(data).toString('base64').replace(/.{1,76}/g, '$&\r\n').replace(/\r\n$/, '');
}
function parseRecipients(value) {
  const text = encodeHeader(value).trim();
  if (!text) return [];
  const items = [];
  let start = 0; let quoted = false; let escaped = false;
  for (let i = 0; i <= text.length; i++) {
    const ch = text[i];
    if (escaped) { escaped = false; continue; }
    if (quoted && ch === '\\') { escaped = true; continue; }
    if (ch === '"') quoted = !quoted;
    if ((ch === ',' && !quoted) || i === text.length) {
      const part = text.slice(start, i).trim();
      start = i + 1;
      if (!part) continue;
      const angled = /^(.*?)<([^<>]+)>$/.exec(part);
      const rawAddress = (angled ? angled[2] : part).trim();
      if (!/^[^\s<>@,"]+@[^\s<>@,"]+\.[^\s<>@,"]+$/.test(rawAddress)) throw safeError('Invalid recipient address');
      const name = angled ? angled[1].trim().replace(/^"(.*)"$/, '$1').replace(/\\(["\\])/g, '$1').trim() : '';
      items.push({ name, address: rawAddress });
    }
  }
  if (quoted || escaped) throw safeError('Unclosed recipient display name');
  if (items.length > MAX_RECIPIENTS) throw safeError('Too many recipients');
  return items;
}
function parseHeaderAddresses(value) {
  try { return parseRecipients(value); }
  catch (_) {
    // Fallback for loosely formatted incoming mail headers.
    const matches = String(value || '').match(/[^\s<>@,"]+@[^\s<>@,"]+\.[^\s<>@,"]+/g) || [];
    return matches.map(address => ({ name: '', address }));
  }
}
function formatAddressList(items) {
  return items.map(({ name, address }) => name ? (/[",;<>]/.test(name) ? '"' + name.replace(/([\\"])/g, '\\$1') + '"' : name) + ' <' + address + '>' : address).join(', ');
}
function addressHeader(value) {
  return parseRecipients(value).map(({ name, address }) => {
    if (!name) return address;
    const encoded = /^[\x20-\x7e]*$/.test(name) ? '"' + name.replace(/([\\"])/g, '\\$1') + '"' : encodeWords(name);
    return encoded + ' <' + address + '>';
  }).join(', ');
}
function joinRecipients(value) {
  if (value === undefined) return undefined;
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && value.length <= MAX_RECIPIENTS && value.every(item => typeof item === 'string')) {
    return value.map(item => item.trim()).filter(Boolean).join(', ');
  }
  throw safeError('Invalid recipient list');
}
function localPath(value, directory, { createParent = false } = {}) {
  if (!directory || typeof value !== 'string' || !value.trim() || value === '-' || value.includes('\0')) {
    throw safeError('Local files require an explicit local workspace path');
  }
  const base = fs.realpathSync(directory);
  const target = path.resolve(base, value);
  const relative = path.relative(base, target);
  if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
    throw safeError('File must be inside the current workspace');
  }
  let parent = path.dirname(target);
  if (createParent) {
    // Walk up to the nearest existing ancestor and verify it stays inside base before creating dirs.
    let probe = parent;
    while (!fs.existsSync(probe)) {
      const next = path.dirname(probe);
      if (next === probe) break;
      probe = next;
    }
    const resolvedProbe = fs.realpathSync(probe);
    const probeRel = path.relative(base, resolvedProbe);
    if (probeRel === '..' || probeRel.startsWith('..' + path.sep) || path.isAbsolute(probeRel)) {
      throw safeError('Path escapes the current workspace');
    }
    fs.mkdirSync(parent, { recursive: true });
  }
  const resolved = fs.existsSync(target) ? fs.realpathSync(target) : path.join(fs.realpathSync(parent), path.basename(target));
  const resolvedRelative = path.relative(base, resolved);
  if (resolvedRelative === '..' || resolvedRelative.startsWith('..' + path.sep) || path.isAbsolute(resolvedRelative)) {
    throw safeError('Path escapes the current workspace');
  }
  return resolved;
}
function readLocalAttachment(fileInput, cwd) {
  const filePath = localPath(fileInput, cwd);
  let fd;
  try { fd = fs.openSync(filePath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW); }
  catch (_) { throw safeError('Attachment file could not be read from the current workspace'); }
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_ATTACHMENT_BYTES) throw safeError('Invalid attachment');
    const data = fs.readFileSync(fd);
    return {
      path: filePath,
      filename: path.basename(filePath),
      mimeType: imageType(data) || 'application/octet-stream',
      bytes: data.length,
      sha256: digest(data),
      data,
    };
  } finally { fs.closeSync(fd); }
}
function gmailWebUrl(accountEmail, id) {
  const base = 'https://mail.google.com/mail/';
  return accountEmail
    ? base + '?authuser=' + encodeURIComponent(accountEmail) + '&permmsgid=' + encodeURIComponent(id) + '#all/' + encodeURIComponent(id)
    : base + '#all/' + encodeURIComponent(id);
}
function gmailThreadUrl(accountEmail, threadId) {
  const base = 'https://mail.google.com/mail/';
  return accountEmail
    ? base + '?authuser=' + encodeURIComponent(accountEmail) + '#all/' + encodeURIComponent(threadId)
    : base + '#all/' + encodeURIComponent(threadId);
}
function decodeLenientBody(part) {
  const match = /(?:^|;)\s*charset\s*=\s*(?:"([^"]*)"|'([^']*)'|([^;\s]*))/i.exec(header(part, 'content-type'));
  let decoder;
  try { decoder = new TextDecoder(match ? (match[1] ?? match[2] ?? match[3]) : 'utf-8'); }
  catch (_) { decoder = new TextDecoder('utf-8'); }
  return decoder.decode(Buffer.from(part.body.data, 'base64url'));
}
function extractParts(payload, locale, { strict = true } = {}) {
  const text = []; const html = []; const attachments = [];
  function walk(part) {
    if (!part) return;
    if (isAttachmentPart(part)) {
      const body = part.body || {};
      const inlineData = typeof body.data === 'string' ? body.data : undefined;
      const bytes = inlineData !== undefined ? Buffer.from(inlineData, 'base64url') : undefined;
      attachments.push({
        key: keyFor(part),
        filename: part.filename || (/^message\//i.test(part.mimeType) ? 'message.eml' : 'attachment'),
        mimeType: part.mimeType,
        bytes: bytes ? bytes.length : body.size,
        contentId: header(part, 'content-id'),
        disposition: header(part, 'content-disposition'),
        attachmentId: body.attachmentId,
        inlineData,
        sha256: bytes ? digest(bytes) : undefined,
      });
      return;
    }
    const body = part.body || {};
    if (part.mimeType === 'text/plain' || part.mimeType === 'text/html') {
      if (body.size > 0 && !body.data) throw safeError(workerMessage(locale, 'draftBodyIncomplete'));
      if (body.data) {
        const decoded = strict ? decodeMimeBody(part, locale) : decodeLenientBody(part);
        if (part.mimeType === 'text/plain') text.push(decoded);
        else html.push(decoded);
      }
    }
    for (const child of part.parts || []) walk(child);
  }
  walk(payload);
  return { bodyText: text.join('\n'), bodyHtml: html.join('\n'), attachments };
}
function draftEditor(draft) {
  // Split only Gmail's recognized reply/forward quote markup; foreign HTML
  // layouts stay intact inside body so we never guess away authored content.
  const htmlAt = draft.bodyHtml.indexOf('<br><br><div class="gmail_quote">');
  const textMatch = /\r?\n\r?\n(?:(?:[^\r\n]+ wrote:|Original message:)\r?\n> |---------- Forwarded message ---------)/.exec(draft.bodyText);
  const splitText = Boolean(textMatch) && (htmlAt >= 0 || !draft.bodyHtml);
  const splitHtml = htmlAt >= 0 && (Boolean(textMatch) || !draft.bodyText);
  const body = splitText ? draft.bodyText.slice(0, textMatch.index) : draft.bodyText;
  const html = splitHtml ? draft.bodyHtml.slice(0, htmlAt) : draft.bodyHtml;
  const quote = splitText ? draft.bodyText.slice(textMatch.index) : '';
  const firstLine = quote.trimStart().split(/\r?\n/, 1)[0] || '';
  const senderMatch = /^(?:On .+?, )?(?:"([^"\r\n]+)"|([^<>,\r\n]+?))\s*<[^<>\s]+@[^<>\s]+> wrote:$/.exec(firstLine);
  const sender = (senderMatch?.[1] || senderMatch?.[2] || '').trim().replace(/^"|"$/g, '');
  let quoteHtml = splitHtml ? draft.bodyHtml.slice(htmlAt) : '';
  if (splitText && !draft.bodyHtml) {
    const [who, ...lines] = quote.trimStart().split(/\r?\n/);
    quoteHtml = '<br><br><div class="gmail_quote"><div class="gmail_attr">' + escapeHtml(who)
      + '</div><blockquote class="gmail_quote">' + lines.map(line => escapeHtml(line.replace(/^> ?/, ''))).join('<br>')
      + '</blockquote></div>';
  }
  return {
    format: !html || html === mailBodyHtml(body) ? 'text' : 'html',
    body,
    quote,
    bodyHtml: html,
    quoteHtml,
    ...(sender && sender.length <= 80 ? { quoteSender: sender } : {}),
    ...(!splitText && !splitHtml && (textMatch || /^>/m.test(body) || /<blockquote\b|gmail_quote|divRplyFwdMsg/i.test(html)) ? { quoteInBody: true } : {}),
    editable: Boolean(draft.bodyText || !draft.bodyHtml),
  };
}
function draftReadBack(rawDraft, draftId, locale) {
  const draft = rawDraft?.draft || rawDraft || {};
  const msg = draft.message || {};
  const payload = msg.payload || {};
  const { bodyText, bodyHtml, attachments } = extractParts(payload, locale);
  const headers = Object.fromEntries(
    ['from', 'to', 'cc', 'bcc', 'subject', 'reply-to', 'message-id', 'in-reply-to', 'references']
      .map(name => [name, header(payload, name)]),
  );
  const result = {
    status: 'read_back',
    draftId: draft.id || draftId,
    messageId: msg.id,
    threadId: msg.threadId,
    headers,
    bodyText,
    bodyHtml,
    attachments,
  };
  result.fingerprint = digest(JSON.stringify({
    messageId: msg.id,
    threadId: msg.threadId,
    headers,
    bodyText,
    bodyHtml,
    attachments: attachments.map(a => [a.key, a.filename, a.mimeType, a.bytes, a.contentId, a.disposition, a.sha256 || '']),
  }));
  result.editor = draftEditor(result);
  return result;
}
function mimeHelpers() {
  return { draftReadBack, addressHeader, encodeWords, encodeHeader, wrap: wrapBase64 };
}
async function readDraftById(token, draftId, locale) {
  const raw = await gmailJson(token, 'drafts/' + encodeURIComponent(draftId) + '?format=full', undefined, undefined, locale);
  await loadMessageBodies(raw.message, token, locale);
  return draftReadBack(raw, draftId, locale);
}
function withoutSuffix(value, quote) {
  const normalized = normalizeNewlines(value);
  const suffix = normalizeNewlines(quote);
  return suffix && normalized.endsWith(suffix) ? normalized.slice(0, -suffix.length) : value;
}
// Only the write phase may consume a transport execution receipt. A failed
// pre-write GET, even with HTTP 200, does not mean the draft was saved.
function draftWriteFailure(error, execution, locale) {
  const outcome = !execution.started ? 'not_executed'
    : ['not_executed', 'executed', 'unknown'].includes(error?.execution) ? error.execution : 'unknown';
  const key = {
    not_executed: 'draftNotSaved',
    executed: 'draftSavedReceiptUnverified',
    unknown: 'draftSaveUnknown',
  }[outcome];
  const rateLimit = outcome === 'not_executed' ? gmailRateLimitMessage(error, locale) : '';
  return failure(draftBodyErrorMessage(error, locale) || rateLimit || workerMessage(locale, key), outcome);
}
function draftSendFailure(error, execution, locale) {
  const outcome = !execution.started ? 'not_executed'
    : ['not_executed', 'executed', 'unknown'].includes(error?.execution) ? error.execution : 'unknown';
  const key = {
    not_executed: 'draftSendNotExecuted',
    executed: 'draftSendReceiptUnverified',
    unknown: 'draftSendUnknown',
  }[outcome];
  const rateLimit = outcome === 'not_executed' ? gmailRateLimitMessage(error, locale) : '';
  return failure(rateLimit || workerMessage(locale, key), outcome);
}
async function runBounded(items, limit, fn) {
  const results = new Array(items.length);
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await fn(items[idx], idx);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return results;
}
function formatMessagePayload(raw, accountEmail, includeBody, locale) {
  const payload = raw.payload || {};
  const parts = includeBody ? extractParts(payload, locale, { strict: false }) : null;
  const internalMs = Number(raw.internalDate);
  const iso = Number.isFinite(internalMs) && internalMs > 0 ? new Date(internalMs).toISOString() : '';
  const summary = {
    id: raw.id,
    thread_id: raw.threadId || '',
    url: gmailWebUrl(accountEmail, raw.id),
    date: header(payload, 'date'),
    ...(iso ? { internal_date_iso: iso } : {}),
    from: header(payload, 'from'),
    to: header(payload, 'to'),
    ...(header(payload, 'cc') ? { cc: header(payload, 'cc') } : {}),
    subject: header(payload, 'subject'),
    snippet: String(raw.snippet || ''),
    labels: Array.isArray(raw.labelIds) ? raw.labelIds : [],
  };
  if (includeBody && parts) {
    summary.reply_to = header(payload, 'reply-to');
    summary.message_id_header = header(payload, 'message-id');
    summary.in_reply_to = header(payload, 'in-reply-to');
    summary.references = header(payload, 'references');
    summary.body_text = parts.bodyText;
    summary.body_html = parts.bodyHtml;
    summary.attachments = parts.attachments.map(a => ({
      attachment_id: a.attachmentId || '',
      filename: a.filename,
      mime_type: a.mimeType,
      bytes: a.bytes,
      ...(a.contentId ? { content_id: a.contentId.replace(/^<|>$/g, '') } : {}),
    }));
  }
  return summary;
}
async function selfAddresses(token, accountEmail, locale) {
  const set = new Set();
  if (typeof accountEmail === 'string' && accountEmail.includes('@')) set.add(accountEmail.trim().toLowerCase());
  try {
    const res = await gmailJson(token, 'settings/sendAs', undefined, 256 * 1024, locale);
    for (const item of res?.sendAs || []) {
      if (typeof item?.sendAsEmail === 'string' && item.sendAsEmail.includes('@') && item.verificationStatus !== 'pending') {
        set.add(item.sendAsEmail.trim().toLowerCase());
      }
    }
  } catch (_) { /* sendAs is optional; missing settings scope falls back cleanly to accountEmail. */ }
  return set;
}
function computeReplyRecipients(mode, payload, selfSet) {
  const replyTo = parseHeaderAddresses(header(payload, 'reply-to'));
  const from = parseHeaderAddresses(header(payload, 'from'));
  const origTo = parseHeaderAddresses(header(payload, 'to'));
  const origCc = parseHeaderAddresses(header(payload, 'cc'));
  let primary = replyTo.length ? replyTo : from;
  if (primary.length && primary.every(item => selfSet.has(item.address.toLowerCase()))) {
    primary = origTo;
  }
  const seen = new Set(selfSet);
  const unique = items => items.filter(item => {
    const key = item.address.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (mode === 'reply') {
    return { to: formatAddressList(unique(primary)), cc: '' };
  }
  const to = formatAddressList(unique([...primary, ...origTo]));
  const cc = formatAddressList(unique(origCc));
  return { to, cc };
}
async function fetchSourceFiles(source, token, filterFn, locale, initialBytes = 0) {
  const parts = collectAttachments(source.payload);
  const files = [];
  let total = initialBytes;
  for (const part of parts) {
    const cid = header(part, 'content-id').replace(/^<|>$/g, '');
    if (!filterFn(part, cid)) continue;
    let encoded = part.body?.data;
    if (encoded === undefined && part.body?.attachmentId) {
      const loaded = await gmailJson(
        token,
        'messages/' + encodeURIComponent(source.id) + '/attachments/' + encodeURIComponent(part.body.attachmentId),
        undefined,
        undefined,
        locale,
      );
      encoded = loaded.data;
    }
    if (typeof encoded !== 'string') throw new Error(workerMessage(locale, 'attachmentReadIncomplete'));
    const data = Buffer.from(encoded, 'base64url');
    total += data.length;
    if (total > MAX_BYTES) throw new Error(workerMessage(locale, 'attachmentsTotalTooLarge'));
    files.push({
      filename: part.filename || (/^message\//i.test(part.mimeType) ? 'message.eml' : 'attachment'),
      mimeType: part.mimeType || 'application/octet-stream',
      contentId: cid,
      data,
    });
  }
  return { files, total };
}
async function buildReplyQuote(source, token, locale, initialBytes = 0) {
  const { bodyText, bodyHtml } = extractParts(source.payload, locale, { strict: false });
  const plain = (bodyText ? normalizeNewlines(bodyText) : htmlToText(bodyHtml)).replace(/\n+$/, '');
  const fragment = bodyHtml ? htmlFragment(bodyHtml) : '';
  const from = header(source.payload, 'from').replace(/[\r\n]+/g, ' ').trim();
  const date = header(source.payload, 'date').replace(/[\r\n]+/g, ' ').trim();
  const attribution = from ? (date ? 'On ' + date + ', ' + from + ' wrote:' : from + ' wrote:') : 'Original message:';
  let innerHtml = fragment || escapeHtml(plain).replace(/\n/g, '<br>');
  let inlineFiles = [];
  if (fragment) {
    const referenced = referencedContentIds(fragment, locale);
    if (referenced.size) {
      try {
        const fetched = await fetchSourceFiles(source, token, (_part, cid) => Boolean(cid && referenced.has(cid)), locale, initialBytes);
        const fetchedCids = new Set(fetched.files.map(f => f.contentId));
        if ([...referenced].every(cid => fetchedCids.has(cid))) {
          inlineFiles = fetched.files;
        } else {
          innerHtml = escapeHtml(plain).replace(/\n/g, '<br>');
        }
      } catch (_) {
        // Degrade quoted HTML to plain text rather than leaving broken CID images.
        innerHtml = escapeHtml(plain).replace(/\n/g, '<br>');
        inlineFiles = [];
      }
    }
  }
  if (!plain && !innerHtml.trim()) return { quote: '', quoteHtml: '', inlineFiles: [] };
  const quote = '\n\n' + attribution + '\n' + plain.split('\n').map(line => '> ' + line).join('\n');
  const quoteHtml = '<br><br><div class="gmail_quote"><div class="gmail_attr">' + escapeHtml(attribution)
    + '</div><blockquote class="gmail_quote" style="margin:0 0 0 .8ex;border-left:1px #ccc solid;padding-left:1ex">'
    + innerHtml + '</blockquote></div>';
  return { quote, quoteHtml, inlineFiles };
}
async function buildForwardQuote(source, token, locale, initialBytes = 0) {
  const { bodyText, bodyHtml } = extractParts(source.payload, locale, { strict: false });
  const plain = (bodyText ? normalizeNewlines(bodyText) : htmlToText(bodyHtml)).replace(/\n+$/, '');
  const fragment = bodyHtml ? htmlFragment(bodyHtml) : escapeHtml(plain).replace(/\n/g, '<br>');
  const lines = ['---------- Forwarded message ---------'];
  for (const [label, name] of [['From', 'from'], ['Date', 'date'], ['Subject', 'subject'], ['To', 'to'], ['Cc', 'cc']]) {
    const value = header(source.payload, name).replace(/[\r\n]+/g, ' ').trim();
    if (value) lines.push(label + ': ' + value);
  }
  const quote = '\n\n' + lines.join('\n') + '\n\n' + plain;
  const quoteHtml = '<br><br><div class="gmail_quote"><div dir="ltr" class="gmail_attr">'
    + lines.map(escapeHtml).join('<br>') + '</div><br><br>' + fragment + '</div>';
  const fetched = await fetchSourceFiles(source, token, () => true, locale, initialBytes);
  return { quote, quoteHtml, files: fetched.files };
}
async function readHandoffFiles(grants = [], locale, count, total = 0) {
  const text = key => workerMessage(locale, key);
  if (!Array.isArray(grants) || grants.length > 4 || count + grants.length > 20) throw safeError(text('tooManyAttachments'));
  const files = [];
  for (const grant of grants) {
    if (!grant || typeof grant.ref !== 'string' || !/^handoff:[a-f0-9-]{36}$/i.test(grant.ref)
      || typeof grant.name !== 'string' || !grant.name || grant.name.length > 1024 || /[\\/\0\r\n]/.test(grant.name)
      || !Number.isSafeInteger(grant.size) || grant.size <= 0 || grant.size > MAX_ATTACHMENT_BYTES
      || !/^[a-f0-9]{64}$/.test(grant.sha256)) throw safeError(text('attachmentInvalidReselect'));
    total += grant.size;
    if (total > MAX_BYTES) throw safeError(text('attachmentsTotalTooLarge'));
    const data = Buffer.alloc(grant.size);
    let offset = 0;
    while (offset < data.length) {
      let part;
      try {
        const result = await globalThis.cindy.host.call('cindy_helper', 'storage_request', {
          op: 'call', provider: 'handoff', request: { op: 'read', ref: grant.ref, offset },
        });
        if (!result.isError) part = JSON.parse(result.content.find(item => item.type === 'text').text);
      } catch {
        throw safeError(text('attachmentInvalidReselect'));
      }
      if (!part?.ok || part.ref !== grant.ref || part.size !== grant.size || part.name !== grant.name
        || part.sha256 !== grant.sha256 || typeof part.base64 !== 'string') throw safeError(text('attachmentInvalidReselect'));
      const chunk = Buffer.from(part.base64, 'base64');
      const next = offset + chunk.length;
      if (!chunk.length || next > data.length || part.nextOffset !== (next === data.length ? null : next)) {
        throw safeError(text('attachmentChangedReselect'));
      }
      chunk.copy(data, offset);
      offset = next;
    }
    if (digest(data) !== grant.sha256) throw safeError(text('attachmentChangedReselect'));
    files.push({ filename: grant.name, mimeType: grant.mimeType || 'application/octet-stream', contentId: '', data });
  }
  return { files, total };
}
async function loadAgentAttachments(params, cwd, locale) {
  const rawAttach = params.attachment_paths === undefined ? [] : Array.isArray(params.attachment_paths) ? params.attachment_paths : [params.attachment_paths];
  if (rawAttach.length > 20 || rawAttach.some(item => typeof item !== 'string')) throw safeError(workerMessage(locale, 'tooManyAttachments'));
  const rawInline = params.inline_images === undefined ? [] : Array.isArray(params.inline_images) ? params.inline_images : null;
  if (!rawInline || rawInline.length > 20) throw safeError('Invalid inline_images');
  const files = [];
  let total = 0;
  for (let i = 0; i < rawInline.length; i++) {
    const item = rawInline[i];
    if (!item || typeof item.path !== 'string') throw safeError('Invalid inline image');
    const loaded = readLocalAttachment(item.path, cwd);
    const mime = imageType(loaded.data);
    if (!mime) throw safeError(workerMessage(locale, 'imageTypeRequired'));
    total += loaded.bytes;
    if (total > MAX_BYTES) throw safeError(workerMessage(locale, 'attachmentsTotalTooLarge'));
    files.push({ filename: 'image-' + (i + 1), mimeType: mime, contentId: 'img' + (i + 1) + '@cindy.local', data: loaded.data });
  }
  for (const filePath of rawAttach) {
    const loaded = readLocalAttachment(filePath, cwd);
    total += loaded.bytes;
    if (total > MAX_BYTES) throw safeError(workerMessage(locale, 'attachmentsTotalTooLarge'));
    files.push({ filename: loaded.filename, mimeType: loaded.mimeType, contentId: '', data: loaded.data });
  }
  const handoffs = await readHandoffFiles(params.cindy_handoff_files, locale, rawAttach.length, total);
  return { files: files.concat(handoffs.files), total: handoffs.total };
}
function rewriteCidReferences(html, replacements) {
  const mapping = new Map(replacements);
  const alternatives = [...mapping.keys()].sort((a, b) => b.length - a.length)
    .map(value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!alternatives.length) return html;
  const pattern = new RegExp('(\\bcid:)(' + alternatives.join('|') + ')(?=[^A-Za-z0-9_.@-]|$)', 'gi');
  return html.replace(pattern, (_match, prefix, value) => prefix + (mapping.get(value) || mapping.get(value.toLowerCase()) || value));
}
function avoidInlineCidCollisions(bodyHtml, quotedFiles, agentFiles) {
  const used = new Set(quotedFiles.filter(file => file.contentId).map(file => file.contentId.replace(/^<|>$/g, '')));
  const replacements = [];
  let next = 1;
  for (const file of agentFiles) {
    if (!file.contentId) continue;
    const original = file.contentId.replace(/^<|>$/g, '');
    let replacement = original;
    while (used.has(replacement)) replacement = 'img' + (next++) + '@cindy.local';
    used.add(replacement);
    if (replacement !== original) {
      replacements.push([original, replacement]);
      file.contentId = replacement;
    }
  }
  return replacements.length ? rewriteCidReferences(bodyHtml, replacements) : bodyHtml;
}
async function createAndReadDraft(token, { raw, threadId, expectsQuote }, execution, locale) {
  if (Buffer.byteLength(raw) > MAX_RAW_BYTES) return failure(workerMessage(locale, 'messageTooLarge'));
  const requestBody = JSON.stringify({
    message: {
      raw: Buffer.from(raw).toString('base64url'),
      ...(threadId ? { threadId: encodeHeader(threadId) } : {}),
    },
  });
  let created;
  try {
    execution.started = true;
    created = await gmailJson(token, 'drafts', { method: 'POST', body: requestBody }, 300 * 1024, locale);
    if (typeof created?.id !== 'string' || !created.id) {
      throw Object.assign(new Error('Missing draft receipt'), { execution: 'executed' });
    }
  } catch (error) {
    return draftWriteFailure(error, execution, locale);
  }
  try {
    const readBack = await readDraftById(token, created.id, locale);
    if (expectsQuote) readBack.replyQuoteExpected = true;
    return { ok: true, execution: 'executed', data: { draftId: created.id, readBack } };
  } catch (error) {
    const detail = draftBodyErrorMessage(error, locale);
    return {
      ok: true,
      execution: 'executed',
      data: {
        draftId: created.id,
        readBack: { status: 'unavailable', message: detail || workerMessage(locale, 'draftSavedNoReadBack') },
      },
    };
  }
}

// Card edits, quote recovery, attachment mutations and verified sends.
async function composeDraft(message, execution, handoffs = []) {
  const p = message.params || {};
  const text = key => workerMessage(p.locale, key);
  if (typeof p.draftId !== 'string' || !SAFE_ID_RE.test(p.draftId)) return failure(text('composeFieldsIncomplete'));
  const fields = p.fields && typeof p.fields === 'object' ? p.fields : null;
  const rich = Boolean(fields && ['bodyHtml', 'quoteHtml', 'attachmentItems'].some(k => typeof fields[k] === 'string'));
  const required = rich
    ? ['to', 'cc', 'bcc', 'subject', 'body', 'quote', 'bodyHtml', 'quoteHtml', 'attachmentItems']
    : ['to', 'cc', 'bcc', 'subject', 'body', 'quote'];
  if (!fields || required.some(k => typeof fields[k] !== 'string')) return failure(text('composeFieldsIncomplete'));
  const token = message.cindy?.secrets?.gmail_access_token;
  if (typeof token !== 'string' || !token) return failure('No Host-issued account token');

  let before;
  try { before = await readDraftById(token, p.draftId, p.locale); }
  catch (error) {
    const detail = draftBodyErrorMessage(error, p.locale) || gmailRateLimitMessage(error, p.locale);
    return failure(detail || text('composeReadFailed'));
  }
  if (p.fingerprint && before.fingerprint !== p.fingerprint) {
    return { ok: false, execution: 'not_executed', stale: before, message: text('draftChangedReview') };
  }
  if (!rich && before.editor.format === 'html') return { ...failure(text('composeHtmlDraft')), readBack: before };
  if (!rich && before.attachments.some(item => item.contentId || /^inline\b/i.test(item.disposition))) {
    return { ...failure(text('inlineImagesNotPreserved')), readBack: before };
  }
  try {
    for (const k of ['to', 'cc', 'bcc']) parseRecipients(fields[k]);
    encodeHeader(fields.subject);
    if (p.send && ![fields.to, fields.cc, fields.bcc].some(v => v.trim())) throw new Error('Recipients required to send');
  } catch (_) {
    return { ...failure(text('composeHeadersInvalid')), readBack: before };
  }

  const original = {
    to: before.headers.to,
    cc: before.headers.cc,
    bcc: before.headers.bcc,
    subject: before.headers.subject,
    body: before.editor.body,
    quote: before.editor.quote,
    bodyHtml: before.editor.bodyHtml,
    quoteHtml: before.editor.quoteHtml,
    attachmentItems: JSON.stringify(before.attachments.map(a => ({ key: a.key, filename: a.filename, bytes: a.bytes, contentId: a.contentId || '' }))),
  };
  let itemsChanged = false;
  if (rich) {
    try {
      const parse = value => JSON.stringify(JSON.parse(value).map(a => [a.key, a.filename || '', (a.contentId || '').replace(/^<|>$/g, '')]));
      itemsChanged = parse(fields.attachmentItems) !== parse(original.attachmentItems);
    } catch (_) { return { ...failure(text('attachmentListInvalid')), readBack: before }; }
  }
  const hasNewAttachments = handoffs.length > 0 || (Array.isArray(p.attachments) && p.attachments.length > 0);
  const changed = ['to', 'cc', 'bcc', 'subject', 'body', 'quote'].some(k => fields[k] !== original[k])
    || (rich && (fields.bodyHtml !== original.bodyHtml || fields.quoteHtml !== original.quoteHtml || itemsChanged))
    || hasNewAttachments;

  let after = before;
  if (changed) {
    const bodyHtml = rich && (before.editor.format === 'html' || fields.bodyHtml !== original.bodyHtml || fields.body === original.body)
      ? fields.bodyHtml
      : (fields.body === original.body && before.editor.bodyHtml ? before.editor.bodyHtml : mailBodyHtml(fields.body));
    const quoteHtml = rich && (fields.quoteHtml !== original.quoteHtml || fields.quote === original.quote)
      ? fields.quoteHtml
      : fields.quote === original.quote ? before.editor.quoteHtml
        : fields.quote ? '<br><br><div class="gmail_quote"><blockquote class="gmail_quote" style="margin:0 0 0 .8ex;border-left:1px #ccc solid;padding-left:1ex">' + mailBodyHtml(fields.quote) + '</blockquote></div>' : '';
    const attachmentItems = rich ? fields.attachmentItems : original.attachmentItems;
    const savedButUnverified = () => failure(text('draftSavedReadBackUnverified'), 'executed');

    let richReceipt;
    try {
      richReceipt = await updateRichDraft(
        { ...p, fields: { ...fields, bodyHtml, quoteHtml, attachmentItems } },
        token,
        before,
        mimeHelpers(),
        execution,
        handoffs,
      );
    } catch (error) {
      if (!execution.started && error?.safe) return failure(error.message, 'not_executed');
      return draftWriteFailure(error, execution, p.locale);
    }
    if (!richReceipt.ok) return richReceipt;

    try { after = await readDraftById(token, p.draftId, p.locale); }
    catch (_) {
      // The preceding PUT succeeded; preserve the saved-but-unverified receipt.
      return savedButUnverified();
    }
    const normalized = value => normalizeNewlines(value).trim();
    const recipients = value => parseRecipients(value).map(r => r.address.toLowerCase()).sort().join(',');
    try {
      const filesOk = await verifyDraftAttachmentBytes(token, after, richReceipt.files, p.locale);
      if (['to', 'cc', 'bcc'].some(k => recipients(after.headers[k]) !== recipients(fields[k]))
          || after.headers.subject.trim() !== fields.subject.trim()
          || normalized(after.bodyText) !== normalized(fields.body + fields.quote)
          || normalized(after.bodyHtml) !== normalized(bodyHtml + quoteHtml)
          || !filesOk) {
        return { ...failure(text('draftSavedMismatch'), 'executed'), readBack: after };
      }
    } catch (_) {
      return savedButUnverified();
    }
  }

  if (!p.send) return { ok: true, execution: changed ? 'executed' : 'not_executed', data: { draftId: p.draftId, readBack: after } };

  const sendExec = { started: false };
  try {
    sendExec.started = true;
    const sent = await gmailJson(token, 'drafts/send', { method: 'POST', body: JSON.stringify({ id: p.draftId }) }, 300 * 1024, p.locale);
    return {
      ok: true,
      execution: 'executed',
      data: {
        draftId: p.draftId,
        sent: true,
        messageId: sent.id || null,
        threadId: sent.threadId || after.threadId || null,
        readBack: after,
      },
    };
  } catch (error) {
    return { ...draftSendFailure(error, sendExec, p.locale), readBack: after };
  }
}

async function handleGmail(message, execution) {
  const params = message.params || {};
  const locale = params.locale;
  const text = key => workerMessage(locale, key);
  const token = message.cindy?.secrets?.gmail_access_token;
  if (typeof token !== 'string' || !token) return failure('No Host-issued account token');

  const action = params.action;
  const readOnly = params.readOnly !== false;
  const cwd = typeof params.workdir === 'string' && path.isAbsolute(params.workdir) ? params.workdir : undefined;
  const accountEmail = typeof params.accountEmail === 'string' ? params.accountEmail : '';

  if (action === 'search') {
    const query = params.query === undefined ? '' : params.query;
    if (typeof query !== 'string' || query.length > 2000) return failure('Invalid search query');
    const maxResults = params.max_results === undefined ? 10 : params.max_results;
    if (!Number.isInteger(maxResults) || maxResults < 1 || maxResults > 50) return failure('max_results must be an integer from 1 to 50');
    const includeBody = params.include_body === true;
    const qs = new URLSearchParams({ maxResults: String(maxResults) });
    if (query.trim()) qs.set('q', query.trim());
    if (params.page_token !== undefined) {
      if (typeof params.page_token !== 'string' || !params.page_token.trim() || params.page_token.length > 4096) return failure('Invalid page_token');
      qs.set('pageToken', params.page_token.trim());
    }
    const list = await gmailJson(token, 'messages?' + qs.toString(), undefined, 4 * 1024 * 1024, locale);
    const items = Array.isArray(list.messages) ? list.messages : [];
    const format = includeBody ? 'full' : 'metadata';
    const metaHeaders = includeBody ? '' : '&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Cc&metadataHeaders=Subject&metadataHeaders=Date';
    const messages = await runBounded(items, 4, async item => {
      const detail = await gmailJson(token, 'messages/' + encodeURIComponent(item.id) + '?format=' + format + metaHeaders, undefined, undefined, locale);
      if (includeBody) await loadMessageBodies(detail, token, locale);
      return formatMessagePayload(detail, accountEmail, includeBody, locale);
    });
    return {
      ok: true,
      execution: 'not_executed',
      data: {
        messages,
        next_page_token: typeof list.nextPageToken === 'string' ? list.nextPageToken : '',
        ...(Number.isSafeInteger(list.resultSizeEstimate) ? { result_size_estimate: list.resultSizeEstimate } : {}),
      },
    };
  }

  if (action === 'read') {
    if (typeof params.message_id !== 'string' || !HEX_ID_RE.test(params.message_id)) return failure('Valid message_id is required');
    const raw = await gmailJson(token, 'messages/' + encodeURIComponent(params.message_id) + '?format=full', undefined, undefined, locale);
    await loadMessageBodies(raw, token, locale);
    return { ok: true, execution: 'not_executed', data: formatMessagePayload(raw, accountEmail, true, locale) };
  }

  if (action === 'read_thread') {
    if (typeof params.thread_id !== 'string' || !HEX_ID_RE.test(params.thread_id)) return failure('Valid thread_id is required');
    const thread = await gmailJson(token, 'threads/' + encodeURIComponent(params.thread_id) + '?format=full', undefined, MAX_BYTES * 2, locale);
    const rawMessages = (Array.isArray(thread.messages) ? thread.messages : [])
      .slice()
      .sort((a, b) => Number(a.internalDate || 0) - Number(b.internalDate || 0));
    for (const msg of rawMessages) await loadMessageBodies(msg, token, locale);
    return {
      ok: true,
      execution: 'not_executed',
      data: {
        thread_id: thread.id || params.thread_id,
        url: gmailThreadUrl(accountEmail, thread.id || params.thread_id),
        messages: rawMessages.map(msg => formatMessagePayload(msg, accountEmail, true, locale)),
      },
    };
  }

  if (action === 'download_attachment') {
    if (readOnly) return failure('File writes are disabled in a readonly session');
    if (typeof params.message_id !== 'string' || !HEX_ID_RE.test(params.message_id)) return failure('Valid message_id is required');
    if (typeof params.attachment_id !== 'string' || !ATTACHMENT_ID_RE.test(params.attachment_id)) return failure('Valid attachment_id is required');
    if (typeof params.output_path !== 'string' || !params.output_path.trim()) return failure('An explicit workspace output_path is required');
    const target = localPath(params.output_path, cwd, { createParent: true });
    if (fs.existsSync(target) && fs.lstatSync(target).isSymbolicLink()) return failure('Cannot overwrite a symbolic link');
    const loaded = await gmailJson(
      token,
      'messages/' + encodeURIComponent(params.message_id) + '/attachments/' + encodeURIComponent(params.attachment_id),
      undefined,
      MAX_BYTES * 2,
      locale,
    );
    if (typeof loaded.data !== 'string') return failure(text('attachmentReadIncomplete'));
    const bytes = Buffer.from(loaded.data, 'base64url');
    if (bytes.length > MAX_BYTES) return failure(text('attachmentContentTooLarge'));
    execution.started = true;
    const fd = fs.openSync(target, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_NOFOLLOW, 0o600);
    try { fs.writeFileSync(fd, bytes); }
    finally { fs.closeSync(fd); }
    return { ok: true, execution: 'executed', data: { saved_path: target, bytes: bytes.length, sha256: digest(bytes) } };
  }

  if (action === 'list_labels') {
    const res = await gmailJson(token, 'labels', undefined, 4 * 1024 * 1024, locale);
    const labels = (Array.isArray(res.labels) ? res.labels : []).map(l => ({ id: l.id, name: l.name, type: l.type || '' }));
    return { ok: true, execution: 'not_executed', data: { labels } };
  }

  if (action === 'create_label') {
    if (readOnly) return failure('Writes are disabled in a readonly session');
    if (typeof params.label_name !== 'string' || !params.label_name.trim() || params.label_name.length > 225 || /[\r\n\0]/.test(params.label_name)) {
      return failure('Valid label_name is required');
    }
    execution.started = true;
    const created = await gmailJson(token, 'labels', {
      method: 'POST',
      body: JSON.stringify({ name: params.label_name.trim(), labelListVisibility: 'labelShow', messageListVisibility: 'show' }),
    }, 256 * 1024, locale);
    return { ok: true, execution: 'executed', data: { id: created.id, name: created.name, type: created.type || 'user' } };
  }

  if (action === 'modify_labels') {
    if (readOnly) return failure('Writes are disabled in a readonly session');
    const hasMsg = params.message_id !== undefined;
    const hasThread = params.thread_id !== undefined;
    if (hasMsg === hasThread) return failure('Provide either message_id or thread_id');
    const targetId = hasMsg ? params.message_id : params.thread_id;
    if (typeof targetId !== 'string' || !HEX_ID_RE.test(targetId)) return failure('Invalid message_id or thread_id');
    const checkLabels = value => {
      if (value === undefined) return [];
      if (!Array.isArray(value) || value.length > 50 || value.some(v => typeof v !== 'string' || !LABEL_ID_RE.test(v) || v.includes('..'))) {
        throw safeError('Invalid label ID list');
      }
      return value;
    };
    const addLabelIds = checkLabels(params.add_label_ids);
    const removeLabelIds = checkLabels(params.remove_label_ids);
    if (!addLabelIds.length && !removeLabelIds.length) return failure('Provide add_label_ids or remove_label_ids');
    execution.started = true;
    const resource = (hasMsg ? 'messages/' : 'threads/') + encodeURIComponent(targetId) + '/modify';
    const updated = await gmailJson(token, resource, {
      method: 'POST',
      body: JSON.stringify({ ...(addLabelIds.length ? { addLabelIds } : {}), ...(removeLabelIds.length ? { removeLabelIds } : {}) }),
    }, 512 * 1024, locale);
    const labels = Array.isArray(updated.labelIds)
      ? updated.labelIds
      : [...new Set((Array.isArray(updated.messages) ? updated.messages : []).flatMap(m => Array.isArray(m.labelIds) ? m.labelIds : []))];
    return { ok: true, execution: 'executed', data: { id: updated.id || targetId, labels } };
  }

  if (action === 'trash') {
    if (readOnly) return failure('Writes are disabled in a readonly session');
    const hasMsg = params.message_id !== undefined;
    const hasThread = params.thread_id !== undefined;
    if (hasMsg === hasThread) return failure('Provide either message_id or thread_id');
    const targetId = hasMsg ? params.message_id : params.thread_id;
    if (typeof targetId !== 'string' || !HEX_ID_RE.test(targetId)) return failure('Invalid message_id or thread_id');
    execution.started = true;
    const resource = (hasMsg ? 'messages/' : 'threads/') + encodeURIComponent(targetId) + '/trash';
    const trashed = await gmailJson(token, resource, { method: 'POST' }, 512 * 1024, locale);
    return { ok: true, execution: 'executed', data: { id: trashed.id || targetId, trashed: true } };
  }

  if (action === 'list_drafts') {
    const maxResults = params.max_results === undefined ? 10 : params.max_results;
    if (!Number.isInteger(maxResults) || maxResults < 1 || maxResults > 50) return failure('max_results must be an integer from 1 to 50');
    const qs = new URLSearchParams({ maxResults: String(maxResults) });
    if (params.page_token !== undefined) {
      if (typeof params.page_token !== 'string' || !params.page_token.trim() || params.page_token.length > 4096) return failure('Invalid page_token');
      qs.set('pageToken', params.page_token.trim());
    }
    const list = await gmailJson(token, 'drafts?' + qs.toString(), undefined, 4 * 1024 * 1024, locale);
    const items = Array.isArray(list.drafts) ? list.drafts : [];
    const drafts = await runBounded(items, 4, async item => {
      const detail = await gmailJson(token, 'drafts/' + encodeURIComponent(item.id) + '?format=metadata', undefined, undefined, locale);
      const msg = detail.message || {};
      const payload = msg.payload || {};
      return {
        draft_id: detail.id || item.id,
        message_id: msg.id || '',
        thread_id: msg.threadId || '',
        to: header(payload, 'to'),
        ...(header(payload, 'cc') ? { cc: header(payload, 'cc') } : {}),
        subject: header(payload, 'subject'),
        date: header(payload, 'date'),
        snippet: String(msg.snippet || ''),
      };
    });
    return {
      ok: true,
      execution: 'not_executed',
      data: { drafts, next_page_token: typeof list.nextPageToken === 'string' ? list.nextPageToken : '' },
    };
  }

  if (action === 'get_draft') {
    if (typeof params.draft_id !== 'string' || !SAFE_ID_RE.test(params.draft_id)) return failure('Valid draft_id is required');
    const readBack = await readDraftById(token, params.draft_id, locale);
    return { ok: true, execution: 'not_executed', data: { draftId: readBack.draftId, readBack } };
  }

  if (action === 'delete_draft') {
    if (readOnly) return failure('Writes are disabled in a readonly session');
    if (typeof params.draft_id !== 'string' || !SAFE_ID_RE.test(params.draft_id)) return failure('Valid draft_id is required');
    execution.started = true;
    await gmailJson(token, 'drafts/' + encodeURIComponent(params.draft_id), { method: 'DELETE' }, 64 * 1024, locale);
    return { ok: true, execution: 'executed', data: { deleted: true, draftId: params.draft_id } };
  }

  if (['draft', 'reply', 'reply_all', 'forward'].includes(action)) {
    if (readOnly) return failure('Writes are disabled in a readonly session');
    if (params.body_text !== undefined && typeof params.body_text !== 'string') return failure('Invalid body_text');
    if (params.body_html !== undefined && typeof params.body_html !== 'string') return failure('Invalid body_html');
    const { files: agentFiles, total: agentBytes } = await loadAgentAttachments(params, cwd, locale);
    const hasInlineImages = Array.isArray(params.inline_images) && params.inline_images.length > 0;
    if (hasInlineImages && !params.body_html) return failure('inline_images requires body_html');

    let to = joinRecipients(params.to) ?? '';
    let cc = joinRecipients(params.cc) ?? '';
    const bcc = joinRecipients(params.bcc) ?? '';
    let subject = params.subject === undefined ? '' : encodeHeader(params.subject);
    let inReplyTo = '';
    let references = '';
    let threadId = '';
    let quote = '';
    let quoteHtml = '';
    let extraFiles = [];

    if (action !== 'draft') {
      if (typeof params.message_id !== 'string' || !HEX_ID_RE.test(params.message_id)) return failure('Valid message_id is required');
      const source = await gmailJson(token, 'messages/' + encodeURIComponent(params.message_id) + '?format=full', undefined, undefined, locale);
      await loadMessageBodies(source, token, locale);
      const origSubject = header(source.payload, 'subject').replace(/[\r\n]+/g, ' ').trim();
      if (action === 'forward') {
        if (params.subject === undefined) subject = /^\s*(fwd?|\u8f6c\u53d1|\u8ee2\u9001|\uc804\ub2ec)\s*[:\uff1a]/i.test(origSubject) ? origSubject : 'Fwd: ' + origSubject;
        const fwd = await buildForwardQuote(source, token, locale, agentBytes);
        quote = fwd.quote;
        quoteHtml = fwd.quoteHtml;
        extraFiles = fwd.files;
      } else {
        const selfSet = await selfAddresses(token, accountEmail, locale);
        const computed = computeReplyRecipients(action, source.payload, selfSet);
        if (params.to === undefined) to = computed.to;
        if (params.cc === undefined) cc = computed.cc;
        if (params.subject === undefined) subject = /^\s*(re|\u56de\u590d|\u7b54\u590d|\u8fd4\u4fe1|\ud68c\uc2e0)\s*[:\uff1a]/i.test(origSubject) ? origSubject : 'Re: ' + origSubject;
        const origMsgId = header(source.payload, 'message-id').replace(/[\r\n]+/g, ' ').trim();
        const origRefs = header(source.payload, 'references').replace(/[\r\n]+/g, ' ').trim();
        inReplyTo = origMsgId;
        references = origMsgId ? (origRefs && !origRefs.includes(origMsgId) ? origRefs + ' ' + origMsgId : origRefs || origMsgId) : origRefs;
        threadId = source.threadId || '';
        const quoted = await buildReplyQuote(source, token, locale, agentBytes);
        quote = quoted.quote;
        quoteHtml = quoted.quoteHtml;
        extraFiles = quoted.inlineFiles;
      }
    }

    for (const field of [to, cc, bcc]) parseRecipients(field);
    const bodyText = params.body_text !== undefined ? params.body_text
      : params.body_html !== undefined ? htmlToText(params.body_html) : '';
    let bodyHtml = params.body_html !== undefined ? params.body_html : mailBodyHtml(bodyText);
    const files = [...extraFiles, ...agentFiles];
    bodyHtml = avoidInlineCidCollisions(bodyHtml, extraFiles, agentFiles);

    // Validate CID references in both directions so no dangling or orphaned inline images are written.
    const cids = new Set(files.filter(f => f.contentId).map(f => f.contentId.replace(/^<|>$/g, '')));
    const referenced = referencedContentIds(bodyHtml, locale);
    for (const cid of referenced) {
      if (!cids.has(cid)) return failure(text('removedImageReferenced'));
    }
    if (hasInlineImages) {
      for (const file of agentFiles.filter(f => f.contentId)) {
        if (!referenced.has(file.contentId)) {
          return failure('body_html must reference every inline image as cid:' + file.contentId);
        }
      }
    }

    const raw = buildMime(
      {
        fields: { to, cc, bcc, subject, body: bodyText, quote, bodyHtml, quoteHtml },
        headers: { from: accountEmail, 'reply-to': '', 'in-reply-to': inReplyTo, references },
        files,
      },
      mimeHelpers(),
    );
    return createAndReadDraft(
      token,
      { raw, threadId, expectsQuote: action === 'reply' || action === 'reply_all' },
      execution,
      locale,
    );
  }

  if (action === 'update_draft') {
    if (readOnly) return failure('Writes are disabled in a readonly session');
    if (typeof params.draft_id !== 'string' || !SAFE_ID_RE.test(params.draft_id)) return failure('Valid draft_id is required');
    if (params.body_text !== undefined && typeof params.body_text !== 'string') return failure('Invalid body_text');
    if (params.body_html !== undefined && typeof params.body_html !== 'string') return failure('Invalid body_html');
    if (params.subject !== undefined && typeof params.subject !== 'string') return failure('Invalid subject');
    if (params.clear_attachments !== undefined && typeof params.clear_attachments !== 'boolean') return failure('Invalid clear_attachments');
    if (params.clear_attachments === true && Array.isArray(params.attachment_paths) && params.attachment_paths.length > 0) {
      return failure('Cannot combine clear_attachments with attachment_paths');
    }

    const inputs = params.attachment_paths === undefined ? [] : Array.isArray(params.attachment_paths) ? params.attachment_paths : [params.attachment_paths];
    if (inputs.length > 20 || inputs.some(item => typeof item !== 'string')) return failure(text('tooManyAttachments'));
    const handoffs = await readHandoffFiles(params.cindy_handoff_files, locale, inputs.length);
    let checked;
    try { checked = await readDraftById(token, params.draft_id, locale); }
    catch (error) {
      const detail = draftBodyErrorMessage(error, locale) || gmailRateLimitMessage(error, locale);
      return failure(detail || text('draftAttachmentsUnverified'));
    }
    const hasInline = checked.attachments.some(a => a.contentId || /^inline\b/i.test(a.disposition));
    const bodyChanged = params.body_text !== undefined;
    const htmlChanged = params.body_html !== undefined;
    if (hasInline && bodyChanged !== htmlChanged) return failure(text('richDraftBodyPair'));

    const to = params.to !== undefined ? joinRecipients(params.to) : checked.headers.to;
    const cc = params.cc !== undefined ? joinRecipients(params.cc) : checked.headers.cc;
    const bcc = params.bcc !== undefined ? joinRecipients(params.bcc) : checked.headers.bcc;
    const subject = params.subject !== undefined ? encodeHeader(params.subject) : checked.headers.subject;
    for (const field of [to, cc, bcc]) parseRecipients(field);

    const quote = checked.editor.quote;
    const quoteHtml = checked.editor.quoteHtml;
    const body = bodyChanged
      ? withoutSuffix(params.body_text, quote)
      : (htmlChanged && !hasInline ? htmlToText(withoutSuffix(params.body_html, quoteHtml)) : checked.editor.body);
    const bodyHtml = htmlChanged
      ? withoutSuffix(params.body_html, quoteHtml)
      : (bodyChanged ? mailBodyHtml(body) : (checked.editor.bodyHtml || mailBodyHtml(body)));

    const referenced = referencedContentIds(bodyHtml + quoteHtml, locale);
    // Omitting attachments preserves existing files; providing attachments or
    // clear_attachments replaces ordinary files while retaining referenced CID images.
    const replaceAttachments = params.attachment_paths !== undefined || params.clear_attachments === true;
    const retained = !replaceAttachments
      ? checked.attachments
      : checked.attachments.filter(a => {
          const cid = (a.contentId || '').replace(/^<|>$/g, '');
          return Boolean(cid && referenced.has(cid));
        });
    const attachments = inputs.map(input => {
      const loaded = readLocalAttachment(input, cwd);
      return { path: loaded.path, filename: loaded.filename, bytes: loaded.bytes, sha256: loaded.sha256 };
    });

    return composeDraft({
      method: 'compose',
      cindy: message.cindy,
      params: {
        draftId: params.draft_id,
        fingerprint: checked.fingerprint,
        accountEmail,
        locale,
        fields: {
          to, cc, bcc, subject, body, quote, bodyHtml, quoteHtml,
          attachmentItems: JSON.stringify(retained.map(a => ({ key: a.key, filename: a.filename, bytes: a.bytes, contentId: a.contentId || '' }))),
        },
        attachments,
        send: false,
      },
    }, execution, handoffs.files);
  }

  return failure('Unsupported Gmail action');
}

async function handle(message, execution) {
  if (message.method === 'compose') return composeDraft(message, execution);
  if (message.method === 'gmail') return handleGmail(message, execution);
  return failure('Unknown method');
}

function rpcFailure(error, execution, locale) {
  const outcome = !execution.started ? 'not_executed'
    : ['not_executed', 'executed', 'unknown'].includes(error?.execution) ? error.execution : 'unknown';
  const bodyDetail = draftBodyErrorMessage(error, locale);
  if (bodyDetail) return failure(bodyDetail, outcome);
  if (outcome === 'not_executed') {
    const rateLimit = gmailRateLimitMessage(error, locale);
    if (rateLimit) return failure(rateLimit, outcome);
  }
  if (!execution.started && error?.safe) return failure(error.message, 'not_executed');
  if (typeof error?.status === 'number') return failure('Gmail HTTP ' + error.status, outcome);
  return failure('Unable to complete Gmail request; check inputs, account authorization, and workspace paths.', outcome);
}

const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on('line', line => {
  let message;
  try { message = JSON.parse(line); } catch (_) { return; }
  if (message.id === undefined) return;
  const execution = { started: false };
  void handle(message, execution)
    .catch(error => rpcFailure(error, execution, message.params?.locale))
    .then(result => {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }) + '\n');
    });
});
