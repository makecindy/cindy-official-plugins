/* -- 普通电子表格的合并、列宽和单元格样式 -- */

var SH_FORMAT_TARGET_DOC = SH_TARGET_DOC + ', sheet?:string(sheet_id 或页签标题，范围中的页签前缀优先)';
var SH_FORMAT_RANGE_DOC = SH_FORMAT_TARGET_DOC + ', range*:string(有明确起止单元格的 A1 范围，如 A2:D10 或 Sheet1!A2:D10)';

async function shFormatWorkbook(spreadsheet, callId) {
  var resolved = await shResolve(spreadsheet, callId);
  if (resolved.err) return resolved;
  var meta = await shSheetsMeta(resolved.token, callId, true);
  if (meta.err) return meta;
  if (!Array.isArray(meta.sheets) || meta.sheets.some(function (item) { return !item || !item.sheet_id; })) {
    return { err: '飞书未返回有效的页签列表' };
  }
  return { token: resolved.token, sheetHint: resolved.sheetHint, sheets: meta.sheets };
}

async function shFormatTarget(a, callId, kind) {
  var workbook = await shFormatWorkbook(a.spreadsheet, callId);
  return workbook.err ? workbook : shFormatRange(a, workbook, kind);
}

function shFormatRange(a, workbook, kind) {
  var columnsOnly = kind === 'column';
  var rowsOnly = kind === 'row';
  if (typeof a.range !== 'string') return { err: '需要 range' };
  var split = shSplitRange(a.range.trim());
  if (a.range.indexOf('!') >= 0 && !split.prefix) return { err: '范围中的页签前缀不能为空' };
  if (a.sheet !== undefined && (typeof a.sheet !== 'string' || !a.sheet.trim())) return { err: 'sheet 必须是页签 ID 或标题' };
  var range = split.body.trim();
  var columnPattern = /^\$?[A-Z]+(?::\$?[A-Z]+)?$/i;
  var rowPattern = /^\$?[1-9]\d*(?::\$?[1-9]\d*)?$/;
  var cellPattern = /^\$?[A-Z]+\$?[1-9]\d*(?::\$?[A-Z]+\$?[1-9]\d*)?$/i;
  var valid = columnsOnly ? columnPattern.test(range) : rowsOnly ? rowPattern.test(range) :
    cellPattern.test(range) || (kind === 'open' && (columnPattern.test(range) || rowPattern.test(range)));
  if (!valid) {
    return { err: columnsOnly ? 'range 必须是列字母或列范围，如 B:D' :
      rowsOnly ? 'range 必须是行号或行范围，如 2:4' : 'range 必须是有效的 A1 范围，如 A2:D10' };
  }
  range = range.replace(/\$/g, '').toUpperCase();
  var selector = split.prefix || a.sheet || workbook.sheetHint;
  var target = shTarget(workbook.sheets, selector);
  if (target.err) return target;
  var sheet = target.sheet;
  if (selector && selector !== sheet.sheet_id && workbook.sheets.filter(function (item) {
    return item.title === selector;
  }).length > 1) return { err: '页签标题有重复，请传 sheet_id' };
  var grid = sheet.grid_properties;
  if (!grid || (sheet.resource_type && sheet.resource_type !== 'sheet')) {
    return { err: '仅支持普通电子表格页签' };
  }
  // 列宽的 A1 范围借用首行，仅用于核对列索引和查询布局。
  var parts = range.split(':');
  var cellRange = columnsOnly ? parts[0] + '1:' + parts[parts.length - 1] + '1' :
    rowsOnly ? 'A' + parts[0] + ':A' + parts[parts.length - 1] : range;
  var bounds = shAiParseColorRange(cellRange, grid);
  if (!bounds || bounds.endCol > grid.column_count || bounds.endRow > grid.row_count ||
    !Number.isSafeInteger(grid.column_count) || !Number.isSafeInteger(grid.row_count)) {
    return { err: 'range 的起止顺序无效或超出页签范围' };
  }
  if (kind === 'open' && !cellPattern.test(range)) {
    cellRange = shColLetter(bounds.startCol) + bounds.startRow + ':' + shColLetter(bounds.endCol) + bounds.endRow;
  }
  return {
    token: workbook.token, sheetId: sheet.sheet_id, range: range, bounds: bounds, meta: sheet,
    rows: bounds.endRow - bounds.startRow + 1, cols: bounds.endCol - bounds.startCol + 1,
    cellRange: cellRange, qualifiedRange: sheet.sheet_id + '!' + cellRange,
    result: {
      spreadsheet_token: workbook.token, sheet_id: sheet.sheet_id, sheet_title: sheet.title, range: range,
      url: shUrl(workbook.token) + '?sheet=' + encodeURIComponent(sheet.sheet_id),
    },
  };
}

async function shFormatWrite(options, action) {
  options.requireEnvelope = true;
  options.noRetry = true;
  var result;
  try {
    result = await api(options);
  } catch (e) {
    return { err: action + '结果未知，请先核对目标区域再重试。' + e.message };
  }
  if (result.err && (result.resultUnknown || result.status === undefined || result.status >= 500)) {
    return { err: action + '结果未知，请先核对目标区域再重试。' + result.err };
  }
  return result;
}

