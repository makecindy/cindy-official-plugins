/* 仅用于排版的复制、清除和条件格式。模块名在 sheet-format.js 之后加载。 */

function shCellContent(ranges) {
  return ranges[0].cells.map(function (row) {
    return row.map(function (cell) {
      if (!cell) return cell;
      // Volatile formulas may recalculate between the two style reads.
      return typeof cell.formula === 'string' && cell.formula ? { formula: cell.formula } : { value: cell.value };
    });
  });
}

function shStaticFormatting(cell) {
  var value = {};
  if (cell && cell.cell_styles) value.cell_styles = cell.cell_styles;
  if (cell && cell.border_styles) value.border_styles = cell.border_styles;
  return value;
}

function shSameFormatting(actual, expected) {
  actual = shStaticFormatting(actual);
  expected = shStaticFormatting(expected);
  return shStyleMatches(actual, expected) && shStyleMatches(expected, actual);
}

async function shReadFormatEvidence(target, c) {
  var read = await shReadFormatting(target, c, { formula: true });
  if (read.err) return read;
  if (!shCellStylesMatch(read.data, target, {})) return { err: '飞书未返回可核对的完整范围' };
  return read;
}

wop('sheet_copy_range_style', 'sheet', '复制表格区域的格式到同一表格的目标范围，可跨页签。只复制格式。执行前与用户确认',
  SH_FORMAT_TARGET_DOC + ', range*:string(源区域), destination_range*:string(目标区域或左上角), destination_sheet?:string(同一电子表格的页签 ID 或标题)',
  async function (a, c) {
    var workbook = await shFormatWorkbook(a.spreadsheet, c);
    if (workbook.err) return workbook;
    var source = shFormatRange(a, workbook);
    if (source.err) return source;
    var dest = shFormatRange({ sheet: a.destination_sheet || source.sheetId, range: a.destination_range }, workbook);
    if (dest.err) return dest;
    if (dest.rows === 1 && dest.cols === 1) {
      var b = dest.bounds;
      var expanded = dest.cellRange.split(':')[0] + ':' + shColLetter(b.startCol + source.cols - 1) + (b.startRow + source.rows - 1);
      dest = shFormatRange({ sheet: dest.sheetId, range: expanded }, workbook);
      if (dest.err) return dest;
    }
    if (source.rows * source.cols > SH_AI_COLOR_BATCH_CELLS || dest.rows * dest.cols > SH_AI_COLOR_BATCH_CELLS ||
      dest.rows % source.rows || dest.cols % source.cols) return { err: '目标区域必须是源范围的整倍数，源和目标各最多 10000 格' };
    var sourceRead = await shReadFormatEvidence(source, c);
    if (sourceRead.err) return sourceRead;
    var before = await shReadFormatEvidence(dest, c);
    if (before.err) return before;
    var write = await shFormatInvoke(source, 'transform_range', shFormatInput(source, {
      operation: 'copy', range: source.cellRange, destination_sheet_id: dest.sheetId,
      destination_range: dest.cellRange, paste_type: 'format_only',
    }), c, true);
    if (write.err) return write;
    var after = await shReadFormatEvidence(dest, c);
    var original = sourceRead.data.ranges[0].cells;
    if (after.err || JSON.stringify(shCellContent(before.data.ranges)) !== JSON.stringify(shCellContent(after.data.ranges)) ||
      !after.data.ranges[0].cells.every(function (row, r) {
        return row.every(function (cell, i) { return shSameFormatting(cell, original[r % source.rows][i % source.cols]); });
      })) return { err: '复制格式请求已发出，但未能确认目标区域的格式和内容。请回读核对' };
    return { data: Object.assign(dest.result, { source_range: source.range, source_sheet_id: source.sheetId, verified: true }) };
  });

