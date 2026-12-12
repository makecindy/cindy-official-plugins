/* global cindy, BroadcastChannel, fetch */

'use strict';

var SECRET_KEY = 'slack_account';
var API_BASE = 'https://slack.com/api/';
var RESULT_MAX_CHARS = 55 * 1000;
var USER_CACHE_MAX = 500;
var RESOLVE_USER_LIMIT = 15;
var PRE_SEND_ERROR_CODES = new Set([
  'DNS_FAILED',
  'CONNECTION_REFUSED',
  'TLS_ERROR',
  'NETWORK_UNREACHABLE',
]);
var DECLARED_SCOPES = new Set([
  'channels:read',
  'channels:history',
  'groups:read',
  'groups:history',
  'im:read',
  'im:history',
  'im:write',
  'mpim:read',
  'mpim:history',
  'mpim:write',
  'search:read',
  'users:read',
  'users:read.email',
  'reactions:read',
  'reactions:write',
  'chat:write',
  'files:read',
  'files:write',
]);

var userCache = new Map();

function fail(message, errorCode, extra) {
  var out = { ok: false, message: message };
  if (errorCode) out.errorCode = errorCode;
  if (extra && typeof extra === 'object') Object.assign(out, extra);
  return out;
}

function clampInt(value, min, max, fallback) {
  var n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function normalizeTs(value) {
  if (!isNonEmptyString(value)) return '';
  var s = value.trim();
  return /^\d{9,12}\.\d{1,6}$/.test(s) ? s : '';
}

function normalizeChannelId(value) {
  if (!isNonEmptyString(value)) return '';
  var s = value.trim();
  return /^[CDGW][A-Z0-9]{6,20}$/.test(s) ? s : '';
}

function normalizeUserId(value) {
  if (!isNonEmptyString(value)) return '';
  var s = value.trim();
  return /^[UW][A-Z0-9]{6,20}$/.test(s) ? s : '';
}

function normalizeFileId(value) {
  if (!isNonEmptyString(value)) return '';
  var s = value.trim();
  return /^F[A-Z0-9]{6,24}$/.test(s) ? s : '';
}

function normalizeEmojiName(value) {
  if (!isNonEmptyString(value)) return '';
  var s = value.trim().replace(/^:+|:+$/g, '');
  return /^[a-zA-Z0-9_+-]{1,100}$/.test(s) ? s : '';
}

function parseSlackUrl(rawUrl) {
  if (!isNonEmptyString(rawUrl)) {
    return { ok: false, error: 'Invalid Slack URL: expected a non-empty https://*.slack.com link.' };
  }
  var parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch (_err) {
    return { ok: false, error: 'Invalid Slack URL format.' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'Slack URL must use https.' };
  }
  var host = parsed.hostname.toLowerCase();
  if (host !== 'slack.com' && !host.endsWith('.slack.com')) {
    return { ok: false, error: 'URL host must be slack.com or *.slack.com.' };
  }
  var workspaceSubdomain = host.endsWith('.slack.com') ? host.slice(0, -'.slack.com'.length) : null;
  var segments = parsed.pathname.split('/').filter(Boolean);

  var channelId = '';
  var messageTs = '';
  var threadTs = normalizeTs(parsed.searchParams.get('thread_ts'));
  var cid = normalizeChannelId(parsed.searchParams.get('cid'));

  if (segments[0] === 'archives' && segments.length >= 2) {
    channelId = normalizeChannelId(segments[1]);
    if (segments[2] && /^p\d{16}$/.test(segments[2])) {
      var digits = segments[2].slice(1);
      messageTs = digits.slice(0, 10) + '.' + digits.slice(10);
    }
  } else if (segments[0] === 'client' && segments.length >= 3) {
    channelId = normalizeChannelId(segments[2]);
    if (segments[3] === 'thread' && segments[4]) {
      var parts = segments[4].split('-');
      if (parts.length === 2) {
        channelId = normalizeChannelId(parts[0]) || channelId;
        threadTs = normalizeTs(parts[1]) || threadTs;
      }
    }
  }

  if (!channelId && cid) channelId = cid;
  if (!channelId) {
    return {
      ok: false,
      error: 'Could not extract channel ID from Slack URL. Expected /archives/<channel_id>/p<ts>.',
    };
  }

  return {
    ok: true,
    workspaceSubdomain: workspaceSubdomain,
    channelId: channelId,
    messageTs: messageTs || null,
    threadTs: threadTs || null,
    targetTs: messageTs || threadTs || null,
  };
}

function assertSlackFileUrl(rawUrl) {
  if (!isNonEmptyString(rawUrl)) {
    return { ok: false, error: 'Missing Slack file URL.' };
  }
  var parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch (_err) {
    return { ok: false, error: 'Invalid Slack file URL.' };
  }
  if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'files.slack.com') {
    return { ok: false, error: 'Slack file URL must be an https://files.slack.com address.' };
  }
  return { ok: true, url: parsed.toString() };
}

function parseJsonSafe(raw) {
  if (!raw || typeof raw !== 'string') return null;
  try {
    return JSON.parse(raw);
  } catch (_err) {
    return null;
  }
}

async function listOauthAccounts() {
  var response;
  try {
    response = await fetch('/oauth');
  } catch (_err) {
    return { ok: false, error: 'Could not reach Cindy local OAuth service; try again.' };
  }
  if (!response || !response.ok) {
    return { ok: false, error: 'Could not read Slack OAuth account status (HTTP ' + (response ? response.status : 0) + ').' };
  }
  var list;
  try {
    list = await response.json();
  } catch (_err) {
    return { ok: false, error: 'Could not parse Slack OAuth account status.' };
  }
  var entry = Array.isArray(list)
    ? list.find(function (item) { return item && item.key === SECRET_KEY; })
    : null;
  var accounts = (entry && Array.isArray(entry.accounts)) ? entry.accounts : [];
  return {
    ok: true,
    accounts: accounts.map(function (a) {
      return {
        id: a.id,
        label: a.label || null,
        status: a.status === 'expired' ? 'expired' : 'connected',
        isDefault: Boolean(a.isDefault),
        scopeStale: Boolean(a.scopeStale),
      };
    }),
  };
}

async function resolveAccount(requestedAccountId, options) {
  var requireExplicitIfMultiple = Boolean(options && options.requireExplicitIfMultiple);
  var loaded = await listOauthAccounts();
  if (!loaded.ok) return loaded;
  var accounts = loaded.accounts;
  if (accounts.length === 0) {
    return {
      ok: false,
      errorCode: 'NO_ACCOUNT',
      error: 'No Slack workspace is connected. Connect a workspace under Plugins -> Slack (or via connect_account).',
    };
  }
  if (isNonEmptyString(requestedAccountId)) {
    var needle = requestedAccountId.trim();
    var matched = accounts.find(function (a) { return a.id === needle; });
    if (!matched) {
      return {
        ok: false,
        errorCode: 'ACCOUNT_NOT_FOUND',
        error: 'Specified Slack account "' + needle + '" was not found. Call slack_accounts to list connected workspaces.',
        accounts: accounts,
      };
    }
    if (matched.status === 'expired') {
      return {
        ok: false,
        errorCode: 'AUTH_EXPIRED',
        error: 'Slack account "' + (matched.label || matched.id) + '" authorization has expired. Reconnect it under Plugins -> Slack.',
      };
    }
    return { ok: true, account: matched };
  }
  if (requireExplicitIfMultiple && accounts.length > 1) {
    return {
      ok: false,
      errorCode: 'AMBIGUOUS_ACCOUNT',
      error: 'Multiple Slack workspaces are connected. Specify account explicitly from slack_accounts before running a write operation.',
      accounts: accounts,
    };
  }
  var chosen = accounts.find(function (a) { return a.isDefault; }) || accounts[0];
  if (chosen.status === 'expired') {
    return {
      ok: false,
      errorCode: 'AUTH_EXPIRED',
      error: 'Default Slack account "' + (chosen.label || chosen.id) + '" authorization has expired. Reconnect it under Plugins -> Slack.',
    };
  }
  return { ok: true, account: chosen, multipleWorkspaces: accounts.length > 1 };
}