// Sheets v3 返回从 0 开始的闭区间，内部统一为从 1 开始。
function shMergeRanges(meta) {
  var merges = meta.merges === undefined ? [] : meta.merges;
  if (!Array.isArray(merges)) return null;
  var ranges = [];
  for (var merge of merges) {
    if (!merge || ![merge.start_row_index, merge.end_row_index,
      merge.start_column_index, merge.end_column_index].every(function (n) { return Number.isInteger(n) && n >= 0; }) ||
      merge.start_row_index > merge.end_row_index || merge.start_column_index > merge.end_column_index) return null;
    ranges.push({ startRow: merge.start_row_index + 1, endRow: merge.end_row_index + 1,
      startCol: merge.start_column_index + 1, endCol: merge.end_column_index + 1 });
  }
  return ranges;
}

function shBoundsOverlap(a, b) {
  return a.startRow <= b.endRow && b.startRow <= a.endRow && a.startCol <= b.endCol && b.startCol <= a.endCol;
}

function shBoundsContain(a, b) {
  return a.startRow <= b.startRow && a.endRow >= b.endRow && a.startCol <= b.startCol && a.endCol >= b.endCol;
}

function shMergeExpected(target, type) {
  var b = target.bounds;
  if (type === 'all') return [b];
  var result = [];
  if (type === 'rows') {
    for (var row = b.startRow; row <= b.endRow; row++) {
      result.push({ startRow: row, endRow: row, startCol: b.startCol, endCol: b.endCol });
    }
  } else {
    for (var col = b.startCol; col <= b.endCol; col++) {
      result.push({ startRow: b.startRow, endRow: b.endRow, startCol: col, endCol: col });
    }
  }
  return result;
}

function shMergeMatches(sheet, target, expected) {
  var ranges = shMergeRanges(sheet);
  if (!ranges) return false;
  var hits = ranges.filter(function (range) { return shBoundsOverlap(range, target.bounds); });
  return hits.length === expected.length && hits.every(function (hit) {
    return expected.some(function (item) { return shBoundsContain(hit, item) && shBoundsContain(item, hit); });
  });
}

async function shFormatSheetAfter(target, callId) {
  var r = await shSheetsMeta(target.token, callId, true);
  return !r.err && Array.isArray(r.sheets) ? r.sheets.find(function (sheet) { return sheet.sheet_id === target.sheetId; }) : null;
}

async function shMergeReadValues(target, callId) {
  var read = await api({
    url: shV2Base(target.token) + '/values/' + encodeURIComponent(target.qualifiedRange) + qs({ valueRenderOption: 'Formula' }),
    callId: callId, requireEnvelope: true,
  });
  if (read.err) return read;
  var valueRange = read.data && read.data.valueRange;
  var values = valueRange && valueRange.values;
  if (valueRange && valueRange.range === '' && (values === undefined || values === null ||
    (Array.isArray(values) && values.length === 0))) return { values: [] };
  if (!valueRange || valueRange.range !== target.qualifiedRange || !Array.isArray(values) ||
    values.length > target.rows || values.some(function (row) {
      return !Array.isArray(row) || row.length > target.cols;
    })) return { err: '飞书未完整返回指定范围的值和公式' };
  return { values: values };
}

var SH_MERGE_TYPES = { all: 'MERGE_ALL', rows: 'MERGE_ROWS', columns: 'MERGE_COLUMNS' };

function shPrepareMerge(target, type) {
  if (!Object.prototype.hasOwnProperty.call(SH_MERGE_TYPES, type)) return { err: 'merge_type 必须是 all、rows 或 columns' };
  if (target.rows * target.cols < 2 || target.rows > 5000 || target.cols > 100 ||
    (type === 'rows' && target.cols < 2) || (type === 'columns' && target.rows < 2)) {
    return { err: '每组合并至少含两个单元格，范围最多 5000 行、100 列' };
  }
  var expected = shMergeExpected(target, type);
  var ranges = shMergeRanges(target.meta);
  if (!ranges) return { err: '飞书未返回可核验的合并信息' };
  if (shMergeMatches(target.meta, target, expected)) return { expected: expected, unchanged: true };
  if (ranges.some(function (r) { return shBoundsOverlap(r, target.bounds); })) {
    return { err: '范围与现有合并区域交叠' };
  }
  return { expected: expected };
}

async function shCheckMergeContents(target, type, callId) {
  var before = await shMergeReadValues(target, callId);
  if (before.err) return { err: '无法检查合并范围中的值和公式：' + before.err };
  for (var row = 0; row < before.values.length; row++) {
    for (var col = 0; col < before.values[row].length; col++) {
      if ((row === 0 && col === 0) || (type === 'rows' && col === 0) || (type === 'columns' && row === 0)) continue;
      var value = before.values[row][col];
      if (value !== null && value !== '') {
        var cell = shColLetter(target.bounds.startCol + col) + (target.bounds.startRow + row);
        return { err: '合并会覆盖 ' + cell + ' 的内容。请先保留或移走内容再合并' };
      }
    }
  }
  return {};
}

wop('sheet_merge_cells', 'sheet',
  '按整区、逐行或逐列合并。若会覆盖每组左上角以外的值或公式则拒绝。执行前与用户确认',
  SH_FORMAT_RANGE_DOC + ', merge_type?:enum(all|rows|columns，默认 all)',
  async function (a, c) {
    var target = await shFormatTarget(a, c);
    if (target.err) return target;
    var type = a.merge_type === undefined ? 'all' : a.merge_type;
    var plan = shPrepareMerge(target, type);
    if (plan.err) return plan;
    var result = Object.assign(target.result, { merged: true, merge_type: type });
    if (plan.unchanged) return { data: Object.assign(result, { changed: false }) };

    var before = await shCheckMergeContents(target, type, c);
    if (before.err) return before;
    var write = await shFormatWrite({
      url: shV2Base(target.token) + '/merge_cells', method: 'POST',
      body: { range: target.qualifiedRange, mergeType: SH_MERGE_TYPES[type] }, callId: c,
    }, '合并');
    if (write.err) return write;
    var after = await shFormatSheetAfter(target, c);
    if (!after || !shMergeMatches(after, target, plan.expected)) {
      return { err: '合并请求已发出，但未能回读确认合并状态。请核对目标区域' };
    }
    return { data: Object.assign(result, { changed: true }) };
  });

