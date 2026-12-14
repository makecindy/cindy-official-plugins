/* ═══ MODULE:docx-advanced-write —— 纯文本替换 + 附件/媒体插入 ═══════
 * 挂载点:main.js 组装时追加到末尾。
 * 依赖全局:api / qs / fail / wop / resolveDocxDocumentId / docxDocUrl /
 *   uploadMedia / uploadWorkdirFile / extractHash / DOCX_BLOCK_TYPE_NAMES /
 *   API / DOCX_URL_P。
 *
 * block_type 官方枚举(与 main.js DOCX_BLOCK_TYPE_NAMES 一致):
 *   23=file, 27=image
 *
 * text_replace 仅支持单 text_run 纯文本块,拒绝 mention/link/style。
 * attachment/media 先建空占位块 → 上传 → PATCH 绑定 → 读回验证。
 * 上传失败不自动回滚(飞书无单块 DELETE endpoint,给出 block_id 让 Agent 清理)。
 *
 * 本期不提供 copy/move:飞书无原生 block copy/move endpoint。
 * ════════════════════════════════════════════════════════════════════ */

var REPLACEABLE_BLOCK_TYPES = { 2: 1, 3: 1, 4: 1, 5: 1, 6: 1, 7: 1, 8: 1, 9: 1, 10: 1, 11: 1, 12: 1, 13: 1, 14: 1, 15: 1 };

var BLOCK_ELEMENT_FIELDS = { 2: 'text', 3: 'heading1', 4: 'heading2', 5: 'heading3', 6: 'heading4', 7: 'heading5',
  8: 'heading6', 9: 'heading7', 10: 'heading8', 11: 'heading9', 12: 'bullet', 13: 'ordered', 14: 'code', 15: 'quote' };

/** 判断 text_element_style 是否含真实语义样式。
 * 缺失/null、空对象、仅 false/空值的默认布尔字段 → 无样式(可替换);
 * 任何 true 布尔、非空颜色值、link 对象、comment_ids 非空、未知非空字段 → 有样式(fail closed)。
 * ES5 兼容,不靠 JSON 字符串猜测。 */
function hasSemanticStyle(style) {
  if (!style || typeof style !== 'object') return false;
  for (var k in style) {
    if (!Object.prototype.hasOwnProperty.call(style, k)) continue;
    var v = style[k];
    if (v === undefined || v === null || v === false || v === '') continue;
    if (typeof v === 'object') {
      // 空对象/空数组放行;非空对象/数组(link、comment_ids 等)视为真实样式
      var empty = true;
      for (var kk in v) { if (Object.prototype.hasOwnProperty.call(v, kk)) { empty = false; break; } }
      if (empty) continue;
      return true;
    }
    return true; // true 布尔、非空字符串颜色、数字等
  }
  return false;
}

/** 检查 block 是否为纯文本块:单 text_run + 无 mention + 无真实样式。 */
function checkBlockReplaceable(block) {
  var bt = block.block_type;
  if (!REPLACEABLE_BLOCK_TYPES[bt]) return { err: 'block_type=' + bt + ' 不在支持范围内' };
  var fn = BLOCK_ELEMENT_FIELDS[bt];
  if (!fn) return { err: 'block_type=' + bt + ' 字段名未知' };
  var body = block[fn];
  if (!body || !Array.isArray(body.elements) || !body.elements.length) return { err: '无 text elements' };
  if (body.elements.length > 1) return { err: '含 ' + body.elements.length + ' 个 elements(富文本/mix),不支持批量替换;请用 docx_update_block 的 raw_update' };
  var el = body.elements[0];
  if (!el.text_run) return { err: '非 text_run 类型' };
  if (hasSemanticStyle(el.text_run.text_element_style)) return { err: '含真实样式(text_element_style 非空)' };
  if (el.mention_doc || el.mention_user || el.mention_date) return { err: '含 mention(@/文档链接/日期)' };
  if (Array.isArray(el.comment_ids) && el.comment_ids.length > 0) return { err: '含评论(comment_ids 非空)' };
  return { text: el.text_run.content || '' };
}

