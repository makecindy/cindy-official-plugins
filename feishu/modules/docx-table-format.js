/* 云文档正文 Table（31）排版。所有坐标均基于同一文档版本。 */

var DOCX_TABLE_SELECTOR = DOCX_URL_P +
  ', table_index?:int(正文中第几个普通表格，从 1 起), table_block_id?:string(和 table_index 二选一，也可用表格块链接)';
var DOCX_TABLE_ALIGN = { left: 1, center: 2, right: 3 };
var DOCX_TABLE_MARKS = ['bold', 'italic', 'strikethrough', 'underline'];
var DOCX_TABLE_TEXT_TYPES = { 2: 'text', 3: 'heading1', 4: 'heading2', 5: 'heading3', 6: 'heading4',
  7: 'heading5', 8: 'heading6', 9: 'heading7', 10: 'heading8', 11: 'heading9',
  12: 'bullet', 13: 'ordered', 15: 'quote', 17: 'todo' };
var DOCX_TABLE_MAX_CELLS = 50;

function docxTablePath(documentId) {
  return API + '/open-apis/docx/v1/documents/' + encodeURIComponent(documentId);
}

async function docxTableRevision(documentId, callId) {
  var res = await api({ url: docxTablePath(documentId), callId: callId, requireEnvelope: true });
  if (res.err) return res;
  var doc = res.data && res.data.document;
  if (!doc || !Number.isSafeInteger(doc.revision_id) || doc.revision_id < 1) {
    return { err: '飞书未返回有效的文档版本，无法确认本次定位' };
  }
  return { revision: doc.revision_id };
}

async function docxTableGetBlock(documentId, blockId, revision, callId) {
  var res = await api({
    url: docxTablePath(documentId) + '/blocks/' + encodeURIComponent(blockId) +
      qs({ document_revision_id: revision }),
    callId: callId, requireEnvelope: true,
  });
  if (res.err) return res;
  var block = res.data && res.data.block;
  return block && block.block_id === blockId ? { block: block } : { err: '飞书未返回目标块 ' + blockId };
}

function docxTableLayout(block) {
  var prop = block.block_type === 31 && block.table && block.table.property;
  if (!prop || !Number.isSafeInteger(prop.row_size) || prop.row_size < 1 ||
    !Number.isSafeInteger(prop.column_size) || prop.column_size < 1) return null;
  return {
    table_block_id: block.block_id, rows: prop.row_size, columns: prop.column_size,
    column_width: Array.isArray(prop.column_width) ? prop.column_width : null,
    header_row: prop.header_row === true, header_column: prop.header_column === true,
  };
}