wop('sheet_unmerge_cells', 'sheet', '取消指定范围内的合并。范围必须完整覆盖受影响的合并区域。执行前与用户确认',
  SH_FORMAT_RANGE_DOC,
  async function (a, c) {
    var target = await shFormatTarget(a, c);
    if (target.err) return target;
    var ranges = shMergeRanges(target.meta);
    if (!ranges) return { err: '飞书未返回可核验的合并信息' };
    var affected = ranges.filter(function (r) { return shBoundsOverlap(r, target.bounds); });
    if (affected.some(function (r) { return !shBoundsContain(target.bounds, r); })) {
      return { err: '请完整指定受影响的合并区域' };
    }
    var result = Object.assign(target.result, { merged: false, changed: affected.length > 0 });
    if (!affected.length) return { data: result };
    var write = await shFormatWrite({
      url: shV2Base(target.token) + '/unmerge_cells', method: 'POST',
      body: { range: target.qualifiedRange }, callId: c,
    }, '取消合并');
    if (write.err) return write;
    var after = await shFormatSheetAfter(target, c);
    return after && shMergeMatches(after, target, []) ? { data: result } :
      { err: '取消合并请求已发出，但未能回读确认。请核对目标区域' };
  });

async function shLayoutRead(target, callId, infoType, range) {
  var input = shFormatInput(target, { info_type: infoType });
  if (range) input.range = range;
  var response = await shFormatInvoke(target, 'get_sheet_structure', input, callId, false);
  if (response.err) return response;
  if (!shObject(response.data) || (response.data.sheet_id && response.data.sheet_id !== target.sheetId)) {
    return { err: '飞书返回的布局与目标页签不符' };
  }
  return response;
}

function shResizeSettings(type, size, axis) {
  if (type === undefined) type = 'pixel';
  if (type === 'pixel') {
    if (!Number.isSafeInteger(size) || size <= 0) return { err: '像素尺寸必须是大于 0 的整数' };
    return { mode: { type: type, value: size } };
  }
  if ((type !== 'standard' && !(type === 'auto' && axis === 'row')) || size !== undefined) {
    return { err: '列宽支持 pixel、standard，行高额外支持 auto。只有 pixel 模式需要像素值' };
  }
  return { mode: { type: type } };
}

function shResizeInput(target, axis, mode) {
  // Sheet AI 需要两端完整，即使只调整一行或一列。
  var range = target.range.indexOf(':') === -1 ? target.range + ':' + target.range : target.range;
  var input = shFormatInput(target, { range: range });
  input[axis === 'row' ? 'resize_height' : 'resize_width'] = mode;
  return input;
}

async function shSizeRead(target, axis, callId) {
  var layout = await shLayoutRead(target, callId, 'row_heights_column_widths', target.cellRange);
  if (layout.err) return layout;
  var row = axis === 'row';
  var output = layout.data;
  var groups = row ? output.row_heights : (output.col_widths || output.column_widths);
  if (!Array.isArray(groups)) return { err: '飞书未返回可核验的行列尺寸' };
  var first = row ? target.bounds.startRow : target.bounds.startCol;
  var last = row ? target.bounds.endRow : target.bounds.endCol;
  var sizes = Array(last - first + 1).fill(null);
  for (var group of groups) {
    var span = group && (row ? /^(\d+)(?::(\d+))?$/ : /^([A-Z]+)(?::([A-Z]+))?$/i).exec(row ? group.rows : group.cols);
    if (!span) return { err: '飞书返回了无效的行列尺寸范围' };
    var index = row ? Number : shAiColumnNumber;
    var start = Math.max(first, index(span[1]));
    var end = Math.min(last, index(span[2] || span[1]));
    for (var i = start; i <= end; i++) sizes[i - first] = group;
  }
  return { sizes: sizes };
}

function shSizeMatches(actual, mode, axis) {
  if (!actual) return false;
  if (mode.type === 'pixel') return actual[axis === 'row' ? 'height' : 'width'] === mode.value;
  if (mode.type === 'standard') return actual.type === 'default' || actual.type === 'standard';
  return actual.type === 'auto';
}

async function shSetDimensionSize(a, c, axis) {
  var px = axis === 'row' ? a.height_px : a.width_px;
  var settings = shResizeSettings(a.type, px, axis);
  if (settings.err) return settings;
  var target = await shFormatTarget(a, c, axis);
  if (target.err) return target;
  var count = axis === 'row' ? target.rows : target.cols;
  if (count > 5000) return { err: '单次最多调整 5000 行或列' };
  var before = await shSizeRead(target, axis, c);
  if (before.err) return { err: '无法读取尺寸基线：' + before.err };
  var mode = settings.mode;
  function matches(actual) { return shSizeMatches(actual, mode, axis); }
  var result = Object.assign(target.result, { type: mode.type });
  result[axis + '_count'] = count;
  if (mode.type === 'pixel') result[axis === 'row' ? 'height_px' : 'width_px'] = px;
  if (before.sizes.every(matches)) return { data: Object.assign(result, { changed: false }) };
  var write;
  if (axis === 'column' && mode.type === 'pixel') {
    write = await shFormatWrite({
      url: shV2Base(target.token) + '/dimension_range', method: 'PUT', callId: c,
      body: {
        dimension: { sheetId: target.sheetId, majorDimension: 'COLUMNS', startIndex: target.bounds.startCol, endIndex: target.bounds.endCol },
        dimensionProperties: { fixedSize: px },
      },
    }, '列宽修改');
  } else {
    write = await shFormatInvoke(target, 'resize_range', shResizeInput(target, axis, mode), c, true);
  }
  if (write.err) return write;
  var after = await shSizeRead(target, axis, c);
  if (after.err || !after.sizes.every(matches)) {
    return { err: (axis === 'row' ? '行高修改请求已发出，但未能回读确认所有行的高度。' :
      '列宽修改请求已发出，但未能回读确认所有列的宽度。') + (after.err || '请核对目标区域') };
  }
  return { data: Object.assign(result, { changed: true }) };
}