function reportMissingScopesBestEffort(account, neededRaw) {
  if (!account || !account.isDefault || !isNonEmptyString(neededRaw)) return;
  var scopes = neededRaw.split(',').map(function (s) { return s.trim(); }).filter(function (s) {
    return DECLARED_SCOPES.has(s);
  });
  if (scopes.length === 0) return;
  try {
    void fetch('/oauth/' + SECRET_KEY + '/insufficient-scopes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scopes: scopes }),
    }).catch(function () {});
  } catch (_err) {
  }
}

function classifySlackApiError(code, payload, account) {
  if (code === 'missing_scope') {
    var needed = typeof payload.needed === 'string' ? payload.needed : '';
    reportMissingScopesBestEffort(account, needed);
    return {
      errorCode: 'MISSING_SCOPE',
      message: 'Slack denied access due to missing OAuth scope' + (needed ? ' (' + needed + ')' : '') +
        '. Reconnect this workspace under Plugins -> Slack to grant updated permissions.',
      needed_scopes: needed ? needed.split(',').map(function (s) { return s.trim(); }).filter(Boolean) : [],
    };
  }
  if (code === 'invalid_auth' || code === 'token_revoked' || code === 'token_expired' || code === 'account_inactive' || code === 'not_authed') {
    return {
      errorCode: 'AUTH_EXPIRED',
      message: 'Slack authorization is invalid or expired (' + code + '). Reconnect this workspace under Plugins -> Slack.',
    };
  }
  if (code === 'channel_not_found' || code === 'not_in_channel') {
    return {
      errorCode: code.toUpperCase(),
      message: 'Slack channel was not found or the authorized user does not have access (' + code + ').',
    };
  }
  if (code === 'ratelimited') {
    return {
      errorCode: 'RATE_LIMITED',
      message: 'Slack rate limit exceeded. Wait briefly before retrying.',
    };
  }
  return {
    errorCode: 'SLACK_API_ERROR',
    slackError: code,
    message: 'Slack API error: ' + code,
  };
}

async function slackApi(method, params, options) {
  if (!/^[a-zA-Z0-9._-]+$/.test(method)) {
    return { ok: false, execution: 'not_executed', errorCode: 'INVALID_PARAMS', message: 'Invalid Slack API method.' };
  }
  var opts = options || {};
  var httpMethod = opts.httpMethod || 'GET';
  var url = API_BASE + method;
  var request = {
    url: url,
    method: httpMethod,
    headers: { Accept: 'application/json' },
    timeoutMs: opts.timeoutMs || 30000,
    authAccount: opts.account ? opts.account.id : undefined,
    callId: opts.callId,
  };

  if (httpMethod === 'GET') {
    var qs = new URLSearchParams();
    var entries = Object.entries(params || {});
    for (var i = 0; i < entries.length; i++) {
      var k = entries[i][0];
      var v = entries[i][1];
      if (v === undefined || v === null || v === '') continue;
      qs.set(k, String(v));
    }
    var queryText = qs.toString();
    if (queryText) request.url = url + '?' + queryText;
  } else if (opts.encoding === 'form') {
    var form = new URLSearchParams();
    var formEntries = Object.entries(params || {});
    for (var j = 0; j < formEntries.length; j++) {
      var fk = formEntries[j][0];
      var fv = formEntries[j][1];
      if (fv === undefined || fv === null || fv === '') continue;
      form.set(fk, String(fv));
    }
    request.headers['Content-Type'] = 'application/x-www-form-urlencoded';
    request.body = form.toString();
  } else {
    request.headers['Content-Type'] = 'application/json; charset=utf-8';
    request.body = JSON.stringify(params || {});
  }

  var response;
  try {
    response = await cindy.fetch(request);
  } catch (err) {
    return {
      ok: false,
      execution: opts.isWrite ? 'unknown' : 'not_executed',
      errorCode: 'NETWORK_ERROR',
      message: 'Slack request failed unexpectedly: ' + (err && err.message ? err.message : String(err)),
    };
  }

  if (!response || !response.ok) {
    var errCode = response && response.errorCode ? String(response.errorCode) : '';
    var definitelyNotSent = !errCode || PRE_SEND_ERROR_CODES.has(errCode);
    return {
      ok: false,
      execution: opts.isWrite ? (definitelyNotSent ? 'not_executed' : 'unknown') : 'not_executed',
      errorCode: errCode || 'REQUEST_FAILED',
      message: (response && response.message) || 'Slack network request failed.',
    };
  }

  if (response.status === 429) {
    var retryAfter = response.headers && (response.headers['retry-after'] || response.headers['Retry-After']);
    return {
      ok: false,
      execution: 'not_executed',
      errorCode: 'RATE_LIMITED',
      retry_after_seconds: retryAfter ? Number(retryAfter) : undefined,
      message: 'Slack API rate limited (HTTP 429)' + (retryAfter ? '; retry after ' + retryAfter + 's.' : '.'),
    };
  }

  if (response.status >= 500) {
    return {
      ok: false,
      execution: opts.isWrite ? 'unknown' : 'not_executed',
      errorCode: 'UPSTREAM_5XX',
      message: 'Slack returned HTTP ' + response.status + '.',
    };
  }

  if (response.status < 200 || response.status >= 300) {
    return {
      ok: false,
      execution: 'not_executed',
      errorCode: 'HTTP_' + response.status,
      message: 'Slack rejected the request with HTTP ' + response.status + '.',
    };
  }

  var data = parseJsonSafe(response.body);
  if (!data || typeof data !== 'object') {
    return {
      ok: false,
      execution: opts.isWrite ? 'unknown' : 'not_executed',
      errorCode: 'INVALID_RESPONSE',
      message: 'Slack returned a non-JSON or truncated response.',
    };
  }

  if (data.ok !== true) {
    var classified = classifySlackApiError(String(data.error || 'unknown_error'), data, opts.account);
    return Object.assign({ ok: false, execution: 'not_executed' }, classified);
  }

  return { ok: true, execution: 'executed', data: data };
}

function summarizeFile(file) {
  if (!file || typeof file !== 'object') return null;
  return {
    id: file.id || null,
    name: file.name || null,
    title: file.title || null,
    mimetype: file.mimetype || null,
    filetype: file.filetype || null,
    size: typeof file.size === 'number' ? file.size : null,
    user: file.user || null,
    created: typeof file.created === 'number' ? file.created : null,
    permalink: file.permalink || null,
    url_private: file.url_private || null,
    url_private_download: file.url_private_download || null,
  };
}

function summarizeUser(user) {
  if (!user || typeof user !== 'object') return null;
  var profile = user.profile || {};
  return {
    id: user.id || null,
    name: user.name || null,
    real_name: profile.real_name || user.real_name || null,
    display_name: profile.display_name || null,
    email: profile.email || null,
    title: profile.title || null,
    is_bot: Boolean(user.is_bot),
    deleted: Boolean(user.deleted),
    tz: user.tz || null,
  };
}

function summarizeChannel(ch) {
  if (!ch || typeof ch !== 'object') return null;
  return {
    id: ch.id || null,
    name: ch.name || null,
    is_channel: Boolean(ch.is_channel),
    is_group: Boolean(ch.is_group),
    is_im: Boolean(ch.is_im),
    is_mpim: Boolean(ch.is_mpim),
    is_private: Boolean(ch.is_private),
    is_archived: Boolean(ch.is_archived),
    is_member: Boolean(ch.is_member),
    user: ch.user || null,
    num_members: typeof ch.num_members === 'number' ? ch.num_members : undefined,
    topic: ch.topic && ch.topic.value ? ch.topic.value : '',
    purpose: ch.purpose && ch.purpose.value ? ch.purpose.value : '',
  };
}

