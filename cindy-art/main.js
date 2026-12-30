/**
 * Art 电子脑：定义图片/视频创作的上层语义，不直接发媒体请求。
 *
 * 工具只整理普通业务参数；当前 Agent 读取结果后调用 Cindy Core media。
 * 模型默认使用 Art 插件设置页保存的图片/视频模型；只有用户在本次对话
 * 明确点名模型时才使用工具参数中的 model。
 */

/* global cindy, console */

const MANAGED_MEDIA_URL_RE = /^cindy-media:\/\/blobs\/([0-9a-f]{64})(\.[a-z0-9]{1,10})$/;
const LEGACY_IMAGE_URL_RE = /^xdt-image:\/\/([A-Za-z0-9][A-Za-z0-9._-]{0,127})\/([A-Za-z0-9][A-Za-z0-9._-]{0,127}\.[A-Za-z0-9]{1,10})$/;
const UNCONFIGURED_MODEL_MESSAGE =
  'Art 当前没有配置模型，请先告知用户并询问这次使用哪个模型，等待用户回答后再继续，不要自行选择。';
const MEDIA_REQUIREMENTS = {
  'image.generate': { type: 'image', input: ['text'], output: 'image', label: '出图' },
  'image.edit': { type: 'image', input: ['text', 'image'], output: 'image', label: '改图' },
  'video.generate': { type: 'video', input: ['text'], output: 'video', label: '生成视频' },
  'video.image_to_video': {
    type: 'video',
    input: ['text', 'image'],
    output: 'video',
    label: '图生视频',
  },
};

function extractHash(value) {
  if (typeof value !== 'string') return null;
  const match = value.match(/[0-9a-f]{64}/);
  return match ? match[0] : null;
}

function failCall(callId, message) {
  return cindy
    .send({ type: 'tool-result', callId: callId, ok: false, message: message })
    .catch(function () {});
}

async function finishCall(callId, result) {
  await cindy.send({ type: 'tool-result', callId: callId, ok: true, result: result });
}

function optionalString(args, key) {
  return args && typeof args[key] === 'string' && args[key].trim()
    ? args[key].trim()
    : undefined;
}

async function readMediaCatalog(type) {
  let response;
  try {
    response = await fetch('/media-models?type=' + type);
  } catch (_error) {
    throw new Error('无法连接 Cindy 媒体模型目录，请检查 Cindy 服务状态后重试');
  }
  if (!response.ok) {
    console.warn('[cindy-art] media catalog request failed', {
      type: type,
      status: response.status,
    });
    throw new Error('暂无可用模型');
  }
  let result;
  try {
    result = await response.json();
  } catch (_error) {
    throw new Error('Cindy 媒体模型目录响应无法解析，请重启 Cindy 后重试');
  }
  if (!result || result.ok !== true || result.type !== type || !Array.isArray(result.models)) {
    throw new Error('Cindy 媒体模型目录返回不合法，请升级或重启 Cindy 后重试');
  }
  return {
    models: result.models,
    defaultModelId:
      typeof result.defaultModelId === 'string' && result.defaultModelId.trim()
        ? result.defaultModelId.trim()
        : null,
    defaultProviderId:
      typeof result.defaultProviderId === 'string' && result.defaultProviderId.trim()
        ? result.defaultProviderId.trim()
        : null,
  };
}

async function readPreferences() {
  try {
    const response = await fetch('/kv');
    if (!response.ok) throw new Error('kv read failed');
    const value = await response.json();
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('kv state invalid');
    }
    return value;
  } catch (_error) {
    throw new Error('无法读取 Art 详情页中的模型配置，请重新打开插件设置页后重试');
  }
}

function normalizeModelOverride(value) {
  if (typeof value === 'string' && value.trim()) return { modelId: value.trim() };
  if (value && typeof value === 'object' && typeof value.modelId === 'string' && value.modelId.trim()) {
    return {
      modelId: value.modelId.trim(),
      ...(typeof value.providerId === 'string' && value.providerId.trim()
        ? { providerId: value.providerId.trim() }
        : {}),
    };
  }
  return null;
}

function preferenceCapability(invocationCapability) {
  return invocationCapability === 'video.image_to_video' ? 'video.edit' : invocationCapability;
}

function readModelOverride(preferences, invocationCapability) {
  const overrides = preferences.modelOverrides;
  if (overrides && typeof overrides === 'object' && !Array.isArray(overrides)) {
    const capability = preferenceCapability(invocationCapability);
    if (Object.prototype.hasOwnProperty.call(overrides, capability)) {
      const normalized = normalizeModelOverride(overrides[capability]);
      if (normalized) return normalized;
    }
  }
  const requirement = MEDIA_REQUIREMENTS[invocationCapability];
  const legacyId = optionalString(preferences, requirement.type + 'ModelId');
  if (!legacyId) return null;
  const legacyProvider = optionalString(preferences, requirement.type + 'ModelProviderId');
  return {
    modelId: legacyId,
    ...(legacyProvider ? { providerId: legacyProvider } : {}),
  };
}

