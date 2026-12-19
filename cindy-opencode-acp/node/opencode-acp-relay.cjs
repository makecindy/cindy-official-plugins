'use strict';

/**
 * Pure ACP JSON-RPC relay & mode-mapping helpers for `node/opencode-acp.cjs`.
 *
 * Kept side-effect-free so unit tests can import it without spawning OpenCode,
 * while `node/opencode-acp.cjs` runs unconditionally when loaded via `node` or
 * Cindy's `createRequire(entryPath)(entryPath)` childMode loader.
 */

function createRelayState() {
  return { modeConfigIds: new Set(['mode']) };
}

function mapModeToCindy(value) {
  return value === 'build' ? 'default' : value;
}

function mapModeToOpencode(value) {
  return value === 'default' ? 'build' : value;
}

function isModeConfigOption(opt, state) {
  if (!opt || typeof opt !== 'object') return false;
  if (opt.category === 'mode') return true;
  return typeof opt.id === 'string' && state.modeConfigIds.has(opt.id);
}

function mapSelectOptionList(options, mapper) {
  if (!Array.isArray(options)) return;
  for (const item of options) {
    if (!item || typeof item !== 'object') continue;
    if (Array.isArray(item.options)) {
      mapSelectOptionList(item.options, mapper);
    } else if (typeof item.value === 'string') {
      item.value = mapper(item.value);
    }
  }
}

function mapConfigOptionsToCindy(configOptions, state) {
  if (!Array.isArray(configOptions)) return;
  for (const opt of configOptions) {
    if (!isModeConfigOption(opt, state)) continue;
    if (typeof opt.id === 'string' && opt.id) state.modeConfigIds.add(opt.id);
    if (typeof opt.currentValue === 'string') opt.currentValue = mapModeToCindy(opt.currentValue);
    mapSelectOptionList(opt.options, mapModeToCindy);
  }
}

function mapLegacyModesToCindy(modes) {
  if (!modes || typeof modes !== 'object') return;
  if (typeof modes.currentModeId === 'string') modes.currentModeId = mapModeToCindy(modes.currentModeId);
  if (Array.isArray(modes.availableModes)) {
    for (const item of modes.availableModes) {
      if (item && typeof item === 'object' && typeof item.id === 'string') {
        item.id = mapModeToCindy(item.id);
      }
    }
  }
}

/** Transform an ACP JSON-RPC message coming from OpenCode -> Cindy. */
function transformFromAgent(message, state) {
  if (!message || typeof message !== 'object' || Array.isArray(message)) return message;
  if (message.result && typeof message.result === 'object') {
    if (Array.isArray(message.result.configOptions)) {
      mapConfigOptionsToCindy(message.result.configOptions, state);
    }
    if (message.result.modes && typeof message.result.modes === 'object') {
      mapLegacyModesToCindy(message.result.modes);
    }
  }
  if (message.method === 'session/update' && message.params && typeof message.params === 'object') {
    const update = message.params.update;
    if (update && typeof update === 'object') {
      if (update.sessionUpdate === 'config_option_update') {
        if (Array.isArray(update.configOptions)) {
          mapConfigOptionsToCindy(update.configOptions, state);
        }
        if (
          typeof update.configId === 'string' &&
          state.modeConfigIds.has(update.configId) &&
          typeof update.value === 'string'
        ) {
          update.value = mapModeToCindy(update.value);
        }
      } else if (update.sessionUpdate === 'current_mode_update' && typeof update.currentModeId === 'string') {
        update.currentModeId = mapModeToCindy(update.currentModeId);
      }
    }
  }
  return message;
}

/** Transform an ACP JSON-RPC message going from Cindy -> OpenCode. */
function transformToAgent(message, state) {
  if (!message || typeof message !== 'object' || Array.isArray(message)) return message;
  if (message.method === 'session/set_config_option' && message.params && typeof message.params === 'object') {
    const configId = message.params.configId;
    if (
      typeof configId === 'string' &&
      state.modeConfigIds.has(configId) &&
      typeof message.params.value === 'string'
    ) {
      message.params.value = mapModeToOpencode(message.params.value);
    }
  } else if (message.method === 'session/set_mode' && message.params && typeof message.params === 'object') {
    if (typeof message.params.modeId === 'string') {
      message.params.modeId = mapModeToOpencode(message.params.modeId);
    }
  }
  return message;
}

function createLineTransformWriter(targetStream, transformFn, state, onError) {
  let pending = [];
  const writeTransformed = (lineBuf) => {
    const raw = lineBuf.toString('utf8').replace(/\r$/, '');
    let outBuf;
    if (!raw.trim()) {
      outBuf = Buffer.concat([lineBuf, Buffer.from('\n')]);
    } else {
      let parsed = null;
      try {
        parsed = JSON.parse(raw);
      } catch {
        parsed = null;
      }
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const transformed = transformFn(parsed, state);
        outBuf = Buffer.from(JSON.stringify(transformed) + '\n', 'utf8');
      } else {
        outBuf = Buffer.concat([lineBuf, Buffer.from('\n')]);
      }
    }
    try {
      return targetStream.write(outBuf);
    } catch (error) {
      if (onError) onError(error);
      return true;
    }
  };

  return {
    push(chunk, sourceStream) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      let start = 0;
      let index;
      while ((index = buf.indexOf(0x0a, start)) !== -1) {
        const piece = buf.subarray(start, index);
        const lineBuf = pending.length ? Buffer.concat([...pending, piece]) : piece;
        pending = [];
        start = index + 1;
        if (!writeTransformed(lineBuf) && sourceStream) {
          sourceStream.pause();
          targetStream.once('drain', () => sourceStream.resume());
        }
      }
      if (start < buf.length) {
        pending.push(buf.subarray(start));
      }
    },
    flush() {
      if (pending.length === 0) return;
      const tail = Buffer.concat(pending);
      pending = [];
      if (tail.length > 0) writeTransformed(tail);
    },
  };
}

module.exports = {
  createLineTransformWriter,
  createRelayState,
  mapModeToCindy,
  mapModeToOpencode,
  transformFromAgent,
  transformToAgent,
};