wop('sheet_set_column_width', 'sheet', '按像素设置普通页签列宽，或恢复默认列宽。执行前与用户确认',
  SH_FORMAT_TARGET_DOC + ', range*:string(列范围，如 B:D), type?:enum(pixel|standard), width_px?:int(pixel 模式必填)',
  function (a, c) { return shSetDimensionSize(a, c, 'column'); });

wop('sheet_set_row_height', 'sheet', '按像素设置普通页签行高，或恢复默认、自动行高。执行前与用户确认',
  SH_FORMAT_TARGET_DOC + ', range*:string(行范围，如 2:4), type?:enum(pixel|standard|auto), height_px?:int(pixel 模式必填)',
  function (a, c) { return shSetDimensionSize(a, c, 'row'); });

function shFreezeSettings(a, target) {
  if (a.rows === undefined && a.cols === undefined) return { err: '请提供 rows 或 cols；两轴均为 0 时解除冻结' };
  var rows = a.rows === undefined ? 0 : a.rows;
  var cols = a.cols === undefined ? 0 : a.cols;
  var grid = target.meta.grid_properties;
  if (!Number.isSafeInteger(rows) || rows < 0 || rows >= grid.row_count ||
    !Number.isSafeInteger(cols) || cols < 0 || cols >= grid.column_count) {
    return { err: '冻结行列数必须是非负整数且小于页签总行列数' };
  }
  return { rows: rows, cols: cols };
}

function shFreezeInput(target, settings) {
  var input = shFormatInput(target, { operation: settings.rows || settings.cols ? 'freeze' : 'unfreeze' });
  if (settings.rows) input.freeze_rows = settings.rows;
  if (settings.cols) input.freeze_columns = settings.cols;
  return input;
}

function shFreezeMatches(meta, settings) {
  return meta && meta.grid_properties && (meta.grid_properties.frozen_row_count || 0) === settings.rows &&
    (meta.grid_properties.frozen_column_count || 0) === settings.cols;
}

wop('sheet_set_freeze', 'sheet', '一次设置两轴冻结状态。rows/cols 省略或为 0 表示该轴不冻结。执行前与用户确认',
  SH_FORMAT_TARGET_DOC + ', rows?:int, cols?:int',
  async function (a, c) {
    var target = await shFormatTarget(Object.assign({}, a, { range: 'A1' }), c);
    if (target.err) return target;
    var settings = shFreezeSettings(a, target);
    if (settings.err) return settings;
    delete target.result.range;
    var result = Object.assign(target.result, { frozen_rows: settings.rows, frozen_columns: settings.cols });
    if (shFreezeMatches(target.meta, settings)) return { data: Object.assign(result, { changed: false }) };
    var write = await shFormatInvoke(target, 'modify_sheet_structure', shFreezeInput(target, settings), c, true);
    if (write.err) return write;
    var after = await shFormatSheetAfter(target, c);
    return shFreezeMatches(after, settings) ? { data: Object.assign(result, { changed: true }) } :
      { err: '冻结请求已发出，但未能回读确认。请核对冻结行列' };
  });

op('sheet_read_layout', 'sheet', '读取合并区域、行高、列宽、冻结、隐藏行列和分组',
  SH_FORMAT_TARGET_DOC + ', range?:string(可另指定 A1 区域，省略读取整个页签)',
  async function (a, c) {
    var target = await shFormatTarget(Object.assign({}, a, { range: a.range === undefined ? 'A1' : a.range }), c, 'open');
    if (target.err) return target;
    if (a.range === undefined) delete target.result.range;
    var read = await shLayoutRead(target, c, 'all', a.range === undefined ? undefined : target.cellRange);
    if (read.err) return read;
    var grid = target.meta.grid_properties;
    return { data: Object.assign(target.result, read.data, {
      frozen_rows: grid.frozen_row_count || 0, frozen_columns: grid.frozen_column_count || 0,
    }) };
  });

var SH_STYLE_ENUM = {
  font_style: ['normal', 'italic'],
  font_weight: ['normal', 'bold'],
  font_line: ['none', 'underline', 'line-through'],
  horizontal_alignment: ['left', 'center', 'right'],
  vertical_alignment: ['top', 'middle', 'bottom'],
  word_wrap: ['overflow', 'auto-wrap', 'word-clip'],
};
// Sheet AI omits these fields when the stored style uses their default value.
var SH_STYLE_DEFAULTS = { font_style: 'normal', font_weight: 'normal', font_line: 'none', word_wrap: 'overflow' };
var SH_STYLE_DOC = 'background_color?, font_color? (#RRGGBB), font_family?, font_size?(px), number_format?(如 0.00), ' +
  Object.keys(SH_STYLE_ENUM).map(function (k) { return k + '?(' + SH_STYLE_ENUM[k].join('|') + ')'; }).join(', ') +
  ', border?:{style,weight?,color?}(四边), border_styles?:{top?,bottom?,left?,right?,all?}; ' +
  'style=solid|dashed|dotted|double|none，weight=thin|medium|thick';
