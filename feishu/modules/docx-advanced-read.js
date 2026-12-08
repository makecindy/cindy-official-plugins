/* ═══ MODULE:docx-advanced-read —— 精确读取 + 同步块只读 ═════════════
 * 挂载点:main.js 组装时追加到末尾。
 * 依赖全局:api / qs / fail / op / resolveDocxDocumentId / API / DOCX_URL_P。
 *
 * 使用 documentBlock.list 分页拉全文档所有块,本地构建 outline / 搜索 /
 * 同步块定位。不创建同步块,不触发数据刷新。
 * ════════════════════════════════════════════════════════════════════ */

var DOCX_HEADING_TYPES = { 3: 1, 4: 1, 5: 1, 6: 1, 7: 1, 8: 1, 9: 1 };
var DOCX_HEADING_LABELS = { 3: 'H1', 4: 'H2', 5: 'H3', 6: 'H4', 7: 'H5', 8: 'H6', 9: 'H7' };

var BLOCK_TEXT_FIELDS = { 2: 'text', 12: 'bullet', 13: 'ordered', 14: 'code', 15: 'quote', 17: 'todo',
  3: 'heading1', 4: 'heading2', 5: 'heading3', 6: 'heading4', 7: 'heading5',
  8: 'heading6', 9: 'heading7', 10: 'heading8', 11: 'heading9' };

/** 从 block 提取纯文本。 */
function blockPlainText(block) {
  if (!block) return '';
  var fn = BLOCK_TEXT_FIELDS[block.block_type];
  if (!fn) return '';
  var v = block[fn];
  if (!v || !Array.isArray(v.elements)) return '';
  var parts = [];
  for (var i = 0; i < v.elements.length; i++) {
    var el = v.elements[i];
    if (el && el.text_run && typeof el.text_run.content === 'string') parts.push(el.text_run.content);
  }
  return parts.join('');
}

/** 提取文本元素数组的纯文本(用于 source_synced 的 elements)。 */
function textElementsToPlain(elements) {
  if (!Array.isArray(elements)) return '';
  var parts = [];
  for (var i = 0; i < elements.length; i++) {
    var el = elements[i];
    if (el && el.text_run && typeof el.text_run.content === 'string') parts.push(el.text_run.content);
  }
  return parts.join('');
}

/**
 * 分页拉取(带页数上限与重复 page_token 检测)。
 * fetchPage(pageToken) → { err } | { data:{items,has_more,page_token} }。
 * 空页但 has_more 继续;重复 token 或达上限仍 has_more 时 fail closed。
 */
async function paginateItems(fetchPage, maxPages) {
  var limit = maxPages || 20;
  var all = [];
  var pageToken = undefined;
  var seen = {};
  var pages = 0;
  var lastHasMore = false;
  var lastPageToken = null;
  for (pages = 0; pages < limit; pages++) {
    var r = await fetchPage(pageToken);
    if (r.err) return { err: r.err };
    var items = (r.data && r.data.items) || [];
    for (var j = 0; j < items.length; j++) all.push(items[j]);
    lastHasMore = r.data && r.data.has_more === true;
    lastPageToken = r.data && r.data.page_token;
    // has_more !== true 才视为分页结束。
    if (!lastHasMore) break;
    // has_more === true 时 page_token 必须是 trim 后非空字符串,否则 fail closed。
    if (typeof lastPageToken !== 'string' || !lastPageToken.trim()) {
      return { err: '分页 has_more=true 但 page_token 缺失或非法(' + String(lastPageToken) + '),无法继续,已终止' };
    }
    lastPageToken = lastPageToken.trim();
    if (seen[lastPageToken]) {
      return { err: '分页 page_token 重复(' + lastPageToken + '),疑似死循环,已终止' };
    }
    seen[lastPageToken] = 1;
    pageToken = lastPageToken;
  }
  if (pages >= limit && lastHasMore && lastPageToken) {
    return { err: '内容超过读取上限(' + limit + ' 页),结果不完整;请缩小范围或改用其他定位方式' };
  }
  return { items: all };
}

