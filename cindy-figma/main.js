/**
 * Figma · Official Figma REST API plugin for Cindy.
 *
 * - Personal Access Token is stored in Cindy's encrypted vault and injected as
 *   `X-Figma-Token` strictly on `https://api.figma.com`.
 * - Accepts full Figma URLs (design/file/board/slides/proto/buzz/site, branch
 *   links, and ?node-id=...) as well as raw file keys and node IDs.
 * - Defaults to semantic design-to-code compaction so large Figma files stay
 *   token-efficient; supports raw JSON and explicit `out_file` workdir spills.
 * - Renders PNG/JPG previews directly into Cindy media (`xdt_image_urls`) or
 *   downloads PNG/JPG/SVG/PDF assets via host-managed `save_dir` tickets.
 * - Comment writes require Cindy host confirmation and report explicit
 *   tri-state outcomes (`not_executed` / `executed` / `unknown`).
 */

/* global cindy, BroadcastChannel, fetch, URL, URLSearchParams */

'use strict';

var API_BASE = 'https://api.figma.com/v1';
var RESULT_MAX_CHARS = 60 * 1000;
var SVG_INLINE_MAX_CHARS = 30 * 1000;
var MAX_COMPACT_NODES = 1200;
var MAX_NODE_IDS = 50;
var MAX_RENDER_NODES = 10;

var SUPPORTED_URL_TYPES = {
  design: true,
  file: true,
  board: true,
  figjam: true,
  slides: true,
  proto: true,
  buzz: true,
  site: true,
  make: true,
  deck: true,
};

function fail(message, errorCode) {
  return {
    ok: false,
    message: message,
    errorCode: errorCode || undefined,
  };
}

function round2(n) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return undefined;
  return Math.round(n * 100) / 100;
}

function clampInt(value, min, max, fallback) {
  var num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  var floored = Math.floor(num);
  if (floored < min) return min;
  if (floored > max) return max;
  return floored;
}

function clampNumber(value, min, max, fallback) {
  var num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  if (num < min) return min;
  if (num > max) return max;
  return num;
}

function isSafePathToken(value, minLen, maxLen) {
  if (typeof value !== 'string') return false;
  var trimmed = value.trim();
  if (trimmed.length < (minLen || 1) || trimmed.length > (maxLen || 128)) return false;
  return /^[A-Za-z0-9_-]+$/.test(trimmed);
}

function normalizeNodeId(raw) {
  if (typeof raw !== 'string') return '';
  var value = raw.trim();
  if (!value) return '';
  try {
    value = decodeURIComponent(value);
  } catch (e) {
    /* Non-URI-encoded node IDs continue directly. */
  }
  value = value.trim();
  if (!value || value.length > 128) return '';
  if (!/^[A-Za-z0-9:;._-]+$/.test(value)) return '';
  /* Figma URLs encode colons in node IDs as hyphens (e.g. 123-456 or I1-2;3-4). */
  var normalized = value.replace(/(\d+)-(\d+)/g, '$1:$2');
  return normalized;
}

function isFigmaHost(hostname) {
  var host = String(hostname || '').toLowerCase();
  return host === 'figma.com' || host.endsWith('.figma.com');
}

function parseFigmaFileRef(input) {
  var raw = typeof input === 'string' ? input.trim() : '';
  if (!raw) {
    return { err: 'Missing Figma file URL or file key.' };
  }

  if (/^https?:\/\//i.test(raw)) {
    var parsed;
    try {
      parsed = new URL(raw);
    } catch (e) {
      return { err: 'Invalid Figma URL format.' };
    }
    if (!isFigmaHost(parsed.hostname)) {
      return { err: 'URL host must be figma.com (for example https://www.figma.com/design/<file_key>/...).' };
    }
    var segments = parsed.pathname.split('/').filter(Boolean);
    var fileType = '';
    var fileKey = '';
    var parentFileKey = '';
    var isBranch = false;

    for (var i = 0; i < segments.length; i++) {
      var seg = segments[i].toLowerCase();
      if (SUPPORTED_URL_TYPES[seg] && segments[i + 1]) {
        fileType = seg;
        fileKey = segments[i + 1];
        if (segments[i + 2] && segments[i + 2].toLowerCase() === 'branch' && segments[i + 3]) {
          parentFileKey = fileKey;
          fileKey = segments[i + 3];
          isBranch = true;
        }
        break;
      }
    }

    if (!isSafePathToken(fileKey, 6, 128)) {
      return {
        err: 'Could not extract a valid Figma file key from URL. Expected /design/<key>/..., /file/<key>/..., /board/<key>/..., or /slides/<key>/....',
      };
    }

    var nodeParam = parsed.searchParams.get('node-id') || parsed.searchParams.get('node_id') || '';
    var nodeId = nodeParam ? normalizeNodeId(nodeParam) : '';
    var versionParam = parsed.searchParams.get('version-id') || '';
    var versionId = isSafePathToken(versionParam, 1, 64) ? versionParam.trim() : '';

    return {
      fileKey: fileKey,
      parentFileKey: parentFileKey || undefined,
      isBranch: isBranch,
      fileType: fileType || undefined,
      nodeId: nodeId || undefined,
      versionId: versionId || undefined,
    };
  }

  if (!isSafePathToken(raw, 6, 128)) {
    return {
      err: 'Invalid Figma file key. Pass a Figma file URL or an alphanumeric file key.',
    };
  }

  return {
    fileKey: raw,
    isBranch: false,
  };
}

function parseCollectionId(input, kind) {
  var raw = typeof input === 'string' ? input.trim() : '';
  if (!raw) return { err: 'Missing ' + kind + ' ID or URL.' };

  if (/^https?:\/\//i.test(raw)) {
    var parsed;
    try {
      parsed = new URL(raw);
    } catch (e) {
      return { err: 'Invalid Figma ' + kind + ' URL.' };
    }
    if (!isFigmaHost(parsed.hostname)) {
      return { err: 'URL host must be figma.com.' };
    }
    var segments = parsed.pathname.split('/').filter(Boolean);
    for (var i = 0; i < segments.length; i++) {
      if (segments[i].toLowerCase() === kind && segments[i + 1]) {
        var candidate = segments[i + 1];
        if (isSafePathToken(candidate, 1, 64)) {
          return { id: candidate };
        }
      }
    }
    return { err: 'Could not find a ' + kind + ' ID in the Figma URL.' };
  }

  if (!isSafePathToken(raw, 1, 64)) {
    return { err: 'Invalid Figma ' + kind + ' ID.' };
  }
  return { id: raw };
}

function parseJsonBody(body) {
  if (!body || typeof body !== 'string') return null;
  try {
    return JSON.parse(body);
  } catch (e) {
    return body;
  }
}

function extractBodyError(data, rawBody) {
  if (data && typeof data === 'object') {
    if (typeof data.err === 'string' && data.err.trim()) return data.err.trim().slice(0, 400);
    if (typeof data.message === 'string' && data.message.trim()) return data.message.trim().slice(0, 400);
    if (typeof data.error === 'string' && data.error.trim()) return data.error.trim().slice(0, 400);
  }
  if (typeof rawBody === 'string' && rawBody.trim()) {
    return rawBody.trim().slice(0, 300);
  }
  return '';
}

function extractRateLimitHeaders(headers) {
  if (!headers || typeof headers !== 'object') return undefined;
  var lower = {};
  var keys = Object.keys(headers);
  for (var i = 0; i < keys.length; i++) {
    lower[keys[i].toLowerCase()] = headers[keys[i]];
  }
  var info = {};
  if (lower['retry-after']) info.retry_after_seconds = Number(lower['retry-after']) || lower['retry-after'];
  if (lower['x-figma-plan-tier']) info.plan_tier = String(lower['x-figma-plan-tier']);
  if (lower['x-figma-rate-limit-type']) info.rate_limit_type = String(lower['x-figma-rate-limit-type']);
  return Object.keys(info).length ? info : undefined;
}