var SH_BORDER_SIDES = ['top', 'bottom', 'left', 'right'];

function shObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value);
}

function shStyleColor(value) {
  return typeof value === 'string' && /^#[\da-f]{6}$/i.test(value);
}

function shBorderSide(side) {
  if (!shObject(side) || !['solid', 'dashed', 'dotted', 'double', 'none'].includes(side.style) ||
    (side.weight !== undefined && !['thin', 'medium', 'thick'].includes(side.weight)) ||
    (side.color !== undefined && !shStyleColor(side.color)) ||
    Object.keys(side).some(function (key) { return !['style', 'weight', 'color'].includes(key); })) {
    return null;
  }
  var normalized = { style: side.style };
  if (side.weight !== undefined) normalized.weight = side.weight;
  if (side.color !== undefined) normalized.color = side.color.toUpperCase();
  return normalized;
}

function shFormatStyle(a) {
  var styles = {};
  var borders = {};
  for (var key of Object.keys(a)) {
    var value = a[key];
    if (['spreadsheet', 'sheet', 'range'].includes(key)) continue;
    if (key === 'border' || key === 'border_styles') continue;
    if (Object.prototype.hasOwnProperty.call(SH_STYLE_ENUM, key)) {
      if (!SH_STYLE_ENUM[key].includes(value)) return { err: key + ' 可选 ' + SH_STYLE_ENUM[key].join('、') };
    } else if (key === 'font_color' || key === 'background_color') {
      if (!shStyleColor(value)) return { err: key + ' 必须是 #RRGGBB，例如 #FFF2CC' };
      value = value.toUpperCase();
    } else if (key === 'font_family' || key === 'number_format') {
      if (typeof value !== 'string' || !value.trim()) return { err: key + ' 必须是非空字符串' };
    } else if (key === 'font_size') {
      if (!Number.isFinite(value) || value <= 0) return { err: 'font_size 必须是大于 0 的像素值' };
    } else {
      return { err: '未知样式字段 ' + key };
    }
    styles[key] = value;
  }
  if (a.border !== undefined && a.border_styles !== undefined) return { err: 'border 和 border_styles 只能选一项' };
  var requested = a.border !== undefined ? { all: a.border } : a.border_styles;
  if (requested !== undefined) {
    if (!shObject(requested) || !Object.keys(requested).length) return { err: '需要非空的边框对象' };
    var all;
    for (var side of Object.keys(requested)) {
      var normalized = shBorderSide(requested[side]);
      if (!normalized || !SH_BORDER_SIDES.concat(['all', 'outer']).includes(side)) {
        return { err: '边框 ' + side + ' 的样式无效' };
      }
      if (side === 'all' || side === 'outer') {
        if (all) return { err: 'all 和 outer 只能选一项' };
        all = normalized;
      } else {
        borders[side] = normalized;
      }
    }
    for (var name of SH_BORDER_SIDES) if (all && !borders[name]) borders[name] = all;
  }
  var cell = {};
  if (Object.keys(styles).length) cell.cell_styles = styles;
  if (Object.keys(borders).length) cell.border_styles = borders;
  if (!Object.keys(cell).length) return { err: '请至少提供一个样式字段' };
  return { cell: cell };
}

// One-OpenAPI 只接受 JSON 字符串 input。子工具及字段由插件固定。
async function shFormatInvoke(target, tool, input, callId, write) {
  var options = {
    url: API + '/open-apis/sheet_ai/v2/spreadsheets/' + encodeURIComponent(target.token) + '/tools/invoke_' + (write ? 'write' : 'read'),
    method: 'POST', callId: callId, requireEnvelope: true,
    body: { tool_name: tool, input: JSON.stringify(input) },
  };
  var result = write ? await shFormatWrite(options, tool) : await api(options);
  if (result.err) return result;
  var output = result.data && result.data.output;
  if (write && (output === '' || output === undefined || output === null)) return { data: null };
  if (typeof output === 'string') {
    try { output = JSON.parse(output); } catch (e) { output = null; }
  }
  return output && typeof output === 'object' ? { data: output } : { err: '飞书返回了无效的 ' + tool + ' 结果' };
}

function shFormatInput(target, extra) {
  return Object.assign({ excel_id: target.token, sheet_id: target.sheetId }, extra);
}

function shStyleMatches(actual, requested, defaults) {
  if (!actual) return false;
  return Object.keys(requested).every(function (key) {
    if (shStyleColor(requested[key])) return String(actual[key]).toUpperCase() === requested[key];
    if (shObject(requested[key])) {
      // 没有边线时，回读会省略该侧。
      if (requested[key].style === 'none') return !actual[key] || actual[key].style === 'none';
      var nested = key === 'border_styles' && actual[key] == null ? {} : actual[key];
      return shStyleMatches(nested, requested[key], key === 'cell_styles' ? SH_STYLE_DEFAULTS : undefined);
    }
    var value = actual[key];
    if (value === undefined && defaults && Object.prototype.hasOwnProperty.call(defaults, key)) value = defaults[key];
    return value === requested[key];
  });
}