function blockPlainTextShort(block) {
  if (!block) return '';
  var fn = BLOCK_ELEMENT_FIELDS[block.block_type];
  if (!fn) return '';
  var body = block[fn];
  if (!body || !Array.isArray(body.elements)) return '';
  if (body.elements.length === 1 && body.elements[0].text_run && typeof body.elements[0].text_run.content === 'string') return body.elements[0].text_run.content;
  var parts = [];
  for (var i = 0; i < body.elements.length; i++) {
    var el = body.elements[i];
    if (el && el.text_run && typeof el.text_run.content === 'string') parts.push(el.text_run.content);
  }
  return parts.join('');
}

/** 校验插入 index:仅接受有限、非负整数;字符串/Infinity/负数/小数均报错。返回 { err } | { index }。 */
function parseInsertIndex(a) {
  if (a.index === undefined || a.index === null) return {};
  var v = a.index;
  if (typeof v !== 'number' || !isFinite(v) || Math.floor(v) !== v || v < 0) {
    return { err: 'index 必须是非负整数,收到 ' + String(v) };
  }
  return { index: v };
}

/**
 * 来源 preflight:在任何文档写入(POST 占位/PATCH)前校验附件/媒体来源唯一。
 * 契约依据:attachments 是数组(每个条目可 extractHash 出指纹);dir_deposit 含
 * token + rel_paths 数组(列出过户文件相对路径,见 main.js basenameFromDeposit)。
 * 返回 { kind:'attachments', hash } | { kind:'dir', token } | { err }。
 */
function preflightMediaSource(a) {
  var hasAttachments = Array.isArray(a.attachments) && a.attachments.length > 0;
  var hasDir = Boolean(a.dir_deposit && a.dir_deposit.token);

  if (hasAttachments && hasDir) {
    return { err: '来源歧义:同时提供了 attachments 和 dir,请只保留一种来源' };
  }
  if (!hasAttachments && !hasDir) {
    return { err: '需要附件/媒体来源:聊天/总仓文件放顶层 attachments,本地文件放顶层 dir' };
  }
  if (hasAttachments) {
    if (a.attachments.length > 1) {
      return { err: 'attachments 必须恰好 1 个条目,收到 ' + a.attachments.length + ' 个;请一次只传一个文件' };
    }
    var hash = extractHash(a.attachments[0]);
    if (!hash) return { err: 'attachments[0] 无法解析出有效文件指纹' };
    return { kind: 'attachments', hash: hash };
  }
  // dir_deposit:必须能前置证明恰好 1 个文件
  var relPaths = a.dir_deposit.rel_paths;
  if (!Array.isArray(relPaths) || relPaths.length !== 1) {
    var count = Array.isArray(relPaths) ? relPaths.length : 0;
    return { err: 'dir 来源必须恰好 1 个文件,收到 ' + count + ' 个;请只过户单个文件' };
  }
  return { kind: 'dir', token: a.dir_deposit.token };
}

/** 附件/媒体 PATCH 后读回验证:检查 block_type 与对应 file/image 实体存在。
 * 官方 GET 不返回绑定 token,不假称比对 token;结构不足以证明绑定时返回 err。 */
function verifyMediaBlock(block, expectedBlockType, expectedField) {
  if (!block || typeof block !== 'object') return { err: '读回验证:block 为空,无法确认绑定结果' };
  if (block.block_type !== expectedBlockType) {
    return { err: '读回验证:block_type=' + block.block_type + ',预期 ' + expectedBlockType };
  }
  if (!block[expectedField] || typeof block[expectedField] !== 'object') {
    return { err: '读回验证:' + expectedField + ' 实体不存在,无法证明绑定成功' };
  }
  return {};
}