wop('sheet_clear_range_style', 'sheet', '清除指定范围的单元格格式，保留现有值和公式。执行前与用户确认',
  SH_FORMAT_RANGE_DOC,
  async function (a, c) {
    var target = await shFormatTarget(a, c, 'open');
    if (target.err) return target;
    if (target.rows * target.cols > SH_AI_COLOR_BATCH_CELLS) return { err: '请分批清除超过 10000 格的区域' };
    var before = await shReadFormatEvidence(target, c);
    if (before.err) return before;
    var write = await shFormatInvoke(target, 'clear_cell_range', shFormatInput(target, {
      range: target.cellRange, clear_type: 'formats',
    }), c, true);
    if (write.err) return write;
    var after = await shReadFormatEvidence(target, c);
    if (after.err || JSON.stringify(shCellContent(before.data.ranges)) !== JSON.stringify(shCellContent(after.data.ranges))) {
      return { err: '清除格式请求已发出，但未能核对值和公式。请回读目标范围' };
    }
    // 飞书恢复当前表的默认样式，默认字体字号等仍可能出现在回读中。
    return { data: Object.assign(target.result, {
      api_confirmed: true, values_and_formulas_preserved: true, cell_ranges_after: after.data.ranges,
    }) };
  });

var SH_COND_FORMAT_RULES = {
  duplicateValues: [], uniqueValues: [], containsBlanks: [], notContainsBlanks: [],
  cellIs: ['compare_type', 'value'], containsText: ['compare_type', 'text'],
  timePeriod: ['operator', 'time_period'], dataBar: ['color', 'value_type'], colorScale: ['value_type', 'color'],
  rank: ['is_bottom', 'value_type'], aboveAverage: ['operator'], expression: ['formula'],
  iconSet: ['icon_type', 'value_type', 'operator'],
};
var SH_COND_OPTIONAL_ATTRS = {
  dataBar: ['gradient', 'hide_value', 'value'], colorScale: ['value'], rank: ['value'],
  iconSet: ['hide_value', 'reverse_icons', 'value'],
};
var SH_COND_VALUE_TYPES = 'minValue|maxValue|num|percentile|percent|formula|auto';
var SH_COND_ORDER = 'greaterThan|greaterThanOrEqual|lessThan|lessThanOrEqual';
var SH_COND_ATTRS_DOC = [
  'duplicateValues、uniqueValues、containsBlanks、notContainsBlanks 不传 attrs',
  'cellIs [{compare_type(equal|notEqual|' + SH_COND_ORDER + '|between|notBetween),value:string}]',
  'containsText [{compare_type(beginsWith|endsWith|containsText|notContains|is),text:string}]',
  'timePeriod [{operator(before|is|after),time_period(today|yesterday|tomorrow|last7Days|thisMonth|lastMonth|nextMonth|thisWeek|lastWeek|nextWeek)}]',
  'dataBar 恰好 2 项 {color:#RRGGBB,value_type,gradient?:bool,hide_value?:bool,value?:number}',
  'colorScale 2 或 3 项 {color:#RRGGBB,value_type,value?:number}',
  'rank [{is_bottom:bool,value_type(percent|sort),value?:number}]',
  'aboveAverage [{operator(' + SH_COND_ORDER + ')}]',
  'expression [{formula:["=A1>0"]}]',
  'iconSet 按图标组提供阈值，如 3Arrows 恰好 2 项 {icon_type:"3Arrows",value_type:"percent",operator:"greaterThanOrEqual",value:67/33}；另支持 hide_value?:bool、reverse_icons?:bool',
  'dataBar、colorScale、iconSet 的 value_type 可选 ' + SH_COND_VALUE_TYPES,
].join('。');