function classifyFigmaError(status, data, rawBody, requiredScope, rateLimit) {
  var detail = extractBodyError(data, rawBody);
  if (status === 400) {
    return 'Figma rejected the request parameters (HTTP 400)' + (detail ? ': ' + detail : '.');
  }
  if (status === 401) {
    return 'Figma token is missing, invalid, or expired (HTTP 401). Open Plugins → Figma in Cindy and save a valid Personal Access Token.';
  }
  if (status === 403) {
    var scopePart = requiredScope ? ' Ensure your token includes the `' + requiredScope + '` scope and your Figma account has access to this resource.' : ' Ensure your token has the required scopes and access to this file.';
    return 'Figma denied access (HTTP 403).' + scopePart + (detail ? ' Detail: ' + detail : '');
  }
  if (status === 404) {
    return 'Figma resource not found or not accessible with this token (HTTP 404)' + (detail ? ': ' + detail : '.');
  }
  if (status === 429) {
    var retryPart = rateLimit && rateLimit.retry_after_seconds
      ? ' Retry after ' + rateLimit.retry_after_seconds + 's.'
      : ' Please wait and retry later.';
    var tierPart = rateLimit && rateLimit.plan_tier ? ' (plan tier: ' + rateLimit.plan_tier + ')' : '';
    return 'Figma API rate limit exceeded (HTTP 429)' + tierPart + '.' + retryPart;
  }
  if (status >= 500) {
    return 'Figma service is temporarily unavailable (HTTP ' + status + ')' + (detail ? ': ' + detail : '.');
  }
  return 'Figma API returned HTTP ' + status + (detail ? ': ' + detail : '.');
}

function buildQueryString(params) {
  if (!params || typeof params !== 'object') return '';
  var sp = new URLSearchParams();
  var keys = Object.keys(params);
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i];
    var v = params[k];
    if (v === undefined || v === null || v === '') continue;
    sp.set(k, String(v));
  }
  var qs = sp.toString();
  return qs ? '?' + qs : '';
}

async function apiRequest(options) {
  var url = API_BASE + options.path + buildQueryString(options.query);
  var req = {
    url: url,
    method: options.method || 'GET',
    headers: {
      Accept: 'application/json',
    },
    timeoutMs: options.timeoutMs || 60000,
    callId: options.callId,
  };
  if (options.body !== undefined) {
    req.headers['Content-Type'] = 'application/json';
    req.body = JSON.stringify(options.body);
  }

  var response;
  try {
    response = await cindy.fetch(req);
  } catch (e) {
    return {
      ok: false,
      transportError: true,
      err: e && e.message
        ? 'Figma network request failed: ' + String(e.message).slice(0, 240)
        : 'Figma network request failed. Check your connection or token configuration in Plugins → Figma.',
    };
  }
  if (!response || !response.ok) {
    return {
      ok: false,
      transportError: true,
      err: response && response.message
        ? response.message
        : 'Figma network request failed. Check your connection or token configuration in Plugins → Figma.',
    };
  }

  var data = parseJsonBody(response.body);
  var rateLimit = extractRateLimitHeaders(response.headers);
  if (response.status < 200 || response.status >= 300) {
    return {
      ok: false,
      status: response.status,
      rateLimit: rateLimit,
      err: classifyFigmaError(response.status, data, response.body, options.requiredScope, rateLimit),
    };
  }

  if (response.truncated) {
    return {
      ok: false,
      status: response.status,
      err: 'Figma response exceeded the 50MB transfer cap. Reduce `depth` or query a specific frame with figma_get_nodes.',
    };
  }

  return {
    ok: true,
    status: response.status,
    data: data,
    headers: response.headers || {},
    rateLimit: rateLimit,
  };
}

function rgbaToCss(color, opacityOverride) {
  if (!color || typeof color !== 'object') return undefined;
  var r = Math.max(0, Math.min(255, Math.round((color.r || 0) * 255)));
  var g = Math.max(0, Math.min(255, Math.round((color.g || 0) * 255)));
  var b = Math.max(0, Math.min(255, Math.round((color.b || 0) * 255)));
  var baseA = typeof color.a === 'number' ? color.a : 1;
  var multA = typeof opacityOverride === 'number' ? opacityOverride : 1;
  var a = Math.max(0, Math.min(1, round2(baseA * multA)));

  function hex2(n) {
    var h = n.toString(16);
    return h.length === 1 ? '0' + h : h;
  }

  if (a >= 0.995) {
    return '#' + hex2(r) + hex2(g) + hex2(b);
  }
  return 'rgba(' + r + ', ' + g + ', ' + b + ', ' + a + ')';
}

function compactPaints(paints) {
  if (!Array.isArray(paints) || !paints.length) return undefined;
  var result = [];
  for (var i = 0; i < paints.length; i++) {
    var p = paints[i];
    if (!p || p.visible === false) continue;
    var item = { type: p.type };
    if (p.type === 'SOLID' && p.color) {
      item.color = rgbaToCss(p.color, p.opacity);
    } else if (p.type === 'IMAGE') {
      if (p.imageRef) item.imageRef = p.imageRef;
      if (p.scaleMode) item.scaleMode = p.scaleMode;
      if (typeof p.opacity === 'number' && p.opacity < 1) item.opacity = round2(p.opacity);
    } else if (Array.isArray(p.gradientStops)) {
      item.stops = p.gradientStops.map(function (s) {
        return {
          position: round2(s.position),
          color: rgbaToCss(s.color, p.opacity),
        };
      });
    }
    if (p.blendMode && p.blendMode !== 'NORMAL') item.blendMode = p.blendMode;
    result.push(item);
  }
  return result.length ? result : undefined;
}

function compactEffects(effects) {
  if (!Array.isArray(effects) || !effects.length) return undefined;
  var result = [];
  for (var i = 0; i < effects.length; i++) {
    var e = effects[i];
    if (!e || e.visible === false) continue;
    var item = { type: e.type };
    if (typeof e.radius === 'number') item.radius = round2(e.radius);
    if (typeof e.spread === 'number' && e.spread !== 0) item.spread = round2(e.spread);
    if (e.offset && typeof e.offset === 'object') {
      item.offset = { x: round2(e.offset.x), y: round2(e.offset.y) };
    }
    if (e.color) item.color = rgbaToCss(e.color);
    result.push(item);
  }
  return result.length ? result : undefined;
}

function compactTextStyle(style) {
  if (!style || typeof style !== 'object') return undefined;
  var out = {};
  if (style.fontFamily) out.fontFamily = style.fontFamily;
  if (style.fontPostScriptName && style.fontPostScriptName !== style.fontFamily) {
    out.fontPostScriptName = style.fontPostScriptName;
  }
  if (typeof style.fontWeight === 'number') out.fontWeight = style.fontWeight;
  if (typeof style.fontSize === 'number') out.fontSize = round2(style.fontSize);
  if (typeof style.lineHeightPx === 'number') out.lineHeightPx = round2(style.lineHeightPx);
  if (typeof style.letterSpacing === 'number' && style.letterSpacing !== 0) {
    out.letterSpacing = round2(style.letterSpacing);
  }
  if (style.textAlignHorizontal) out.textAlignHorizontal = style.textAlignHorizontal;
  if (style.textAlignVertical) out.textAlignVertical = style.textAlignVertical;
  if (style.textDecoration && style.textDecoration !== 'NONE') out.textDecoration = style.textDecoration;
  if (style.textCase && style.textCase !== 'ORIGINAL') out.textCase = style.textCase;
  return Object.keys(out).length ? out : undefined;
}