/**
 * 从创建子块响应中定位真实 media block ID。
 * 飞书对 file(23)/image(27) 可能自动包一层 view(33) 容器:
 * - 响应 children 里直接含预期 type → 用它(必须唯一);
 * - 或含容器块(如 view 33)→ GET 其 children 找唯一预期 type。
 * 0 个或多于 1 个目标块均 fail closed。
 * 返回 { blockId, containerBlockId } | { err }。
 */
async function resolveMediaBlockId(docId, createdBlocks, expectedType, callId) {
  var blocks = Array.isArray(createdBlocks) ? createdBlocks : [];
  var direct = [];
  var containers = [];
  for (var i = 0; i < blocks.length; i++) {
    var b = blocks[i];
    if (!b || !b.block_id) continue;
    if (b.block_type === expectedType) direct.push(b);
    else containers.push(b);
  }
  if (direct.length === 1) return { blockId: direct[0].block_id, containerBlockId: null };
  if (direct.length > 1) return { err: '创建返回 ' + direct.length + ' 个 block_type=' + expectedType + ' 块,无法唯一定位' };
  // 无直接目标块,遍历容器定位唯一预期 type
  var found = [];
  for (var j = 0; j < containers.length; j++) {
    var cid = containers[j].block_id;
    var r = await api({
      url: API + '/open-apis/docx/v1/documents/' + encodeURIComponent(docId) + '/blocks/' + encodeURIComponent(cid) + '/children' + qs({ page_size: 500 }),
      callId: callId,
    });
    if (r.err) return { err: '定位容器 block_id=' + cid + ' 的子块失败:' + r.err };
    var items = (r.data && r.data.items) || [];
    for (var k = 0; k < items.length; k++) {
      if (items[k].block_type === expectedType) found.push({ blockId: items[k].block_id, containerBlockId: cid });
    }
  }
  if (found.length === 0) return { err: '未在创建结果中定位到 block_type=' + expectedType + ' 块' };
  if (found.length > 1) return { err: '定位到 ' + found.length + ' 个 block_type=' + expectedType + ' 块,无法唯一定位' };
  return found[0];
}

/** 构造清理提示(根级容器/父块 + 内部 media 块),供失败信息使用。 */
function mediaCleanupHint(rootBlockId, mediaBlockId, parentBid) {
  var parts = [];
  if (rootBlockId) parts.push('根级容器/块 block_id=' + rootBlockId);
  if (mediaBlockId) parts.push('内部 media 块 block_id=' + mediaBlockId);
  if (parentBid) parts.push('父块 block_id=' + parentBid);
  if (!parts.length) return '';
  return ';如需清理请用 docx_delete_blocks 按区间删除(' + parts.join(', ') + ')';
}

/* ── docx_block_text_replace ───────────────────────────────────────── */