function shConditionProperties(workbook, target, properties) {
  if (!shObject(properties) || !Object.prototype.hasOwnProperty.call(SH_COND_FORMAT_RULES, properties.rule_type) ||
    !Array.isArray(properties.ranges) || !properties.ranges.length || !shObject(properties.style) ||
    Object.keys(properties).some(function (key) { return !['rule_type', 'ranges', 'style', 'attrs', 'has_ref'].includes(key); }) ||
    (properties.has_ref !== undefined && typeof properties.has_ref !== 'boolean')) {
    return { err: 'properties 需要 rule_type、非空 ranges、style，支持可选 attrs 和 has_ref' };
  }
  var ranges = [];
  for (var range of properties.ranges) {
    var resolved = shFormatRange({ sheet: target.sheetId, range: range }, workbook, 'open');
    if (resolved.err) return resolved;
    if (resolved.sheetId !== target.sheetId) return { err: '条件格式的范围必须属于目标页签' };
    ranges.push(resolved.cellRange);
  }
  var style = properties.style;
  for (var key of Object.keys(style)) {
    var value = style[key];
    if (!(key === 'back_color' || key === 'fore_color' ? shStyleColor(value) :
      key === 'font' ? ['bold', 'italic', 'bold italic'].includes(value) :
      key === 'text_decoration' && ['none', 'underline', 'strikethrough', 'underline_strikethrough'].includes(value))) {
      return { err: '条件格式的 style.' + key + ' 无效' };
    }
  }
  var type = properties.rule_type;
  var required = SH_COND_FORMAT_RULES[type];
  var attrs = properties.attrs === undefined ? [] : properties.attrs;
  if (!Array.isArray(attrs) || (required.length ? !attrs.length : attrs.length) ||
    (type === 'dataBar' && attrs.length !== 2) ||
    (type === 'colorScale' && (attrs.length < 2 || attrs.length > 3))) return { err: 'attrs 与规则 ' + type + ' 不匹配' };
  var allowed = required.concat(SH_COND_OPTIONAL_ATTRS[type] || []);
  for (var entry of attrs) {
    if (!shObject(entry) || required.some(function (k) { return entry[k] == null || entry[k] === ''; }) ||
      Object.keys(entry).some(function (k) { return !allowed.includes(k); }) ||
      (entry.color !== undefined && !shStyleColor(entry.color))) return { err: type + ' 的 attrs 每项需要 ' + required.join('、') };
  }
  return { properties: Object.assign({}, properties, { ranges: ranges }) };
}

function shConditionList(target, c, id) {
  var input = shFormatInput(target, id ? { conditional_format_id: id } : {});
  return shFormatInvoke(target, 'get_conditional_format_objects', input, c, false);
}

op('sheet_list_conditional_formats', 'sheet', '列出普通页签的条件格式规则，可按规则 ID 精确读取',
  SH_FORMAT_TARGET_DOC + ', rule_id?:string',
  async function (a, c) {
    var target = await shFormatTarget(Object.assign({}, a, { range: 'A1' }), c);
    if (target.err) return target;
    var read = await shConditionList(target, c, a.rule_id);
    return read.err ? read : { data: read.data };
  });

wop('sheet_manage_conditional_format', 'sheet', '创建、更新或删除普通页签的条件格式规则。执行前与用户确认',
  SH_FORMAT_TARGET_DOC + ', action*:enum(create|update|delete), rule_id?:string(更新、删除必填)，' +
  'properties?:{rule_type(' + Object.keys(SH_COND_FORMAT_RULES).join('|') + '),ranges:[A1],style:{back_color?,fore_color?,font?,text_decoration?},attrs?,has_ref?:bool}(创建或更新必填)。' +
  'attrs 按规则填写。' + SH_COND_ATTRS_DOC,
  async function (a, c) {
    if (!['create', 'update', 'delete'].includes(a.action)) return { err: 'action 必须是 create、update 或 delete' };
    if (a.action !== 'create' && (typeof a.rule_id !== 'string' || !a.rule_id.trim())) return { err: '需要 rule_id' };
    var workbook = await shFormatWorkbook(a.spreadsheet, c);
    if (workbook.err) return workbook;
    var target = shFormatRange({ sheet: a.sheet, range: 'A1' }, workbook);
    if (target.err) return target;
    var before = await shConditionList(target, c, a.rule_id);
    if (before.err) return before;
    var input = shFormatInput(target, { operation: a.action });
    if (a.action !== 'create') input.conditional_format_id = a.rule_id;
    if (a.action !== 'delete') {
      var spec = shConditionProperties(workbook, target, a.properties);
      if (spec.err) return spec;
      input.properties = spec.properties;
    }
    var write = await shFormatInvoke(target, 'manage_conditional_format_object', input, c, true);
    if (write.err) return write;
    var after = await shConditionList(target, c);
    if (after.err) return { err: '条件格式请求已发出，但回读规则失败。' + after.err };
    return { data: { action: a.action, sheet_id: target.sheetId, url: target.result.url,
      receipt: write.data, rules_before: before.data, rules_after: after.data,
      verification: 'readback', hint: '用 sheet_read_range_style(include_conditional_format=true) 核对单元格实际命中样式',
    } };
  });

