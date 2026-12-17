'use strict';

const HOME_SYNONYMS = new Set(['home', '家', '自宅', '집']);
const WORK_SYNONYMS = new Set(['work', '公司', '勤務先', '직장']);

function normalizeSavedPlaces(kv) {
  if (!kv || typeof kv !== 'object' || Array.isArray(kv)) return [];
  const out = [];
  const seen = new Set();
  const push = (name, address) => {
    const n = typeof name === 'string' ? name.trim() : '';
    const a = typeof address === 'string' ? address.trim() : '';
    if (!n || !a || n.length > 32 || a.length > 120) return;
    const key = n.toLowerCase();
    if (seen.has(key) || out.length >= 20) return;
    seen.add(key);
    out.push({ name: n, address: a });
  };
  if (Array.isArray(kv.places)) {
    for (const item of kv.places) {
      if (item && typeof item === 'object') push(item.name, item.address);
    }
  } else {
    if (typeof kv.home === 'string') push('家', kv.home);
    if (typeof kv.work === 'string') push('公司', kv.work);
  }
  return out;
}

function matchSavedPlace(places, rawAlias) {
  const alias = rawAlias.trim();
  const lower = alias.toLowerCase();
  const exact = places.find(p => p.name.toLowerCase() === lower);
  if (exact) return exact;
  if (HOME_SYNONYMS.has(lower)) {
    return places.find(p => HOME_SYNONYMS.has(p.name.toLowerCase())) || null;
  }
  if (WORK_SYNONYMS.has(lower)) {
    return places.find(p => WORK_SYNONYMS.has(p.name.toLowerCase())) || null;
  }
  return null;
}

function extractRequestedAliases(args) {
  const candidates = [
    args.center,
    args.origin,
    args.destination,
    args.location,
    ...(Array.isArray(args.origins) ? args.origins : []),
    ...(Array.isArray(args.candidates) ? args.candidates : []),
  ];
  const aliases = [];
  const seen = new Set();
  for (const item of candidates) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed.startsWith('@') || trimmed.length < 2 || trimmed.length > 33) continue;
    const name = trimmed.slice(1).trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    aliases.push(name);
  }
  return aliases;
}

async function readSavedPlaces() {
  const kvRes = await fetch('/kv');
  if (!kvRes.ok) throw new Error('SETTINGS_UNAVAILABLE');
  const kv = await kvRes.json();
  return normalizeSavedPlaces(kv);
}

async function isKeyConfigured() {
  try {
    const res = await fetch('/secrets');
    if (!res.ok) return null;
    const list = await res.json();
    if (!Array.isArray(list)) return null;
    return list.some(item => item && item.key === 'amap_key' && item.saved === true);
  } catch {
    return null;
  }
}

cindy.onHostMessage(async msg => {
  if (!msg || msg.type !== 'tool-call') return;
  const reply = data => cindy.send({ type: 'tool-result', callId: msg.callId, ...data });
  try {
    if (msg.tool === 'saved_places') {
      try {
        const places = await readSavedPlaces();
        return reply({ ok: true, result: { places } });
      } catch {
        return reply({
          ok: false,
          errorCode: 'SETTINGS_UNAVAILABLE',
          message: 'Failed to read saved places from plugin settings.',
        });
      }
    }

    const configured = await isKeyConfigured();
    if (configured === false) {
      return reply({
        ok: false,
        errorCode: 'KEY_REQUIRED',
        message: '尚未配置高德 Web 服务密钥，请通过配置卡或在「插件 → 高德地图」设置页保存后再试。',
      });
    }

    const args = msg.args && typeof msg.args === 'object' && !Array.isArray(msg.args) ? msg.args : {};
    const saved = {};
    let availablePlaces = [];
    const aliases = extractRequestedAliases(args);
    if (aliases.length > 0) {
      let places;
      try {
        places = await readSavedPlaces();
      } catch {
        return reply({
          ok: false,
          errorCode: 'SETTINGS_UNAVAILABLE',
          message: 'Failed to read saved places from plugin settings.',
        });
      }
      availablePlaces = places.map(p => p.name);
      for (const alias of aliases) {
        const matched = matchSavedPlace(places, alias);
        if (matched) saved[alias] = matched.address;
      }
    }

    const response = await cindy.node.request({
      method: 'amap/query',
      callId: msg.callId,
      cancelWithCall: true,
      params: { tool: msg.tool, args, saved, availablePlaces },
      timeoutMs: 45000,
    });

    if (!response || !response.ok || !response.result) {
      if (response && response.errorCode === 'CANCELLED') {
        return reply({
          ok: false,
          errorCode: 'CANCELLED',
          message: response.message || 'Amap query was cancelled.',
        });
      }
      if (response && response.errorCode === 'PERMISSION_DENIED') {
        return reply({
          ok: false,
          errorCode: 'KEY_REQUIRED',
          message: response.message || 'Configure the Amap Web Service key in plugin settings.',
        });
      }
      return reply({
        ok: false,
        errorCode: (response && response.errorCode) || 'AMAP_UNAVAILABLE',
        message: (response && response.message) || 'Check the Amap Web Service key in plugin settings and retry.',
      });
    }

    const result = response.result;
    if (
      result.error &&
      !result.choices &&
      !result.incomplete &&
      !result.unavailable &&
      !result.available_places
    ) {
      return reply({ ok: false, errorCode: result.error, message: result.message });
    }
    return reply({ ok: true, result });
  } catch {
    return reply({
      ok: false,
      errorCode: 'AMAP_UNAVAILABLE',
      message: 'Check the Amap Web Service key in plugin settings and retry.',
    });
  }
});