/** 使用 documentBlock.list 分页拉全文档所有块(上限 20 页)。 */
async function fetchAllBlocks(documentId, callId, revision) {
  return paginateItems(function (pageToken) {
    var params = { page_size: 500, document_revision_id: revision };
    if (pageToken) params.page_token = pageToken;
    return api({
      url: API + '/open-apis/docx/v1/documents/' + encodeURIComponent(documentId) + '/blocks' + qs(params),
      callId: callId,
    });
  }, 20);
}

/** 分页拉全指定父块的直接子块(上限 20 页)。 */
async function fetchAllChildren(documentId, blockId, callId, revision) {
  return paginateItems(function (pageToken) {
    var params = { page_size: 500, document_revision_id: revision };
    if (pageToken) params.page_token = pageToken;
    return api({
      url: API + '/open-apis/docx/v1/documents/' + encodeURIComponent(documentId) +
        '/blocks/' + encodeURIComponent(blockId) + '/children' + qs(params),
      callId: callId,
    });
  }, 20);
}

/* ── docx_read_outline ─────────────────────────────────────────────── */

op('docx_read_outline', 'docx',
  '读取飞书文档的标题大纲层级树。使用 documentBlock.list 深度遍历拉全所有块,按返回顺序和标题级别(block_type 3-9 → level 1-7)维护标题栈,构建分层结构(block_id/level/text/depth/path/sub_headings)。标题层级由标题级别决定,不依赖块 parent_id;普通段落不改变标题栈。',
  'url_or_document_id*:string(飞书 wiki/docx URL 或裸 document_id)',
  async function (a, c) {
    var resolved = await resolveDocxDocumentId(String(a.url_or_document_id || ''), c);
    if (resolved.err) return { err: resolved.err };
    var docId = resolved.documentId;
    var allR = await fetchAllBlocks(docId, c);
    if (allR.err) return { err: allR.err };
    var blocks = allR.items;

    // 标题栈:按 documentBlock.list 顺序维护,标题层级由 block_type 决定。
    // 栈内每个节点 { level, text, sub_headings:[] }。普通段落不改栈。
    var outline = [];
    var stack = [];
    var headingCount = 0;
    var maxDepth = 0;

    for (var i = 0; i < blocks.length; i++) {
      var b = blocks[i];
      if (!DOCX_HEADING_TYPES[b.block_type]) continue; // 普通段落不改标题栈
      var level = b.block_type - 2; // 3-9 → 1-7
      var label = DOCX_HEADING_LABELS[b.block_type] || ('H' + level);
      var text = blockPlainText(b);
      // 弹出所有 level >= 当前 level 的标题,保持栈顶是当前标题的父级
      while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
      var pathParts = [];
      for (var s = 0; s < stack.length; s++) pathParts.push(stack[s].text);
      pathParts.push(text);
      var node = {
        block_id: b.block_id, block_type: b.block_type, level: level, label: label,
        text: text, depth: stack.length + 1, path: pathParts.join(' > '), sub_headings: [],
      };
      if (stack.length) stack[stack.length - 1].sub_headings.push(node);
      else outline.push(node);
      stack.push(node);
      headingCount++;
      if (node.depth > maxDepth) maxDepth = node.depth;
    }

    return { data: { document_id: docId, heading_count: headingCount, max_depth: maxDepth, total_blocks: blocks.length, outline: outline } };
  }
);

/* ── docx_search_blocks ────────────────────────────────────────────── */

