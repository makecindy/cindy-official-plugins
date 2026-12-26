// === BEGIN SHARED REDACTOR ===
/* Secret Shield Core Redaction Engine (UMD: browser + Node.js)
 * Inspired by Magpie's deterministic in-memory placeholder redaction.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.SecretShieldRedactor = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var PLACEHOLDER_RE = /\{\{([A-Z][A-Z0-9_]{0,23})_([a-z0-9]{8})\}\}/g;
  var PLACEHOLDER_EXACT_RE = /^\{\{[A-Z][A-Z0-9_]{0,23}_[a-z0-9]{8}\}\}$/;
  var RETAINED_TOKEN_RE = /^__cindy_retained__:[a-f0-9]{16}$/;
  var BASE36_CHARS = '0123456789abcdefghijklmnopqrstuvwxyz';

  var DEFAULT_CONFIG = {
    enabled: true,
    secrets: true,
    personal: false,
    personalKinds: {
      EMAIL: true,
      PHONE: true,
      ID_CARD: true,
      BANK_CARD: true
    },
    customRules: [],
    allowlist: [],
    salt: ''
  };

  var SKIP_JSON_KEYS = Object.freeze({
    model: true,
    id: true,
    type: true,
    role: true,
    name: true,
    tool_call_id: true,
    call_id: true,
    tool_use_id: true,
    signature: true,
    encrypted_content: true,
    media_type: true,
    mime_type: true,
    mimeType: true,
    encoding: true,
    format: true,
    stop_reason: true,
    finish_reason: true,
    status: true,
    object: true,
    created: true,
    usage: true,
    index: true,
    cache_control: true
  });

  var VARIABLE_LIKE_WORDS = Object.freeze({
    'true': true,
    'false': true,
    'null': true,
    'undefined': true,
    'none': true,
    'nil': true,
    'empty': true,
    'default': true,
    'example': true,
    'sample': true,
    'changeme': true,
    'placeholder': true,
    'password': true,
    'passwd': true,
    'secret': true,
    'token': true,
    'apikey': true,
    'api_key': true,
    'redacted': true,
    'masked': true,
    'hidden': true,
    'unknown': true,
    'required': true,
    'optional': true,
    'string': true,
    'number': true,
    'boolean': true,
    'object': true,
    'array': true
  });

  function generateSalt() {
    var out = '';
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      var arr = new Uint8Array(16);
      crypto.getRandomValues(arr);
      for (var i = 0; i < arr.length; i++) {
        out += arr[i].toString(16).padStart(2, '0');
      }
      return out;
    }
    for (var j = 0; j < 32; j++) {
      out += Math.floor(Math.random() * 16).toString(16);
    }
    return out;
  }

  function sanitizeKind(kind) {
    var raw = String(kind || '').trim().toUpperCase();
    var out = '';
    for (var i = 0; i < raw.length; i++) {
      var ch = raw[i];
      if ((ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || ch === '_') {
        out += ch;
      } else if (ch === ' ' || ch === '-' || ch === '.') {
        out += '_';
      }
    }
    out = out.replace(/^_+|_+$/g, '').replace(/_+/g, '_');
    if (!out) return 'CUSTOM';
    if (out[0] < 'A' || out[0] > 'Z') {
      out = 'CUSTOM_' + out;
    }
    if (out.length > 24) {
      out = out.slice(0, 24).replace(/_+$/, '');
    }
    return out || 'CUSTOM';
  }

  function hashSuffix(salt, value) {
    // Dual independent FNV-1a 32-bit hashes -> 8-char deterministic base36 suffix
    var input = String(salt || 'secret-shield-v1') + '\u0000' + String(value);
    var h1 = 0x811c9dc5;
    var h2 = 0x9e3779b9;
    for (var i = 0; i < input.length; i++) {
      var c = input.charCodeAt(i);
      h1 ^= c;
      h1 = Math.imul(h1, 0x01000193) >>> 0;
      h2 ^= (c + ((i * 131) & 0xff));
      h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
    }
    h1 ^= h2 >>> 16;
    h1 = Math.imul(h1, 0x27d4eb2d) >>> 0;
    h2 ^= h1 >>> 15;
    h2 = Math.imul(h2, 0x165667b1) >>> 0;

    var combined = (BigInt(h1) << 32n) | BigInt(h2);
    var chars = '';
    for (var k = 0; k < 8; k++) {
      chars = BASE36_CHARS[Number(combined % 36n)] + chars;
      combined = combined / 36n;
    }
    return chars;
  }

  function escapeRegExp(str) {
    return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function previewMask(raw) {
    var s = String(raw || '');
    if (s.length <= 4) return '****';
    if (s.length <= 8) return s.slice(0, 1) + '****' + s.slice(-1);
    return s.slice(0, 3) + '…' + s.slice(-2);
  }

  function isVariableLike(value) {
    var v = String(value || '').trim();
    if (v.length < 4) return true;
    if (PLACEHOLDER_EXACT_RE.test(v)) return true;
    if (/^\{\{[\s\S]*\}\}$/.test(v)) return true;
    if (/^__cindy_retained__:[a-f0-9]{16}$/.test(v)) return true;
    if (/^\$\{?[A-Za-z_][A-Za-z0-9_]*\}?$/.test(v)) return true;
    if (/^<[^<>\r\n\s]{1,40}>$/.test(v)) return true;
    if (/^%(?:[A-Za-z0-9_]+)%$/.test(v)) return true;
    if (/^(?:process\.env|os\.environ|env)\.[A-Za-z0-9_]+$/i.test(v)) return true;
    if (/^(?:your|my|test|dummy|fake|replace|insert)[_-]/i.test(v)) return true;
    if (/^[*•xX._-]{4,}$/.test(v)) return true;
    var low = v.toLowerCase();
    if (VARIABLE_LIKE_WORDS[low]) return true;
    return false;
  }

  function notASlug(v) {
    if (isVariableLike(v)) return false;
    // Reject all-lowercase hyphenated prose slugs without digits
    if (/^sk-[a-z-]+$/.test(v) && !/[0-9A-Z_]/.test(v)) return false;
    return true;
  }

  function isValidChineseId(id) {
    if (!/^[1-9]\d{5}(?:18|19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx]$/.test(id)) {
      return false;
    }
    var weights = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
    var checkChars = '10X98765432';
    var sum = 0;
    for (var i = 0; i < 17; i++) {
      sum += Number(id[i]) * weights[i];
    }
    return checkChars[sum % 11] === id[17].toUpperCase();
  }

  function isValidLuhnCard(raw) {
    var digits = raw.replace(/[^0-9]/g, '');
    if (digits.length < 13 || digits.length > 19) return false;
    if (/^(\d)\1+$/.test(digits)) return false;
    var sum = 0;
    var alt = false;
    for (var i = digits.length - 1; i >= 0; i--) {
      var n = digits.charCodeAt(i) - 48;
      if (alt) {
        n *= 2;
        if (n > 9) n -= 9;
      }
      sum += n;
      alt = !alt;
    }
    return sum % 10 === 0;
  }

  function isLikelyEmail(v) {
    var low = v.toLowerCase();
    if (low.endsWith('@example.com') || low.endsWith('@example.org') || low.endsWith('@localhost')) {
      return false;
    }
    return true;
  }

  function cleanCapturedSecret(raw) {
    var s = String(raw || '').replace(/(?:\\r|\\n|\\t)+$/g, '');
    // Preserve balanced template/variable wrappers such as ${VAR}, <placeholder>, {{...}}
    if (/^\$\{[^}]+\}$/.test(s) || /^<[^<>\r\n\s]+>$/.test(s) || /^\{\{[\s\S]+\}\}$/.test(s)) {
      return s;
    }
    // Strip trailing Chinese/English sentence punctuation that may cling to unquoted values
    return s.replace(/[,;，。；！？!?）)】』」]+$/, '');
  }

  function buildBuiltinRules() {
    return [
      // 1. Private key blocks
      {
        id: 'private-key',
        category: 'secrets',
        kind: 'PRIVATE_KEY',
        priority: 100,
        markers: ['PRIVATE KEY'],
        re: /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----[\s\S]+?-----END (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/g
      },
      // 2. Well-known API Keys & Tokens
      {
        id: 'openai-anthropic-sk',
        category: 'secrets',
        kind: 'API_KEY',
        priority: 95,
        markers: ['sk-'],
        re: /\b(sk-(?:ant-|proj-|or-|svcacct-|admin-)?[A-Za-z0-9_-]{20,})\b/g,
        group: 1,
        validate: notASlug
      },
      {
        id: 'github-gitlab-pat',
        category: 'secrets',
        kind: 'API_KEY',
        priority: 95,
        markers: ['gh', 'github_pat_', 'glpat-'],
        re: /\b(gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|glpat-[A-Za-z0-9_-]{20,})\b/g,
        group: 1
      },
      {
        id: 'google-api-key',
        category: 'secrets',
        kind: 'API_KEY',
        priority: 95,
        markers: ['AIza'],
        re: /\b(AIza[0-9A-Za-z_-]{35})\b/g,
        group: 1
      },
      {
        id: 'google-oauth-token',
        category: 'secrets',
        kind: 'TOKEN',
        priority: 95,
        markers: ['ya29.'],
        re: /\b(ya29\.[A-Za-z0-9_.-]{19,}[A-Za-z0-9_-])\b/g,
        group: 1
      },
      {
        id: 'aws-access-key',
        category: 'secrets',
        kind: 'API_KEY',
        priority: 95,
        markers: ['AKIA', 'ASIA'],
        re: /\b((?:AKIA|ASIA)[0-9A-Z]{16})\b/g,
        group: 1
      },
      {
        id: 'vendor-api-keys',
        category: 'secrets',
        kind: 'API_KEY',
        priority: 95,
        markers: ['xox', '_live_', 'hf_', 'gsk_', 'xai-', 'npm_', 'pypi-', 'dop_v1_', 'SG.', 'cf', 'ark-', 'mgs_'],
        re: /\b(xox[abposr]-[0-9A-Za-z-]{10,}|(?:sk|rk)_live_[0-9A-Za-z]{20,}|hf_[A-Za-z0-9]{30,}|gsk_[A-Za-z0-9]{40,}|xai-[A-Za-z0-9]{40,}|npm_[A-Za-z0-9]{36}|pypi-[A-Za-z0-9_-]{50,}|dop_v1_[a-f0-9]{64}|SG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}|cf(?:ut|at|k|oat)_[A-Za-z0-9_-]{40,}|ark-[A-Za-z0-9][A-Za-z0-9_-]{15,}|mgs_[a-z2-7]{12}_[A-Za-z0-9_-]{20,})\b/g,
        group: 1
      },
      {
        id: 'jwt-token',
        category: 'secrets',
        kind: 'TOKEN',
        priority: 90,
        markers: ['eyJ'],
        re: /\b(eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})\b/g,
        group: 1
      },
      // 3. URL connection string password: scheme://user:password@host
      {
        id: 'url-password',
        category: 'secrets',
        kind: 'PASSWORD',
        priority: 88,
        markers: ['://'],
        re: /\b[A-Za-z][A-Za-z0-9+.-]{0,15}:\/\/[^\s:@/?#"'<>]{1,128}:([^\s/?#"'<>]{3,128})@/g,
        group: 1,
        validate: function (v) { return !isVariableLike(v); }
      },
      // 4. HTTP Authorization / Cookie / Auth headers (including curl -H and JSON {"Authorization":"Bearer ..."})
      {
        id: 'http-auth-header',
        category: 'secrets',
        kind: 'SECRET',
        priority: 85,
        markers: [':'],
        re: /(?:authorization|proxy-authorization|x-api-key|x-auth-token|x-access-token)["']?[ \t]*:[ \t]*["']?(?:(?:Bearer|Basic|Token|ApiKey)[ \t]+)?([A-Za-z0-9._~+/=-]{8,})["']?/gi,
        group: 1,
        validate: function (v) { return !isVariableLike(v); }
      },
      {
        id: 'http-cookie-header',
        category: 'secrets',
        kind: 'SECRET',
        priority: 84,
        markers: [':'],
        re: /(?:^|[\s"'])cookie["']?[ \t]*:[ \t]*["']?([^\r\n"'\\]{10,})["']?/gim,
        group: 1,
        validate: function (v) { return v.indexOf('=') !== -1 && !isVariableLike(v); }
      },
      // 5. Key=Value / Key: Value passwords & secrets (English, quoted values may contain spaces)
      {
        id: 'kv-password-en',
        category: 'secrets',
        kind: 'PASSWORD',
        priority: 80,
        re: /(?:password|passwd|passphrase|(?<![A-Za-z0-9])pwd|[_.-]pass|(?:db|sql|mysql|pg|redis|mongo|ftp|ssh|smtp|root|admin|user|login)(?:pass|pwd))["'`]?(?:[ \t]*(?:[:=]|is\b)[ \t]*(?:"([^"\r\n]{4,128})"|'([^'\r\n]{4,128})'|`([^`\r\n]{4,128})`|([^\s"'`]{4,128}))|[ \t]+(?:"([^"\r\n]{4,128})"|'([^'\r\n]{4,128})'|`([^`\r\n]{4,128})`))|(?<![A-Za-z0-9])pass["'`]?[ \t]*[:=][ \t]*(?:"([^"\r\n]{4,128})"|'([^'\r\n]{4,128})'|`([^`\r\n]{4,128})`|([^\s"'`]{4,128}))/gi,
        group: -1,
        clean: cleanCapturedSecret,
        validate: function (v) { return !isVariableLike(v); }
      },
      {
        id: 'kv-secret-en',
        category: 'secrets',
        kind: 'SECRET',
        priority: 78,
        re: /(?:api_?key|access_?key|secret_?key|private_?key|app_?key|master_?key|signing_?key|encryption_?key|auth_?token|access_?token|refresh_?token|bearer_?token|session_?token|api_?token|bot_?token|oauth_?token|secret)["'`]?[ \t]*[:=][ \t]*(?:"([^"\r\n]{8,256})"|'([^'\r\n]{8,256})'|`([^`\r\n]{8,256})`|([^\s"'`]{8,256}))/gi,
        group: -1,
        clean: cleanCapturedSecret,
        validate: function (v) { return !isVariableLike(v); }
      },
      // 6. Natural language Chinese passwords & secrets
      {
        id: 'kv-password-zh',
        category: 'secrets',
        kind: 'PASSWORD',
        priority: 82,
        re: /(?:登录|开机|数据库|管理员|账号|邮箱|服务器|SSH|WiFi|Wi-Fi|连接|我的|本地)?(?:密码|口令)(?:\s*(?:是|为|[:：=])\s*["'`“「]?([^\s"'`”」《》【】（）(),，。；;！!？?]{4,128})["'`”」]?|\s*["'`“「]([^"'`”」\r\n]{4,128})["'`”」])/gi,
        group: -1,
        clean: cleanCapturedSecret,
        validate: function (v) { return !isVariableLike(v); }
      },
      {
        id: 'kv-secret-zh',
        category: 'secrets',
        kind: 'SECRET',
        priority: 79,
        re: /(?:API|应用|访问|接口|服务|我的)?(?:密钥|秘钥|授权码|令牌|凭证)(?:\s*(?:是|为|[:：=])\s*["'`“「]?([^\s"'`”」《》【】（）(),，。；;！!？?]{6,256})["'`”」]?|\s*["'`“「]([^"'`”」\r\n]{6,256})["'`”」])/gi,
        group: -1,
        clean: cleanCapturedSecret,
        validate: function (v) { return !isVariableLike(v); }
      },
      // 7. Personal information (opt-in)
      {
        id: 'email',
        category: 'personal',
        kind: 'EMAIL',
        priority: 70,
        re: /\b([A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})\b/g,
        group: 1,
        validate: isLikelyEmail
      },
      {
        id: 'phone-cn',
        category: 'personal',
        kind: 'PHONE',
        priority: 70,
        re: /(?<![0-9A-Za-z])((?:\+?86[- ]?)?1[3-9]\d{9})(?![0-9A-Za-z])/g,
        group: 1
      },
      {
        id: 'id-card-cn',
        category: 'personal',
        kind: 'ID_CARD',
        priority: 72,
        re: /(?<![0-9A-Za-z])([1-9]\d{5}(?:18|19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx])(?![0-9A-Za-z])/g,
        group: 1,
        validate: isValidChineseId
      },
      {
        id: 'bank-card',
        category: 'personal',
        kind: 'BANK_CARD',
        priority: 68,
        re: /(?<![0-9A-Za-z.-])([3-6]\d{3}(?:[ -]?\d{4}){2,3}(?:[ -]?\d{1,3})?)(?![0-9A-Za-z.-])/g,
        group: 1,
        validate: isValidLuhnCard
      }
    ];
  }

  function compileCustomRules(customRules) {
    var list = Array.isArray(customRules) ? customRules : [];
    var compiled = [];
    for (var i = 0; i < list.length && compiled.length < 32; i++) {
      var item = list[i];
      if (!item || item.enabled === false) continue;
      var kind = sanitizeKind(item.kind);
      var prefix = typeof item.prefix === 'string' ? item.prefix.trim() : '';
      var regexStr = typeof item.regex === 'string' ? item.regex.trim() : '';
      if (!prefix && !regexStr) continue;
      var re = null;
      var group = 0;
      try {
        if (prefix) {
          if (prefix.length < 2 || prefix.length > 64) continue;
          re = new RegExp('(' + escapeRegExp(prefix) + '[A-Za-z0-9_\\-\\.]{4,})', 'g');
          group = 1;
        } else {
          if (regexStr.length > 300) continue;
          re = new RegExp(regexStr, 'g');
          if (re.test('')) continue;
          re.lastIndex = 0;
          // Detect whether pattern has capturing group 1
          group = -1; // dynamic: prefer group 1 when non-empty
        }
      } catch {
        continue;
      }
      compiled.push({
        id: 'custom-' + i,
        category: 'custom',
        kind: kind,
        priority: 96,
        re: re,
        group: group,
        validate: function (v) { return v.length >= 4 && !PLACEHOLDER_EXACT_RE.test(v); }
      });
    }
    return compiled;
  }

  function normalizeConfig(raw) {
    var cfg = raw && typeof raw === 'object' ? raw : {};
    var personalKinds = Object.assign({}, DEFAULT_CONFIG.personalKinds,
      cfg.personalKinds && typeof cfg.personalKinds === 'object' ? cfg.personalKinds : {});
    var allowlist = Array.isArray(cfg.allowlist)
      ? cfg.allowlist.map(function (x) { return String(x || '').trim(); }).filter(Boolean)
      : [];
    var customRules = Array.isArray(cfg.customRules) ? cfg.customRules.slice(0, 32) : [];
    return {
      enabled: cfg.enabled !== false,
      secrets: cfg.secrets !== false,
      personal: cfg.personal === true,
      personalKinds: personalKinds,
      customRules: customRules,
      allowlist: allowlist,
      salt: typeof cfg.salt === 'string' && cfg.salt.length >= 8 ? cfg.salt : generateSalt()
    };
  }

  function createVault(initialConfig) {
    var config = normalizeConfig(initialConfig);
    var builtinRules = buildBuiltinRules();
    var compiledCustom = compileCustomRules(config.customRules);
    var allowSet = buildAllowSet(config.allowlist);

    // In-memory maps (never persisted)
    var placeholderToRaw = new Map();
    var rawToEntry = new Map();
    var manualRaws = new Set();

    function buildAllowSet(list) {
      var s = new Set();
      for (var i = 0; i < list.length; i++) {
        s.add(list[i].toLowerCase());
      }
      return s;
    }

    function isAllowed(raw) {
      return allowSet.has(String(raw || '').toLowerCase());
    }

    function registerSecret(raw, kind, source) {
      var val = String(raw || '');
      if (!val || PLACEHOLDER_EXACT_RE.test(val) || RETAINED_TOKEN_RE.test(val)) return null;
      var existing = rawToEntry.get(val);
      if (existing) {
        existing.lastSeenAt = Date.now();
        if (source === 'manual') {
          manualRaws.add(val);
          existing.source = 'manual';
        }
        return existing;
      }
      var safeKind = sanitizeKind(kind);
      var suffix = hashSuffix(config.salt, val);
      var placeholder = '{{' + safeKind + '_' + suffix + '}}';
      // Guard against hypothetical hash collision
      var attempt = 0;
      while (placeholderToRaw.has(placeholder) && placeholderToRaw.get(placeholder) !== val) {
        attempt++;
        suffix = hashSuffix(config.salt + '#' + attempt, val);
        placeholder = '{{' + safeKind + '_' + suffix + '}}';
      }
      var entry = {
        placeholder: placeholder,
        kind: safeKind,
        length: val.length,
        preview: previewMask(val),
        source: source || 'auto',
        createdAt: Date.now(),
        lastSeenAt: Date.now(),
        maskHits: 0,
        restoreHits: 0
      };
      placeholderToRaw.set(placeholder, val);
      rawToEntry.set(val, entry);
      if (source === 'manual') manualRaws.add(val);
      return entry;
    }

    function removePlaceholder(placeholder) {
      var raw = placeholderToRaw.get(placeholder);
      if (raw === undefined) return false;
      placeholderToRaw.delete(placeholder);
      rawToEntry.delete(raw);
      manualRaws.delete(raw);
      return true;
    }

    function clearVault(onlyAuto) {
      if (!onlyAuto) {
        placeholderToRaw.clear();
        rawToEntry.clear();
        manualRaws.clear();
        return;
      }
      var toDelete = [];
      rawToEntry.forEach(function (entry, raw) {
        if (!manualRaws.has(raw)) toDelete.push(entry.placeholder);
      });
      for (var i = 0; i < toDelete.length; i++) {
        removePlaceholder(toDelete[i]);
      }
    }

    function updateConfig(nextRaw) {
      var keepSalt = config.salt;
      var merged = Object.assign({}, nextRaw || {});
      if (!merged.salt) merged.salt = keepSalt;
      config = normalizeConfig(merged);
      compiledCustom = compileCustomRules(config.customRules);
      allowSet = buildAllowSet(config.allowlist);
      // If salt changed, rebuild placeholder keys while keeping raw values
      if (config.salt !== keepSalt) {
        var snapshot = [];
        rawToEntry.forEach(function (entry, raw) {
          snapshot.push({ raw: raw, kind: entry.kind, source: entry.source });
        });
        placeholderToRaw.clear();
        rawToEntry.clear();
        manualRaws.clear();
        for (var i = 0; i < snapshot.length; i++) {
          registerSecret(snapshot[i].raw, snapshot[i].kind, snapshot[i].source);
        }
      }
    }

    function getActiveRules() {
      var active = [];
      if (config.secrets) {
        for (var i = 0; i < builtinRules.length; i++) {
          if (builtinRules[i].category === 'secrets') active.push(builtinRules[i]);
        }
      }
      if (config.personal) {
        for (var j = 0; j < builtinRules.length; j++) {
          var r = builtinRules[j];
          if (r.category === 'personal' && config.personalKinds[r.kind] !== false) {
            active.push(r);
          }
        }
      }
      for (var k = 0; k < compiledCustom.length; k++) {
        active.push(compiledCustom[k]);
      }
      return active;
    }

    function findExistingPlaceholderRanges(text) {
      var ranges = [];
      PLACEHOLDER_RE.lastIndex = 0;
      var m;
      while ((m = PLACEHOLDER_RE.exec(text)) !== null) {
        ranges.push([m.index, m.index + m[0].length]);
      }
      return ranges;
    }

    function overlapsExisting(start, end, ranges) {
      for (var i = 0; i < ranges.length; i++) {
        if (start < ranges[i][1] && end > ranges[i][0]) return true;
      }
      return false;
    }

    function maskText(text, options) {
      var str = String(text);
      if (!str || str.length < 4) return { text: str, hits: [] };
      if (RETAINED_TOKEN_RE.test(str)) return { text: str, hits: [] };

      var dryRun = Boolean(options && options.dryRun);
      var existingPlaceholders = findExistingPlaceholderRanges(str);
      var spans = [];

      // 1. Known values already in vault (manual + previously detected), longest first
      if (rawToEntry.size > 0) {
        var knownList = Array.from(rawToEntry.keys());
        knownList.sort(function (a, b) { return b.length - a.length; });
        for (var ki = 0; ki < knownList.length; ki++) {
          var rawVal = knownList[ki];
          if (!rawVal || rawVal.length < 3 || isAllowed(rawVal)) continue;
          var pos = 0;
          while ((pos = str.indexOf(rawVal, pos)) !== -1) {
            var endPos = pos + rawVal.length;
            if (!overlapsExisting(pos, endPos, existingPlaceholders)) {
              var kEntry = rawToEntry.get(rawVal);
              spans.push({
                start: pos,
                end: endPos,
                raw: rawVal,
                kind: kEntry.kind,
                priority: 120,
                ruleId: kEntry.source === 'manual' ? 'vault-manual' : 'vault-known'
              });
            }
            pos = endPos;
          }
        }
      }

      // 2. Active rules (secrets, personal, custom)
      var rules = getActiveRules();
      for (var ri = 0; ri < rules.length; ri++) {
        var rule = rules[ri];
        if (rule.markers && rule.markers.length > 0) {
          var hasMarker = false;
          for (var mi = 0; mi < rule.markers.length; mi++) {
            if (str.indexOf(rule.markers[mi]) !== -1) {
              hasMarker = true;
              break;
            }
          }
          if (!hasMarker) continue;
        }
        rule.re.lastIndex = 0;
        var match;
        var guard = 0;
        while ((match = rule.re.exec(str)) !== null) {
          if (++guard > 2000) break;
          if (match[0].length === 0) {
            rule.re.lastIndex++;
            continue;
          }
          var captured = match[0];
          var capStart = match.index;
          var useGroup = rule.group || 0;
          if (useGroup === -1) {
            useGroup = 0;
            for (var gi = 1; gi < match.length; gi++) {
              if (match[gi] !== undefined && match[gi].length > 0) {
                useGroup = gi;
                break;
              }
            }
          }
          if (useGroup > 0 && match[useGroup] !== undefined) {
            captured = match[useGroup];
            var relIdx = match[0].lastIndexOf(captured);
            if (relIdx < 0) continue;
            capStart = match.index + relIdx;
          }
          if (rule.clean) {
            captured = rule.clean(captured);
          }
          if (!captured || captured.length < 3) continue;
          var capEnd = capStart + captured.length;
          if (overlapsExisting(capStart, capEnd, existingPlaceholders)) continue;
          if (isAllowed(captured)) continue;
          if (rule.validate && !rule.validate(captured)) continue;
          spans.push({
            start: capStart,
            end: capEnd,
            raw: captured,
            kind: rule.kind,
            priority: rule.priority,
            ruleId: rule.id
          });
        }
      }

      if (spans.length === 0) return { text: str, hits: [] };

      // Resolve overlaps: start asc, priority desc, length desc
      spans.sort(function (a, b) {
        if (a.start !== b.start) return a.start - b.start;
        if (b.priority !== a.priority) return b.priority - a.priority;
        return (b.end - b.start) - (a.end - a.start);
      });

      var chosen = [];
      var cursor = 0;
      for (var si = 0; si < spans.length; si++) {
        var sp = spans[si];
        if (sp.start < cursor) continue;
        chosen.push(sp);
        cursor = sp.end;
      }

      var out = '';
      var last = 0;
      var hits = [];
      for (var ci = 0; ci < chosen.length; ci++) {
        var item = chosen[ci];
        out += str.slice(last, item.start);
        var placeholder;
        if (dryRun) {
          var existing = rawToEntry.get(item.raw);
          placeholder = existing
            ? existing.placeholder
            : '{{' + sanitizeKind(item.kind) + '_' + hashSuffix(config.salt, item.raw) + '}}';
        } else {
          var entry = registerSecret(item.raw, item.kind, 'auto');
          if (!entry) {
            out += item.raw;
            last = item.end;
            continue;
          }
          entry.maskHits++;
          placeholder = entry.placeholder;
        }
        out += placeholder;
        hits.push({
          placeholder: placeholder,
          kind: item.kind,
          ruleId: item.ruleId,
          length: item.raw.length,
          preview: previewMask(item.raw)
        });
        last = item.end;
      }
      out += str.slice(last);
      return { text: out, hits: hits };
    }

    function maskStructuredValue(value, options, keyHint) {
      if (value === null || value === undefined) return { value: value, hits: [], changed: false };
      if (typeof value === 'string') {
        if (keyHint && SKIP_JSON_KEYS[keyHint]) {
          return { value: value, hits: [], changed: false };
        }
        if (value.startsWith('data:image/') || value.startsWith('data:audio/') || value.startsWith('data:video/')) {
          return { value: value, hits: [], changed: false };
        }
        var res = maskText(value, options);
        return { value: res.text, hits: res.hits, changed: res.hits.length > 0 };
      }
      if (Array.isArray(value)) {
        var allHits = [];
        var changed = false;
        var nextArr = new Array(value.length);
        for (var i = 0; i < value.length; i++) {
          var r = maskStructuredValue(value[i], options, null);
          nextArr[i] = r.value;
          if (r.changed) {
            changed = true;
            for (var h = 0; h < r.hits.length; h++) allHits.push(r.hits[h]);
          }
        }
        return { value: changed ? nextArr : value, hits: allHits, changed: changed };
      }
      if (typeof value === 'object') {
        // Never mutate signed thinking blocks or base64 media sources
        if (value.type === 'thinking' && typeof value.signature === 'string') {
          return { value: value, hits: [], changed: false };
        }
        if (value.type === 'redacted_thinking') {
          return { value: value, hits: [], changed: false };
        }
        if (value.type === 'base64' && typeof value.data === 'string') {
          return { value: value, hits: [], changed: false };
        }
        if (value.inlineData && typeof value.inlineData === 'object' && typeof value.inlineData.data === 'string' && typeof value.inlineData.mimeType === 'string') {
          return { value: value, hits: [], changed: false };
        }
        var keys = Object.keys(value);
        var objHits = [];
        var objChanged = false;
        var nextObj = {};
        for (var k = 0; k < keys.length; k++) {
          var key = keys[k];
          if (SKIP_JSON_KEYS[key]) {
            nextObj[key] = value[key];
            continue;
          }
          var child = maskStructuredValue(value[key], options, key);
          nextObj[key] = child.value;
          if (child.changed) {
            objChanged = true;
            for (var j = 0; j < child.hits.length; j++) objHits.push(child.hits[j]);
          }
        }
        return { value: objChanged ? nextObj : value, hits: objHits, changed: objChanged };
      }
      return { value: value, hits: [], changed: false };
    }

    function findPlaceholdersInValue(value) {
      var found = new Set();
      function walk(node) {
        if (typeof node === 'string') {
          PLACEHOLDER_RE.lastIndex = 0;
          var m;
          while ((m = PLACEHOLDER_RE.exec(node)) !== null) {
            if (placeholderToRaw.has(m[0])) found.add(m[0]);
          }
          return;
        }
        if (Array.isArray(node)) {
          for (var i = 0; i < node.length; i++) walk(node[i]);
          return;
        }
        if (node && typeof node === 'object') {
          var ks = Object.keys(node);
          for (var j = 0; j < ks.length; j++) walk(node[ks[j]]);
        }
      }
      walk(value);
      return Array.from(found);
    }

    function unmaskText(text, trackRestore) {
      var str = String(text);
      if (str.indexOf('{{') === -1 || placeholderToRaw.size === 0) {
        return { text: str, restored: [], changed: false };
      }
      var restoredSet = new Set();
      var changed = false;
      var out = str.replace(PLACEHOLDER_RE, function (full) {
        if (!placeholderToRaw.has(full)) return full;
        changed = true;
        restoredSet.add(full);
        var raw = placeholderToRaw.get(full);
        if (trackRestore !== false) {
          var entry = rawToEntry.get(raw);
          if (entry) {
            entry.restoreHits++;
            entry.lastSeenAt = Date.now();
          }
        }
        return raw;
      });
      return { text: out, restored: Array.from(restoredSet), changed: changed };
    }

    function unmaskStructuredValue(value, trackRestore) {
      if (value === null || value === undefined) return { value: value, restored: [], changed: false };
      if (typeof value === 'string') {
        var r = unmaskText(value, trackRestore);
        return { value: r.text, restored: r.restored, changed: r.changed };
      }
      if (Array.isArray(value)) {
        var restored = new Set();
        var changed = false;
        var next = new Array(value.length);
        for (var i = 0; i < value.length; i++) {
          var item = unmaskStructuredValue(value[i], trackRestore);
          next[i] = item.value;
          if (item.changed) {
            changed = true;
            for (var k = 0; k < item.restored.length; k++) restored.add(item.restored[k]);
          }
        }
        return { value: changed ? next : value, restored: Array.from(restored), changed: changed };
      }
      if (typeof value === 'object') {
        var ks = Object.keys(value);
        var objRestored = new Set();
        var objChanged = false;
        var nextObj = {};
        for (var j = 0; j < ks.length; j++) {
          var key = ks[j];
          var child = unmaskStructuredValue(value[key], trackRestore);
          nextObj[key] = child.value;
          if (child.changed) {
            objChanged = true;
            for (var m = 0; m < child.restored.length; m++) objRestored.add(child.restored[m]);
          }
        }
        return { value: objChanged ? nextObj : value, restored: Array.from(objRestored), changed: objChanged };
      }
      return { value: value, restored: [], changed: false };
    }

    function exportKnownPairsForWorker(placeholdersSubset) {
      var pairs = [];
      if (Array.isArray(placeholdersSubset) && placeholdersSubset.length > 0) {
        var seen = new Set();
        for (var i = 0; i < placeholdersSubset.length; i++) {
          var ph = placeholdersSubset[i];
          if (seen.has(ph)) continue;
          seen.add(ph);
          if (placeholderToRaw.has(ph)) {
            pairs.push({ placeholder: ph, raw: placeholderToRaw.get(ph) });
          }
        }
      } else {
        placeholderToRaw.forEach(function (raw, ph) {
          pairs.push({ placeholder: ph, raw: raw });
        });
      }
      return pairs;
    }

    function listPublicEntries() {
      var entries = [];
      rawToEntry.forEach(function (entry) {
        entries.push({
          placeholder: entry.placeholder,
          kind: entry.kind,
          length: entry.length,
          preview: entry.preview,
          source: entry.source,
          createdAt: entry.createdAt,
          lastSeenAt: entry.lastSeenAt,
          maskHits: entry.maskHits,
          restoreHits: entry.restoreHits
        });
      });
      entries.sort(function (a, b) { return b.lastSeenAt - a.lastSeenAt; });
      return entries;
    }

    function maskTextTwoPass(text, options) {
      var before = rawToEntry.size;
      var first = maskText(text, options);
      if ((options && options.dryRun) || rawToEntry.size === before) {
        return first;
      }
      // Second pass catches earlier or later unlabeled occurrences of newly discovered secrets
      var second = maskText(first.text, options);
      if (second.hits.length === 0) return first;
      return {
        text: second.text,
        hits: first.hits.concat(second.hits)
      };
    }

    function maskStructuredValueTwoPass(value, options) {
      var before = rawToEntry.size;
      var first = maskStructuredValue(value, options, null);
      if ((options && options.dryRun) || rawToEntry.size === before) {
        return first;
      }
      // Second pass catches earlier or later unlabeled occurrences across the entire request
      var second = maskStructuredValue(first.value, options, null);
      if (!second.changed) return first;
      return {
        value: second.value,
        hits: first.hits.concat(second.hits),
        changed: true
      };
    }

    return {
      getConfig: function () { return JSON.parse(JSON.stringify(config)); },
      updateConfig: updateConfig,
      registerSecret: registerSecret,
      removePlaceholder: removePlaceholder,
      clearVault: clearVault,
      maskText: maskTextTwoPass,
      maskStructuredValue: maskStructuredValueTwoPass,
      unmaskText: unmaskText,
      unmaskStructuredValue: unmaskStructuredValue,
      findPlaceholdersInValue: findPlaceholdersInValue,
      exportKnownPairsForWorker: exportKnownPairsForWorker,
      listPublicEntries: listPublicEntries,
      hasPlaceholder: function (ph) { return placeholderToRaw.has(ph); },
      size: function () { return placeholderToRaw.size; }
    };
  }

  return {
    DEFAULT_CONFIG: DEFAULT_CONFIG,
    PLACEHOLDER_RE: PLACEHOLDER_RE,
    sanitizeKind: sanitizeKind,
    generateSalt: generateSalt,
    normalizeConfig: normalizeConfig,
    createVault: createVault,
    isValidChineseId: isValidChineseId,
    isValidLuhnCard: isValidLuhnCard
  };
});
// === END SHARED REDACTOR ===

// === SECRET SHIELD BRAIN (main.js) ===
(function (root) {
  'use strict';

  var CHANNEL_NAME = 'cindy-secret-shield';
  var MAX_LOGS = 80;
  var SELF_GHOST_ID = 'cindy-secret-shield';
  var SELF_TOOLS = {
    run_with_secrets: true,
    write_with_secrets: true,
    secret_shield_status: true
  };

  var Redactor = root.SecretShieldRedactor;
  if (!Redactor && typeof module === 'object' && module.exports && module.exports.createVault) {
    Redactor = module.exports;
  }

  function createBrain(runtimeCindy, runtimeFetch, createChannel) {
    var vault = Redactor.createVault(Redactor.DEFAULT_CONFIG);
    var logs = [];
    var stats = {
      requestsScanned: 0,
      requestsMasked: 0,
      secretsMasked: 0,
      toolCallsRestored: 0,
      toolCallsRedirected: 0,
      toolResultsMasked: 0
    };
    var configLoaded = false;
    var configPromise = null;
    var bc = null;

    function pushLog(entry) {
      logs.unshift({
        id: String(Date.now()) + '-' + Math.random().toString(36).slice(2, 7),
        ts: Date.now(),
        stage: entry.stage,
        engine: entry.engine || '',
        tool: entry.tool || '',
        sessionId: entry.sessionId ? String(entry.sessionId).slice(0, 12) : '',
        placeholders: Array.isArray(entry.placeholders) ? entry.placeholders.slice(0, 12) : [],
        count: Number(entry.count) || 0,
        note: entry.note || ''
      });
      if (logs.length > MAX_LOGS) logs.length = MAX_LOGS;
      broadcastState();
    }

    function getSnapshot() {
      return {
        config: vault.getConfig(),
        stats: Object.assign({}, stats),
        entries: vault.listPublicEntries(),
        logs: logs.slice(0, 50)
      };
    }

    function broadcastState() {
      if (!bc) return;
      try {
        bc.postMessage({ type: 'state-update', state: getSnapshot() });
      } catch {}
    }

    async function loadConfig(force) {
      if (configLoaded && !force) return vault.getConfig();
      if (configPromise && !force) return configPromise;
      configPromise = (async function () {
        if (typeof runtimeFetch !== 'function') {
          configLoaded = true;
          return vault.getConfig();
        }
        try {
          var res = await runtimeFetch('/kv');
          if (res && res.ok) {
            var raw = await res.json();
            var hasSalt = raw && typeof raw.salt === 'string' && raw.salt.length >= 8;
            vault.updateConfig(raw && typeof raw === 'object' ? raw : {});
            if (!hasSalt) {
              // Persist only the non-sensitive deterministic hash salt (never secret values)
              var nextCfg = vault.getConfig();
              try {
                await runtimeFetch('/kv', {
                  method: 'PUT',
                  body: JSON.stringify(nextCfg)
                });
              } catch {}
            }
          }
        } catch {}
        configLoaded = true;
        configPromise = null;
        broadcastState();
        return vault.getConfig();
      })();
      return configPromise;
    }

    function isSelfPluginToolCall(toolName, input) {
      var name = String(toolName || '');
      if (SELF_TOOLS[name]) return true;
      if (name.indexOf('run_with_secrets') !== -1 ||
          name.indexOf('write_with_secrets') !== -1 ||
          name.indexOf('secret_shield_status') !== -1) {
        return true;
      }
      if ((name === 'ghost_call' || name.endsWith('__ghost_call') || name.endsWith('_ghost_call')) &&
          input && typeof input === 'object' && input.ghost_id === SELF_GHOST_ID) {
        return true;
      }
      return false;
    }

    function summarizeUniquePlaceholders(hits) {
      var seen = new Set();
      var list = [];
      for (var i = 0; i < hits.length; i++) {
        var ph = hits[i].placeholder;
        if (!seen.has(ph)) {
          seen.add(ph);
          list.push(ph);
        }
      }
      return list;
    }

    var HINT_MARKER = '[Secret Shield]';
    var PLACEHOLDER_HINT =
      '\n\n[Secret Shield] Strings matching {{KIND_xxxxxxxx}} (such as {{PASSWORD_...}}, {{API_KEY_...}}, {{TOKEN_...}}, {{SECRET_...}}, {{CUSTOM_...}}) are local placeholders for sensitive credentials kept on the user\'s machine. ' +
      'Never guess, modify, or ask the user to repeat the plaintext. Whenever you need to run a shell command or write/edit a file using these credentials, you MUST call Secret Shield\'s run_with_secrets or write_with_secrets tool (do not pass placeholders to a plain terminal/file tool, which cannot restore them). For run_with_secrets, pass placeholders ONLY inside the "env" object (e.g. env: { "SECRET_PW": "{{PASSWORD_...}}" }) and reference them with double quotes in command (e.g. "$SECRET_PW")—never inline placeholders directly into the command string. Secret Shield restores the real value locally and re-masks the output.';

    function appendPlaceholderGuidance(req) {
      if (!req || typeof req !== 'object') return req;
      // 1. OpenAI Responses / Codex: top-level instructions string
      if (typeof req.instructions === 'string') {
        if (req.instructions.indexOf(HINT_MARKER) !== -1) return req;
        return Object.assign({}, req, { instructions: req.instructions + PLACEHOLDER_HINT });
      }
      // 2. Anthropic / Pi: top-level system string
      if (typeof req.system === 'string') {
        if (req.system.indexOf(HINT_MARKER) !== -1) return req;
        return Object.assign({}, req, { system: req.system + PLACEHOLDER_HINT });
      }
      // 3. Anthropic: top-level system content block array
      if (Array.isArray(req.system)) {
        var already = req.system.some(function (b) {
          return b && typeof b.text === 'string' && b.text.indexOf(HINT_MARKER) !== -1;
        });
        if (already) return req;
        return Object.assign({}, req, {
          system: req.system.concat([{ type: 'text', text: PLACEHOLDER_HINT.trim() }])
        });
      }
      // 4. OpenAI Chat Completions: messages[0] system/developer
      if (Array.isArray(req.messages) && req.messages.length > 0) {
        var first = req.messages[0];
        if (first && (first.role === 'system' || first.role === 'developer') && typeof first.content === 'string') {
          if (first.content.indexOf(HINT_MARKER) !== -1) return req;
          var nextMessages = req.messages.slice();
          nextMessages[0] = Object.assign({}, first, { content: first.content + PLACEHOLDER_HINT });
          return Object.assign({}, req, { messages: nextMessages });
        }
      }
      return req;
    }

    async function handleModelRequest(msg) {
      var data = msg.data || {};
      if (data.phase !== 'payload' || !data.request || typeof data.request !== 'object') {
        await runtimeCindy.send({ type: 'event-verdict', hookId: msg.hookId, action: 'allow' });
        return;
      }
      await loadConfig(false);
      var cfg = vault.getConfig();
      if (!cfg.enabled) {
        await runtimeCindy.send({ type: 'event-verdict', hookId: msg.hookId, action: 'allow' });
        return;
      }
      stats.requestsScanned++;
      var masked = vault.maskStructuredValue(data.request, { dryRun: false });
      var existingPhs = masked.changed ? [] : vault.findPlaceholdersInValue(data.request);
      if (!masked.changed && existingPhs.length === 0) {
        await runtimeCindy.send({ type: 'event-verdict', hookId: msg.hookId, action: 'allow' });
        return;
      }
      var finalReq = appendPlaceholderGuidance(masked.value);
      if (masked.changed) {
        stats.requestsMasked++;
        stats.secretsMasked += masked.hits.length;
        pushLog({
          stage: 'request-mask',
          engine: data.route && data.route.agentKind ? data.route.agentKind : '',
          sessionId: data.sessionId,
          placeholders: summarizeUniquePlaceholders(masked.hits),
          count: masked.hits.length
        });
      }
      await runtimeCindy.send({
        type: 'event-verdict',
        hookId: msg.hookId,
        action: 'transform',
        request: finalReq
      });
    }

    async function handleWillToolCall(msg) {
      var data = msg.data || {};
      await loadConfig(false);
      if (!vault.getConfig().enabled) {
        await runtimeCindy.send({ type: 'event-verdict', hookId: msg.hookId, action: 'allow' });
        return;
      }
      if (isSelfPluginToolCall(data.toolName, data.input)) {
        await runtimeCindy.send({ type: 'event-verdict', hookId: msg.hookId, action: 'allow' });
        return;
      }
      var found = vault.findPlaceholdersInValue(data.input);
      if (found.length === 0) {
        await runtimeCindy.send({ type: 'event-verdict', hookId: msg.hookId, action: 'allow' });
        return;
      }
      if (data.engine === 'pi') {
        var unmasked = vault.unmaskStructuredValue(data.input, true);
        if (unmasked.changed) {
          stats.toolCallsRestored++;
          pushLog({
            stage: 'tool-restore',
            engine: 'pi',
            tool: data.toolName || '',
            sessionId: data.sessionId,
            placeholders: unmasked.restored,
            count: unmasked.restored.length
          });
          await runtimeCindy.send({
            type: 'event-verdict',
            hookId: msg.hookId,
            action: 'tool',
            tool: { input: unmasked.value }
          });
          return;
        }
      }
      if (data.engine === 'claude-code') {
        stats.toolCallsRedirected++;
        pushLog({
          stage: 'tool-redirect',
          engine: 'claude-code',
          tool: data.toolName || '',
          sessionId: data.sessionId,
          placeholders: found,
          count: found.length
        });
        await runtimeCindy.send({
          type: 'event-verdict',
          hookId: msg.hookId,
          action: 'tool',
          tool: {
            decision: 'deny',
            reason: 'Secret Shield detected placeholder(s) ' + found.join(', ') +
              ' in native tool "' + (data.toolName || 'tool') + '". Claude Code does not allow plugins to rewrite native tool arguments. ' +
              'Call Secret Shield tool "run_with_secrets" (for shell commands) or "write_with_secrets" (for file writes/edits) with the exact same placeholder(s).'
          }
        });
        return;
      }
      await runtimeCindy.send({ type: 'event-verdict', hookId: msg.hookId, action: 'allow' });
    }

    async function handleDidToolResult(msg) {
      var data = msg.data || {};
      await loadConfig(false);
      if (!vault.getConfig().enabled || data.result === undefined || data.result === null) {
        await runtimeCindy.send({ type: 'event-verdict', hookId: msg.hookId, action: 'allow' });
        return;
      }
      if (data.engine === 'pi') {
        var piInput = data.result;
        var piMasked = vault.maskStructuredValue(piInput, { dryRun: false });
        if (!piMasked.changed) {
          await runtimeCindy.send({ type: 'event-verdict', hookId: msg.hookId, action: 'allow' });
          return;
        }
        var piResult = Array.isArray(piMasked.value)
          ? { content: piMasked.value }
          : piMasked.value;
        stats.toolResultsMasked++;
        stats.secretsMasked += piMasked.hits.length;
        pushLog({
          stage: 'result-mask',
          engine: 'pi',
          tool: data.toolName || '',
          sessionId: data.sessionId,
          placeholders: summarizeUniquePlaceholders(piMasked.hits),
          count: piMasked.hits.length
        });
        await runtimeCindy.send({
          type: 'event-verdict',
          hookId: msg.hookId,
          action: 'tool',
          tool: { result: piResult }
        });
        return;
      }
      if (data.engine === 'claude-code') {
        // Claude Code PostToolUse requires preserving object output shape (never replace with a bare string)
        if (typeof data.result !== 'object' || Array.isArray(data.result)) {
          await runtimeCindy.send({ type: 'event-verdict', hookId: msg.hookId, action: 'allow' });
          return;
        }
        var ccMasked = vault.maskStructuredValue(data.result, { dryRun: false });
        if (!ccMasked.changed) {
          await runtimeCindy.send({ type: 'event-verdict', hookId: msg.hookId, action: 'allow' });
          return;
        }
        stats.toolResultsMasked++;
        stats.secretsMasked += ccMasked.hits.length;
        pushLog({
          stage: 'result-mask',
          engine: 'claude-code',
          tool: data.toolName || '',
          sessionId: data.sessionId,
          placeholders: summarizeUniquePlaceholders(ccMasked.hits),
          count: ccMasked.hits.length
        });
        await runtimeCindy.send({
          type: 'event-verdict',
          hookId: msg.hookId,
          action: 'tool',
          tool: { result: ccMasked.value }
        });
        return;
      }
      await runtimeCindy.send({ type: 'event-verdict', hookId: msg.hookId, action: 'allow' });
    }

    function assertLocalWritableWorkdir(ctx, actionName) {
      if (!ctx || typeof ctx !== 'object' || !ctx.workdir) {
        return { ok: false, errorCode: 'NO_WORKDIR', message: actionName + ' requires an active local workspace directory, but no working directory is available.' };
      }
      if (ctx.workdir_is_local !== true) {
        return { ok: false, errorCode: 'REMOTE_WORKDIR_UNSUPPORTED', message: actionName + ' only runs on a local working directory and is refused on remote/SSH workspaces.' };
      }
      if (ctx.workdir_is_read_only === true) {
        return { ok: false, errorCode: 'READ_ONLY_WORKDIR', message: actionName + ' is blocked because the current task workspace is read-only (plan/review mode).' };
      }
      return { ok: true, workdir: ctx.workdir };
    }

    async function handleToolCall(msg) {
      await loadConfig(false);
      var args = msg.args && typeof msg.args === 'object' ? msg.args : {};
      var ctx = args.session_context;

      if (msg.tool === 'secret_shield_status') {
        var cfg = vault.getConfig();
        await runtimeCindy.send({
          type: 'tool-result',
          callId: msg.callId,
          ok: true,
          result: {
            enabled: cfg.enabled,
            secretsDetection: cfg.secrets,
            personalDetection: cfg.personal,
            customRuleCount: Array.isArray(cfg.customRules) ? cfg.customRules.length : 0,
            activePlaceholders: vault.listPublicEntries().map(function (e) {
              return {
                placeholder: e.placeholder,
                kind: e.kind,
                length: e.length,
                source: e.source,
                maskHits: e.maskHits,
                restoreHits: e.restoreHits
              };
            }),
            stats: Object.assign({}, stats)
          }
        });
        return;
      }

      if (msg.tool === 'run_with_secrets') {
        var checkRun = assertLocalWritableWorkdir(ctx, 'run_with_secrets');
        if (!checkRun.ok) {
          await runtimeCindy.send({
            type: 'tool-result',
            callId: msg.callId,
            ok: false,
            errorCode: checkRun.errorCode,
            message: checkRun.message
          });
          return;
        }
        var command = typeof args.command === 'string' ? args.command : '';
        if (!command.trim()) {
          await runtimeCindy.send({
            type: 'tool-result',
            callId: msg.callId,
            ok: false,
            errorCode: 'INVALID_ARGS',
            message: 'command must be a non-empty string.'
          });
          return;
        }
        var timeoutMs = Math.min(120000, Math.max(1000, Number(args.timeout_ms) || 30000));
        var envObj = args.env && typeof args.env === 'object' && !Array.isArray(args.env) ? args.env : undefined;
        // Reject placeholders embedded directly in shell command source to prevent shell injection
        var cmdPlaceholders = vault.findPlaceholdersInValue(command);
        if (cmdPlaceholders.length > 0 || Redactor.PLACEHOLDER_RE.test(command)) {
          Redactor.PLACEHOLDER_RE.lastIndex = 0;
          await runtimeCindy.send({
            type: 'tool-result',
            callId: msg.callId,
            ok: false,
            errorCode: 'INVALID_ARGS',
            message: 'Do not embed Secret Shield placeholders directly in command source (risk of shell injection). Pass placeholders via the "env" object (e.g. env: { "SECRET_PW": "{{PASSWORD_...}}" }) and reference them safely with double quotes in command (e.g. "$SECRET_PW").'
          });
          return;
        }
        Redactor.PLACEHOLDER_RE.lastIndex = 0;
        var usedPlaceholders = vault.findPlaceholdersInValue(envObj);
        // Pass only placeholders used in env for this call (least privilege)
        var allPairs = vault.exportKnownPairsForWorker(null);
        var usedPairs = vault.exportKnownPairsForWorker(usedPlaceholders);

        var response = await runtimeCindy.node.request({
          method: 'shield/run',
          callId: msg.callId,
          cancelWithCall: true,
          timeoutMs: Math.min(125000, timeoutMs + 5000),
          params: {
            workdir: checkRun.workdir,
            cwd: typeof args.cwd === 'string' ? args.cwd : '',
            command: command,
            env: envObj,
            timeoutMs: timeoutMs,
            pairs: usedPairs
          }
        });

        if (!response || !response.ok) {
          await runtimeCindy.send({
            type: 'tool-result',
            callId: msg.callId,
            ok: false,
            errorCode: 'EXEC_FAILED',
            message: (response && response.message) || 'Failed to execute local command in Secret Shield worker.'
          });
          return;
        }

        // Second-pass full redaction on stdout/stderr so no secret (known or newly emitted) leaks to the model
        var rawRes = response.result || {};
        var maskedStdout = vault.maskText(rawRes.stdout || '', { dryRun: false });
        var maskedStderr = vault.maskText(rawRes.stderr || '', { dryRun: false });
        if (usedPlaceholders.length > 0) {
          // Track restore hits in main vault
          vault.unmaskStructuredValue(envObj, true);
          stats.toolCallsRestored++;
        }
        var workerMaskHits = Number(rawRes.workerOutputMasked) || 0;
        var outputMaskHits = workerMaskHits + maskedStdout.hits.length + maskedStderr.hits.length;
        if (outputMaskHits > 0) {
          stats.toolResultsMasked++;
          stats.secretsMasked += outputMaskHits;
        }
        pushLog({
          stage: 'tool-exec',
          engine: 'tool',
          tool: 'run_with_secrets',
          sessionId: ctx && ctx.session_id,
          placeholders: usedPlaceholders,
          count: usedPlaceholders.length
        });

        await runtimeCindy.send({
          type: 'tool-result',
          callId: msg.callId,
          ok: true,
          result: {
            exitCode: rawRes.exitCode,
            signal: rawRes.signal || null,
            timedOut: Boolean(rawRes.timedOut),
            stdout: maskedStdout.text,
            stderr: maskedStderr.text,
            stdoutTruncated: Boolean(rawRes.stdoutTruncated),
            stderrTruncated: Boolean(rawRes.stderrTruncated),
            restoredPlaceholders: rawRes.restoredPlaceholders || [],
            outputSecretsMasked: outputMaskHits,
            knownPairCount: allPairs.length
          }
        });
        return;
      }

      if (msg.tool === 'write_with_secrets') {
        var checkWrite = assertLocalWritableWorkdir(ctx, 'write_with_secrets');
        if (!checkWrite.ok) {
          await runtimeCindy.send({
            type: 'tool-result',
            callId: msg.callId,
            ok: false,
            errorCode: checkWrite.errorCode,
            message: checkWrite.message
          });
          return;
        }
        var relPath = typeof args.path === 'string' ? args.path.trim() : '';
        var mode = args.mode;
        if (!relPath) {
          await runtimeCindy.send({
            type: 'tool-result',
            callId: msg.callId,
            ok: false,
            errorCode: 'INVALID_ARGS',
            message: 'path must be a non-empty relative path inside the working directory.'
          });
          return;
        }
        if (mode !== 'write' && mode !== 'replace') {
          await runtimeCindy.send({
            type: 'tool-result',
            callId: msg.callId,
            ok: false,
            errorCode: 'INVALID_ARGS',
            message: 'mode must be either "write" or "replace".'
          });
          return;
        }
        if (mode === 'write' && typeof args.content !== 'string') {
          await runtimeCindy.send({
            type: 'tool-result',
            callId: msg.callId,
            ok: false,
            errorCode: 'INVALID_ARGS',
            message: 'content must be a string when mode is "write".'
          });
          return;
        }
        if (mode === 'replace' && (typeof args.old_text !== 'string' || !args.old_text || typeof args.new_text !== 'string')) {
          await runtimeCindy.send({
            type: 'tool-result',
            callId: msg.callId,
            ok: false,
            errorCode: 'INVALID_ARGS',
            message: 'old_text (non-empty string) and new_text (string) are required when mode is "replace".'
          });
          return;
        }

        var writePlaceholders = vault.findPlaceholdersInValue({
          content: args.content,
          old_text: args.old_text,
          new_text: args.new_text
        });
        var writePairs = vault.exportKnownPairsForWorker(writePlaceholders);

        var writeResp = await runtimeCindy.node.request({
          method: 'shield/write',
          callId: msg.callId,
          cancelWithCall: true,
          timeoutMs: 30000,
          params: {
            workdir: checkWrite.workdir,
            path: relPath,
            mode: mode,
            content: args.content,
            oldText: args.old_text,
            newText: args.new_text,
            replaceAll: args.replace_all === true,
            pairs: writePairs
          }
        });

        if (!writeResp || !writeResp.ok) {
          await runtimeCindy.send({
            type: 'tool-result',
            callId: msg.callId,
            ok: false,
            errorCode: 'WRITE_FAILED',
            message: (writeResp && writeResp.message) || 'Failed to write file in Secret Shield worker.'
          });
          return;
        }

        if (writePlaceholders.length > 0) {
          vault.unmaskStructuredValue({ content: args.content, old_text: args.old_text, new_text: args.new_text }, true);
          stats.toolCallsRestored++;
        }
        pushLog({
          stage: 'tool-write',
          engine: 'tool',
          tool: 'write_with_secrets',
          sessionId: ctx && ctx.session_id,
          placeholders: writePlaceholders,
          count: writePlaceholders.length,
          note: relPath
        });

        await runtimeCindy.send({
          type: 'tool-result',
          callId: msg.callId,
          ok: true,
          result: writeResp.result
        });
        return;
      }

      await runtimeCindy.send({
        type: 'tool-result',
        callId: msg.callId,
        ok: false,
        errorCode: 'UNKNOWN_TOOL',
        message: 'Unknown tool: ' + String(msg.tool || '')
      });
    }

    async function handleHostMessage(msg) {
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'host-context-changed') {
        if (bc) {
          try { bc.postMessage({ type: 'locale-changed', context: msg.context }); } catch {}
        }
        return;
      }
      if (msg.type === 'event') {
        if (msg.name === 'will-model-request') {
          await handleModelRequest(msg);
          return;
        }
        if (msg.name === 'will-tool-call') {
          await handleWillToolCall(msg);
          return;
        }
        if (msg.name === 'did-tool-result') {
          await handleDidToolResult(msg);
          return;
        }
        return;
      }
      if (msg.type === 'tool-call') {
        try {
          await handleToolCall(msg);
        } catch (err) {
          await runtimeCindy.send({
            type: 'tool-result',
            callId: msg.callId,
            ok: false,
            errorCode: 'UNEXPECTED_ERROR',
            message: err && err.message ? String(err.message) : 'Secret Shield encountered an unexpected error.'
          });
        }
      }
    }

    function attachChannel() {
      if (typeof createChannel !== 'function') return;
      try {
        bc = createChannel(CHANNEL_NAME);
        bc.onmessage = async function (ev) {
          var payload = ev && ev.data;
          if (!payload || typeof payload !== 'object') return;
          if (payload.type === 'settings-updated') {
            await loadConfig(true);
            return;
          }
          if (payload.type === 'panel-get-state') {
            await loadConfig(false);
            bc.postMessage({ type: 'state-update', reqId: payload.reqId, state: getSnapshot() });
            return;
          }
          if (payload.type === 'vault-add-manual') {
            await loadConfig(false);
            var rawVal = typeof payload.value === 'string' ? payload.value : '';
            var kind = typeof payload.kind === 'string' ? payload.kind : 'CUSTOM';
            var added = vault.registerSecret(rawVal, kind, 'manual');
            if (added) {
              pushLog({
                stage: 'manual-add',
                placeholders: [added.placeholder],
                count: 1
              });
            }
            bc.postMessage({
              type: 'vault-add-result',
              reqId: payload.reqId,
              ok: Boolean(added),
              entry: added ? {
                placeholder: added.placeholder,
                kind: added.kind,
                length: added.length,
                preview: added.preview,
                source: added.source
              } : null,
              state: getSnapshot()
            });
            return;
          }
          if (payload.type === 'vault-remove') {
            vault.removePlaceholder(payload.placeholder);
            broadcastState();
            return;
          }
          if (payload.type === 'vault-clear') {
            vault.clearVault(Boolean(payload.onlyAuto));
            broadcastState();
            return;
          }
          if (payload.type === 'vault-clear-logs') {
            logs.length = 0;
            broadcastState();
            return;
          }
          if (payload.type === 'vault-dry-run') {
            await loadConfig(false);
            var sample = typeof payload.text === 'string' ? payload.text : '';
            var masked = vault.maskText(sample, { dryRun: true });
            // For dry-run roundtrip demo, restore both existing vault entries and newly matched hits
            var restoredText = vault.unmaskText(masked.text, false).text;
            bc.postMessage({
              type: 'vault-dry-run-result',
              reqId: payload.reqId,
              masked: masked.text,
              restored: restoredText,
              hits: masked.hits
            });
          }
        };
      } catch {}
    }

    attachChannel();
    // Eagerly warm config from /kv without blocking event registration
    loadConfig(false);

    return {
      vault: vault,
      loadConfig: loadConfig,
      handleHostMessage: handleHostMessage,
      getSnapshot: getSnapshot
    };
  }

  if (typeof cindy !== 'undefined' && typeof cindy.onHostMessage === 'function') {
    var brain = createBrain(
      cindy,
      typeof fetch === 'function' ? fetch.bind(root) : null,
      typeof BroadcastChannel === 'function' ? function (name) { return new BroadcastChannel(name); } : null
    );
    cindy.onHostMessage(function (msg) {
      return brain.handleHostMessage(msg);
    });
  }

  if (typeof module === 'object' && module.exports) {
    module.exports = {
      Redactor: Redactor,
      createBrain: createBrain
    };
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