function summarizeMessage(msg, userMap) {
  if (!msg || typeof msg !== 'object') return null;
  var authorId = msg.user || msg.bot_id || null;
  var resolved = authorId && userMap ? userMap.get(authorId) : null;
  var out = {
    ts: msg.ts || null,
    thread_ts: msg.thread_ts || null,
    user: msg.user || null,
    user_name: resolved ? (resolved.display_name || resolved.real_name || resolved.name) : (msg.username || null),
    text: typeof msg.text === 'string' ? msg.text : '',
    reply_count: typeof msg.reply_count === 'number' ? msg.reply_count : undefined,
    subtype: msg.subtype || undefined,
    edited: msg.edited ? { ts: msg.edited.ts } : undefined,
  };
  if (Array.isArray(msg.reactions) && msg.reactions.length > 0) {
    out.reactions = msg.reactions.map(function (r) {
      return { name: r.name, count: r.count };
    });
  }
  if (Array.isArray(msg.files) && msg.files.length > 0) {
    out.files = msg.files.map(summarizeFile).filter(Boolean);
  }
  if (Array.isArray(msg.attachments) && msg.attachments.length > 0) {
    out.attachments = msg.attachments.slice(0, 8).map(function (att) {
      return {
        title: att.title || null,
        text: typeof att.text === 'string' ? att.text.slice(0, 1200) : (typeof att.fallback === 'string' ? att.fallback.slice(0, 1200) : null),
        from_url: att.from_url || att.title_link || null,
      };
    });
  }
  return out;
}

function cacheSetUser(key, info) {
  if (userCache.size >= USER_CACHE_MAX) {
    var firstKey = userCache.keys().next().value;
    if (firstKey !== undefined) userCache.delete(firstKey);
  }
  userCache.set(key, info);
}

async function resolveUsersForMessages(messages, account, callId) {
  var map = new Map();
  if (!Array.isArray(messages) || messages.length === 0) return map;
  var toFetch = [];
  var seen = new Set();
  for (var i = 0; i < messages.length; i++) {
    var uid = messages[i] && messages[i].user;
    if (!normalizeUserId(uid) || seen.has(uid)) continue;
    seen.add(uid);
    var cacheKey = account.id + ':' + uid;
    if (userCache.has(cacheKey)) {
      map.set(uid, userCache.get(cacheKey));
    } else if (toFetch.length < RESOLVE_USER_LIMIT) {
      toFetch.push(uid);
    }
  }
  for (var j = 0; j < toFetch.length; j++) {
    var id = toFetch[j];
    var res = await slackApi('users.info', { user: id }, { account: account, callId: callId });
    if (res.ok && res.data && res.data.user) {
      var info = summarizeUser(res.data.user);
      if (info) {
        cacheSetUser(account.id + ':' + id, info);
        map.set(id, info);
      }
    }
  }
  return map;
}

function shrinkMessageObject(item, maxChars) {
  if (!item || typeof item !== 'object') return item;
  var serialized = JSON.stringify(item);
  if (serialized.length <= maxChars) return item;
  var copy = Object.assign({}, item);
  if (Array.isArray(copy.files) && copy.files.length > 0 && JSON.stringify(copy).length > maxChars) {
    copy.files_count = copy.files.length;
    copy.files = [];
    copy.files_truncated = true;
  }
  if (Array.isArray(copy.attachments) && copy.attachments.length > 0 && JSON.stringify(copy).length > maxChars) {
    copy.attachments_count = copy.attachments.length;
    copy.attachments = [];
    copy.attachments_truncated = true;
  }
  if (Array.isArray(copy.reactions) && copy.reactions.length > 0 && JSON.stringify(copy).length > maxChars) {
    copy.reactions = [];
    copy.reactions_truncated = true;
  }
  if (typeof copy.text === 'string' && JSON.stringify(copy).length > maxChars) {
    var suffix = '…[truncated]';
    var withoutText = Object.assign({}, copy, { text: '' });
    var available = Math.max(0, maxChars - JSON.stringify(withoutText).length - suffix.length - 16);
    copy.text = copy.text.slice(0, available) + suffix;
    copy.text_truncated = true;
  }
  if (JSON.stringify(copy).length > maxChars) {
    var rawText = typeof copy.text === 'string' ? copy.text : '';
    var textLimit = Math.max(0, maxChars - 120);
    var minimal = {
      ts: copy.ts || null,
      user: copy.user || null,
      text: rawText.slice(0, textLimit) + '…[truncated]',
      truncated: true,
    };
    while (textLimit > 0 && JSON.stringify(minimal).length > maxChars) {
      textLimit = Math.floor(textLimit / 2);
      minimal.text = rawText.slice(0, textLimit) + '…[truncated]';
    }
    if (JSON.stringify(minimal).length > maxChars) {
      minimal.text = '';
    }
    return minimal;
  }
  return copy;
}

function boundPayload(payload) {
  var serialized = JSON.stringify(payload);
  if (serialized.length <= RESULT_MAX_CHARS) return payload;
  if (!payload || typeof payload !== 'object') return payload;

  var out = Object.assign({}, payload);
  if (out.message && typeof out.message === 'object') {
    var maxMessageBudget = Math.floor(RESULT_MAX_CHARS / 2);
    if (JSON.stringify(out.message).length > maxMessageBudget) {
      out.message = shrinkMessageObject(out.message, maxMessageBudget);
      out.truncated = true;
      if (JSON.stringify(out).length <= RESULT_MAX_CHARS) return out;
    }
  }

  var listKeys = ['messages', 'files', 'channels', 'users'];
  var listKey = null;
  for (var k = 0; k < listKeys.length; k++) {
    if (Array.isArray(out[listKeys[k]])) {
      listKey = listKeys[k];
      break;
    }
  }

  if (listKey) {
    var items = out[listKey];
    var shell = Object.assign({}, out, {
      truncated: true,
      returned_count: items.length,
      total_in_page: items.length,
    });
    shell[listKey] = [];
    var shellLen = JSON.stringify(shell).length;
    if (shellLen >= RESULT_MAX_CHARS - 128 && shell.message && typeof shell.message === 'object') {
      shell.message = shrinkMessageObject(shell.message, Math.max(256, Math.floor(RESULT_MAX_CHARS / 4)));
      shellLen = JSON.stringify(shell).length;
    }
    var budget = Math.max(0, RESULT_MAX_CHARS - shellLen - 64);
    var kept = [];
    var used = 0;
    for (var i = 0; i < items.length; i++) {
      var candidate = items[i];
      var sep = kept.length > 0 ? 1 : 0;
      var len = JSON.stringify(candidate).length;
      if (used + sep + len > budget) {
        if (kept.length === 0 && listKey === 'messages' && budget >= 200) {
          candidate = shrinkMessageObject(candidate, budget);
          len = JSON.stringify(candidate).length;
          if (len <= budget) {
            kept.push(candidate);
            used += len;
          }
        }
        break;
      }
      kept.push(candidate);
      used += sep + len;
    }
    shell[listKey] = kept;
    shell.returned_count = kept.length;
    shell.total_in_page = items.length;
    while (kept.length > 0 && JSON.stringify(shell).length > RESULT_MAX_CHARS) {
      kept.pop();
      shell.returned_count = kept.length;
    }
    return shell;
  }

  return {
    account: out.account || null,
    truncated: true,
    note: 'Output exceeded size budget; narrow query or limit to inspect remaining items.',
  };
}

function writeErrorResult(apiRes, inspectHint, extra) {
  var execution = apiRes.execution === 'unknown' ? 'unknown' : 'not_executed';
  var base = {
    ok: false,
    execution: execution,
    errorCode: apiRes.errorCode || 'WRITE_FAILED',
    message: apiRes.message || 'Slack write operation failed.',
  };
  if (execution === 'unknown') {
    base.retry_prohibited = true;
    base.hint = inspectHint;
  }
  if (apiRes.needed_scopes) base.needed_scopes = apiRes.needed_scopes;
  if (extra && typeof extra === 'object') Object.assign(base, extra);
  return { ok: true, result: base };
}