function compactBoundVariables(bound) {
  if (!bound || typeof bound !== 'object') return undefined;
  var out = {};
  var keys = Object.keys(bound);
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i];
    var v = bound[k];
    if (!v) continue;
    if (Array.isArray(v)) {
      var ids = v.map(function (entry) { return entry && entry.id ? entry.id : entry; }).filter(Boolean);
      if (ids.length) out[k] = ids;
    } else if (typeof v === 'object' && v.id) {
      out[k] = v.id;
    }
  }
  return Object.keys(out).length ? out : undefined;
}

function compactNode(node, budget) {
  if (!node || typeof node !== 'object') return null;
  if (budget.count >= budget.max) {
    budget.truncated = true;
    return null;
  }
  budget.count += 1;

  var out = {
    id: node.id,
    name: node.name,
    type: node.type,
  };
  if (node.visible === false) out.visible = false;

  if (node.absoluteBoundingBox && typeof node.absoluteBoundingBox === 'object') {
    var b = node.absoluteBoundingBox;
    out.bounds = {
      x: round2(b.x),
      y: round2(b.y),
      width: round2(b.width),
      height: round2(b.height),
    };
  }

  /* Auto-layout and sizing metadata */
  var layout = {};
  if (node.layoutMode && node.layoutMode !== 'NONE') layout.mode = node.layoutMode;
  if (node.layoutWrap && node.layoutWrap !== 'NO_WRAP') layout.wrap = node.layoutWrap;
  if (node.primaryAxisAlignItems) layout.primaryAlign = node.primaryAxisAlignItems;
  if (node.counterAxisAlignItems) layout.counterAlign = node.counterAxisAlignItems;
  if (node.primaryAxisSizingMode) layout.primarySizing = node.primaryAxisSizingMode;
  if (node.counterAxisSizingMode) layout.counterSizing = node.counterAxisSizingMode;
  if (node.layoutSizingHorizontal) layout.sizingH = node.layoutSizingHorizontal;
  if (node.layoutSizingVertical) layout.sizingV = node.layoutSizingVertical;
  if (node.layoutAlign && node.layoutAlign !== 'INHERIT') layout.alignSelf = node.layoutAlign;
  if (typeof node.layoutGrow === 'number' && node.layoutGrow > 0) layout.grow = node.layoutGrow;
  if (typeof node.itemSpacing === 'number' && node.itemSpacing !== 0) layout.gap = round2(node.itemSpacing);
  if (typeof node.counterAxisSpacing === 'number' && node.counterAxisSpacing !== 0) {
    layout.counterGap = round2(node.counterAxisSpacing);
  }
  if (node.paddingTop || node.paddingRight || node.paddingBottom || node.paddingLeft) {
    layout.padding = {
      top: round2(node.paddingTop || 0),
      right: round2(node.paddingRight || 0),
      bottom: round2(node.paddingBottom || 0),
      left: round2(node.paddingLeft || 0),
    };
  }
  if (node.clipsContent === true) layout.clipsContent = true;
  if (Object.keys(layout).length) out.layout = layout;

  /* Visual styling */
  if (typeof node.opacity === 'number' && node.opacity < 0.999) {
    out.opacity = round2(node.opacity);
  }
  if (typeof node.cornerRadius === 'number' && node.cornerRadius > 0) {
    out.cornerRadius = round2(node.cornerRadius);
  } else if (Array.isArray(node.rectangleCornerRadii) && node.rectangleCornerRadii.some(function (r) { return r > 0; })) {
    out.cornerRadii = node.rectangleCornerRadii.map(round2);
  }

  var fills = compactPaints(node.fills);
  if (fills) out.fills = fills;

  var strokes = compactPaints(node.strokes);
  if (strokes) {
    out.strokes = strokes;
    if (typeof node.strokeWeight === 'number') out.strokeWeight = round2(node.strokeWeight);
    if (node.strokeAlign) out.strokeAlign = node.strokeAlign;
  }

  var effects = compactEffects(node.effects);
  if (effects) out.effects = effects;

  /* Typography */
  if (node.type === 'TEXT') {
    if (typeof node.characters === 'string') out.characters = node.characters;
    var textStyle = compactTextStyle(node.style);
    if (textStyle) out.textStyle = textStyle;
  }

  /* Components, styles & variable bindings */
  if (node.componentId) out.componentId = node.componentId;
  if (node.componentProperties && typeof node.componentProperties === 'object') {
    var propKeys = Object.keys(node.componentProperties);
    if (propKeys.length) {
      var props = {};
      for (var p = 0; p < propKeys.length; p++) {
        var pk = propKeys[p];
        var pv = node.componentProperties[pk];
        props[pk] = pv && typeof pv === 'object' && Object.prototype.hasOwnProperty.call(pv, 'value')
          ? pv.value
          : pv;
      }
      out.componentProperties = props;
    }
  }
  if (node.styles && typeof node.styles === 'object' && Object.keys(node.styles).length) {
    out.styles = node.styles;
  }
  var bound = compactBoundVariables(node.boundVariables);
  if (bound) out.boundVariables = bound;

  /* Children */
  if (Array.isArray(node.children)) {
    if (node.children.length > 0) {
      var compactedChildren = [];
      for (var c = 0; c < node.children.length; c++) {
        var child = compactNode(node.children[c], budget);
        if (child) compactedChildren.push(child);
      }
      if (compactedChildren.length) out.children = compactedChildren;
      if (compactedChildren.length < node.children.length) {
        out.omittedChildren = node.children.length - compactedChildren.length;
      }
    }
  }

  return out;
}

async function deliverResult(payload, outFile, callId) {
  var text = typeof payload === 'string'
    ? payload
    : JSON.stringify(payload === undefined ? null : payload, null, 2);
  var targetFile = typeof outFile === 'string' && outFile.trim() ? outFile.trim() : null;

  if (!targetFile && text.length <= RESULT_MAX_CHARS) {
    return { ok: true, result: payload };
  }

  var spillError = '';
  if (targetFile) {
    if (callId) {
      var write = await cindy.send({
        type: 'fs-request',
        op: 'write',
        root: 'workdir',
        path: targetFile,
        content: text,
        callId: callId,
      });
      if (write && write.ok) {
        return {
          ok: true,
          result: {
            saved_to: write.path,
            bytes: write.bytes,
            hint: 'Full output was written to the current session workspace.',
          },
        };
      }
      spillError = write && write.message ? write.message : 'Unable to write to session workspace.';
    } else {
      spillError = 'No active callId for workspace write.';
    }
    if (text.length <= RESULT_MAX_CHARS) {
      return {
        ok: true,
        result: {
          data: payload,
          note: 'Could not write to ' + targetFile + ' (' + spillError + '); returning result inline.',
        },
      };
    }
  }

  return {
    ok: true,
    result: {
      truncated: true,
      total_chars: text.length,
      preview: text.slice(0, RESULT_MAX_CHARS),
      hint: targetFile
        ? 'Result exceeded ' + RESULT_MAX_CHARS + ' chars and writing ' + targetFile + ' failed (' + spillError + '). Narrow the request with depth or node_ids.'
        : 'Result exceeded ' + RESULT_MAX_CHARS + ' chars. Pass an explicit relative `out_file` to save full output to the workspace, or narrow the request with `depth` / `node_ids`.',
    },
  };
}

function sanitizeFilenameSegment(value, fallback) {
  var cleaned = String(value || '')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return cleaned || fallback;
}

function isSafeHttpsDownloadUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  try {
    var parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    return true;
  } catch (e) {
    return false;
  }
}