function resolveConfiguredModel(models, defaultModelId, defaultProviderId, configuredId) {
  if (configuredId) {
    return models.find(function (model) {
      return model.providerId === 'xd' && model.id === configuredId;
    }) || models.find(function (model) { return model.id === configuredId; }) || null;
  }
  return models.find(function (model) {
    return model.id === defaultModelId &&
      (!defaultProviderId || model.providerId === defaultProviderId);
  }) || models[0] || null;
}

function preferPersonalProviders(models) {
  const personal = [];
  const cindyModels = [];
  for (let index = 0; index < models.length; index += 1) {
    const candidate = models[index];
    if (!candidate || typeof candidate.id !== 'string' || !candidate.id.trim()) continue;
    if (candidate.providerId === 'xd') cindyModels.push(candidate);
    else personal.push(candidate);
  }
  return personal.concat(cindyModels);
}

function formatModelChoice(model) {
  const choice = { modelId: model.id };
  if (typeof model.name === 'string' && model.name.trim()) choice.name = model.name.trim();
  if (typeof model.providerId === 'string' && model.providerId.trim()) {
    choice.providerId = model.providerId.trim();
  }
  if (typeof model.providerName === 'string' && model.providerName.trim()) {
    choice.providerName = model.providerName.trim();
  }
  return choice;
}

function distinctModelIds(models) {
  const ids = [];
  for (let index = 0; index < models.length; index += 1) {
    const id = models[index] && models[index].id;
    if (typeof id === 'string' && id && ids.indexOf(id) === -1) ids.push(id);
  }
  return ids;
}

async function listAvailableModels(invocationCapability) {
  const requirement = MEDIA_REQUIREMENTS[invocationCapability];
  try {
    const catalog = await readMediaCatalog(requirement.type);
    const compatible = preferPersonalProviders(catalog.models).filter(function (candidate) {
      return supportsCapability(candidate, invocationCapability);
    });
    return {
      availableModels: compatible.map(formatModelChoice),
      catalogUnavailable: false,
    };
  } catch (_error) {
    return { availableModels: [], catalogUnavailable: true };
  }
}

async function readArtModel(invocationCapability, preferences) {
  const requirement = MEDIA_REQUIREMENTS[invocationCapability];
  const override = readModelOverride(preferences, invocationCapability);
  if (!override) {
    const listed = await listAvailableModels(invocationCapability);
    return {
      kind: 'needs_model_selection',
      availableModels: listed.availableModels,
      catalogUnavailable: listed.catalogUnavailable,
    };
  }
  if (override && override.providerId) {
    return {
      kind: 'selected',
      modelId: override.modelId.trim(),
      providerId: override.providerId.trim(),
    };
  }
  const catalog = await readMediaCatalog(requirement.type);
  const model = resolveConfiguredModel(
    catalog.models.filter(function (candidate) {
      return supportsCapability(candidate, invocationCapability);
    }),
    catalog.defaultModelId,
    catalog.defaultProviderId,
    override && override.modelId,
  );
  if (!model) {
    if (override) {
      throw new Error('已配置模型「' + override.modelId + '」当前不可用，请到 Art 设置页重新选择模型');
    }
    throw new Error(
      '当前没有可用的' + (requirement.type === 'image' ? '图片' : '视频') + '模型',
    );
  }
  return { kind: 'selected', modelId: model.id, providerId: model.providerId };
}

function supportsCapability(model, capability) {
  const requirement = MEDIA_REQUIREMENTS[capability];
  const modalities = model && model.modalities;
  if (
    !requirement ||
    !modalities ||
    !Array.isArray(modalities.input) ||
    !Array.isArray(modalities.output)
  ) {
    return false;
  }
  return (
    requirement.input.every(function (modality) {
      return modalities.input.indexOf(modality) !== -1;
    }) && modalities.output.indexOf(requirement.output) !== -1
  );
}

function resolveMatchedExplicitModel(matches, invocationCapability, requested, requireSingleId) {
  const requirement = MEDIA_REQUIREMENTS[invocationCapability];
  const compatible = matches.filter(function (candidate) {
    return supportsCapability(candidate, invocationCapability);
  });
  if (compatible.length === 0) {
    throw new Error('模型「' + requested + '」未声明支持' + requirement.label + '所需的输入输出模态');
  }
  if (requireSingleId) {
    const ids = distinctModelIds(compatible);
    if (ids.length > 1) {
      throw new Error(
        '模型「' + requested + '」匹配到多个候选模型，请使用精确模型 ID：' + ids.slice(0, 10).join('、'),
      );
    }
  }
  return {
    kind: 'selected',
    modelId: compatible[0].id,
    providerId: compatible[0].providerId,
  };
}