op('docx_search_blocks', 'docx',
  '在文档块纯文本中搜索关键词。使用 documentBlock.list 拉全所有块,本地匹配,返回匹配块的 block_id/text/block_type/parent_id 及最多 3 级父路径。不区分大小写。',
  'url_or_document_id*:string, keyword*:string, max_results?:int(默认 20,上限 50)',
  async function (a, c) {
    if (!a.keyword || !String(a.keyword).trim()) return { err: '需要 keyword' };
    var keyword = String(a.keyword).toLowerCase();
    var maxResults = a.max_results ? Math.min(Math.floor(Number(a.max_results)), 50) : 20;
    var resolved = await resolveDocxDocumentId(String(a.url_or_document_id || ''), c);
    if (resolved.err) return { err: resolved.err };
    var docId = resolved.documentId;
    var allR = await fetchAllBlocks(docId, c);
    if (allR.err) return { err: allR.err };
    var blocks = allR.items;

    // parent_id 映射 + block 索引(仅用于路径提示,不决定搜索范围)
    var blockMap = {};
    var parentMap = {};
    for (var i = 0; i < blocks.length; i++) {
      blockMap[blocks[i].block_id] = blocks[i];
      parentMap[blocks[i].block_id] = blocks[i].parent_id;
    }
    var pathCache = {};
    function resolvePath(bId) {
      if (pathCache[bId]) return pathCache[bId];
      var parts = [], cur = bId;
      for (var level = 0; level < 3 && cur; level++) {
        if (cur === docId) break;
        var pid = parentMap[cur];
        var found = blockMap[cur];
        if (found) { var t = blockPlainText(found); if (t) parts.unshift(t.length > 40 ? t.slice(0, 40) + '…' : t); }
        cur = pid;
      }
      pathCache[bId] = parts.join(' > ');
      return pathCache[bId];
    }
    var results = [];
    for (var k = 0; k < blocks.length && results.length < maxResults; k++) {
      var b = blocks[k], text = blockPlainText(b);
      if (!text) continue;
      if (text.toLowerCase().indexOf(keyword) >= 0)
        results.push({ block_id: b.block_id, block_type: b.block_type, text: text.length > 200 ? text.slice(0, 200) + '…' : text, parent_id: b.parent_id, path: resolvePath(b.block_id) });
    }
    return { data: { document_id: docId, keyword: String(a.keyword), total_blocks_searched: blocks.length, match_count: results.length, truncated: results.length >= maxResults, results: results } };
  }
);

/* ── 同步块辅助 ────────────────────────────────────────────────────── */

function isSyncBlock(blockType) { return blockType === 49 || blockType === 50; }

/* ── docx_sync_block_locate ────────────────────────────────────────── */

op('docx_sync_block_locate', 'docx',
  '搜索文档中所有同步块(block_type 49=source_synced, 50=reference_synced),返回 block_id/block_type/parent_id。使用 documentBlock.list,分页完整。仅定位已有同步块:飞书公开 OpenAPI 不支持创建同步块,本工具也不创建;用户要新建同步块请在飞书网页手工「复制并同步/粘贴为同步块」。找到同步块后继续用 docx_sync_block_read 读关系与内容。',
  'url_or_document_id*:string',
  async function (a, c) {
    var resolved = await resolveDocxDocumentId(String(a.url_or_document_id || ''), c);
    if (resolved.err) return { err: resolved.err };
    var docId = resolved.documentId;
    var allR = await fetchAllBlocks(docId, c);
    if (allR.err) return { err: allR.err };
    var results = [];
    for (var i = 0; i < allR.items.length; i++) {
      var b = allR.items[i];
      if (isSyncBlock(b.block_type)) results.push({ block_id: b.block_id, block_type: b.block_type, parent_id: b.parent_id });
    }
    return { data: { document_id: docId, sync_block_count: results.length, sync_blocks: results } };
  }
);

/* ── docx_sync_block_read ──────────────────────────────────────────── */