async function handleAccounts(args, callId) {
  var loaded = await listOauthAccounts();
  if (!loaded.ok) return fail(loaded.error, 'OAUTH_UNAVAILABLE');
  var accounts = loaded.accounts;
  if (!args.verify) {
    return {
      ok: true,
      result: {
        accounts: accounts,
        count: accounts.length,
      },
    };
  }
  var targets = isNonEmptyString(args.account)
    ? accounts.filter(function (a) { return a.id === args.account.trim(); })
    : accounts;
  if (isNonEmptyString(args.account) && targets.length === 0) {
    return fail('Specified Slack account was not found.', 'ACCOUNT_NOT_FOUND');
  }
  var verified = [];
  for (var i = 0; i < targets.length; i++) {
    var acc = targets[i];
    if (acc.status === 'expired') {
      verified.push(Object.assign({}, acc, { live: false, error: 'AUTH_EXPIRED' }));
      continue;
    }
    var probe = await slackApi('auth.test', {}, { account: acc, callId: callId });
    if (probe.ok) {
      verified.push(Object.assign({}, acc, {
        live: true,
        team: probe.data.team || null,
        team_id: probe.data.team_id || null,
        user: probe.data.user || null,
        user_id: probe.data.user_id || null,
        url: probe.data.url || null,
      }));
    } else {
      verified.push(Object.assign({}, acc, { live: false, error: probe.errorCode, detail: probe.message }));
    }
  }
  return {
    ok: true,
    result: {
      accounts: verified,
      count: verified.length,
    },
  };
}

async function handleOpenUrl(args, callId) {
  var parsed = parseSlackUrl(args.url);
  if (!parsed.ok) return fail(parsed.error, 'INVALID_URL');
  var resolved = await resolveAccount(args.account);
  if (!resolved.ok) return fail(resolved.error, resolved.errorCode);
  var account = resolved.account;
  var includeThread = args.include_thread !== false;
  var shouldResolveUsers = args.resolve_users !== false;
  var limit = clampInt(args.limit, 1, 200, 50);

  function failWithWorkspaceHint(res) {
    if (res.errorCode === 'CHANNEL_NOT_FOUND' && resolved.multipleWorkspaces && !args.account) {
      return fail(
        res.message + ' Multiple Slack workspaces are connected; call slack_accounts and pass account explicitly if this link belongs to another workspace.',
        res.errorCode
      );
    }
    return fail(res.message, res.errorCode);
  }

  var channelRes = await slackApi('conversations.info', { channel: parsed.channelId }, {
    account: account,
    callId: callId,
  });
  var channel = channelRes.ok && channelRes.data.channel ? summarizeChannel(channelRes.data.channel) : { id: parsed.channelId };

  var targetMessage = null;
  var threadMessages = [];
  var hasMore = false;
  var nextCursor = null;

  var effectiveThreadTs = parsed.threadTs || parsed.messageTs;
  if (effectiveThreadTs && includeThread) {
    var repliesRes = await slackApi('conversations.replies', {
      channel: parsed.channelId,
      ts: effectiveThreadTs,
      limit: limit,
    }, { account: account, callId: callId });
    if (repliesRes.ok && Array.isArray(repliesRes.data.messages) && repliesRes.data.messages.length > 0) {
      threadMessages = repliesRes.data.messages;
      hasMore = Boolean(repliesRes.data.has_more);
      nextCursor = (repliesRes.data.response_metadata && repliesRes.data.response_metadata.next_cursor) || null;
      if (parsed.messageTs) {
        targetMessage = threadMessages.find(function (m) { return m.ts === parsed.messageTs; }) || null;
      } else {
        targetMessage = threadMessages[0];
      }
    } else if (!repliesRes.ok && repliesRes.errorCode !== 'SLACK_API_ERROR') {
      return failWithWorkspaceHint(repliesRes);
    }
  }

  if (!targetMessage && parsed.messageTs && effectiveThreadTs && (parsed.threadTs || threadMessages.length > 0)) {
    var targetedReplyRes = await slackApi('conversations.replies', {
      channel: parsed.channelId,
      ts: effectiveThreadTs,
      oldest: parsed.messageTs,
      latest: parsed.messageTs,
      inclusive: true,
      limit: 5,
    }, { account: account, callId: callId });
    if (targetedReplyRes.ok && Array.isArray(targetedReplyRes.data.messages)) {
      targetMessage = targetedReplyRes.data.messages.find(function (m) {
        return m.ts === parsed.messageTs;
      }) || null;
    } else if (!targetedReplyRes.ok && targetedReplyRes.errorCode !== 'SLACK_API_ERROR') {
      return failWithWorkspaceHint(targetedReplyRes);
    }

    var pageCursor = nextCursor;
    var pageHasMore = hasMore;
    var extraPages = 0;
    while (!targetMessage && pageHasMore && pageCursor && extraPages < 5) {
      extraPages += 1;
      var pageRes = await slackApi('conversations.replies', {
        channel: parsed.channelId,
        ts: effectiveThreadTs,
        cursor: pageCursor,
        limit: limit,
      }, { account: account, callId: callId });
      if (!pageRes.ok) {
        if (pageRes.errorCode !== 'SLACK_API_ERROR') return failWithWorkspaceHint(pageRes);
        break;
      }
      var pageMsgs = Array.isArray(pageRes.data.messages) ? pageRes.data.messages : [];
      var matched = pageMsgs.find(function (m) { return m.ts === parsed.messageTs; }) || null;
      if (matched) targetMessage = matched;
      pageHasMore = Boolean(pageRes.data.has_more);
      pageCursor = (pageRes.data.response_metadata && pageRes.data.response_metadata.next_cursor) || null;
    }
  }

  if (!targetMessage && parsed.targetTs && threadMessages.length === 0) {
    var histRes = await slackApi('conversations.history', {
      channel: parsed.channelId,
      oldest: parsed.targetTs,
      latest: parsed.targetTs,
      inclusive: true,
      limit: 5,
    }, { account: account, callId: callId });
    if (!histRes.ok) return failWithWorkspaceHint(histRes);
    var found = Array.isArray(histRes.data.messages) ? histRes.data.messages : [];
    targetMessage = found.find(function (m) { return m.ts === parsed.targetTs; }) || null;
    if (targetMessage && includeThread && targetMessage.thread_ts && threadMessages.length === 0) {
      var fallbackThread = await slackApi('conversations.replies', {
        channel: parsed.channelId,
        ts: targetMessage.thread_ts,
        limit: limit,
      }, { account: account, callId: callId });
      if (fallbackThread.ok && Array.isArray(fallbackThread.data.messages)) {
        threadMessages = fallbackThread.data.messages;
        hasMore = Boolean(fallbackThread.data.has_more);
        nextCursor = (fallbackThread.data.response_metadata && fallbackThread.data.response_metadata.next_cursor) || null;
      }
    }
  }

  if (!targetMessage && threadMessages.length === 0 && !parsed.targetTs) {
    var recentRes = await slackApi('conversations.history', {
      channel: parsed.channelId,
      limit: Math.min(limit, 20),
    }, { account: account, callId: callId });
    if (!recentRes.ok) return failWithWorkspaceHint(recentRes);
    threadMessages = Array.isArray(recentRes.data.messages) ? recentRes.data.messages : [];
    hasMore = Boolean(recentRes.data.has_more);
    nextCursor = (recentRes.data.response_metadata && recentRes.data.response_metadata.next_cursor) || null;
  }

  var allRaw = [];
  if (targetMessage) allRaw.push(targetMessage);
  for (var i = 0; i < threadMessages.length; i++) allRaw.push(threadMessages[i]);
  var userMap = shouldResolveUsers ? await resolveUsersForMessages(allRaw, account, callId) : new Map();

  return {
    ok: true,
    result: boundPayload({
      account: { id: account.id, label: account.label },
      parsed_url: {
        workspace_subdomain: parsed.workspaceSubdomain,
        channel_id: parsed.channelId,
        message_ts: parsed.messageTs,
        thread_ts: parsed.threadTs,
      },
      channel: channel,
      message: targetMessage ? summarizeMessage(targetMessage, userMap) : null,
      messages: threadMessages.map(function (m) { return summarizeMessage(m, userMap); }).filter(Boolean),
      has_more: hasMore,
      next_cursor: nextCursor,
    }),
  };
}

