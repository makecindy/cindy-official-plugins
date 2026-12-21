'use strict';

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Standard public list prices (USD per million tokens) for direct models exposed by `agy`.
 * Multi-model orchestrators (e.g. `gemini-pro-orchestrator*`) are intentionally omitted so
 * Cindy treats them as unpriced rather than guessing a single model rate.
 * Gemini entries omit `cacheWritePerMtok` (implicit caching does not report write tokens;
 * omitting avoids silently valuing any future explicit cache-write tokens at $0).
 */
const MODEL_REFERENCE_PRICES = Object.freeze({
  'gemini-4-neon': Object.freeze({
    currency: 'USD',
    inputPerMtok: 3,
    outputPerMtok: 15,
    cacheReadPerMtok: 0.15,
  }),
  'gemini-4-carbon': Object.freeze({
    currency: 'USD',
    inputPerMtok: 4,
    outputPerMtok: 20,
    cacheReadPerMtok: 0.2,
  }),
  'gemini-4-hydrogen': Object.freeze({
    currency: 'USD',
    inputPerMtok: 1.5,
    outputPerMtok: 7.5,
    cacheReadPerMtok: 0.075,
  }),
  'gemini-helium': Object.freeze({
    currency: 'USD',
    inputPerMtok: 1.5,
    outputPerMtok: 7.5,
    cacheReadPerMtok: 0.075,
  }),
  'gemini-4-argon': Object.freeze({
    currency: 'USD',
    inputPerMtok: 4,
    outputPerMtok: 20,
    cacheReadPerMtok: 0.2,
  }),
  'claude-opus-5-5': Object.freeze({
    currency: 'USD',
    inputPerMtok: 4,
    outputPerMtok: 20,
    cacheReadPerMtok: 0.2,
    cacheWritePerMtok: 5,
  }),
  'claude-sonnet-5-5': Object.freeze({
    currency: 'USD',
    inputPerMtok: 2,
    outputPerMtok: 10,
    cacheReadPerMtok: 0.1,
    cacheWritePerMtok: 2.5,
  }),
  'claude-opus-4-6': Object.freeze({
    currency: 'USD',
    inputPerMtok: 5,
    outputPerMtok: 25,
    cacheReadPerMtok: 0.5,
    cacheWritePerMtok: 6.25,
  }),
  'claude-sonnet-4-6': Object.freeze({
    currency: 'USD',
    inputPerMtok: 3,
    outputPerMtok: 15,
    cacheReadPerMtok: 0.3,
    cacheWritePerMtok: 3.75,
  }),
});

function normalizeModelId(modelId) {
  if (typeof modelId !== 'string') return '';
  const trimmed = modelId.trim().toLowerCase();
  if (!trimmed) return '';
  const unprefixed = trimmed.replace(/^(?:google|anthropic)\//, '');
  return unprefixed;
}

function referencePriceForModel(modelId) {
  const key = normalizeModelId(modelId);
  if (!key || !Object.prototype.hasOwnProperty.call(MODEL_REFERENCE_PRICES, key)) return undefined;
  return MODEL_REFERENCE_PRICES[key];
}

function isModelConfigOption(entry) {
  return isPlainObject(entry)
    && entry.type === 'select'
    && (entry.category === 'model' || entry.id === 'model')
    && Array.isArray(entry.options);
}

function attachPriceToSelectOption(option) {
  if (!isPlainObject(option) || typeof option.value !== 'string') return option;
  if (option._meta !== undefined && !isPlainObject(option._meta)) return option;
  const meta = option._meta || {};
  if (meta.cindy !== undefined && !isPlainObject(meta.cindy)) return option;
  const cindy = meta.cindy || {};
  if (cindy.referencePrice !== undefined) return option;
  const price = referencePriceForModel(option.value);
  if (!price) return option;
  return {
    ...option,
    _meta: {
      ...meta,
      cindy: {
        ...cindy,
        referencePrice: { ...price },
      },
    },
  };
}

function attachPriceToOptionItem(item) {
  if (!isPlainObject(item)) return item;
  if (Array.isArray(item.options)) {
    let changed = false;
    const nextOptions = item.options.map((nested) => {
      const updated = attachPriceToSelectOption(nested);
      if (updated !== nested) changed = true;
      return updated;
    });
    return changed ? { ...item, options: nextOptions } : item;
  }
  return attachPriceToSelectOption(item);
}

function attachReferencePricesToConfigOptions(configOptions) {
  if (!Array.isArray(configOptions)) return configOptions;
  let changed = false;
  const next = configOptions.map((entry) => {
    if (!isModelConfigOption(entry)) return entry;
    let entryChanged = false;
    const nextOptions = entry.options.map((item) => {
      const updated = attachPriceToOptionItem(item);
      if (updated !== item) entryChanged = true;
      return updated;
    });
    if (!entryChanged) return entry;
    changed = true;
    return { ...entry, options: nextOptions };
  });
  return changed ? next : configOptions;
}

function attachReferencePricesToMessage(message) {
  if (!isPlainObject(message)) return message;
  if (message.method === undefined && isPlainObject(message.result) && Array.isArray(message.result.configOptions)) {
    const configOptions = attachReferencePricesToConfigOptions(message.result.configOptions);
    if (configOptions === message.result.configOptions) return message;
    return { ...message, result: { ...message.result, configOptions } };
  }
  if (
    message.method === 'session/update'
    && isPlainObject(message.params)
    && isPlainObject(message.params.update)
    && message.params.update.sessionUpdate === 'config_option_update'
    && Array.isArray(message.params.update.configOptions)
  ) {
    const configOptions = attachReferencePricesToConfigOptions(message.params.update.configOptions);
    if (configOptions === message.params.update.configOptions) return message;
    return {
      ...message,
      params: {
        ...message.params,
        update: {
          ...message.params.update,
          configOptions,
        },
      },
    };
  }
  return message;
}

module.exports = {
  MODEL_REFERENCE_PRICES,
  referencePriceForModel,
  attachReferencePricesToConfigOptions,
  attachReferencePricesToMessage,
};