/* ── Tool Handlers ──────────────────────────────────────────────────────── */

async function figmaStatus(_args, callId) {
  var res = await apiRequest({
    path: '/me',
    requiredScope: 'current_user:read',
    callId: callId,
  });
  if (!res.ok) return fail(res.err, res.status === 401 ? 'AUTH_FAILED' : undefined);
  var user = res.data || {};
  return {
    ok: true,
    result: {
      connected: true,
      user: {
        id: user.id || '',
        handle: user.handle || '',
        email: user.email || '',
        img_url: user.img_url || undefined,
      },
      rate_limit: res.rateLimit,
    },
  };
}

async function figmaGetFile(args, callId) {
  var ref = parseFigmaFileRef(args && args.file);
  if (ref.err) return fail(ref.err, 'INVALID_PARAMS');

  var depth = clampInt(args && args.depth, 1, 10, 2);
  var compact = args && args.compact === false ? false : true;
  var version = (args && typeof args.version === 'string' && args.version.trim())
    ? args.version.trim()
    : (ref.versionId || undefined);
  if (version && !isSafePathToken(version, 1, 64)) {
    return fail('Invalid version ID.', 'INVALID_PARAMS');
  }

  var query = { depth: depth };
  if (version) query.version = version;
  if (args && args.branch_data === true) query.branch_data = 'true';

  var res = await apiRequest({
    path: '/files/' + encodeURIComponent(ref.fileKey),
    query: query,
    requiredScope: 'file_content:read',
    callId: callId,
  });
  if (!res.ok) return fail(res.err);

  var data = res.data || {};
  if (!compact) {
    return deliverResult(data, args && args.out_file, callId);
  }

  var budget = { count: 0, max: MAX_COMPACT_NODES, truncated: false };
  var doc = data.document ? compactNode(data.document, budget) : null;
  var pages = [];
  if (data.document && Array.isArray(data.document.children)) {
    for (var i = 0; i < data.document.children.length; i++) {
      var page = data.document.children[i];
      if (!page) continue;
      pages.push({
        id: page.id,
        name: page.name,
        type: page.type,
        top_level_frame_count: Array.isArray(page.children) ? page.children.length : 0,
      });
    }
  }

  var payload = {
    file_key: ref.fileKey,
    parent_file_key: ref.parentFileKey,
    is_branch: ref.isBranch || undefined,
    url_node_id: ref.nodeId,
    name: data.name,
    editor_type: data.editorType,
    role: data.role,
    version: data.version,
    last_modified: data.lastModified,
    thumbnail_url: data.thumbnailUrl,
    depth: depth,
    pages: pages,
    component_count: data.components ? Object.keys(data.components).length : 0,
    style_count: data.styles ? Object.keys(data.styles).length : 0,
    branches: Array.isArray(data.branches) ? data.branches : undefined,
    nodes_truncated: budget.truncated || undefined,
    document: doc,
  };

  return deliverResult(payload, args && args.out_file, callId);
}

async function figmaGetNodes(args, callId) {
  var ref = parseFigmaFileRef(args && args.file);
  if (ref.err) return fail(ref.err, 'INVALID_PARAMS');

  var rawIds = Array.isArray(args && args.node_ids) ? args.node_ids : [];
  var nodeIds = [];
  var seen = {};
  for (var i = 0; i < rawIds.length; i++) {
    var norm = normalizeNodeId(rawIds[i]);
    if (!norm) {
      return fail('Invalid node ID: ' + String(rawIds[i]), 'INVALID_PARAMS');
    }
    if (!seen[norm]) {
      seen[norm] = true;
      nodeIds.push(norm);
    }
  }
  if (!nodeIds.length && ref.nodeId) {
    nodeIds.push(ref.nodeId);
  }
  if (!nodeIds.length) {
    return fail('Provide `node_ids` or pass a Figma URL containing `?node-id=...`.', 'INVALID_PARAMS');
  }
  if (nodeIds.length > MAX_NODE_IDS) {
    return fail('At most ' + MAX_NODE_IDS + ' node IDs can be queried in a single call.', 'INVALID_PARAMS');
  }

  var version = (args && typeof args.version === 'string' && args.version.trim())
    ? args.version.trim()
    : (ref.versionId || undefined);
  if (version && !isSafePathToken(version, 1, 64)) {
    return fail('Invalid version ID.', 'INVALID_PARAMS');
  }

  var query = { ids: nodeIds.join(',') };
  if (args && args.depth !== undefined) {
    query.depth = clampInt(args.depth, 1, 10, 4);
  }
  if (version) query.version = version;
  if (args && args.geometry === 'paths') query.geometry = 'paths';

  var res = await apiRequest({
    path: '/files/' + encodeURIComponent(ref.fileKey) + '/nodes',
    query: query,
    requiredScope: 'file_content:read',
    callId: callId,
  });
  if (!res.ok) return fail(res.err);

  var data = res.data || {};
  var compact = args && args.compact === false ? false : true;
  if (!compact) {
    return deliverResult(data, args && args.out_file, callId);
  }

  var budget = { count: 0, max: MAX_COMPACT_NODES, truncated: false };
  var rawNodes = data.nodes && typeof data.nodes === 'object' ? data.nodes : {};
  var compactedNodes = {};
  var missingIds = [];

  for (var n = 0; n < nodeIds.length; n++) {
    var id = nodeIds[n];
    var entry = rawNodes[id];
    if (!entry || !entry.document) {
      missingIds.push(id);
      continue;
    }
    compactedNodes[id] = {
      document: compactNode(entry.document, budget),
      components: entry.components && Object.keys(entry.components).length ? entry.components : undefined,
      styles: entry.styles && Object.keys(entry.styles).length ? entry.styles : undefined,
    };
  }

  var payload = {
    file_key: ref.fileKey,
    name: data.name,
    editor_type: data.editorType,
    version: data.version,
    last_modified: data.lastModified,
    requested_node_ids: nodeIds,
    missing_node_ids: missingIds.length ? missingIds : undefined,
    nodes_truncated: budget.truncated || undefined,
    nodes: compactedNodes,
  };

  return deliverResult(payload, args && args.out_file, callId);
}

