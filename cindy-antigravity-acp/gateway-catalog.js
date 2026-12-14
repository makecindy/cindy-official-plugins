'use strict';

const { needsHttpConsent } = require('./gateway-account.js');
const { createHash } = require('node:crypto');
const MAX_AGE_MS = 60_000;
const DISPLAY_TTL_MS = 24 * 60 * 60_000;

function catalogId(dir) {
  return createHash('sha256').update(dir).digest('hex');
}

function capabilities(catalog) {
  return Array.isArray(catalog) ? { models: catalog } : {
    models: catalog.models, modes: catalog.modes, defaultMode: catalog.defaultMode,
  };
}

function createGatewayCatalog(accounts, managed, probe, notify, now = Date.now) {
  const entries = new Map();
  const pending = new Map();
  const invalid = new Set();

  function current(dir, entry) {
    try {
      return now() - entry.at < MAX_AGE_MS && accounts.revision(dir) === entry.revision;
    } catch {
      return false;
    }
  }

  function enrolled(dir, catalog) {
    const data = capabilities(catalog);
    if (!data.models.length) invalid.add(catalogId(dir));
    else invalid.delete(catalogId(dir));
    pending.delete(dir);
    entries.delete(dir);
    if (data.models.length) entries.set(dir, { ...data, at: now(), revision: accounts.revision(dir) });
    notify();
  }

  function status(dir) {
    if (pending.has(dir)) return pending.get(dir);
    const run = Promise.resolve().then(async () => {
      if (pending.get(dir) !== run) return null;
      const previous = entries.get(dir);
      if (previous && !current(dir, previous)) entries.delete(dir);
      if (managed()) {
        entries.delete(dir);
        invalid.add(catalogId(dir));
        const profile = await accounts.load(dir);
        return profile && !needsHttpConsent(profile) ? accounts.accountStatus(profile, true, []) : { state: 'signed-out' };
      }
      const cached = entries.get(dir);
      if (cached?.status) return cached.status;
      const revision = accounts.revision(dir);
      invalid.add(catalogId(dir));
      let profile;
      try { profile = await accounts.load(dir); }
      catch {
        if (pending.get(dir) !== run) return null;
        entries.delete(dir);
        return { state: 'signed-out' };
      }
      if (pending.get(dir) !== run || managed()) return null;
      if (!profile || needsHttpConsent(profile)) return { state: 'signed-out' };
      const data = capabilities(cached || await probe(dir, profile));
      if (pending.get(dir) !== run || revision !== accounts.revision(dir) || managed() || !data.models.length) return null;
      const result = accounts.accountStatus(profile, false, data.models.map(model => model.id));
      entries.set(dir, { revision, ...data, status: result, at: cached?.at ?? now() });
      invalid.delete(catalogId(dir));
      if (!cached) notify();
      return result;
    }).catch(() => {
      if (pending.get(dir) === run) {
        entries.delete(dir);
        invalid.add(catalogId(dir));
      }
      return null;
    }).finally(() => {
      if (pending.get(dir) === run) pending.delete(dir);
    });
    pending.set(dir, run);
    return run;
  }

  function merge(result, saved) {
    if (managed()) return result;
    const catalogs = new Map();
    if (Array.isArray(saved)) {
      for (const data of saved) {
        if (data && !invalid.has(data.id) && Array.isArray(data.models) && data.at <= now() && now() - data.at < DISPLAY_TTL_MS) {
          catalogs.set(data.id, data);
        }
      }
    }
    for (const [dir, data] of entries) {
      const id = catalogId(dir);
      const { models, modes, defaultMode, at } = data;
      if (current(dir, data)) catalogs.set(id, { id, models, modes, defaultMode, at });
      else {
        entries.delete(dir);
        try {
          if (data.revision === accounts.revision(dir) && now() - at < DISPLAY_TTL_MS && Array.isArray(saved)) {
            catalogs.set(id, { id, models, modes, defaultMode, at });
          } else {
            invalid.add(id);
            catalogs.delete(id);
          }
        } catch {
          invalid.add(id);
          catalogs.delete(id);
        }
      }
    }
    if (!catalogs.size) return result;
    const models = new Map((result?.models || []).map(model => [model.id, model]));
    const modes = new Set(result?.modes || []);
    let defaultMode = result?.defaultMode;
    for (const data of catalogs.values()) {
      for (const model of data.models) {
        const existing = models.get(model.id);
        if (!existing && models.size < 200) models.set(model.id, model);
        else if (existing && !existing.efforts && model.efforts) {
          models.set(model.id, { ...existing, efforts: model.efforts, defaultEffort: model.defaultEffort });
        }
      }
      for (const mode of data.modes || []) modes.add(mode);
      defaultMode ||= data.defaultMode;
    }
    if (!models.size) return result;
    const base = result?.supported && result.models?.length ? result : { defaultSignedOut: true };
    return {
      ...base, supported: true, models: [...models.values()],
      ...(modes.size ? { modes: [...modes] } : {}),
      ...(defaultMode ? { defaultMode } : {}),
      ...(Array.isArray(saved) ? { gatewayCatalogs: [...catalogs.values()] } : {}),
    };
  }

  return {
    status, enrolled, merge,
    get size() { return entries.size; },
    clear() {
      entries.clear();
      pending.clear();
      invalid.clear();
    },
  };
}

module.exports = { createGatewayCatalog };