wop('docx_block_text_replace', 'docx',
  '在纯文本块内精确文本替换(find & replace)。仅支持单 text_run/无 mention/无样式块;含富文本的块拒绝并指路 raw_update。流程:读当前 text → 替换 → PATCH update_text_elements → 读回验证。逐块执行,任一失败即停。',
  DOCX_URL_P + ', replacements*:[{block_id*:string, find*:string, replace*:string(空串=删除), case_sensitive?:bool(false)}]',
  async function (a, c) {
    if (!Array.isArray(a.replacements) || !a.replacements.length) return { err: 'replacements 必须是非空数组' };
    if (a.replacements.length > 100) return { err: 'replacements 单次最多 100 条' };
    var resolved = await resolveDocxDocumentId(String(a.url_or_document_id || ''), c);
    if (resolved.err) return { err: resolved.err };
    var docId = resolved.documentId;
    var dataUrl = API + '/open-apis/docx/v1/documents/' + encodeURIComponent(docId) + '/blocks/';
    var results = [];
    for (var i = 0; i < a.replacements.length; i++) {
      var spec = a.replacements[i];
      var bid = spec.block_id ? String(spec.block_id).trim() : '';
      if (!bid) return { err: 'replacements[' + i + '].block_id 不能为空' };
      var find = String(spec.find !== undefined ? spec.find : '');
      if (!find) return { err: 'replacements[' + i + '].find 不能为空(block_id=' + bid + ')' };
      var replace = String(spec.replace !== undefined ? spec.replace : '');
      var readR = await api({ url: dataUrl + encodeURIComponent(bid), callId: c });
      if (readR.err) return { err: 'replacements[' + i + '] 读取失败(block_id=' + bid + '):' + readR.err };
      var block = (readR.data && readR.data.block) || readR.data || {};
      var check = checkBlockReplaceable(block);
      if (check.err) return { err: 'replacements[' + i + '] block_id=' + bid + ' 不支持:' + check.err };
      var oldText = check.text;
      var caseSensitive = !!spec.case_sensitive;
      // replacement 必须按字面值处理:用 callback 返回 replace,避免 RegExp replace 把
      // $& / $$ / $` / $' 展开成匹配信息(ES5 兼容,不依赖新语法)。
      var newText = caseSensitive
        ? oldText.split(find).join(replace)
        : oldText.replace(new RegExp(find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), function () { return replace; });
      if (newText === oldText) { results.push({ block_id: bid, old_text: oldText, new_text: newText, changed: false, note: '未找到匹配文本' }); continue; }
      var patchR = await api({ url: dataUrl + encodeURIComponent(bid), method: 'PATCH', body: { update_text_elements: { elements: [{ text_run: { content: newText } }] } }, callId: c });
      if (patchR.err) return { err: 'replacements[' + i + '] PATCH 失败(block_id=' + bid + ',已处理 ' + i + ' 条):' + patchR.err };
      var verifyR = await api({ url: dataUrl + encodeURIComponent(bid), callId: c });
      if (verifyR.err) return { err: 'replacements[' + i + '] PATCH 成功但验证读取失败(block_id=' + bid + '):' + verifyR.err };
      var vb = (verifyR.data && verifyR.data.block) || verifyR.data || {};
      var verifyText = blockPlainTextShort(vb);
      if (verifyText !== newText) return { err: 'replacements[' + i + '] 替换后文本与预期不一致(block_id=' + bid + '):预期 ' + newText.length + ' 字符,实际 ' + verifyText.length + ' 字符' };
      results.push({ block_id: bid, old_text: oldText, new_text: newText, changed: true });
    }
    return { data: { document_id: docId, total: results.length, changed: results.filter(function (r) { return r.changed; }).length, unchanged: results.filter(function (r) { return !r.changed; }).length, replacements: results, document_url: docxDocUrl(docId) } };
  }
);

/* ── docx_insert_attachment ────────────────────────────────────────── */