async function docxFindTable(a, callId) {
  var hasId = a.table_block_id !== undefined;
  var hasIndex = a.table_index !== undefined;
  if (hasId && (typeof a.table_block_id !== 'string' || !a.table_block_id.trim())) {
    return { err: 'table_block_id 必须是非空字符串' };
  }
  if (hasIndex && (!Number.isSafeInteger(a.table_index) || a.table_index < 1)) {
    return { err: 'table_index 必须是从 1 开始的整数' };
  }
  var anchor = typeof a.url_or_document_id === 'string' && a.url_or_document_id.trim().match(/#([A-Za-z0-9]+)$/);
  if ((hasId && hasIndex) || (anchor && (hasIndex || (hasId && a.table_block_id !== anchor[1])))) {
    return { err: '请只用一种方式定位正文表格：表格序号、表格块 ID 或表格块链接' };
  }
  var resolved = await resolveDocxDocumentId(a.url_or_document_id, callId);
  if (resolved.err) return resolved;
  var docId = resolved.documentId;
  var snapshot = await docxTableRevision(docId, callId);
  if (snapshot.err) return snapshot;
  var revision = snapshot.revision;
  var tableId = a.table_block_id || (anchor && anchor[1]);
  var block;
  if (tableId) {
    var found = await docxTableGetBlock(docId, tableId, revision, callId);
    if (found.err) return found;
    block = found.block;
  } else {
    var all = await fetchAllBlocks(docId, callId, revision);
    if (all.err) return all;
    var tables = all.items.filter(function (item) { return item && item.block_type === 31; });
    if (!tables.length) return { err: '该文档找不到正文普通表格' };
    if (hasIndex && a.table_index > tables.length) return { err: 'table_index 超出正文表格数 ' + tables.length };
    if (!hasIndex && tables.length > 1) {
      return { documentId: docId, revision: revision, tables: tables.map(function (table, i) {
        return Object.assign({ table_index: i + 1 }, docxTableLayout(table));
      }) };
    }
    block = tables[(a.table_index || 1) - 1];
  }
  var layout = docxTableLayout(block);
  if (!layout) return { err: '目标必须是结构完整的云文档正文普通表格（block_type=31）' };
  return { documentId: docId, revision: revision, block: block, layout: layout };
}

function docxTableRange(input) {
  var match = typeof input === 'string' && /^([A-Z]{1,3})([1-9]\d{0,5})(?::([A-Z]{1,3})([1-9]\d{0,5}))?$/i.exec(input.trim());
  if (!match) return { err: 'range 必须是单格或矩形，例如 B2 或 B2:D4' };
  function column(letters) {
    return letters.toUpperCase().split('').reduce(function (n, letter) {
      return n * 26 + letter.charCodeAt(0) - 64;
    }, 0);
  }
  var bounds = { left: column(match[1]), top: Number(match[2]), right: column(match[3] || match[1]),
    bottom: Number(match[4] || match[2]) };
  if (bounds.left > bounds.right || bounds.top > bounds.bottom ||
    (bounds.right - bounds.left + 1) * (bounds.bottom - bounds.top + 1) > DOCX_TABLE_MAX_CELLS) {
    return { err: 'range 必须从左上到右下，且一次最多 ' + DOCX_TABLE_MAX_CELLS + ' 格' };
  }
  return bounds;
}

async function docxTableReadCells(target, bounds, revision, callId) {
  var layout = target.layout;
  if (bounds.right > layout.columns || bounds.bottom > layout.rows) return { err: 'range 超出正文表格边界' };
  var ids = target.block.table.cells;
  if (!Array.isArray(ids) || ids.length !== layout.rows * layout.columns) {
    return { err: '飞书未提供完整行列坐标，无法安全定位单元格' };
  }
  var cells = [];
  for (var row = bounds.top; row <= bounds.bottom; row++) {
    for (var col = bounds.left; col <= bounds.right; col++) {
      var index = (row - 1) * layout.columns + col - 1;
      var merge = (target.block.table.property.merge_info || [])[index];
      var id = ids[index];
      if (!id || ids.indexOf(id) !== ids.lastIndexOf(id) ||
        (merge && (merge.row_span !== 1 || merge.col_span !== 1))) {
        return { err: '所选范围含合并单元格或缺少唯一坐标，请缩小到未合并单元格' };
      }
      var cell = await docxTableGetBlock(target.documentId, id, revision, callId);
      if (cell.err) return cell;
      if (cell.block.block_type !== 32 || cell.block.parent_id !== target.layout.table_block_id) {
        return { err: '目标坐标不是该正文表格的直接单元格' };
      }
      var children = await fetchAllChildren(target.documentId, id, callId, revision);
      if (children.err) return children;
      if (!Array.isArray(cell.block.children) ||
        JSON.stringify(cell.block.children) !== JSON.stringify(children.items.map(function (child) { return child.block_id; }))) {
        return { err: '单元格块结构与读回的子块不一致' };
      }
      cells.push({ row: row, column: col, blocks: children.items });
    }
  }
  return { cells: cells };
}

function docxTableOwn(value, key) {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function docxTableCompareValue(value) {
  if (Array.isArray(value)) return value.map(docxTableCompareValue);
  if (!value || typeof value !== 'object') return value;
  var out = Object.create(null);
  Object.keys(value).sort().forEach(function (key) { out[key] = docxTableCompareValue(value[key]); });
  return out;
}

function docxTableLink(url) {
  // GET may return a decoded URL; PATCH requires URL encoding.
  if (typeof url === 'string' && /^https?:\/\//i.test(url)) return encodeURIComponent(url);
  return url;
}

function docxTableRunStyle(style) {
  var out = Object.assign({}, style);
  if (out.link) out.link = Object.assign({}, out.link, { url: docxTableLink(out.link.url) });
  return out;
}

function docxTableComparableElements(elements) {
  var out = [];
  elements.forEach(function (element) {
    if (!element || !element.text_run) { out.push(docxTableCompareValue(element)); return; }
    var run = element.text_run;
    var style = docxTableRunStyle(run.text_element_style);
    Object.keys(style).forEach(function (key) {
      if (style[key] === false || style[key] === null ||
        (key === 'comment_ids' && Array.isArray(style[key]) && !style[key].length)) delete style[key];
    });
    var extras = Object.assign({}, element, { text_run: Object.assign({}, run) });
    delete extras.text_run.content;
    delete extras.text_run.text_element_style;
    var signature = JSON.stringify(docxTableCompareValue({ style: style, extras: extras }));
    var previous = out[out.length - 1];
    // Feishu can join or split adjacent runs with identical styles.
    if (previous && previous.signature === signature) previous.text += run.content;
    else out.push({ signature: signature, text: run.content });
  });
  return JSON.stringify(out);
}

function docxTableStylePlan(cells, style) {
  var requests = [];
  var marks = DOCX_TABLE_MARKS.filter(function (key) { return docxTableOwn(style, key); });
  for (var i = 0; i < cells.length; i++) {
    var cell = cells[i];
    for (var j = 0; j < cell.blocks.length; j++) {
      var block = cell.blocks[j];
      if (Array.isArray(block.children) && block.children.length) {
        return { err: '所选单元格含缩进列表或其他嵌套块，无法完整应用文字样式；请缩小范围' };
      }
      var field = DOCX_TABLE_TEXT_TYPES[block.block_type];
      if (!field) continue;
      var body = block[field];
      if (!body || !Array.isArray(body.elements)) return { err: '单元格文字块读回不完整，未写入' };
      var align = style.align && DOCX_TABLE_ALIGN[style.align];
      var updateAlign = align && ((body.style && body.style.align) || 1) !== align;
      var updateMarks = false;
      var elements = body.elements;
      if (marks.length && elements.length) {
        if (elements.some(function (el) {
          return !el || Object.keys(el).some(function (key) { return key !== 'text_run'; }) ||
            !el.text_run || typeof el.text_run.content !== 'string';
        })) {
          return { err: '所选文字包含提及、公式或其他内联对象，无法安全重写行内样式；可以单独修改对齐' };
        }
        elements = elements.map(function (el) {
          var existing = el.text_run.text_element_style || {};
          var next = docxTableRunStyle(existing);
          marks.forEach(function (key) {
            if ((existing[key] === true) !== style[key]) updateMarks = true;
            next[key] = style[key];
          });
          return { text_run: Object.assign({}, el.text_run, { text_element_style: next }) };
        });
      }
      if (!updateMarks && !updateAlign) continue;
      var patch = {};
      if (updateMarks && updateAlign) patch.update_text = { elements: elements, style: { align: align }, fields: [1] };
      else if (updateMarks) patch.update_text_elements = { elements: elements };
      else patch.update_text_style = { style: { align: align }, fields: [1] };
      if (requests.length >= DOCX_TABLE_MAX_CELLS) return { err: '一次最多更新 50 个文字块，请缩小范围' };
      requests.push({ blockId: block.block_id, patch: patch, field: field,
        elements: docxTableComparableElements(updateMarks ? elements : body.elements),
        style: Object.assign({}, body.style, updateAlign ? { align: align } : {}) });
    }
  }
  return { requests: requests };
}

function docxTableFormattingInput(a) {
  if (['row_height', 'row_heights', 'background_color', 'cell_background', 'cell_background_color'].some(function (key) {
    return docxTableOwn(a, key);
  })) return { err: '飞书 Docx 块更新接口未提供固定行高或整格底色写入' };
  var widths = a.column_widths;
  if (widths !== undefined && (!Array.isArray(widths) || !widths.length ||
    widths.length > DOCX_TABLE_MAX_CELLS || !widths.every(function (item, i) {
      return item && Number.isSafeInteger(item.column) && item.column > 0 &&
        Number.isSafeInteger(item.width) && item.width >= 50 &&
        widths.findIndex(function (other) { return other && other.column === item.column; }) === i;
    }))) return { err: 'column_widths 必须含互不重复、从 1 起的列号及整数宽度（至少 50 px）' };
  if ((a.header_row !== undefined && typeof a.header_row !== 'boolean') ||
    (a.header_column !== undefined && typeof a.header_column !== 'boolean')) {
    return { err: 'header_row 和 header_column 必须是布尔值' };
  }
  var style = a.text_style;
  if ((style === undefined) !== (a.range === undefined)) return { err: 'range 和 text_style 必须一起提供' };
  if (style !== undefined && (!style || typeof style !== 'object' || Array.isArray(style) ||
    !Object.keys(style).length || !Object.keys(style).every(function (key) {
      return key === 'align' ? typeof style[key] === 'string' && docxTableOwn(DOCX_TABLE_ALIGN, style[key]) :
        DOCX_TABLE_MARKS.indexOf(key) !== -1 && typeof style[key] === 'boolean';
    }))) return { err: 'text_style 支持 align(left/center/right) 和布尔型 bold、italic、strikethrough、underline' };
  if (!widths && a.header_row === undefined && a.header_column === undefined && !style) {
    return { err: '至少提供列宽、表头或单元格文字样式；飞书 Docx 块更新接口未提供固定行高或整格底色写入' };
  }
  return style ? docxTableRange(a.range) : {};
}

function docxTableLayoutPlan(a, layout) {
  var widths = a.column_widths || [];
  if (widths.some(function (item) { return item.column > layout.columns; })) return { err: '列号超出正文表格边界' };
  if (widths.length && (!layout.column_width || layout.column_width.length !== layout.columns)) {
    return { err: '飞书未返回完整列宽，无法核对目标列及相邻列' };
  }
  var expected = Object.assign({}, layout, { column_width: layout.column_width && layout.column_width.slice() });
  var requests = [];
  widths.forEach(function (item) {
    var index = item.column - 1;
    if (expected.column_width[index] === item.width) return;
    expected.column_width[index] = item.width;
    requests.push({ column_index: index, column_width: item.width });
  });
  var headers = {};
  ['header_row', 'header_column'].forEach(function (key) {
    if (a[key] === undefined || a[key] === layout[key]) return;
    headers[key] = a[key];
    expected[key] = a[key];
  });
  if (Object.keys(headers).length) requests.push(headers);
  return { expected: expected, requests: requests };
}

async function docxTablePatch(documentId, blockPath, body, revision, callId) {
  var res = await api({ url: docxTablePath(documentId) + '/blocks/' + blockPath +
    qs({ document_revision_id: revision }), method: 'PATCH', body: body, callId: callId,
    requireEnvelope: true, noRetry: true });
  if (res.err) return res;
  var next = res.data && res.data.document_revision_id;
  return Number.isSafeInteger(next) && next > revision ? { revision: next } :
    { err: '飞书未返回新版本，无法确认写入结果' };
}

function docxTableStyleVerified(block, plan) {
  var body = block && block[plan.field];
  if (!body || !Array.isArray(body.elements) || docxTableComparableElements(body.elements) !== plan.elements) return false;
  var actual = Object.assign({}, body.style);
  var expected = Object.assign({}, plan.style);
  actual.align = actual.align || 1;
  expected.align = expected.align || 1;
  return JSON.stringify(docxTableCompareValue(actual)) === JSON.stringify(docxTableCompareValue(expected));
}

op('docx_read_table_layout', 'docx',
  '读取云文档正文普通表格的行列数、各列像素宽、首行/首列表头。可按 B2 或 B2:D4 读回内部文字块和样式。未指定目标且有多张表时列出表格序号供选择。',
  DOCX_TABLE_SELECTOR + ', range?:string(A1 坐标，从 1 开始，最多 50 格)',
  async function (a, c) {
    var bounds = a.range === undefined ? null : docxTableRange(a.range);
    if (bounds && bounds.err) return bounds;
    var target = await docxFindTable(a, c);
    if (target.err) return target;
    var data = { document_url: docxDocUrl(target.documentId), document_revision_id: target.revision };
    if (target.tables) return { data: Object.assign(data, { tables: target.tables }) };
    data.layout = target.layout;
    if (!bounds) return { data: data };
    var selected = await docxTableReadCells(target, bounds, target.revision, c);
    if (selected.err) return selected;
    data.cells = selected.cells;
    return { data: data };
  });

wop('docx_format_table', 'docx',
  '调整已有云文档正文普通表格。可改指定列像素宽、开启或关闭首行/首列表头，或按 A1 坐标设置单元格内多段文字的样式。先读布局确认目标，与用户确认后执行。包含内联对象的单元格可单独对齐，包含缩进列表等嵌套块的单元格不可应用文字样式。本工具的块更新接口不提供固定行高和整格底色。',
  DOCX_TABLE_SELECTOR + ', column_widths?:[{column*:int(从1起),width*:int(px,至少50)}], header_row?:bool, header_column?:bool' +
    ', range?:string(如 B2:D4，最多 50 格), text_style?:{align?:left|center|right,bold?:bool,italic?:bool,strikethrough?:bool,underline?:bool}',
  async function (a, c) {
    var bounds = docxTableFormattingInput(a);
    if (bounds.err) return bounds;
    var target = await docxFindTable(a, c);
    if (target.err) return target;
    if (target.tables) return { data: { status: 'needs_table_selection', tables: target.tables,
      document_url: docxDocUrl(target.documentId) } };
    var layoutPlan = docxTableLayoutPlan(a, target.layout);
    if (layoutPlan.err) return layoutPlan;
    var styleRequests = [];
    if (a.text_style) {
      var selected = await docxTableReadCells(target, bounds, target.revision, c);
      if (selected.err) return selected;
      var stylePlan = docxTableStylePlan(selected.cells, a.text_style);
      if (stylePlan.err) return stylePlan;
      styleRequests = stylePlan.requests;
    }
    var revision = target.revision;
    var result = { status: 'verified', layout: target.layout, document_url: docxDocUrl(target.documentId),
      document_revision_id: revision, updated_layout_steps: 0, verified_text_blocks: 0 };
    function unsure(error) {
      result.status = result.updated_layout_steps || result.verified_text_blocks ? 'partial' : 'unverified';
      result.warning = error + '。请先用 docx_read_table_layout 核对，再决定是否重试。';
      return { data: result };
    }
    for (var i = 0; i < layoutPlan.requests.length; i++) {
      var layoutStep = await docxTablePatch(target.documentId, encodeURIComponent(target.layout.table_block_id),
        { update_table_property: layoutPlan.requests[i] }, revision, c);
      if (layoutStep.err) return unsure(layoutStep.err);
      revision = result.document_revision_id = layoutStep.revision;
      result.updated_layout_steps++;
    }
    if (layoutPlan.requests.length) {
      var readLayout = await docxTableGetBlock(target.documentId, target.layout.table_block_id, revision, c);
      if (readLayout.err) return unsure(readLayout.err);
      result.layout = docxTableLayout(readLayout.block);
      if (JSON.stringify(result.layout) !== JSON.stringify(layoutPlan.expected)) return unsure('实际表格属性与请求不一致');
    }
    if (styleRequests.length) {
      var patch = await docxTablePatch(target.documentId, 'batch_update', { requests: styleRequests.map(function (plan) {
        return Object.assign({ block_id: plan.blockId }, plan.patch);
      }) }, revision, c);
      if (patch.err) return unsure(patch.err);
      revision = result.document_revision_id = patch.revision;
      for (var j = 0; j < styleRequests.length; j++) {
        var plan = styleRequests[j];
        var readBlock = await docxTableGetBlock(target.documentId, plan.blockId, revision, c);
        if (readBlock.err || !docxTableStyleVerified(readBlock.block, plan)) {
          return unsure(readBlock.err || '文字样式或原文读回与预期不一致');
        }
        result.verified_text_blocks++;
      }
    }
    return { data: result };
  });

OP_RULES.docx_format_table = ['docx-edit', 'mutation-confirm'];