async function handleSearch(args, callId) {
  if (!isNonEmptyString(args.query)) return fail('query must be a non-empty string.', 'INVALID_PARAMS');
  var resolved = await resolveAccount(args.account);
  if (!resolved.ok) return fail(resolved.error, resolved.errorCode);
  var account = resolved.account;
  var kind = args.kind === 'files' ? 'files' : 'messages';
  var apiMethod = kind === 'files' ? 'search.files' : 'search.messages';
  var res = await slackApi(apiMethod, {
    query: args.query.trim(),
    sort: args.sort === 'score' ? 'score' : 'timestamp',
    sort_dir: args.sort_dir === 'asc' ? 'asc' : 'desc',
    count: clampInt(args.count, 1, 100, 20),
    page: clampInt(args.page, 1, 100, 1),
  }, { account: account, callId: callId });
  if (!res.ok) return fail(res.message, res.errorCode);

  if (kind === 'files') {
    var filesBlock = res.data.files || {};
    var fileMatches = Array.isArray(filesBlock.matches) ? filesBlock.matches : [];
    return {
      ok: true,
      result: boundPayload({
        account: { id: account.id, label: account.label },
        kind: 'files',
        query: args.query.trim(),
        total: filesBlock.total || fileMatches.length,
        pagination: filesBlock.pagination || null,
        files: fileMatches.map(summarizeFile).filter(Boolean),
      }),
    };
  }

  var msgBlock = res.data.messages || {};
  var matches = Array.isArray(msgBlock.matches) ? msgBlock.matches : [];
  return {
    ok: true,
    result: boundPayload({
      account: { id: account.id, label: account.label },
      kind: 'messages',
      query: args.query.trim(),
      total: msgBlock.total || matches.length,
      pagination: msgBlock.pagination || null,
      messages: matches.map(function (m) {
        return {
          ts: m.ts || null,
          channel_id: (m.channel && m.channel.id) || null,
          channel_name: (m.channel && m.channel.name) || null,
          user: m.user || null,
          username: m.username || null,
          text: typeof m.text === 'string' ? m.text : '',
          permalink: m.permalink || null,
        };
      }),
    }),
  };
}

async function handleChannels(args, callId) {
  var resolved = await resolveAccount(args.account);
  if (!resolved.ok) return fail(resolved.error, resolved.errorCode);
  var account = resolved.account;

  if (isNonEmptyString(args.channel_id)) {
    var channelId = normalizeChannelId(args.channel_id);
    if (!channelId) return fail('Invalid channel_id format.', 'INVALID_PARAMS');
    var infoRes = await slackApi('conversations.info', {
      channel: channelId,
      include_num_members: true,
    }, { account: account, callId: callId });
    if (!infoRes.ok) return fail(infoRes.message, infoRes.errorCode);
    var out = {
      account: { id: account.id, label: account.label },
      channel: summarizeChannel(infoRes.data.channel),
    };
    if (args.include_members) {
      var memRes = await slackApi('conversations.members', {
        channel: channelId,
        limit: clampInt(args.limit, 1, 200, 100),
        cursor: isNonEmptyString(args.cursor) ? args.cursor.trim() : undefined,
      }, { account: account, callId: callId });
      if (memRes.ok) {
        out.members = Array.isArray(memRes.data.members) ? memRes.data.members : [];
        out.members_next_cursor = (memRes.data.response_metadata && memRes.data.response_metadata.next_cursor) || null;
      }
    }
    return { ok: true, result: out };
  }

  var types = isNonEmptyString(args.types) ? args.types.trim() : 'public_channel,private_channel';
  var listRes = await slackApi('conversations.list', {
    types: types,
    exclude_archived: args.exclude_archived !== false,
    limit: clampInt(args.limit, 1, 200, 100),
    cursor: isNonEmptyString(args.cursor) ? args.cursor.trim() : undefined,
  }, { account: account, callId: callId });
  if (!listRes.ok) return fail(listRes.message, listRes.errorCode);

  var channels = (Array.isArray(listRes.data.channels) ? listRes.data.channels : [])
    .map(summarizeChannel)
    .filter(Boolean);
  if (isNonEmptyString(args.query)) {
    var q = args.query.trim().toLowerCase();
    channels = channels.filter(function (c) {
      return (c.name && c.name.toLowerCase().includes(q)) ||
        (c.topic && c.topic.toLowerCase().includes(q)) ||
        (c.purpose && c.purpose.toLowerCase().includes(q));
    });
  }
  return {
    ok: true,
    result: boundPayload({
      account: { id: account.id, label: account.label },
      channels: channels,
      next_cursor: (listRes.data.response_metadata && listRes.data.response_metadata.next_cursor) || null,
    }),
  };
}

async function handleHistory(args, callId) {
  var channelId = normalizeChannelId(args.channel_id);
  if (!channelId) return fail('channel_id must be a valid Slack conversation ID.', 'INVALID_PARAMS');
  var resolved = await resolveAccount(args.account);
  if (!resolved.ok) return fail(resolved.error, resolved.errorCode);
  var account = resolved.account;
  var limit = clampInt(args.limit, 1, 200, 30);
  var threadTs = isNonEmptyString(args.thread_ts) ? normalizeTs(args.thread_ts) : '';
  if (isNonEmptyString(args.thread_ts) && !threadTs) {
    return fail('Invalid thread_ts format (expected Unix timestamp like 1700000000.000100).', 'INVALID_PARAMS');
  }

  var apiMethod = threadTs ? 'conversations.replies' : 'conversations.history';
  var params = {
    channel: channelId,
    limit: limit,
    inclusive: args.inclusive !== false,
    cursor: isNonEmptyString(args.cursor) ? args.cursor.trim() : undefined,
  };
  if (threadTs) params.ts = threadTs;
  if (isNonEmptyString(args.oldest)) params.oldest = args.oldest.trim();
  if (isNonEmptyString(args.latest)) params.latest = args.latest.trim();

  var res = await slackApi(apiMethod, params, { account: account, callId: callId });
  if (!res.ok) return fail(res.message, res.errorCode);
  var rawMessages = Array.isArray(res.data.messages) ? res.data.messages : [];
  var userMap = args.resolve_users !== false
    ? await resolveUsersForMessages(rawMessages, account, callId)
    : new Map();

  return {
    ok: true,
    result: boundPayload({
      account: { id: account.id, label: account.label },
      channel_id: channelId,
      thread_ts: threadTs || null,
      messages: rawMessages.map(function (m) { return summarizeMessage(m, userMap); }).filter(Boolean),
      has_more: Boolean(res.data.has_more),
      next_cursor: (res.data.response_metadata && res.data.response_metadata.next_cursor) || null,
    }),
  };
}