async function figmaRenderImages(args, callId) {
  var ref = parseFigmaFileRef(args && args.file);
  if (ref.err) return fail(ref.err, 'INVALID_PARAMS');

  var source = args && args.source === 'image_fills' ? 'image_fills' : 'render';
  var saveDeposit = args && args.save_deposit && typeof args.save_deposit === 'object' && args.save_deposit.token
    ? args.save_deposit
    : null;
  var deliverAs = args && typeof args.deliver_as === 'string' ? args.deliver_as : 'auto';
  if (deliverAs === 'file' && !saveDeposit) {
    return fail('deliver_as="file" requires a destination directory passed via ghost_call top-level `save_dir`.', 'INVALID_PARAMS');
  }

  /* Branch 1: Embedded raster image fills (/v1/files/:key/images) */
  if (source === 'image_fills') {
    var fillsRes = await apiRequest({
      path: '/files/' + encodeURIComponent(ref.fileKey) + '/images',
      requiredScope: 'file_content:read',
      callId: callId,
    });
    if (!fillsRes.ok) return fail(fillsRes.err);

    var imagesMap = (fillsRes.data && fillsRes.data.meta && fillsRes.data.meta.images) || {};
    var imageRefs = Object.keys(imagesMap);
    var savedFiles = [];
    var errors = [];

    if (saveDeposit && (deliverAs === 'auto' || deliverAs === 'file')) {
      var limit = Math.min(imageRefs.length, 16);
      for (var fi = 0; fi < limit; fi++) {
        var imgRef = imageRefs[fi];
        var fillUrl = imagesMap[imgRef];
        if (!isSafeHttpsDownloadUrl(fillUrl)) {
          errors.push({ image_ref: imgRef, error: 'Unsupported download URL.' });
          continue;
        }
        var dl = await cindy.fetch({
          url: fillUrl,
          as: 'file',
          saveTo: {
            token: saveDeposit.token,
            filename: 'figma-fill-' + sanitizeFilenameSegment(imgRef, 'img-' + fi),
          },
          timeoutMs: 120000,
          callId: callId,
        });
        if (dl && dl.ok && dl.file) {
          savedFiles.push({
            image_ref: imgRef,
            file_name: dl.file.file_name,
            bytes: dl.file.bytes,
            mime_type: dl.file.mime_type,
          });
        } else {
          errors.push({ image_ref: imgRef, error: (dl && dl.message) || 'Download failed.' });
        }
      }
      return {
        ok: true,
        result: {
          file_key: ref.fileKey,
          source: 'image_fills',
          total_image_fills: imageRefs.length,
          saved_dir_name: saveDeposit.dir_name,
          saved_files: savedFiles,
          truncated_to_16: imageRefs.length > 16 || undefined,
          errors: errors.length ? errors : undefined,
        },
      };
    }

    return deliverResult({
      file_key: ref.fileKey,
      source: 'image_fills',
      total_image_fills: imageRefs.length,
      images: imagesMap,
      note: 'Pass ghost_call top-level `save_dir` to download embedded image fills locally.',
    }, args && args.out_file, callId);
  }

  /* Branch 2: Rendered node exports (/v1/images/:key) */
  var rawIds = Array.isArray(args && args.node_ids) ? args.node_ids : [];
  var nodeIds = [];
  var seen = {};
  for (var i = 0; i < rawIds.length; i++) {
    var norm = normalizeNodeId(rawIds[i]);
    if (!norm) return fail('Invalid node ID: ' + String(rawIds[i]), 'INVALID_PARAMS');
    if (!seen[norm]) {
      seen[norm] = true;
      nodeIds.push(norm);
    }
  }
  if (!nodeIds.length && ref.nodeId) {
    nodeIds.push(ref.nodeId);
  }
  if (!nodeIds.length) {
    return fail('Provide `node_ids` or pass a Figma URL containing `?node-id=...`.', 'INVALID_PARAMS');
  }
  if (nodeIds.length > MAX_RENDER_NODES) {
    return fail('At most ' + MAX_RENDER_NODES + ' nodes can be rendered in one call.', 'INVALID_PARAMS');
  }

  var format = args && typeof args.format === 'string' ? args.format.toLowerCase() : 'png';
  if (format !== 'png' && format !== 'jpg' && format !== 'svg' && format !== 'pdf') {
    return fail('Unsupported format. Use png, jpg, svg, or pdf.', 'INVALID_PARAMS');
  }
  var scale = clampNumber(args && args.scale, 0.01, 4, 2);
  var version = (args && typeof args.version === 'string' && args.version.trim())
    ? args.version.trim()
    : (ref.versionId || undefined);
  if (version && !isSafePathToken(version, 1, 64)) {
    return fail('Invalid version ID.', 'INVALID_PARAMS');
  }

  var query = {
    ids: nodeIds.join(','),
    format: format,
    scale: scale,
  };
  if (version) query.version = version;
  if (args && args.svg_include_id === true) query.svg_include_id = 'true';
  if (args && args.svg_simplify_stroke === true) query.svg_simplify_stroke = 'true';
  if (args && args.use_absolute_bounds === true) query.use_absolute_bounds = 'true';
  if (args && args.contents_only === false) query.contents_only = 'false';

  var renderRes = await apiRequest({
    path: '/images/' + encodeURIComponent(ref.fileKey),
    query: query,
    requiredScope: 'file_content:read',
    timeoutMs: 60000,
    callId: callId,
  });
  if (!renderRes.ok) return fail(renderRes.err);

  if (renderRes.data && renderRes.data.err) {
    return fail('Figma render error: ' + String(renderRes.data.err));
  }

  var renderedMap = (renderRes.data && renderRes.data.images) || {};
  var effectiveMode = deliverAs;
  if (effectiveMode === 'auto') {
    if (saveDeposit) effectiveMode = 'file';
    else if (format === 'png' || format === 'jpg') effectiveMode = 'media';
    else if (format === 'svg') effectiveMode = 'svg_text';
    else effectiveMode = 'urls';
  }

  if (effectiveMode === 'media' && format !== 'png' && format !== 'jpg') {
    return fail('Cindy media previews only support png and jpg renders. Use deliver_as="file" with save_dir, deliver_as="svg_text" (for svg), or deliver_as="urls".', 'INVALID_PARAMS');
  }
  if (effectiveMode === 'svg_text' && format !== 'svg') {
    return fail('deliver_as="svg_text" is only supported when format="svg".', 'INVALID_PARAMS');
  }

  /* Mode A: Save directly to user-selected directory via save_deposit */
  if (effectiveMode === 'file') {
    var files = [];
    var dlErrors = [];
    var safeFile = sanitizeFilenameSegment(ref.fileKey, 'file');
    for (var s = 0; s < nodeIds.length; s++) {
      var nid = nodeIds[s];
      var dlUrl = renderedMap[nid];
      if (!dlUrl) {
        dlErrors.push({ node_id: nid, error: 'Figma returned no rendered image for this node.' });
        continue;
      }
      if (!isSafeHttpsDownloadUrl(dlUrl)) {
        dlErrors.push({ node_id: nid, error: 'Refused non-HTTPS download URL.' });
        continue;
      }
      var filename = 'figma-' + safeFile + '-' + sanitizeFilenameSegment(nid.replace(/:/g, '-'), 'node') + '.' + format;
      var fetched = await cindy.fetch({
        url: dlUrl,
        as: 'file',
        saveTo: { token: saveDeposit.token, filename: filename },
        timeoutMs: 120000,
        callId: callId,
      });
      if (fetched && fetched.ok && fetched.file) {
        files.push({
          node_id: nid,
          file_name: fetched.file.file_name,
          bytes: fetched.file.bytes,
          mime_type: fetched.file.mime_type,
        });
      } else {
        dlErrors.push({ node_id: nid, error: (fetched && fetched.message) || 'Download failed.' });
      }
    }
    return {
      ok: true,
      result: {
        file_key: ref.fileKey,
        format: format,
        scale: scale,
        saved_dir_name: saveDeposit.dir_name,
        saved_files: files,
        errors: dlErrors.length ? dlErrors : undefined,
      },
    };
  }

  /* Mode B: Deposit PNG/JPG into Cindy media vault for instant visual preview */
  if (effectiveMode === 'media') {
    var xdtImageUrls = [];
    var mediaItems = [];
    var mediaErrors = [];
    for (var m = 0; m < nodeIds.length; m++) {
      var mNodeId = nodeIds[m];
      var mUrl = renderedMap[mNodeId];
      if (!mUrl) {
        mediaErrors.push({ node_id: mNodeId, error: 'Figma returned no rendered image for this node.' });
        continue;
      }
      if (!isSafeHttpsDownloadUrl(mUrl)) {
        mediaErrors.push({ node_id: mNodeId, error: 'Refused non-HTTPS image URL.' });
        continue;
      }
      var mediaRes = await cindy.fetch({
        url: mUrl,
        as: 'media',
        label: ('Figma ' + ref.fileKey + ' ' + mNodeId).slice(0, 200),
        timeoutMs: 120000,
        callId: callId,
      });
      if (mediaRes && mediaRes.ok && mediaRes.media && mediaRes.media.url) {
        xdtImageUrls.push(mediaRes.media.url);
        mediaItems.push({
          node_id: mNodeId,
          media_url: mediaRes.media.url,
          bytes: mediaRes.media.bytes,
          ext: mediaRes.media.ext,
        });
      } else {
        mediaErrors.push({
          node_id: mNodeId,
          error: (mediaRes && mediaRes.message) || 'Failed to deposit rendered image into Cindy media.',
          temporary_url: mUrl,
        });
      }
    }
    var mediaResult = {
      file_key: ref.fileKey,
      format: format,
      scale: scale,
      rendered: mediaItems,
      errors: mediaErrors.length ? mediaErrors : undefined,
    };
    if (xdtImageUrls.length) {
      mediaResult.xdt_image_urls = xdtImageUrls;
    }
    return { ok: true, result: mediaResult };
  }

  /* Mode C: Inline SVG text inspection (or explicit out_file spill) */
  if (effectiveMode === 'svg_text') {
    var svgs = {};
    var svgErrors = [];
    for (var g = 0; g < nodeIds.length; g++) {
      var gNodeId = nodeIds[g];
      var gUrl = renderedMap[gNodeId];
      if (!gUrl) {
        svgErrors.push({ node_id: gNodeId, error: 'Figma returned no SVG for this node.' });
        continue;
      }
      if (!isSafeHttpsDownloadUrl(gUrl)) {
        svgErrors.push({ node_id: gNodeId, error: 'Refused non-HTTPS SVG URL.' });
        continue;
      }
      var svgFetch;
      try {
        svgFetch = await cindy.fetch({
          url: gUrl,
          as: 'text',
          timeoutMs: 60000,
          callId: callId,
        });
      } catch (e) {
        svgErrors.push({ node_id: gNodeId, error: (e && e.message) || 'Failed to fetch SVG text.' });
        continue;
      }
      if (svgFetch && svgFetch.ok && svgFetch.status >= 200 && svgFetch.status < 300 && typeof svgFetch.body === 'string') {
        if (svgFetch.truncated) {
          svgErrors.push({
            node_id: gNodeId,
            error: 'SVG exceeded the host text transfer cap and was truncated. Pass ghost_call top-level `save_dir` to download the complete file.',
            temporary_url: gUrl,
          });
          continue;
        }
        if (args && args.out_file && nodeIds.length === 1) {
          return deliverResult(svgFetch.body, args.out_file, callId);
        }
        var preserveFullSvg = Boolean(args && typeof args.out_file === 'string' && args.out_file.trim());
        svgs[gNodeId] = (!preserveFullSvg && svgFetch.body.length > SVG_INLINE_MAX_CHARS)
          ? {
              truncated: true,
              total_chars: svgFetch.body.length,
              svg_preview: svgFetch.body.slice(0, SVG_INLINE_MAX_CHARS),
              temporary_url: gUrl,
            }
          : {
              svg: svgFetch.body,
              bytes: svgFetch.body.length,
            };
      } else {
        svgErrors.push({ node_id: gNodeId, error: (svgFetch && svgFetch.message) || 'Failed to fetch SVG text.' });
      }
    }
    return deliverResult({
      file_key: ref.fileKey,
      format: 'svg',
      svgs: svgs,
      errors: svgErrors.length ? svgErrors : undefined,
    }, args && args.out_file, callId);
  }

  /* Mode D: Return temporary Figma URLs directly */
  return deliverResult({
    file_key: ref.fileKey,
    format: format,
    scale: scale,
    images: renderedMap,
    note: 'Figma render URLs expire after 30 days. Pass ghost_call top-level `save_dir` to save files locally.',
  }, args && args.out_file, callId);
}