OP_RULES.sheet_copy_range_style = ['mutation-confirm'];
OP_RULES.sheet_clear_range_style = ['mutation-confirm'];
OP_RULES.sheet_list_conditional_formats = ['read'];
OP_RULES.sheet_manage_conditional_format = ['mutation-confirm'];

function shDimensionSpan(target, axis) {
  return axis === 'row'
    ? { start: target.bounds.startRow, end: target.bounds.endRow }
    : { start: target.bounds.startCol, end: target.bounds.endCol };
}

function shDimensionAxis(range) {
  var body = typeof range === 'string' ? shSplitRange(range.trim()).body.trim() : '';
  return /^\$?[A-Z]+(?::\$?[A-Z]+)?$/i.test(body) ? 'column' : 'row';
}

function shClosedDimensionRange(target) {
  return target.range.indexOf(':') === -1 ? target.range + ':' + target.range : target.range;
}

function shDimensionVisibility(layout, target, axis, hidden) {
  var list = axis === 'row' ? layout.hidden_rows : layout.hidden_columns || layout.hidden_cols;
  if (!Array.isArray(list)) return null;
  var indexes = new Set();
  for (var entry of list) {
    // Sheet AI reports zero-based row indices and typically column letters.
    var index = axis === 'column' && typeof entry === 'string' && /^[A-Z]+$/i.test(entry)
      ? shAiColumnNumber(entry) : /^(0|[1-9]\d*)$/.test(String(entry)) ? Number(entry) + 1 : NaN;
    if (!Number.isSafeInteger(index)) return null;
    indexes.add(index);
  }
  var span = shDimensionSpan(target, axis);
  for (var i = span.start; i <= span.end; i++) if (indexes.has(i) !== hidden) return false;
  return true;
}

wop('sheet_set_dimension_visibility', 'sheet', '隐藏或显示普通页签的行或列。执行前与用户确认',
  SH_FORMAT_TARGET_DOC + ', range*:string(行号或列字母，如 3:7 或 C:F), hidden*:bool',
  async function (a, c) {
    if (typeof a.hidden !== 'boolean') return { err: 'hidden 必须是布尔值' };
    var axis = shDimensionAxis(a.range);
    var target = await shFormatTarget(a, c, axis);
    if (target.err) return target;
    var span = shDimensionSpan(target, axis);
    if (span.end - span.start >= 5000) return { err: '单次最多设置 5000 行或列的可见性' };
    var before = await shLayoutRead(target, c, 'hidden_infos');
    if (before.err) return before;
    var unchanged = shDimensionVisibility(before.data, target, axis, a.hidden);
    if (unchanged === null) return { err: '飞书未返回可核验的行列显隐状态' };
    var result = Object.assign(target.result, { dimension: axis, hidden: a.hidden, changed: !unchanged });
    if (unchanged) return { data: result };
    // Sheet AI unhide can also reveal the first hidden column after the range.
    // Sheets v2 takes explicit 1-based inclusive bounds and leaves sizes alone.
    var write = await shFormatWrite({
      url: shV2Base(target.token) + '/dimension_range', method: 'PUT', callId: c,
      body: {
        dimension: { sheetId: target.sheetId, majorDimension: axis === 'row' ? 'ROWS' : 'COLUMNS',
          startIndex: span.start, endIndex: span.end },
        dimensionProperties: { visible: !a.hidden },
      },
    }, '行列显隐');
    if (write.err) return write;
    var after = await shLayoutRead(target, c, 'hidden_infos');
    if (after.err || shDimensionVisibility(after.data, target, axis, a.hidden) !== true) {
      return { err: '显隐请求已发出，但未能回读确认目标范围。' + (after.err || '请先核对目标页签') };
    }
    return { data: result };
  });