async function handleUsers(args, callId) {
  var resolved = await resolveAccount(args.account);
  if (!resolved.ok) return fail(resolved.error, resolved.errorCode);
  var account = resolved.account;

  if (isNonEmptyString(args.user_id)) {
    var uid = normalizeUserId(args.user_id);
    if (!uid) return fail('Invalid user_id format.', 'INVALID_PARAMS');
    var infoRes = await slackApi('users.info', { user: uid }, { account: account, callId: callId });
    if (!infoRes.ok) return fail(infoRes.message, infoRes.errorCode);
    var user = summarizeUser(infoRes.data.user);
    if (user) cacheSetUser(account.id + ':' + uid, user);
    return {
      ok: true,
      result: { account: { id: account.id, label: account.label }, user: user },
    };
  }

  if (isNonEmptyString(args.email)) {
    var emailRes = await slackApi('users.lookupByEmail', { email: args.email.trim() }, { account: account, callId: callId });
    if (!emailRes.ok) return fail(emailRes.message, emailRes.errorCode);
    var emailUser = summarizeUser(emailRes.data.user);
    if (emailUser && emailUser.id) cacheSetUser(account.id + ':' + emailUser.id, emailUser);
    return {
      ok: true,
      result: { account: { id: account.id, label: account.label }, user: emailUser },
    };
  }

  var listRes = await slackApi('users.list', {
    limit: clampInt(args.limit, 1, 200, 100),
    cursor: isNonEmptyString(args.cursor) ? args.cursor.trim() : undefined,
  }, { account: account, callId: callId });
  if (!listRes.ok) return fail(listRes.message, listRes.errorCode);

  var members = (Array.isArray(listRes.data.members) ? listRes.data.members : [])
    .map(summarizeUser)
    .filter(Boolean);
  if (!args.include_bots) {
    members = members.filter(function (u) { return !u.is_bot && !u.deleted; });
  }
  if (isNonEmptyString(args.query)) {
    var q = args.query.trim().toLowerCase();
    members = members.filter(function (u) {
      return (u.name && u.name.toLowerCase().includes(q)) ||
        (u.real_name && u.real_name.toLowerCase().includes(q)) ||
        (u.display_name && u.display_name.toLowerCase().includes(q)) ||
        (u.email && u.email.toLowerCase().includes(q));
    });
  }

  return {
    ok: true,
    result: boundPayload({
      account: { id: account.id, label: account.label },
      users: members,
      next_cursor: (listRes.data.response_metadata && listRes.data.response_metadata.next_cursor) || null,
    }),
  };
}

async function resolveFileMetadataAndUrl(args, account, callId) {
  var fileMeta = null;
  var urlCandidate = isNonEmptyString(args.url_private) ? args.url_private.trim() : '';
  if (isNonEmptyString(args.file_id)) {
    var fid = normalizeFileId(args.file_id);
    if (!fid) return { ok: false, errorCode: 'INVALID_PARAMS', error: 'Invalid file_id format.' };
    var infoRes = await slackApi('files.info', { file: fid }, { account: account, callId: callId });
    if (!infoRes.ok) return { ok: false, errorCode: infoRes.errorCode, error: infoRes.message };
    fileMeta = summarizeFile(infoRes.data.file);
    if (!urlCandidate && fileMeta) {
      urlCandidate = fileMeta.url_private_download || fileMeta.url_private || '';
    }
  }
  if (!urlCandidate) {
    return { ok: false, errorCode: 'INVALID_PARAMS', error: 'Provide file_id or an https://files.slack.com url_private.' };
  }
  var checked = assertSlackFileUrl(urlCandidate);
  if (!checked.ok) return { ok: false, errorCode: 'INVALID_URL', error: checked.error };
  return { ok: true, file: fileMeta, url: checked.url };
}

async function handleFiles(args, callId) {
  var action = args.action;
  if (!['list', 'info', 'view_image', 'download'].includes(action)) {
    return fail('action must be one of list, info, view_image, download.', 'INVALID_PARAMS');
  }
  var resolved = await resolveAccount(args.account);
  if (!resolved.ok) return fail(resolved.error, resolved.errorCode);
  var account = resolved.account;

  if (action === 'list') {
    var listRes = await slackApi('files.list', {
      channel: isNonEmptyString(args.channel_id) ? args.channel_id.trim() : undefined,
      user: isNonEmptyString(args.user_id) ? args.user_id.trim() : undefined,
      types: isNonEmptyString(args.types) ? args.types.trim() : undefined,
      count: clampInt(args.count, 1, 100, 20),
      page: clampInt(args.page, 1, 100, 1),
    }, { account: account, callId: callId });
    if (!listRes.ok) return fail(listRes.message, listRes.errorCode);
    return {
      ok: true,
      result: boundPayload({
        account: { id: account.id, label: account.label },
        files: (Array.isArray(listRes.data.files) ? listRes.data.files : []).map(summarizeFile).filter(Boolean),
        paging: listRes.data.paging || null,
      }),
    };
  }

  if (action === 'info') {
    var fid = normalizeFileId(args.file_id);
    if (!fid) return fail('file_id is required for action=info.', 'INVALID_PARAMS');
    var infoRes = await slackApi('files.info', { file: fid }, { account: account, callId: callId });
    if (!infoRes.ok) return fail(infoRes.message, infoRes.errorCode);
    return {
      ok: true,
      result: {
        account: { id: account.id, label: account.label },
        file: summarizeFile(infoRes.data.file),
      },
    };
  }

  var target = await resolveFileMetadataAndUrl(args, account, callId);
  if (!target.ok) return fail(target.error, target.errorCode);

  if (action === 'view_image') {
    var mediaRes = await cindy.fetch({
      url: target.url,
      method: 'GET',
      as: 'media',
      label: target.file && (target.file.title || target.file.name) ? String(target.file.title || target.file.name).slice(0, 200) : 'Slack image',
      timeoutMs: 120000,
      authAccount: account.id,
      callId: callId,
    });
    if (!mediaRes || !mediaRes.ok) {
      return fail((mediaRes && mediaRes.message) || 'Failed to fetch Slack image.', mediaRes && mediaRes.errorCode);
    }
    if (!mediaRes.media || !mediaRes.media.url) {
      return fail('Slack returned non-image content (HTTP ' + mediaRes.status + '); confirm this file is a supported image and that authorization is valid.', 'UNSUPPORTED_MEDIA');
    }
    return {
      ok: true,
      result: {
        account: { id: account.id, label: account.label },
        file: target.file,
        media: mediaRes.media,
        url: mediaRes.media.url,
      },
    };
  }

  var deposit = args.save_deposit;
  if (!deposit || !isNonEmptyString(deposit.token)) {
    return fail('Downloading a Slack file requires passing the local destination directory via ghost_call top-level save_dir.', 'MISSING_SAVE_DIR');
  }
  var suggestedName = isNonEmptyString(args.filename)
    ? args.filename.trim()
    : (target.file && target.file.name ? target.file.name : undefined);
  var dlRes = await cindy.fetch({
    url: target.url,
    method: 'GET',
    as: 'file',
    saveTo: Object.assign({ token: deposit.token }, suggestedName ? { filename: suggestedName } : {}),
    timeoutMs: 120000,
    authAccount: account.id,
    callId: callId,
  });
  if (!dlRes || !dlRes.ok) {
    return fail((dlRes && dlRes.message) || 'Failed to download Slack file.', dlRes && dlRes.errorCode);
  }
  if (!dlRes.file) {
    return fail('Slack download did not return file content (HTTP ' + dlRes.status + ').', 'DOWNLOAD_FAILED');
  }
  return {
    ok: true,
    result: {
      account: { id: account.id, label: account.label },
      file: target.file,
      saved: {
        dir_name: deposit.dir_name || null,
        file_name: dlRes.file.file_name,
        bytes: dlRes.file.bytes,
        mime_type: dlRes.file.mime_type || null,
      },
    },
  };
}