function shCellStylesMatch(payload, target, requested) {
  var ranges = payload && payload.ranges;
  if ((payload && payload.has_more) || !Array.isArray(ranges) || ranges.length !== 1) return false;
  var r = ranges[0];
  if (!r || r.truncated || typeof r.actual_range !== 'string' ||
    !Array.isArray(r.cells) || r.cells.length !== target.rows) return false;
  var split = shSplitRange(r.actual_range);
  var bounds = shAiParseColorRange(split.body);
  var expected = target.bounds;
  if ((split.prefix && split.prefix !== target.sheetId) || !bounds || bounds.startRow !== expected.startRow ||
    bounds.endRow !== expected.endRow || bounds.startCol !== expected.startCol || bounds.endCol !== expected.endCol) return false;
  return r.cells.every(function (row, rowIndex) {
    return Array.isArray(row) && row.length === target.cols && row.every(function (cell, colIndex) {
      return shStyleMatches(cell, typeof requested === 'function' ? requested(rowIndex, colIndex) : requested);
    });
  });
}

function shStyleInput(target, cell) {
  var row = Array(target.cols).fill(cell);
  return shFormatInput(target, { range: target.cellRange, cells: Array(target.rows).fill(row) });
}

async function shReadFormatting(target, callId, options) {
  var input = shFormatInput(target, {
    ranges: [target.cellRange], include_styles: true, cell_limit: SH_AI_COLOR_BATCH_CELLS, max_chars: 500000,
  });
  if (options && options.formula) input.value_render_option = 'formula';
  if (options && options.conditional) input.include_conditional_format_style = true;
  var read = await shFormatInvoke(target, 'get_cell_ranges', input, callId, false);
  if (read.err) return read;
  if (!Array.isArray(read.data.ranges) || !read.data.ranges.length || read.data.has_more ||
    read.data.ranges.some(function (range) { return !range || range.truncated; })) {
    return { err: '飞书未完整返回区域，请缩小范围' };
  }
  return read;
}

wop('sheet_set_range_style', 'sheet',
  '设置普通页签的字体、文本修饰、对齐、数字格式、边框、换行和颜色。只修改指定样式字段，保留值和公式。执行前与用户确认',
  SH_FORMAT_RANGE_DOC + ', ' + SH_STYLE_DOC,
  async function (a, c) {
    var style = shFormatStyle(a);
    if (style.err) return style;
    var target = await shFormatTarget(a, c, 'open');
    if (target.err) return target;
    if (target.rows * target.cols > SH_AI_COLOR_BATCH_CELLS) {
      return { err: '单次区域样式最多 ' + SH_AI_COLOR_BATCH_CELLS + ' 个单元格' };
    }
    var before = await shReadFormatting(target, c);
    if (before.err) return { err: '无法读取样式基线：' + before.err };
    var result = Object.assign(target.result, { styles: style.cell.cell_styles || {}, cell_count: target.rows * target.cols });
    if (style.cell.border_styles) result.border_styles = style.cell.border_styles;
    if (shCellStylesMatch(before.data, target, style.cell)) return { data: Object.assign(result, { changed: false }) };
    var write = await shFormatInvoke(target, 'set_cell_range', shStyleInput(target, style.cell), c, true);
    if (write.err) return write;
    var after = await shReadFormatting(target, c);
    if (after.err || !shCellStylesMatch(after.data, target, style.cell)) {
      return { err: '样式修改请求已发出，但未能回读确认整个区域的样式。' + (after.err || '请核对目标区域') };
    }
    return { data: Object.assign(result, { changed: true }) };
  });

op('sheet_read_range_style', 'sheet', '读取区域的实际值、公式、样式和分边边框。可同时读取条件格式渲染结果',
  SH_FORMAT_TARGET_DOC + ', range*:string(A1、整行或整列), include_conditional_format?:bool',
  async function (a, c) {
    if (a.include_conditional_format !== undefined && typeof a.include_conditional_format !== 'boolean') {
      return { err: 'include_conditional_format 必须是布尔值' };
    }
    var target = await shFormatTarget(a, c, 'open');
    if (target.err) return target;
    if (target.rows * target.cols > SH_AI_COLOR_BATCH_CELLS) return { err: '请分批读取超过 10000 格的区域' };
    var read = await shReadFormatting(target, c, { formula: true, conditional: a.include_conditional_format });
    return read.err ? read : { data: Object.assign(target.result, read.data) };
  });

OP_RULES.sheet_merge_cells = ['mutation-confirm'];
OP_RULES.sheet_set_column_width = ['mutation-confirm'];
OP_RULES.sheet_set_range_style = ['mutation-confirm'];
OP_RULES.sheet_read_range_style = ['read'];
OP_RULES.sheet_unmerge_cells = ['mutation-confirm'];
OP_RULES.sheet_set_row_height = ['mutation-confirm'];
OP_RULES.sheet_set_freeze = ['mutation-confirm'];
OP_RULES.sheet_read_layout = ['read'];

var SH_STYLES_OPS_PER_BATCH = 100;
var SH_STYLES_MAX_OPS = 1000;
var SH_STYLES_MAX_CELLS = 200000;
var SH_STYLES_VERIFY_CELLS = 1000;

function shBatchStyleTiles(item, workbook) {
  var target = item.target;
  if (target.rows * target.cols <= SH_STYLES_VERIFY_CELLS) return [item];
  var result = [];
  var bounds = target.bounds;
  var tileCols = Math.min(target.cols, SH_STYLES_VERIFY_CELLS);
  var tileRows = Math.floor(SH_STYLES_VERIFY_CELLS / tileCols);
  for (var row = bounds.startRow; row <= bounds.endRow; row += tileRows) {
    for (var col = bounds.startCol; col <= bounds.endCol; col += tileCols) {
      var range = shColLetter(col) + row + ':' +
        shColLetter(Math.min(col + tileCols - 1, bounds.endCol)) + Math.min(row + tileRows - 1, bounds.endRow);
      result.push(Object.assign({}, item, {
        target: shFormatRange({ sheet: target.sheetId, range: range }, workbook),
        requested_range: target.range,
      }));
    }
  }
  return result;
}