function shDimensionGroups(layout, target, axis) {
  var groups = axis === 'row' ? layout.row_groups : layout.column_groups;
  if (!Array.isArray(groups)) return null;
  var span = shDimensionSpan(target, axis);
  var matches = [];
  for (var group of groups) {
    if (!group || !Number.isInteger(group.count) || group.count < 1) return null;
    var start = axis === 'column' && typeof group.start_index === 'string'
      ? shAiColumnNumber(group.start_index) : Number.isInteger(group.start_index) ? group.start_index + 1 : NaN;
    if (!Number.isSafeInteger(start) || start < 1) return null;
    if (start === span.start && start + group.count - 1 === span.end) matches.push(group);
  }
  return matches;
}

wop('sheet_manage_dimension_group', 'sheet', '按行或列创建可折叠分组，初始可展开或折叠；也可取消指定的现有分组。执行前与用户确认',
  SH_FORMAT_TARGET_DOC + ', range*:string(行号或列字母，如 3:7 或 C:F), action*:enum(group|ungroup), group_state?:enum(expand|fold，创建时默认 expand)',
  async function (a, c) {
    if (!['group', 'ungroup'].includes(a.action)) return { err: 'action 必须是 group 或 ungroup' };
    if (a.group_state !== undefined && (a.action !== 'group' || !['expand', 'fold'].includes(a.group_state))) {
      return { err: 'group_state 仅用于创建，可取 expand 或 fold' };
    }
    var axis = shDimensionAxis(a.range);
    var target = await shFormatTarget(a, c, axis);
    if (target.err) return target;
    var before = await shLayoutRead(target, c, 'group_infos');
    if (before.err) return before;
    var groups = shDimensionGroups(before.data, target, axis);
    if (!groups || groups.length > 1) return { err: '飞书未返回可唯一核验的分组' };
    var create = a.action === 'group';
    var state = a.group_state || 'expand';
    if (create && groups.length && groups[0].state !== state) {
      return { err: '目标已存在不同状态的分组。请在飞书中展开或折叠现有分组' };
    }
    var unchanged = create ? groups.length === 1 : groups.length === 0;
    var result = Object.assign(target.result, { dimension: axis, action: a.action, changed: !unchanged });
    if (create) result.group_state = state;
    if (unchanged) return { data: result };
    var input = shFormatInput(target, { operation: a.action, range: shClosedDimensionRange(target) });
    if (create) input.group_state = state;
    var write = await shFormatInvoke(target, 'modify_sheet_structure', input, c, true);
    if (write.err) return write;
    var after = await shLayoutRead(target, c, 'group_infos');
    var verified = !after.err && shDimensionGroups(after.data, target, axis);
    if (!verified || (create ? verified.length !== 1 || verified[0].state !== state : verified.length !== 0)) {
      return { err: '分组请求已发出，但未能回读确认目标范围。' + (after.err || '请先核对目标页签') };
    }
    return { data: result };
  });

OP_RULES.sheet_set_dimension_visibility = ['mutation-confirm'];
OP_RULES.sheet_manage_dimension_group = ['mutation-confirm'];