async function selectedModel(args, invocationCapability) {
  const requirement = MEDIA_REQUIREMENTS[invocationCapability];
  if (!requirement) throw new Error('Art 不认识媒体能力：' + invocationCapability);

  const explicitModelId = optionalString(args, 'model');
  if (!explicitModelId) {
    return readArtModel(invocationCapability, await readPreferences());
  }

  const ordered = preferPersonalProviders((await readMediaCatalog(requirement.type)).models);
  const modelId = explicitModelId;
  const lower = modelId.toLowerCase();

  const exactMatches = ordered.filter(function (candidate) {
    return candidate.id === modelId;
  });
  if (exactMatches.length > 0) {
    return resolveMatchedExplicitModel(exactMatches, invocationCapability, modelId, false);
  }

  const lowerIdMatches = ordered.filter(function (candidate) {
    return candidate.id.toLowerCase() === lower;
  });
  if (lowerIdMatches.length > 0) {
    return resolveMatchedExplicitModel(lowerIdMatches, invocationCapability, modelId, true);
  }

  const providerPrefixedMatches = ordered.filter(function (candidate) {
    return (
      typeof candidate.providerId === 'string' &&
      candidate.providerId &&
      (candidate.providerId + '/' + candidate.id).toLowerCase() === lower
    );
  });
  if (providerPrefixedMatches.length > 0) {
    return resolveMatchedExplicitModel(providerPrefixedMatches, invocationCapability, modelId, true);
  }

  const nameMatches = ordered.filter(function (candidate) {
    return typeof candidate.name === 'string' && candidate.name.trim().toLowerCase() === lower;
  });
  if (nameMatches.length > 0) {
    return resolveMatchedExplicitModel(nameMatches, invocationCapability, modelId, true);
  }

  if (lower.indexOf('/') === -1) {
    const suffix = '/' + lower;
    const suffixMatches = ordered.filter(function (candidate) {
      return candidate.id.toLowerCase().endsWith(suffix);
    });
    if (suffixMatches.length > 0) {
      return resolveMatchedExplicitModel(suffixMatches, invocationCapability, modelId, true);
    }
  }

  const availableIds = distinctModelIds(
    ordered.filter(function (candidate) {
      return supportsCapability(candidate, invocationCapability);
    }),
  );
  if (availableIds.length > 0) {
    throw new Error(
      '模型「' + modelId + '」当前不可用。当前可用于' + requirement.label + '的模型：' + availableIds.slice(0, 10).join('、'),
    );
  }
  throw new Error('模型「' + modelId + '」当前不可用');
}

function isManagedMediaUrl(value) {
  if (typeof value !== 'string') return false;
  if (MANAGED_MEDIA_URL_RE.test(value)) return true;
  return LEGACY_IMAGE_URL_RE.test(value) && value.indexOf('..') === -1;
}

function sourceMedia(args, maxItems) {
  const urls = args && Array.isArray(args.images) ? args.images : [];
  const granted = args && Array.isArray(args.attachments) ? args.attachments : [];
  if (urls.length + granted.length === 0) return null;
  if (urls.length + granted.length > maxItems) {
    throw new Error('参考图数量超过上限(' + maxItems + ' 张)');
  }
  const normalized = [];
  for (let index = 0; index < urls.length; index += 1) {
    const raw = typeof urls[index] === 'string' ? urls[index].trim() : urls[index];
    if (!isManagedMediaUrl(raw)) {
      throw new Error('源图地址不合法:' + String(urls[index]));
    }
    normalized.push(raw);
  }
  return {
    managedMediaUrls: normalized,
    attachedMediaCount: granted.map(extractHash).filter(Boolean).length,
  };
}