wop('docx_insert_attachment', 'docx',
  '在文档指定位置插入文件附件块(block_type=23,file:{})。飞书会自动把 file 包进 view 容器;本工具从创建响应或容器 children 定位真实 file 块,再对真实块上传并 PATCH replace_file。上传/PATCH/读回验证均用真实 media block ID。上传失败返回结构化错误并带根级/内部块清理提示(不声称自动回滚)。附件来源:顶层 attachments 或 dir。',
  DOCX_URL_P + ', parent_block_id?:string(默认=document_id), index?:int, file_name*:string —— 附件字节经顶层 attachments 或 dir',
  async function (a, c) {
    if (!a.file_name || !String(a.file_name).trim()) return { err: '需要 file_name' };
    var fileName = String(a.file_name).trim();
    var idx = parseInsertIndex(a);
    if (idx.err) return { err: idx.err };
    // 来源 preflight:在任何文档写入前校验来源唯一。
    var source = preflightMediaSource(a);
    if (source.err) return { err: source.err };
    var resolved = await resolveDocxDocumentId(String(a.url_or_document_id || ''), c);
    if (resolved.err) return { err: resolved.err };
    var docId = resolved.documentId;
    var parentBid = a.parent_block_id || docId;
    var body = { children: [{ block_type: 23, file: {} }] };
    if (idx.index !== undefined) body.index = idx.index;
    var placeholderR = await api({ url: API + '/open-apis/docx/v1/documents/' + encodeURIComponent(docId) + '/blocks/' + encodeURIComponent(parentBid) + '/children', method: 'POST', body: body, callId: c });
    if (placeholderR.err) return { err: '创建文件占位块失败:' + placeholderR.err };
    var created = (placeholderR.data && placeholderR.data.children) || [];
    var rootBlockId = created.length && created[0].block_id ? created[0].block_id : null;
    var media = await resolveMediaBlockId(docId, created, 23, c);
    if (media.err) return { err: media.err + mediaCleanupHint(rootBlockId, null, parentBid) };
    var blockId = media.blockId;
    var fields = { parent_type: 'docx_file', parent_node: blockId, size: '{bytes}', file_name: fileName };
    var up = source.kind === 'attachments'
      ? await uploadMedia(API + '/open-apis/drive/v1/medias/upload_all', [source.hash], 'file', fields, c)
      : await uploadWorkdirFile(API + '/open-apis/drive/v1/medias/upload_all', source.token, 'file', fields, c);
    if (up.err) return { err: '附件上传失败:' + up.err + mediaCleanupHint(rootBlockId, blockId, parentBid) };
    var fileToken = up.data && up.data.file_token;
    if (typeof fileToken !== 'string' || fileToken.length === 0) return { err: '附件上传成功但飞书未返回 file_token' + mediaCleanupHint(rootBlockId, blockId, parentBid) };
    var patchR = await api({ url: API + '/open-apis/docx/v1/documents/' + encodeURIComponent(docId) + '/blocks/' + encodeURIComponent(blockId), method: 'PATCH', body: { replace_file: { token: fileToken } }, callId: c });
    if (patchR.err) return { err: '文件绑定失败(file_token=' + fileToken + '):' + patchR.err + mediaCleanupHint(rootBlockId, blockId, parentBid) };
    var verifyR = await api({ url: API + '/open-apis/docx/v1/documents/' + encodeURIComponent(docId) + '/blocks/' + encodeURIComponent(blockId), callId: c });
    if (verifyR.err) return { err: '文件块创建并绑定成功但验证读取失败(block_id=' + blockId + '):' + verifyR.err };
    var verifyBlock = (verifyR.data && verifyR.data.block) || verifyR.data || {};
    var verify = verifyMediaBlock(verifyBlock, 23, 'file');
    if (verify.err) return { err: verify.err };
    return { data: { inserted: true, block_id: blockId, root_block_id: rootBlockId, container_block_id: media.containerBlockId, block_type: 23, file_name: fileName, file_token: fileToken, parent_block_id: parentBid, document_url: docxDocUrl(docId) } };
  }
);

/* ── docx_insert_media ─────────────────────────────────────────────── */