function shBatchFormatPlan(workbook, specs) {
  if (!Array.isArray(specs) || !specs.length) return { err: 'styles 必须是非空数组，每项对应一个已存在的页签' };
  var plan = [];
  var sheets = new Set();
  var cellCount = 0;
  var kinds = ['cell_merges', 'cell_styles', 'row_sizes', 'col_sizes', 'freeze'];
  for (var spec of specs) {
    if (!shObject(spec) || typeof spec.name !== 'string' || !spec.name.trim() ||
      Object.keys(spec).some(function (key) { return key !== 'name' && !kinds.includes(key); })) {
      return { err: '每个 styles 项需要真实页签名称 name 和有效的排版字段' };
    }
    var matches = workbook.sheets.filter(function (sheet) { return sheet.title === spec.name.trim(); });
    if (matches.length !== 1 || sheets.has(matches[0].sheet_id)) return { err: 'styles 页签名称必须存在、唯一且不能重复：' + spec.name };
    var sheetId = matches[0].sheet_id;
    sheets.add(sheetId);
    var hasChanges = false;
    for (var kind of kinds) {
      if (spec[kind] === undefined) continue;
      var entries = kind === 'freeze' ? [spec.freeze] : spec[kind];
      if (!Array.isArray(entries)) return { err: kind + ' 必须是数组' };
      for (var entry of entries) {
        if (!shObject(entry)) return { err: kind + ' 的每个排版项必须是对象' };
        hasChanges = true;
        var axis = kind === 'row_sizes' ? 'row' : kind === 'col_sizes' ? 'column' : undefined;
        var range = kind === 'freeze' ? 'A1' : entry.range;
        if (typeof range === 'string' && shSplitRange(range).prefix) return { err: 'styles 项已指定页签，range 不应再带页签前缀' };
        var target = shFormatRange({ range: range, sheet: sheetId }, workbook, axis || (kind === 'cell_styles' ? 'open' : undefined));
        if (target.err) return target;
        var item = { kind: kind, target: target, axis: axis };
        if (axis) {
          if (Object.keys(entry).some(function (key) { return !['range', 'type', 'size'].includes(key); })) return { err: kind + ' 含未知字段' };
          if ((axis === 'row' ? target.rows : target.cols) > 5000) return { err: '单个尺寸范围最多 5000 行或列' };
          var size = shResizeSettings(entry.type, entry.size, axis);
          if (size.err) return size;
          item.mode = size.mode;
        } else if (kind === 'cell_merges') {
          if (Object.keys(entry).some(function (key) { return !['range', 'merge_type'].includes(key); })) return { err: kind + ' 含未知字段' };
          item.type = entry.merge_type === undefined ? 'all' : entry.merge_type;
          var merge = shPrepareMerge(target, item.type);
          if (merge.err) return merge;
          if (plan.some(function (prior) {
            return prior.kind === kind && prior.target.sheetId === sheetId && shBoundsOverlap(prior.target.bounds, target.bounds);
          })) return { err: '同一页签的合并范围不能交叠' };
          item.expected = merge.expected;
          item.unchanged = merge.unchanged;
        } else if (kind === 'cell_styles') {
          var style = shFormatStyle(entry);
          if (style.err) return style;
          item.cell = style.cell;
          cellCount += target.rows * target.cols;
        } else {
          if (Object.keys(entry).some(function (key) { return !['rows', 'cols'].includes(key); })) return { err: 'freeze 含未知字段' };
          item.settings = shFreezeSettings(entry, target);
          if (item.settings.err) return item.settings;
        }
        if (cellCount > SH_STYLES_MAX_CELLS) return { err: '一份排版规格最多 ' + SH_STYLES_MAX_CELLS + ' 个样式单元格' };
        plan = plan.concat(kind === 'cell_styles' ? shBatchStyleTiles(item, workbook) : [item]);
        if (plan.length > SH_STYLES_MAX_OPS) return { err: '一份排版规格最多 ' + SH_STYLES_MAX_OPS + ' 项展开后的操作' };
      }
    }
    if (!hasChanges) return { err: '每个 styles 项至少要有一项排版操作' };
  }
  return { plan: plan };
}

function shBatchOperations(item) {
  var target = item.target;
  if (item.kind === 'cell_styles') return [{ tool_name: 'set_cell_range', input: shStyleInput(target, item.cell) }];
  // 飞书批量接口实测忽略 merge_type=columns。把每组展开为各自的矩形，再用同一批提交。
  if (item.kind === 'cell_merges') return item.expected.map(function (bounds) {
    return { tool_name: 'merge_cells', input: shFormatInput(target, {
      operation: 'merge', merge_type: 'all',
      range: shColLetter(bounds.startCol) + bounds.startRow + ':' + shColLetter(bounds.endCol) + bounds.endRow,
    }) };
  });
  if (item.axis) return [{ tool_name: 'resize_range', input: shResizeInput(target, item.axis, item.mode) }];
  return [{ tool_name: 'modify_sheet_structure', input: shFreezeInput(target, item.settings) }];
}