async function returnArtRequest(msg, capability, options) {
  const args = msg.args || {};
  const prompt = optionalString(args, 'prompt');
  if (!prompt) return failCall(msg.callId, '缺少 prompt');

  let references;
  try {
    references = options && options.maxInputImages
      ? sourceMedia(args, options.maxInputImages)
      : undefined;
  } catch (error) {
    return failCall(msg.callId, String((error && error.message) || error));
  }
  if (options && options.requireImages && !references) {
    return failCall(msg.callId, '缺少参考图(images 或用户图片附件)');
  }

  let selected;
  try {
    selected = await selectedModel(args, capability);
  } catch (error) {
    return failCall(msg.callId, String((error && error.message) || error));
  }
  if (selected.kind === 'needs_model_selection') {
    await finishCall(msg.callId, {
      status: 'needs_model_selection',
      capability: capability,
      action: 'ask_user_to_select_model',
      message: UNCONFIGURED_MODEL_MESSAGE,
      note:
        selected.availableModels.length > 0
          ? '本次未返回创作参数（无 request），请勿直接调用 Cindy Core media。请基于 availableModels 列出可用模型让用户选择，待用户回复后再以对应的 model 参数重新调用本工具（同一模型跨渠道时可传 providerId/modelId）；用户也可以在 Art 插件设置页保存默认模型。'
          : '本次未返回创作参数（无 request），请勿直接调用 Cindy Core media。请告知用户 Art 当前没有配置模型，并引导用户在 Cindy 模型设置或 Art 插件设置页配置可用模型后重试。',
      availableModels: selected.availableModels,
      ...(selected.catalogUnavailable ? { catalogUnavailable: true } : {}),
    });
    return;
  }
  const aspectRatio = optionalString(args, 'aspectRatio');
  const qualityIntent = optionalString(args, 'tier');
  const request = {
    capability: capability,
    prompt: prompt,
    modelId: selected.modelId,
    providerId: selected.providerId,
  };
  if (aspectRatio) request.aspectRatioIntent = aspectRatio;
  if (qualityIntent) request.qualityIntent = qualityIntent;
  if (capability === 'image.generate' || capability === 'image.edit') {
    for (const key of ['aspectRatio', 'size', 'resolution', 'quality']) {
      if (args[key] !== undefined && args[key] !== null) {
        if (typeof args[key] !== 'string') {
          return failCall(msg.callId, key + ' 必须是非空字符串');
        }
        const value = args[key].trim();
        if (value) request[key === 'aspectRatio' ? 'aspectRatioIntent' : key] = value;
      }
    }
  }
  if (references) request.referenceMedia = references;

  await finishCall(msg.callId, {
    note:
      'Art 已整理创作参数。除非用户在本次对话明确点名模型，request.modelId/request.providerId 就是 Art 设置页中为当前操作配置的精确模型来源；调用 Cindy Core media（完整工具名 mcp__cindy__media）prepare 时必须分别原样作为 model_id/provider_id，不要另行选型。referenceMedia.managedMediaUrls 是 Core 可读取的受管地址；attachedMediaCount 对应用户随当前消息交出的媒体，调用 Core 时继续使用对话中的原始媒体地址。Core 成功返回的 cindy-media:// 或历史 xdt-*:// 地址是可直接展示、复用和通过 attachments 交接的受管地址，不需要本地路径；图片结果请在最终回复中使用返回地址只嵌入展示一次。仅当用户明确询问文件存储位置或本地路径时，调用 mcp__cindy__media 的 resolve_local_path，并把 cindy-media://、xdt-image:// 或 xdt-video:// 地址原样放进 url。不要寻找或猜测路径，也不要扫描本地磁盘。',
    parameterGuidance: capability.indexOf('image.') === 0
      ? '调用 Core prepare 后按 input_schema 与 instructions 组装请求。保留 size、resolution、quality 和 aspectRatioIntent，不要把一个来源的枚举硬套给另一来源。明确 quality 优先于 qualityIntent；未指定时省略，让模型自行决定。qualityIntent=best 使用 Guide 支持的最高质量；没有质量字段时结合其分辨率能力，但不得覆盖用户明确分辨率。GPT Image 的 size 是生成尺寸；先核对边长步长、总像素、比例和边长上限。成品尺寸不符合生成约束时，选择合法生成尺寸，再按用户要求单独缩放成品并核对最终像素。不要把像素尺寸和 1K/2K/4K 分辨率档混作同一个参数。旧客户端 Guide 不支持某个明确要求时说明限制，不假称参数已生效。生成成功但保存失败时复用 Core 返回的 invocation_id 恢复已有结果，不要重新 prepare 付费生成。'
      : undefined,
    request: request,
  });
}

function handleGenImage(msg) {
  return returnArtRequest(msg, 'image.generate');
}

function handleEditImage(msg) {
  return returnArtRequest(msg, 'image.edit', {
    requireImages: true,
    maxInputImages: 4,
  });
}

function handleGenVideo(msg) {
  return returnArtRequest(msg, 'video.generate');
}

function handleEditVideo(msg) {
  return returnArtRequest(msg, 'video.image_to_video', {
    requireImages: true,
    maxInputImages: 2,
  });
}

const HANDLERS = {
  gen_image: handleGenImage,
  edit_image: handleEditImage,
  gen_video: handleGenVideo,
  edit_video: handleEditVideo,
};

cindy.onHostMessage(function (msg) {
  if (!msg || msg.type !== 'tool-call') return;
  const handler = HANDLERS[msg.tool] || null;
  if (!handler) {
    failCall(msg.callId, '未知工具:' + msg.tool);
    return;
  }
  handler(msg).catch(function (error) {
    failCall(msg.callId, String((error && error.message) || error));
  });
});

cindy.ping().catch(function () {});