async function figmaGetDesignSystem(args, callId) {
  var hasFile = Boolean(args && typeof args.file === 'string' && args.file.trim());
  var hasTeam = Boolean(args && typeof args.team_id === 'string' && args.team_id.trim());
  if (!hasFile && !hasTeam) {
    return fail('Provide either `file` (Figma URL or file key) or `team_id` (Figma team ID or URL).', 'INVALID_PARAMS');
  }
  if (hasFile && hasTeam) {
    return fail('Provide only one of `file` or `team_id` per call.', 'INVALID_PARAMS');
  }

  var fileRef = hasFile ? parseFigmaFileRef(args.file) : null;
  if (fileRef && fileRef.err) return fail(fileRef.err, 'INVALID_PARAMS');

  var teamRef = hasTeam ? parseCollectionId(args.team_id, 'team') : null;
  if (teamRef && teamRef.err) return fail(teamRef.err, 'INVALID_PARAMS');

  var defaultSections = hasFile
    ? ['components', 'component_sets', 'styles', 'variables_local']
    : ['components', 'component_sets', 'styles'];
  var sections = Array.isArray(args && args.include) && args.include.length
    ? args.include
    : defaultSections;

  var teamQuery = {};
  if (args && args.page_size !== undefined) teamQuery.page_size = clampInt(args.page_size, 1, 1000, 100);
  if (args && args.after !== undefined) teamQuery.after = clampInt(args.after, 0, 100000000, 0);

  var output = {
    scope: hasFile ? 'file' : 'team',
    file_key: fileRef ? fileRef.fileKey : undefined,
    team_id: teamRef ? teamRef.id : undefined,
    sections: {},
    section_errors: {},
  };

  for (var i = 0; i < sections.length; i++) {
    var sec = sections[i];
    var path = '';
    var requiredScope = 'library_content:read';
    var query = undefined;

    if (hasFile) {
      var fk = encodeURIComponent(fileRef.fileKey);
      if (sec === 'components') path = '/files/' + fk + '/components';
      else if (sec === 'component_sets') path = '/files/' + fk + '/component_sets';
      else if (sec === 'styles') path = '/files/' + fk + '/styles';
      else if (sec === 'variables_local') {
        path = '/files/' + fk + '/variables/local';
        requiredScope = 'file_variables:read (Enterprise plan only)';
      } else if (sec === 'variables_published') {
        path = '/files/' + fk + '/variables/published';
        requiredScope = 'file_variables:read (Enterprise plan only)';
      }
    } else {
      var tid = encodeURIComponent(teamRef.id);
      query = teamQuery;
      requiredScope = 'team_library_content:read';
      if (sec === 'components') path = '/teams/' + tid + '/components';
      else if (sec === 'component_sets') path = '/teams/' + tid + '/component_sets';
      else if (sec === 'styles') path = '/teams/' + tid + '/styles';
      else if (sec === 'variables_local' || sec === 'variables_published') {
        output.section_errors[sec] = 'Variables endpoints require a `file` key (not `team_id`).';
        continue;
      }
    }

    if (!path) continue;
    var res = await apiRequest({
      path: path,
      query: query,
      requiredScope: requiredScope,
      callId: callId,
    });
    if (res.ok) {
      output.sections[sec] = res.data && res.data.meta ? res.data.meta : res.data;
    } else {
      output.section_errors[sec] = res.err;
    }
  }

  if (!Object.keys(output.section_errors).length) {
    delete output.section_errors;
  } else if (!Object.keys(output.sections).length) {
    var firstKey = Object.keys(output.section_errors)[0];
    return fail(output.section_errors[firstKey]);
  }

  return deliverResult(output, args && args.out_file, callId);
}