function shBatchStyleExpected(item, plan, row, col) {
  var cell = {};
  for (var stamp of plan) {
    var target = stamp.target;
    var b = target.bounds;
    if (stamp.kind !== 'cell_styles' || target.sheetId !== item.target.sheetId ||
      row < b.startRow || row > b.endRow || col < b.startCol || col > b.endCol) continue;
    if (stamp.cell.cell_styles) cell.cell_styles = Object.assign(cell.cell_styles || {}, stamp.cell.cell_styles);
    if (stamp.cell.border_styles) cell.border_styles = Object.assign(cell.border_styles || {}, stamp.cell.border_styles);
  }
  return cell;
}

function shBatchSizeExpected(item, plan, index) {
  var row = item.axis === 'row';
  for (var i = plan.length - 1; i >= 0; i--) {
    var size = plan[i];
    if (size.axis !== item.axis || size.target.sheetId !== item.target.sheetId) continue;
    var b = size.target.bounds;
    if (row ? b.startRow <= index && index <= b.endRow : b.startCol <= index && index <= b.endCol) return size.mode;
  }
}

async function shBatchFormatVerify(item, plan, finalSheets, callId, reads) {
  var target = item.target;
  var b = target.bounds;
  if (item.kind === 'cell_merges') {
    var sheet = finalSheets.find(function (tab) { return tab.sheet_id === target.sheetId; });
    return sheet && shMergeMatches(sheet, target, item.expected);
  }
  if (item.kind === 'freeze') {
    return shFreezeMatches(finalSheets.find(function (tab) { return tab.sheet_id === target.sheetId; }), item.settings);
  }
  if (item.axis) {
    var sizes = await shSizeRead(target, item.axis, callId);
    var first = item.axis === 'row' ? b.startRow : b.startCol;
    return !sizes.err && sizes.sizes.every(function (size, i) {
      return shSizeMatches(size, shBatchSizeExpected(item, plan, first + i), item.axis);
    });
  }
  var key = target.sheetId + '!' + target.cellRange;
  if (!reads.has(key)) reads.set(key, await shReadFormatting(target, callId));
  var read = reads.get(key);
  return !read.err && shCellStylesMatch(read.data, target, function (row, col) {
    return shBatchStyleExpected(item, plan, b.startRow + row, b.startCol + col);
  });
}

function shBatchFormatChunks(plan) {
  var batches = [];
  var operations = [];
  var count = 0;
  var cells = 0;
  for (var item of plan) {
    if (item.unchanged) continue;
    var itemCells = item.kind === 'cell_styles' ? item.target.rows * item.target.cols : 0;
    for (var op of shBatchOperations(item)) {
      if (++count > SH_STYLES_MAX_OPS) return { err: '按范围展开后超过 ' + SH_STYLES_MAX_OPS + ' 项排版操作' };
      if (operations.length === SH_STYLES_OPS_PER_BATCH || cells + itemCells > SH_AI_COLOR_BATCH_CELLS) {
        batches.push(operations);
        operations = [];
        cells = 0;
      }
      operations.push(op);
      cells += itemCells;
    }
  }
  if (operations.length) batches.push(operations);
  return { batches: batches };
}

wop('sheet_styles_put', 'sheet',
  '批量应用多个现有页签的排版，保留合并、样式、行高、列宽、冻结的顺序。超过单批上限自动分批，遇错即停并返回各批进度。执行前与用户确认',
  SH_TARGET_DOC + ', styles*:array<{name, cell_merges?:[{range,merge_type?}], cell_styles?:[{range,' + SH_STYLE_DOC +
  '}], row_sizes?:[{range,size?,type?}], col_sizes?:[{range,size?,type?}], freeze?:{rows?,cols?}}>。整行、整列样式按页签实际尺寸展开',
  async function (a, c) {
    var workbook = await shFormatWorkbook(a.spreadsheet, c);
    if (workbook.err) return workbook;
    var parsed = shBatchFormatPlan(workbook, a.styles);
    if (parsed.err) return parsed;
    var chunks = shBatchFormatChunks(parsed.plan);
    if (chunks.err) return chunks;
    for (var item of parsed.plan) {
      if (item.unchanged) continue;
      if (item.kind === 'cell_merges') {
        var before = await shCheckMergeContents(item.target, item.type, c);
        if (before.err) return before;
      }
    }
    var progress = { spreadsheet_token: workbook.token, url: shUrl(workbook.token),
      batch_count: chunks.batches.length, acknowledged_batches: 0, submitted_operations: 0 };
    for (var operations of chunks.batches) {
      progress.submitted_operations += operations.length;
      var write = await shFormatInvoke(workbook, 'batch_update', { excel_id: workbook.token, operations: operations }, c, true);
      if (write.err) return { data: Object.assign(progress, {
        verification: 'partial_or_unknown', failed_batch: progress.acknowledged_batches + 1,
        error: write.err, hint: '失败批次的实际状态需回读，后续批次未发送。请先核对受影响范围再补发',
      }) };
      progress.acknowledged_batches++;
    }
    var final = chunks.batches.length ? await shSheetsMeta(workbook.token, c, true) : workbook;
    var sheets = Array.isArray(final.sheets) ? final.sheets : [];
    var results = [];
    var reads = new Map();
    for (var item of parsed.plan) {
      results.push({
        sheet_id: item.target.sheetId, name: item.target.meta.title, operation: item.kind,
        range: item.kind === 'freeze' ? undefined : item.target.range,
        requested_range: item.requested_range,
        verified: Boolean(sheets.length && await shBatchFormatVerify(item, parsed.plan, sheets, c, reads)),
      });
    }
    return { data: Object.assign(progress, {
      verification: results.every(function (result) { return result.verified; }) ? 'verified' : 'incomplete',
      results: results,
    }) };
  });
OP_RULES.sheet_styles_put = ['mutation-confirm'];