op('docx_sync_block_read', 'docx',
  '读取同步块详情。block_type=49 返回 source_synced.elements(源同步块自身的富文本标题行,非正文)+ 同步块自身直接子块(children 才是同步正文);block_type=50(reference_synced)按 source_document_id/source_block_id 只读取源块(校验为 type49/source_synced),子块为源块的直接子块(即引用同步块展示的内容),children_origin 区分引用块自身与源内容。仅读取已有同步块,飞书公开 OpenAPI 不支持创建,本工具也不创建。不触发数据刷新。非同步块 block_id 拒绝。读完后若要改正文,选一个普通 child block_id 用 docx_block_text_replace(复杂样式用 docx_update_block),改后再读源与引用核验关系 ID 不变、内容同步。',
  DOCX_URL_P + ', block_id*:string(从 docx_sync_block_locate 获取)',
  async function (a, c) {
    if (!a.block_id) return { err: '需要 block_id(从 docx_sync_block_locate 获取)' };
    var bid = String(a.block_id).trim();
    var resolved = await resolveDocxDocumentId(String(a.url_or_document_id || ''), c);
    if (resolved.err) return { err: resolved.err };
    var docId = resolved.documentId;
    var blockR = await api({
      url: API + '/open-apis/docx/v1/documents/' + encodeURIComponent(docId) + '/blocks/' + encodeURIComponent(bid), callId: c,
    });
    if (blockR.err) return { err: blockR.err };
    var block = (blockR.data && blockR.data.block) || blockR.data || {};
    if (!isSyncBlock(block.block_type)) return { err: 'block_id=' + bid + ' 不是同步块(实际 block_type=' + block.block_type + ',期望 49 或 50)' };

    // 严格按官方生成 schema 解包并校验关键字段。
    var kind = null;
    var source = null;
    // children_origin 标记 children 取自哪:type49 取同步块自身直接子块;type50 取源块直接子块。
    var childrenOrigin = 'sync_block';
    var childrenDocId = docId;
    var childrenBlockId = bid;
    if (block.block_type === 49) {
      kind = 'source_synced';
      var ss = block.source_synced;
      if (!ss || typeof ss !== 'object') {
        return { err: 'block_type=49 缺少 source_synced 对象' };
      }
      if (!Array.isArray(ss.elements)) {
        return { err: 'block_type=49 的 source_synced.elements 缺失或非数组' };
      }
      source = { elements: ss.elements, align: ss.align !== undefined ? ss.align : null, title: textElementsToPlain(ss.elements) };
    } else {
      kind = 'reference_synced';
      var rs = block.reference_synced;
      if (!rs || typeof rs !== 'object') {
        return { err: 'block_type=50 缺少 reference_synced 对象' };
      }
      var sbid = typeof rs.source_block_id === 'string' ? rs.source_block_id.trim() : '';
      var sdid = typeof rs.source_document_id === 'string' ? rs.source_document_id.trim() : '';
      if (!sbid) return { err: 'block_type=50 的 reference_synced.source_block_id 缺失或为空' };
      if (!sdid) return { err: 'block_type=50 的 reference_synced.source_document_id 缺失或为空' };

      // type50 引用块自身 children 为空,UI 内容来自 B 源块(source_synced)。
      // 必须按 source_document_id/source_block_id 只读取源块,并分页读取源块的直接子块。
      var srcBlockR = await api({
        url: API + '/open-apis/docx/v1/documents/' + encodeURIComponent(sdid) + '/blocks/' + encodeURIComponent(sbid),
        callId: c,
      });
      if (srcBlockR.err) return { err: srcBlockR.err };
      var srcBlock = (srcBlockR.data && srcBlockR.data.block) || srcBlockR.data || {};
      if (srcBlock.block_type !== 49) {
        return { err: 'reference_synced 的源块不是 source_synced(实际 block_type=' + srcBlock.block_type + '),无法读取同步内容' };
      }
      var srcSs = srcBlock.source_synced;
      if (!srcSs || typeof srcSs !== 'object') {
        return { err: 'reference_synced 的源块缺少 source_synced 对象' };
      }
      if (!Array.isArray(srcSs.elements)) {
        return { err: 'reference_synced 的源块 source_synced.elements 缺失或非数组' };
      }
      source = {
        source_block_id: sbid,
        source_document_id: sdid,
        source_block_type: 49,
        elements: srcSs.elements,
        align: srcSs.align !== undefined ? srcSs.align : null,
        title: textElementsToPlain(srcSs.elements),
      };
      childrenOrigin = 'source_block';
      childrenDocId = sdid;
      childrenBlockId = sbid;
    }

    var childR = await fetchAllChildren(childrenDocId, childrenBlockId, c);
    if (childR.err) return { err: childR.err };

    return { data: { block_id: bid, block_type: block.block_type, kind: kind, parent_id: block.parent_id, document_id: docId, source: source, children_origin: childrenOrigin, children: childR.items, child_count: childR.items.length } };
  }
);

OP_RULES.docx_read_outline = ['read'];
OP_RULES.docx_search_blocks = ['read'];
OP_RULES.docx_sync_block_locate = ['read'];
OP_RULES.docx_sync_block_read = ['read'];