async function handleSendMessage(args, callId) {
  var action = args.action || 'send';
  if (!['send', 'update', 'delete'].includes(action)) {
    return fail('action must be send, update, or delete.', 'INVALID_PARAMS');
  }
  var resolved = await resolveAccount(args.account, { requireExplicitIfMultiple: true });
  if (!resolved.ok) {
    return {
      ok: true,
      result: {
        ok: false,
        execution: 'not_executed',
        errorCode: resolved.errorCode,
        message: resolved.error,
        accounts: resolved.accounts,
      },
    };
  }
  var account = resolved.account;

  if (action === 'update') {
    var updateChannel = normalizeChannelId(args.channel_id);
    var updateTs = normalizeTs(args.ts);
    if (!updateChannel || !updateTs || !isNonEmptyString(args.text)) {
      return {
        ok: true,
        result: { ok: false, execution: 'not_executed', errorCode: 'INVALID_PARAMS', message: 'update requires valid channel_id, ts, and non-empty text.' },
      };
    }
    var updRes = await slackApi('chat.update', {
      channel: updateChannel,
      ts: updateTs,
      text: args.text,
    }, { httpMethod: 'POST', account: account, callId: callId, isWrite: true });
    if (!updRes.ok) {
      return writeErrorResult(updRes, 'Check slack_history for channel ' + updateChannel + ' around ts ' + updateTs + ' before taking further action.');
    }
    return {
      ok: true,
      result: {
        ok: true,
        execution: 'executed',
        action: 'update',
        account: { id: account.id, label: account.label },
        channel_id: updRes.data.channel || updateChannel,
        ts: updRes.data.ts || updateTs,
      },
    };
  }

  if (action === 'delete') {
    var delChannel = normalizeChannelId(args.channel_id);
    var delTs = normalizeTs(args.ts);
    if (!delChannel || !delTs) {
      return {
        ok: true,
        result: { ok: false, execution: 'not_executed', errorCode: 'INVALID_PARAMS', message: 'delete requires valid channel_id and ts.' },
      };
    }
    var delRes = await slackApi('chat.delete', {
      channel: delChannel,
      ts: delTs,
    }, { httpMethod: 'POST', account: account, callId: callId, isWrite: true });
    if (!delRes.ok) {
      return writeErrorResult(delRes, 'Check slack_history for channel ' + delChannel + ' around ts ' + delTs + ' to confirm whether the message was deleted.');
    }
    return {
      ok: true,
      result: {
        ok: true,
        execution: 'executed',
        action: 'delete',
        account: { id: account.id, label: account.label },
        channel_id: delRes.data.channel || delChannel,
        ts: delRes.data.ts || delTs,
      },
    };
  }

  if (!isNonEmptyString(args.text)) {
    return {
      ok: true,
      result: { ok: false, execution: 'not_executed', errorCode: 'INVALID_PARAMS', message: 'send requires non-empty text.' },
    };
  }
  var targetChannel = isNonEmptyString(args.channel_id) ? normalizeChannelId(args.channel_id) : '';
  if (!targetChannel && Array.isArray(args.user_ids) && args.user_ids.length > 0) {
    var cleanUsers = args.user_ids.map(normalizeUserId).filter(Boolean);
    if (cleanUsers.length !== args.user_ids.length) {
      return {
        ok: true,
        result: { ok: false, execution: 'not_executed', errorCode: 'INVALID_PARAMS', message: 'user_ids contains an invalid Slack user ID.' },
      };
    }
    var openRes = await slackApi('conversations.open', {
      users: cleanUsers.join(','),
      return_im: false,
    }, { httpMethod: 'POST', account: account, callId: callId, isWrite: false });
    if (!openRes.ok || !openRes.data.channel || !openRes.data.channel.id) {
      var openErr = {
        ok: false,
        execution: 'not_executed',
        errorCode: openRes.errorCode || 'DM_OPEN_FAILED',
        message: openRes.message || 'Could not open DM channel.',
      };
      if (openRes.needed_scopes) openErr.needed_scopes = openRes.needed_scopes;
      return { ok: true, result: openErr };
    }
    targetChannel = openRes.data.channel.id;
  }
  if (!targetChannel) {
    return {
      ok: true,
      result: { ok: false, execution: 'not_executed', errorCode: 'INVALID_PARAMS', message: 'Provide a valid channel_id or user_ids.' },
    };
  }
  var threadTs = isNonEmptyString(args.thread_ts) ? normalizeTs(args.thread_ts) : '';
  if (isNonEmptyString(args.thread_ts) && !threadTs) {
    return {
      ok: true,
      result: { ok: false, execution: 'not_executed', errorCode: 'INVALID_PARAMS', message: 'Invalid thread_ts format.' },
    };
  }

  var postPayload = {
    channel: targetChannel,
    text: args.text,
  };
  if (threadTs) {
    postPayload.thread_ts = threadTs;
    if (args.reply_broadcast === true) postPayload.reply_broadcast = true;
  }

  var postRes = await slackApi('chat.postMessage', postPayload, {
    httpMethod: 'POST',
    account: account,
    callId: callId,
    isWrite: true,
  });
  if (!postRes.ok) {
    return writeErrorResult(
      postRes,
      'Check slack_history for channel ' + targetChannel + (threadTs ? ' (thread ' + threadTs + ')' : '') + ' before sending again to avoid duplicate messages.',
      { channel_id: targetChannel, thread_ts: threadTs || null },
    );
  }
  return {
    ok: true,
    result: {
      ok: true,
      execution: 'executed',
      action: 'send',
      account: { id: account.id, label: account.label },
      channel_id: postRes.data.channel || targetChannel,
      ts: postRes.data.ts || null,
      thread_ts: threadTs || null,
    },
  };
}

async function handleReact(args, callId) {
  var action = args.action;
  if (!['get', 'add', 'remove'].includes(action)) {
    return fail('action must be get, add, or remove.', 'INVALID_PARAMS');
  }
  var channelId = normalizeChannelId(args.channel_id);
  var ts = normalizeTs(args.ts);
  if (!channelId || !ts) {
    return fail('Valid channel_id and ts are required.', 'INVALID_PARAMS');
  }
  var isWrite = action !== 'get';
  var resolved = await resolveAccount(args.account, { requireExplicitIfMultiple: isWrite });
  if (!resolved.ok) {
    if (isWrite) {
      return {
        ok: true,
        result: {
          ok: false,
          execution: 'not_executed',
          errorCode: resolved.errorCode,
          message: resolved.error,
          accounts: resolved.accounts,
        },
      };
    }
    return fail(resolved.error, resolved.errorCode);
  }
  var account = resolved.account;

  if (action === 'get') {
    var getRes = await slackApi('reactions.get', {
      channel: channelId,
      timestamp: ts,
      full: true,
    }, { account: account, callId: callId });
    if (!getRes.ok) return fail(getRes.message, getRes.errorCode);
    var reactions = (getRes.data.message && Array.isArray(getRes.data.message.reactions))
      ? getRes.data.message.reactions
      : [];
    return {
      ok: true,
      result: {
        account: { id: account.id, label: account.label },
        channel_id: channelId,
        ts: ts,
        reactions: reactions.map(function (r) {
          return { name: r.name, count: r.count, users: Array.isArray(r.users) ? r.users : [] };
        }),
      },
    };
  }

  var emoji = normalizeEmojiName(args.name);
  if (!emoji) {
    return {
      ok: true,
      result: { ok: false, execution: 'not_executed', errorCode: 'INVALID_PARAMS', message: 'Valid emoji name (without colons) is required.' },
    };
  }
  var method = action === 'add' ? 'reactions.add' : 'reactions.remove';
  var mutRes = await slackApi(method, {
    channel: channelId,
    timestamp: ts,
    name: emoji,
  }, { httpMethod: 'POST', account: account, callId: callId, isWrite: true });
  if (!mutRes.ok) {
    return writeErrorResult(mutRes, 'Inspect slack_react(action="get", channel_id="' + channelId + '", ts="' + ts + '") before retrying.');
  }
  return {
    ok: true,
    result: {
      ok: true,
      execution: 'executed',
      action: action,
      account: { id: account.id, label: account.label },
      channel_id: channelId,
      ts: ts,
      name: emoji,
    },
  };
}