async function figmaGetVersions(args, callId) {
  var ref = parseFigmaFileRef(args && args.file);
  if (ref.err) return fail(ref.err, 'INVALID_PARAMS');

  var query = {
    page_size: clampInt(args && args.page_size, 1, 50, 20),
  };
  if (args && typeof args.after === 'string' && args.after.trim()) {
    query.after = args.after.trim();
  }

  var res = await apiRequest({
    path: '/files/' + encodeURIComponent(ref.fileKey) + '/versions',
    query: query,
    requiredScope: 'file_versions:read',
    callId: callId,
  });
  if (!res.ok) return fail(res.err);

  var data = res.data || {};
  var versions = Array.isArray(data.versions)
    ? data.versions.map(function (v) {
        return {
          id: v.id,
          created_at: v.created_at,
          label: v.label || '',
          description: v.description || '',
          user: v.user ? { id: v.user.id, handle: v.user.handle } : undefined,
        };
      })
    : [];

  return {
    ok: true,
    result: {
      file_key: ref.fileKey,
      count: versions.length,
      versions: versions,
      pagination: data.pagination || undefined,
    },
  };
}

async function figmaGetDevResources(args, callId) {
  var ref = parseFigmaFileRef(args && args.file);
  if (ref.err) return fail(ref.err, 'INVALID_PARAMS');

  var query = {};
  if (Array.isArray(args && args.node_ids) && args.node_ids.length) {
    var normIds = [];
    for (var i = 0; i < args.node_ids.length; i++) {
      var nid = normalizeNodeId(args.node_ids[i]);
      if (!nid) return fail('Invalid node ID: ' + String(args.node_ids[i]), 'INVALID_PARAMS');
      normIds.push(nid);
    }
    query.node_ids = normIds.join(',');
  } else if (ref.nodeId) {
    query.node_ids = ref.nodeId;
  }

  var res = await apiRequest({
    path: '/files/' + encodeURIComponent(ref.fileKey) + '/dev_resources',
    query: query,
    requiredScope: 'file_dev_resources:read',
    callId: callId,
  });
  if (!res.ok) return fail(res.err);

  var list = (res.data && Array.isArray(res.data.dev_resources)) ? res.data.dev_resources : [];
  return {
    ok: true,
    result: {
      file_key: ref.fileKey,
      count: list.length,
      dev_resources: list,
    },
  };
}

async function figmaListFiles(args, callId) {
  var hasTeam = Boolean(args && typeof args.team_id === 'string' && args.team_id.trim());
  var hasProject = Boolean(args && typeof args.project_id === 'string' && args.project_id.trim());
  if (!hasTeam && !hasProject) {
    return fail('Provide either `team_id` (to list projects) or `project_id` (to list files in a project).', 'INVALID_PARAMS');
  }
  if (hasTeam && hasProject) {
    return fail('Provide only one of `team_id` or `project_id` per call.', 'INVALID_PARAMS');
  }

  if (hasTeam) {
    var team = parseCollectionId(args.team_id, 'team');
    if (team.err) return fail(team.err, 'INVALID_PARAMS');
    var teamRes = await apiRequest({
      path: '/teams/' + encodeURIComponent(team.id) + '/projects',
      requiredScope: 'projects:read',
      callId: callId,
    });
    if (!teamRes.ok) return fail(teamRes.err);
    var data = teamRes.data || {};
    return {
      ok: true,
      result: {
        team_id: team.id,
        team_name: data.name || '',
        projects: Array.isArray(data.projects) ? data.projects : [],
      },
    };
  }

  var project = parseCollectionId(args.project_id, 'project');
  if (project.err) return fail(project.err, 'INVALID_PARAMS');
  var query = args && args.branch_data === true ? { branch_data: 'true' } : undefined;
  var projRes = await apiRequest({
    path: '/projects/' + encodeURIComponent(project.id) + '/files',
    query: query,
    requiredScope: 'projects:read',
    callId: callId,
  });
  if (!projRes.ok) return fail(projRes.err);
  var pdata = projRes.data || {};
  return {
    ok: true,
    result: {
      project_id: project.id,
      project_name: pdata.name || '',
      files: Array.isArray(pdata.files) ? pdata.files : [],
    },
  };
}

async function figmaGetComments(args, callId) {
  var ref = parseFigmaFileRef(args && args.file);
  if (ref.err) return fail(ref.err, 'INVALID_PARAMS');

  var asMd = args && args.as_md === false ? false : true;
  var includeResolved = args && args.include_resolved === false ? false : true;

  var res = await apiRequest({
    path: '/files/' + encodeURIComponent(ref.fileKey) + '/comments',
    query: asMd ? { as_md: 'true' } : undefined,
    requiredScope: 'file_comments:read',
    callId: callId,
  });
  if (!res.ok) return fail(res.err);

  var rawComments = (res.data && Array.isArray(res.data.comments)) ? res.data.comments : [];
  var byId = {};
  var roots = [];

  for (var i = 0; i < rawComments.length; i++) {
    var c = rawComments[i];
    if (!c) continue;
    var item = {
      id: c.id,
      parent_id: c.parent_id || undefined,
      message: c.message || '',
      created_at: c.created_at,
      resolved_at: c.resolved_at || undefined,
      user: c.user ? { id: c.user.id, handle: c.user.handle } : undefined,
      node_id: c.client_meta && c.client_meta.node_id ? c.client_meta.node_id : undefined,
      replies: [],
    };
    byId[item.id] = item;
  }

  for (var j = 0; j < rawComments.length; j++) {
    var raw = rawComments[j];
    if (!raw || !byId[raw.id]) continue;
    var mapped = byId[raw.id];
    if (mapped.parent_id && byId[mapped.parent_id]) {
      byId[mapped.parent_id].replies.push(mapped);
    } else {
      roots.push(mapped);
    }
  }

  var threads = roots.filter(function (thread) {
    return includeResolved || !thread.resolved_at;
  });

  return {
    ok: true,
    result: {
      file_key: ref.fileKey,
      total_comments: rawComments.length,
      thread_count: threads.length,
      threads: threads,
    },
  };
}

async function requestConfirmation(options) {
  if (typeof cindy.confirm !== 'function') {
    return { ok: false, confirmed: false, errorCode: 'UNAVAILABLE', message: 'Host confirmation dialog is unavailable.' };
  }
  return cindy.confirm(options);
}

async function figmaPostComment(args, callId, mobilePageId) {
  var ref = parseFigmaFileRef(args && args.file);
  if (ref.err) {
    return fail(ref.err, 'NOT_EXECUTED');
  }

  var text = args && typeof args.message === 'string' ? args.message.trim() : '';
  if (!text) {
    return fail('Comment `message` cannot be empty.', 'NOT_EXECUTED');
  }
  if (text.length > 4000) {
    return fail('Comment `message` must be at most 4000 characters.', 'NOT_EXECUTED');
  }

  var payload = { message: text };
  var parentCommentId = args && typeof args.comment_id === 'string' ? args.comment_id.trim() : '';
  if (parentCommentId) {
    if (!isSafePathToken(parentCommentId, 1, 64)) {
      return fail('Invalid parent `comment_id`.', 'NOT_EXECUTED');
    }
    payload.comment_id = parentCommentId;
  }

  var rawNodeId = args && typeof args.node_id === 'string' ? args.node_id.trim() : '';
  if (rawNodeId) {
    var normNodeId = normalizeNodeId(rawNodeId);
    if (!normNodeId) {
      return fail('Invalid `node_id`.', 'NOT_EXECUTED');
    }
    var offset = args && args.node_offset && typeof args.node_offset === 'object'
      ? {
          x: Number.isFinite(Number(args.node_offset.x)) ? Number(args.node_offset.x) : 0,
          y: Number.isFinite(Number(args.node_offset.y)) ? Number(args.node_offset.y) : 0,
        }
      : { x: 0, y: 0 };
    payload.client_meta = {
      node_id: normNodeId,
      node_offset: offset,
    };
  }

  var preview = text.replace(/\s+/g, ' ').slice(0, 140) + (text.length > 140 ? '…' : '');
  var confirmLines = [
    parentCommentId ? 'Reply to comment ' + parentCommentId + ' in Figma file ' + ref.fileKey : 'Post comment to Figma file ' + ref.fileKey,
    payload.client_meta ? 'Node: ' + payload.client_meta.node_id : null,
    '"' + preview + '"',
  ].filter(Boolean).join('\n').slice(0, 295);

  var approval = await requestConfirmation({
    body: confirmLines,
    confirmText: 'Post',
    cancelText: 'Cancel',
    danger: false,
    mobilePageId: mobilePageId,
  });
  if (!approval || approval.ok !== true) {
    var code = approval && approval.errorCode ? approval.errorCode : 'CONFIRM_UNAVAILABLE';
    return fail(
      'Confirmation dialog could not be completed (' + code + '). No comment was posted.',
      'NOT_EXECUTED'
    );
  }
  if (approval.confirmed !== true) {
    return fail('User declined posting the comment. No request was sent.', 'NOT_EXECUTED');
  }

  var res = await apiRequest({
    path: '/files/' + encodeURIComponent(ref.fileKey) + '/comments',
    method: 'POST',
    body: payload,
    requiredScope: 'file_comments:write',
    callId: callId,
  });

  if (!res.ok) {
    if (res.transportError || (typeof res.status === 'number' && res.status >= 500)) {
      return fail(
        res.err + ' Execution state is UNKNOWN — do not blindly retry; call figma_get_comments first to check whether the comment was already created.',
        'UNKNOWN'
      );
    }
    return fail(res.err + ' No comment was posted.', 'NOT_EXECUTED');
  }

  return {
    ok: true,
    result: {
      execution_state: 'executed',
      file_key: ref.fileKey,
      comment: res.data,
    },
  };
}