wop('docx_insert_media', 'docx',
  '在文档指定位置插入媒体块(image:{} 或 file:{})。media_type=image 时 block_type=27 + replace_image,其他用 block_type=23 + replace_file。飞书可能自动包 view 容器;本工具定位真实 media 块后对其上传/PATCH/验证。上传失败返回结构化错误并带根级/内部块清理提示(不声称自动回滚)。',
  DOCX_URL_P + ', parent_block_id?:string, index?:int, file_name*:string, media_type*:string(image|video|audio) —— 媒体字节经顶层 attachments 或 dir',
  async function (a, c) {
    if (!a.file_name || !String(a.file_name).trim()) return { err: '需要 file_name' };
    var fileName = String(a.file_name).trim();
    var mediaType = a.media_type ? String(a.media_type).trim() : 'image';
    if (mediaType !== 'image' && mediaType !== 'video' && mediaType !== 'audio') return { err: 'media_type 不支持:' + mediaType + ';可用:image/video/audio' };
    var isImage = mediaType === 'image';
    var expectedType = isImage ? 27 : 23;
    var placeholderBlock = isImage ? { block_type: 27, image: {} } : { block_type: 23, file: {} };
    var idx = parseInsertIndex(a);
    if (idx.err) return { err: idx.err };
    // 来源 preflight:在任何文档写入前校验来源唯一。
    var source = preflightMediaSource(a);
    if (source.err) return { err: source.err };
    var resolved = await resolveDocxDocumentId(String(a.url_or_document_id || ''), c);
    if (resolved.err) return { err: resolved.err };
    var docId = resolved.documentId;
    var parentBid = a.parent_block_id || docId;
    var body = { children: [placeholderBlock] };
    if (idx.index !== undefined) body.index = idx.index;
    var placeholderR = await api({ url: API + '/open-apis/docx/v1/documents/' + encodeURIComponent(docId) + '/blocks/' + encodeURIComponent(parentBid) + '/children', method: 'POST', body: body, callId: c });
    if (placeholderR.err) return { err: '创建占位块失败:' + placeholderR.err };
    var created = (placeholderR.data && placeholderR.data.children) || [];
    var rootBlockId = created.length && created[0].block_id ? created[0].block_id : null;
    var media = await resolveMediaBlockId(docId, created, expectedType, c);
    if (media.err) return { err: media.err + mediaCleanupHint(rootBlockId, null, parentBid) };
    var blockId = media.blockId;
    var parentType = isImage ? 'docx_image' : 'docx_file';
    var fields = { parent_type: parentType, parent_node: blockId, size: '{bytes}', file_name: fileName };
    var up = source.kind === 'attachments'
      ? await uploadMedia(API + '/open-apis/drive/v1/medias/upload_all', [source.hash], 'file', fields, c)
      : await uploadWorkdirFile(API + '/open-apis/drive/v1/medias/upload_all', source.token, 'file', fields, c);
    if (up.err) return { err: '媒体上传失败:' + up.err + mediaCleanupHint(rootBlockId, blockId, parentBid) };
    var fileToken = up.data && up.data.file_token;
    if (typeof fileToken !== 'string' || fileToken.length === 0) return { err: '媒体上传成功但飞书未返回 file_token' + mediaCleanupHint(rootBlockId, blockId, parentBid) };
    var patchBody = isImage ? { replace_image: { token: fileToken } } : { replace_file: { token: fileToken } };
    var patchR = await api({ url: API + '/open-apis/docx/v1/documents/' + encodeURIComponent(docId) + '/blocks/' + encodeURIComponent(blockId), method: 'PATCH', body: patchBody, callId: c });
    if (patchR.err) return { err: '媒体绑定失败(file_token=' + fileToken + '):' + patchR.err + mediaCleanupHint(rootBlockId, blockId, parentBid) };
    var verifyR = await api({ url: API + '/open-apis/docx/v1/documents/' + encodeURIComponent(docId) + '/blocks/' + encodeURIComponent(blockId), callId: c });
    if (verifyR.err) return { err: '媒体块创建并绑定成功但验证读取失败(block_id=' + blockId + '):' + verifyR.err };
    var verifyBlock = (verifyR.data && verifyR.data.block) || verifyR.data || {};
    var verify = verifyMediaBlock(verifyBlock, expectedType, isImage ? 'image' : 'file');
    if (verify.err) return { err: verify.err };
    return { data: { inserted: true, block_id: blockId, root_block_id: rootBlockId, container_block_id: media.containerBlockId, block_type: expectedType, media_type: mediaType, file_name: fileName, file_token: fileToken, parent_block_id: parentBid, document_url: docxDocUrl(docId) } };
  }
);

OP_RULES.docx_block_text_replace = ['docx-edit', 'mutation-confirm'];
OP_RULES.docx_insert_attachment = ['docx-edit', 'mutation-confirm'];
OP_RULES.docx_insert_media = ['docx-edit', 'mutation-confirm'];