async function handleUploadFile(args, callId) {
  var channelId = normalizeChannelId(args.channel_id);
  if (!channelId) {
    return {
      ok: true,
      result: { ok: false, execution: 'not_executed', errorCode: 'INVALID_PARAMS', message: 'channel_id must be a valid Slack conversation ID.' },
    };
  }
  var threadTs = isNonEmptyString(args.thread_ts) ? normalizeTs(args.thread_ts) : '';
  if (isNonEmptyString(args.thread_ts) && !threadTs) {
    return {
      ok: true,
      result: { ok: false, execution: 'not_executed', errorCode: 'INVALID_PARAMS', message: 'Invalid thread_ts format.' },
    };
  }
  var resolved = await resolveAccount(args.account, { requireExplicitIfMultiple: true });
  if (!resolved.ok) {
    return {
      ok: true,
      result: {
        ok: false,
        execution: 'not_executed',
        errorCode: resolved.errorCode,
        message: resolved.error,
        accounts: resolved.accounts,
      },
    };
  }
  var account = resolved.account;

  var deposit = args.dir_deposit;
  if (!deposit || !isNonEmptyString(deposit.token)) {
    return {
      ok: true,
      result: {
        ok: false,
        execution: 'not_executed',
        errorCode: 'MISSING_FILE_DEPOSIT',
        message: 'Upload requires passing the local file absolute path via ghost_call top-level dir parameter.',
      },
    };
  }
  var relPaths = Array.isArray(deposit.rel_paths) ? deposit.rel_paths : [];
  if (deposit.file_count !== 1 || relPaths.length !== 1) {
    return {
      ok: true,
      result: {
        ok: false,
        execution: 'not_executed',
        errorCode: 'SINGLE_FILE_REQUIRED',
        message: 'slack_upload_file accepts exactly one local file per call (pass the file path directly to ghost_call top-level dir).',
      },
    };
  }
  var fileBytes = Number(deposit.total_bytes);
  if (!Number.isFinite(fileBytes) || fileBytes <= 0) {
    return {
      ok: true,
      result: {
        ok: false,
        execution: 'not_executed',
        errorCode: 'EMPTY_FILE',
        message: 'Slack rejects empty (0-byte) files.',
      },
    };
  }
  var filename = String(relPaths[0]).split('/').pop() || 'upload';

  var step1 = await slackApi('files.getUploadURLExternal', {
    filename: filename,
    length: String(Math.floor(fileBytes)),
  }, { httpMethod: 'POST', encoding: 'form', account: account, callId: callId, isWrite: false });
  if (!step1.ok) {
    return {
      ok: true,
      result: {
        ok: false,
        execution: 'not_executed',
        errorCode: step1.errorCode,
        message: step1.message,
        needed_scopes: step1.needed_scopes,
      },
    };
  }
  var uploadUrlChecked = assertSlackFileUrl(step1.data.upload_url);
  var fileId = typeof step1.data.file_id === 'string' ? step1.data.file_id : '';
  if (!uploadUrlChecked.ok || !fileId) {
    return {
      ok: true,
      result: {
        ok: false,
        execution: 'not_executed',
        errorCode: 'INVALID_UPLOAD_URL',
        message: 'Slack did not return a valid files.slack.com upload URL and file_id.',
      },
    };
  }

  var step2;
  try {
    step2 = await cindy.fetch({
      url: uploadUrlChecked.url,
      method: 'POST',
      uploadDir: {
        token: deposit.token,
        fileField: 'file',
      },
      timeoutMs: 120000,
      authAccount: account.id,
      callId: callId,
    });
  } catch (err) {
    return {
      ok: true,
      result: {
        ok: false,
        execution: 'not_executed',
        errorCode: 'UPLOAD_FAILED',
        message: 'Uploading file bytes to Slack failed before sharing: ' + (err && err.message ? err.message : String(err)),
      },
    };
  }
  if (!step2 || !step2.ok || step2.status < 200 || step2.status >= 300) {
    return {
      ok: true,
      result: {
        ok: false,
        execution: 'not_executed',
        errorCode: (step2 && step2.errorCode) || 'UPLOAD_FAILED',
        message: (step2 && step2.message) || ('Slack file upload failed with HTTP ' + (step2 ? step2.status : 0) + ' before sharing to channel.'),
      },
    };
  }

  var completeBody = {
    files: [{ id: fileId, title: isNonEmptyString(args.title) ? args.title.trim() : filename }],
    channel_id: channelId,
  };
  if (threadTs) completeBody.thread_ts = threadTs;
  if (isNonEmptyString(args.initial_comment)) completeBody.initial_comment = args.initial_comment;

  var step3 = await slackApi('files.completeUploadExternal', completeBody, {
    httpMethod: 'POST',
    account: account,
    callId: callId,
    isWrite: true,
  });
  if (!step3.ok) {
    return writeErrorResult(
      step3,
      'Check slack_history for channel ' + channelId + ' or slack_files(action="info", file_id="' + fileId + '") before uploading again.',
      { file_id: fileId, channel_id: channelId },
    );
  }
  var sharedFiles = Array.isArray(step3.data.files) ? step3.data.files.map(summarizeFile).filter(Boolean) : [];
  return {
    ok: true,
    result: {
      ok: true,
      execution: 'executed',
      account: { id: account.id, label: account.label },
      channel_id: channelId,
      thread_ts: threadTs || null,
      file_id: fileId,
      files: sharedFiles,
    },
  };
}

var TOOL_HANDLERS = {
  slack_accounts: handleAccounts,
  slack_open_url: handleOpenUrl,
  slack_search: handleSearch,
  slack_channels: handleChannels,
  slack_history: handleHistory,
  slack_users: handleUsers,
  slack_files: handleFiles,
  slack_send_message: handleSendMessage,
  slack_react: handleReact,
  slack_upload_file: handleUploadFile,
};

if (typeof BroadcastChannel !== 'undefined') {
  var bc = new BroadcastChannel('slack');
  bc.onmessage = function (ev) {
    var msg = ev && ev.data;
    if (!msg || msg.type !== 'test' || !msg.reqId) return;
    void (async function () {
      try {
        var resolved = await resolveAccount(null);
        if (!resolved.ok) {
          bc.postMessage({ type: 'test-result', reqId: msg.reqId, ok: false, error: resolved.error });
          return;
        }
        var probe = await slackApi('auth.test', {}, { account: resolved.account });
        if (!probe.ok) {
          bc.postMessage({ type: 'test-result', reqId: msg.reqId, ok: false, error: probe.message });
          return;
        }
        var summary = (probe.data.team || 'Slack') + (probe.data.user ? ' · @' + probe.data.user : '');
        bc.postMessage({ type: 'test-result', reqId: msg.reqId, ok: true, summary: summary });
      } catch (err) {
        bc.postMessage({
          type: 'test-result',
          reqId: msg.reqId,
          ok: false,
          error: err && err.message ? err.message : String(err),
        });
      }
    })();
  };
}

if (typeof cindy !== 'undefined' && cindy && typeof cindy.onHostMessage === 'function') {
  cindy.onHostMessage(async function (message) {
    if (!message || message.type !== 'tool-call') return;
    try {
      var handler = TOOL_HANDLERS[message.tool];
      var result = handler
        ? await handler(message.args || {}, message.callId)
        : fail('Unknown Slack tool: ' + message.tool, 'UNKNOWN_TOOL');
      if (result.ok) {
        cindy.send({
          type: 'tool-result',
          callId: message.callId,
          ok: true,
          result: result.result,
        });
      } else {
        cindy.send({
          type: 'tool-result',
          callId: message.callId,
          ok: false,
          errorCode: result.errorCode,
          message: result.message,
        });
      }
    } catch (error) {
      cindy.send({
        type: 'tool-result',
        callId: message.callId,
        ok: false,
        message: 'Slack tool execution failed: ' + (error && error.message ? error.message : String(error)),
      });
    }
  });
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    TOOL_HANDLERS: TOOL_HANDLERS,
    parseSlackUrl: parseSlackUrl,
    assertSlackFileUrl: assertSlackFileUrl,
    normalizeTs: normalizeTs,
    normalizeChannelId: normalizeChannelId,
    normalizeEmojiName: normalizeEmojiName,
    userCache: userCache,
  };
}