async function figmaDeleteComment(args, callId, mobilePageId) {
  var ref = parseFigmaFileRef(args && args.file);
  if (ref.err) {
    return fail(ref.err, 'NOT_EXECUTED');
  }

  var commentId = args && typeof args.comment_id === 'string' ? args.comment_id.trim() : '';
  if (!isSafePathToken(commentId, 1, 64)) {
    return fail('Provide a valid `comment_id` from figma_get_comments.', 'NOT_EXECUTED');
  }

  var confirmBody = ('Permanently delete comment ' + commentId + ' from Figma file ' + ref.fileKey + '? This cannot be undone.').slice(0, 295);
  var approval = await requestConfirmation({
    body: confirmBody,
    confirmText: 'Delete',
    cancelText: 'Cancel',
    danger: true,
    mobilePageId: mobilePageId,
  });
  if (!approval || approval.ok !== true) {
    var code = approval && approval.errorCode ? approval.errorCode : 'CONFIRM_UNAVAILABLE';
    return fail(
      'Confirmation dialog could not be completed (' + code + '). Comment was not deleted.',
      'NOT_EXECUTED'
    );
  }
  if (approval.confirmed !== true) {
    return fail('User declined deleting the comment. No request was sent.', 'NOT_EXECUTED');
  }

  var res = await apiRequest({
    path: '/files/' + encodeURIComponent(ref.fileKey) + '/comments/' + encodeURIComponent(commentId),
    method: 'DELETE',
    requiredScope: 'file_comments:write',
    callId: callId,
  });

  if (!res.ok) {
    if (res.transportError || (typeof res.status === 'number' && res.status >= 500)) {
      return fail(
        res.err + ' Execution state is UNKNOWN — do not blindly retry; call figma_get_comments first to verify whether the comment still exists.',
        'UNKNOWN'
      );
    }
    return fail(res.err + ' Comment was not deleted.', 'NOT_EXECUTED');
  }

  return {
    ok: true,
    result: {
      execution_state: 'executed',
      file_key: ref.fileKey,
      deleted_comment_id: commentId,
    },
  };
}

var TOOL_HANDLERS = {
  figma_status: figmaStatus,
  figma_get_file: figmaGetFile,
  figma_get_nodes: figmaGetNodes,
  figma_render_images: figmaRenderImages,
  figma_get_design_system: figmaGetDesignSystem,
  figma_get_versions: figmaGetVersions,
  figma_get_dev_resources: figmaGetDevResources,
  figma_list_files: figmaListFiles,
  figma_get_comments: figmaGetComments,
  figma_post_comment: figmaPostComment,
  figma_delete_comment: figmaDeleteComment,
};

/* ── Tool Call Dispatcher ───────────────────────────────────────────────── */

cindy.onHostMessage(async function (msg) {
  if (!msg || msg.type !== 'tool-call') return;
  var handler = TOOL_HANDLERS[msg.tool];
  if (!handler) {
    await cindy.send({
      type: 'tool-result',
      callId: msg.callId,
      ok: false,
      errorCode: 'UNKNOWN_TOOL',
      message: 'Unknown Figma plugin tool: ' + String(msg.tool || ''),
    });
    return;
  }

  try {
    var outcome = await handler(msg.args || {}, msg.callId, msg.mobilePageId);
    if (outcome && outcome.ok) {
      await cindy.send({
        type: 'tool-result',
        callId: msg.callId,
        ok: true,
        result: outcome.result,
      });
    } else {
      await cindy.send({
        type: 'tool-result',
        callId: msg.callId,
        ok: false,
        errorCode: (outcome && outcome.errorCode) || undefined,
        message: (outcome && outcome.message) || 'Figma tool execution failed.',
      });
    }
  } catch (e) {
    await cindy.send({
      type: 'tool-result',
      callId: msg.callId,
      ok: false,
      message: 'Unexpected Figma plugin error: ' + (e && e.message ? String(e.message).slice(0, 240) : 'unknown error'),
    });
  }
});

/* ── Settings Page Connection Verification (BroadcastChannel) ───────────── */

var bc = new BroadcastChannel('cindy-figma');
var seenTests = {};
var latestTestId = '';
var kvQueue = Promise.resolve();

function updateCachedIdentity(reqId, nextIdentity) {
  kvQueue = kvQueue.then(async function () {
    if (reqId && latestTestId !== reqId) return;
    try {
      var kv = await (await fetch('/kv')).json();
      if (reqId && latestTestId !== reqId) return;
      kv = kv && typeof kv === 'object' ? kv : {};
      if (nextIdentity) {
        kv.figmaIdentity = nextIdentity;
      } else {
        delete kv.figmaIdentity;
      }
      await fetch('/kv', { method: 'PUT', body: JSON.stringify(kv) });
    } catch (e) {
      /* Display cache write errors do not block verification feedback. */
    }
  });
  return kvQueue;
}

bc.onmessage = function (event) {
  var message = event && event.data;
  if (!message || message.type !== 'test-connection' || !message.reqId) return;
  if (seenTests[message.reqId]) return;
  if (Object.keys(seenTests).length > 200) seenTests = {};
  seenTests[message.reqId] = true;
  latestTestId = message.reqId;

  var clearPromise = updateCachedIdentity(message.reqId, null);

  void (async function () {
    var status = await apiRequest({
      path: '/me',
      requiredScope: 'current_user:read',
    });
    if (latestTestId !== message.reqId) return;

    if (!status.ok) {
      await clearPromise;
      if (latestTestId !== message.reqId) return;
      bc.postMessage({
        type: 'test-connection-result',
        reqId: message.reqId,
        ok: false,
        message: status.err,
      });
      return;
    }

    var user = status.data || {};
    var identity = {
      id: user.id || '',
      handle: user.handle || '',
      email: user.email || '',
      checkedAt: new Date().toISOString(),
    };
    await updateCachedIdentity(message.reqId, identity);
    if (latestTestId !== message.reqId) return;

    bc.postMessage({
      type: 'test-connection-result',
      reqId: message.reqId,
      ok: true,
      identity: identity,
    });
  })();
};
