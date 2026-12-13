/* -- 普通页签的行列和页签编辑 -- */

var SH_STRUCTURE_WRITES = new Set();

function shStructurePosition(value, axis) {
  if (typeof value !== 'string') return 0;
  var text = value.trim().toUpperCase();
  if (axis === 'column') return shAiColumnNumber(text);
  return /^[1-9]\d*$/.test(text) ? Number(text) : 0;
}

function shStructureLabel(value, axis) {
  return axis === 'column' ? shColLetter(value) : String(value);
}

function shStructurePlan(a, target, axis) {
  var size = axis === 'row' ? target.meta.grid_properties.row_count : target.meta.grid_properties.column_count;
  var span = shDimensionSpan(target, axis);
  var count = span.end - span.start + 1;
  var plan = { size: size, count: count, start: span.start, end: span.end, axis: axis };
  if (a.action === 'insert') {
    if (count !== 1 || !Number.isSafeInteger(a.count) || a.count < 1 || !Number.isSafeInteger(size + a.count)) {
      return { err: '插入时 range 必须是单行号或列字母，count 必须是正整数' };
    }
    plan.count = a.count;
    plan.after = size + a.count;
  } else if (a.action === 'delete') {
    if (count >= size) return { err: '至少要保留一行或一列' };
    plan.after = size - count;
  } else {
    plan.destination = shStructurePosition(a.destination, axis);
    if (!Number.isSafeInteger(plan.destination) || plan.destination < 1 || plan.destination > size + 1) {
      return { err: 'destination 必须是同一维度的行号或列字母，可指定现有末尾的下一位' };
    }
    if (plan.destination > span.start && plan.destination <= span.end) return { err: '移动目的地不能位于源范围内' };
    plan.unchanged = plan.destination === span.start || plan.destination === span.end + 1;
    plan.final = plan.destination > span.end ? plan.destination - count : plan.destination;
    plan.after = size;
  }
  return plan;
}

async function shStructureSnapshot(target, plan, c) {
  var first = plan.destination ? Math.min(plan.start, plan.destination) : 1;
  var last = plan.destination ? Math.max(plan.end, plan.destination - 1) : 1;
  var cross = Math.min(8, plan.axis === 'row' ? target.meta.grid_properties.column_count : target.meta.grid_properties.row_count);
  var sample = Boolean(plan.destination && last - first < 128);
  var range = !sample ? 'A1' :
    plan.axis === 'row' ? 'A' + first + ':' + shColLetter(cross) + last :
      shColLetter(first) + '1:' + shColLetter(last) + cross;
  var r = await shFormatInvoke(target, 'get_cell_ranges', shFormatInput(target, {
    ranges: [range], value_render_option: 'formula', cell_limit: 1024,
  }), c, false);
  if (r.err) return r;
  if (!Number.isSafeInteger(r.data.revision)) return { err: '未能读取飞书表格版本，请重新读取后再执行结构操作' };
  if (!sample) return { revision: r.data.revision };
  var result = r.data.ranges?.[0];
  var cells = result?.cells;
  var scope = typeof result?.actual_range === 'string' ? shSplitRange(result.actual_range) : {};
  var width = last - first + 1;
  var height = plan.axis === 'row' ? width : cross;
  var cols = plan.axis === 'row' ? cross : width;
  if (r.data.has_more || r.data.ranges?.length !== 1 || result?.truncated ||
    (scope.prefix && scope.prefix !== target.sheetId) || scope.body !== range ||
    !Array.isArray(cells) || cells.length !== height ||
    !cells.every(function (row) { return Array.isArray(row) && row.length === cols; })) {
    return { revision: r.data.revision };
  }
  var slices = plan.axis === 'row' ? cells : cells[0].map(function (_, column) {
    return cells.map(function (row) { return row[column]; });
  });
  return { revision: r.data.revision, first: first, slices: slices.map(function (line) {
    // 列或行变化会重写公式引用，核对是否仍为公式。具体公式由独立读操作检查。
    return JSON.stringify(line.map(function (cell) {
      return cell?.formula != null ? { formula: true } : { value: cell?.value, rich_text: cell?.rich_text };
    }));
  }) };
}

function shStructureMoveVerified(before, after, plan) {
  if (!before.slices || !after.slices) return false;
  var expected = before.slices.slice();
  var moved = expected.splice(plan.start - before.first, plan.count);
  expected.splice(plan.final - before.first, 0, ...moved);
  return JSON.stringify(expected) !== JSON.stringify(before.slices) &&
    JSON.stringify(expected) === JSON.stringify(after.slices);
}

function shStructureTabResult(book, tab, extra) {
  return Object.assign({ spreadsheet_token: book.token, sheet_id: tab.sheet_id, sheet_title: tab.title,
    index: tab.index, url: shUrl(book.token) + '?sheet=' + encodeURIComponent(tab.sheet_id) }, extra);
}

wop('sheet_edit_dimensions', 'sheet',
  '在普通页签插入、删除或移动连续的整行或整列。先传 preview:true 取得页签、源范围、目的地和 revision；确认后传同一参数与 expected_revision。位置按操作前坐标，落在该行或列之前，末尾用最后一位的下一位。结果未知时先读回，勿重发',
  SH_FORMAT_TARGET_DOC + ', action*:insert|delete|move, range*:string(行号、列字母或同维度闭区间), count?:int(插入数量), destination?:string(移动的目的行号或列字母), preview?:bool, expected_revision?:int',
  async function (a, c) {
    if (!['insert', 'delete', 'move'].includes(a.action)) return { err: 'action 必须是 insert、delete 或 move' };
    if (typeof a.sheet !== 'string' || !a.sheet.trim() || typeof a.range !== 'string' || a.range.includes('!')) {
      return { err: '请用 sheet 明确指定页签，并传不带页签前缀的整行或整列 range' };
    }
    if ((a.preview !== undefined && typeof a.preview !== 'boolean') ||
      (a.action !== 'insert' && a.count !== undefined) || (a.action !== 'move' && a.destination !== undefined)) {
      return { err: 'preview 必须是布尔值；count 仅用于插入，destination 仅用于移动' };
    }
    var axis = shDimensionAxis(a.range);
    var workbook = await shFormatWorkbook(a.spreadsheet, c);
    if (workbook.err) return workbook;
    var target = shFormatRange(a, workbook, axis);
    var append = false;
    if (target.err && a.action === 'insert') {
      var first = shFormatRange({ sheet: a.sheet, range: 'A1' }, workbook);
      var size = first.meta?.grid_properties?.[axis === 'row' ? 'row_count' : 'column_count'];
      if (Number.isSafeInteger(size) && shStructurePosition(a.range, axis) === size + 1) {
        target = shFormatRange({ sheet: a.sheet, range: shStructureLabel(size, axis) }, workbook, axis);
        append = !target.err;
      }
    }
    if (target.err) return target;
    var plan = shStructurePlan(a, target, axis);
    if (plan.err) return plan;
    var result = Object.assign({}, target.result, { action: a.action, axis: axis, count: plan.count,
      size_before: plan.size, size_after: plan.after });
    if (append) result.range = shStructureLabel(plan.size + 1, axis);
    if (plan.destination) {
      result.destination_before_move = shStructureLabel(plan.destination, axis);
      result.final_start = shStructureLabel(plan.final, axis);
      result.final_end = shStructureLabel(plan.final + plan.count - 1, axis);
    }
    if (plan.unchanged) return { result: Object.assign(result, { status: 'unchanged' }) };
    if (!a.preview && !Number.isSafeInteger(a.expected_revision)) return { err: '执行前先用 preview:true 读取 revision，并在确认后传 expected_revision' };
    if (SH_STRUCTURE_WRITES.has(target.token)) return { err: '此表格已有结构写入在进行，请先核对结果' };
    if (!a.preview) SH_STRUCTURE_WRITES.add(target.token);
    try {
      var before = await shStructureSnapshot(target, plan, c);
      if (before.err) return before;
      if (a.preview) return { result: Object.assign(result, { status: 'preview', revision: before.revision }) };
      if (before.revision !== a.expected_revision) return { err: '表格自预览后已变化，请重新预览并确认' };
      // 元数据在读版本前取得；重读后再检查目标的身份及大小。
      var current = await shFormatSheetAfter(target, c);
      if (!current || current.title !== target.meta.title ||
        current.grid_properties?.row_count !== target.meta.grid_properties.row_count ||
        current.grid_properties?.column_count !== target.meta.grid_properties.column_count) {
        return { err: '页签或边界已变化，请重新预览并确认' };
      }
      var write;
      if (a.action === 'move') {
        write = await shFormatWrite({
          url: API + '/open-apis/sheets/v3/spreadsheets/' + encodeURIComponent(target.token) +
            '/sheets/' + encodeURIComponent(target.sheetId) + '/move_dimension',
          method: 'POST', callId: c, body: {
            // v3 实际端点的 start_index 和 end_index 都包含在范围中。
            source: { major_dimension: axis === 'row' ? 'ROWS' : 'COLUMNS', start_index: plan.start - 1, end_index: plan.end - 1 },
            destination_index: plan.destination - 1,
          },
        }, '移动行列');
      } else {
        var input = a.action === 'insert' ? { operation: 'insert', position: target.range, count: plan.count, side: append ? 'after' : 'before' } :
          { operation: 'delete', range: shClosedDimensionRange(target) };
        write = await shFormatInvoke(target, 'modify_sheet_structure', shFormatInput(target, input), c, true);
      }
      var after, sheet;
      try {
        after = await shStructureSnapshot(target, plan, c);
        sheet = await shFormatSheetAfter(target, c);
      } catch (e) {
        after = { err: e.message };
      }
      var observed = sheet?.grid_properties?.[axis === 'row' ? 'row_count' : 'column_count'];
      var verified = !after.err && after.revision > before.revision && observed === plan.after &&
        (a.action === 'move' ? shStructureMoveVerified(before, after, plan) :
          write.data?.revision === after.revision && write.data?.[axis === 'row' ? 'row_count' : 'column_count'] === plan.after);
      if (verified) return { result: Object.assign(result, { status: 'verified', revision: after.revision }) };
      return { result: Object.assign(result, {
        status: write.err || after.err || observed !== plan.after || after.revision <= before.revision ? 'unverified' : 'acknowledged',
        observed_size: observed, revision: after.revision, message: '请核对目标区域的内容和顺序，再决定后续操作，勿重复发送。' +
          (write.err ? ' ' + write.err : '') + (after.err ? ' ' + after.err : ''),
      }) };
    } finally {
      if (!a.preview) SH_STRUCTURE_WRITES.delete(target.token);
    }
  });

wop('sheet_edit_tabs', 'sheet',
  '在同一工作簿中新建、原生复制或重命名普通页签。复制需要明确源页签和新标题。标题重复会拒绝，重命名为原名不会写入。执行前先核对页签和标题并与用户确认',
  SH_FORMAT_TARGET_DOC + ', action*:create|copy|rename, title*:string(目标标题), rows?:int(新建行数), columns?:int(新建列数)',
  async function (a, c) {
    if (!['create', 'copy', 'rename'].includes(a.action)) return { err: 'action 必须是 create、copy 或 rename' };
    var title = typeof a.title === 'string' ? a.title.trim() : '';
    if (!title) return { err: '请提供目标页签标题 title' };
    if (a.action === 'create') {
      if (a.sheet !== undefined) return { err: '新建页签不需要源页签' };
      if ((a.rows !== undefined && (!Number.isSafeInteger(a.rows) || a.rows < 1 || a.rows > 50000)) ||
        (a.columns !== undefined && (!Number.isSafeInteger(a.columns) || a.columns < 1 || a.columns > 200))) {
        return { err: '新建页签 rows 允许 1–50000，columns 允许 1–200' };
      }
    } else if (typeof a.sheet !== 'string' || !a.sheet.trim() || a.rows !== undefined || a.columns !== undefined) {
      return { err: '复制或重命名时请明确源页签 sheet；rows 和 columns 仅用于新建' };
    }
    var book = await shFormatWorkbook(a.spreadsheet, c);
    if (book.err) return book;
    if (SH_STRUCTURE_WRITES.has(book.token)) return { err: '此表格已有结构写入在进行，请先核对结果' };
    SH_STRUCTURE_WRITES.add(book.token);
    try {
      // 加锁后重读，防止同一插件内两个同名操作共用旧列表。
      var state = await shFormatWorkbook(book.token, c);
      if (state.err) return state;
      var source = a.action === 'create' ? null : shFormatRange({ sheet: a.sheet, range: 'A1' }, state);
      if (source?.err) return source;
      if (a.action === 'rename' && source.meta.title === title) {
        return { result: shStructureTabResult(book, source.meta, { action: a.action, status: 'unchanged' }) };
      }
      if (state.sheets.some(function (tab) {
        return tab.sheet_id !== (a.action === 'rename' ? source.sheetId : null) &&
          typeof tab.title === 'string' && tab.title.toLowerCase() === title.toLowerCase();
      })) return { err: '目标标题已存在；请先核对是否已执行，或选择不同的标题' };
      var input = { excel_id: book.token };
      if (a.action === 'create') {
        Object.assign(input, { operation: 'create', sheet_name: title });
        if (a.rows !== undefined) input.rows = a.rows;
        if (a.columns !== undefined) input.columns = a.columns;
      } else {
        Object.assign(input, { operation: a.action === 'copy' ? 'duplicate' : 'rename', sheet_id: source.sheetId, new_name: title });
      }
      var write = await shFormatInvoke(book, 'modify_workbook_structure', input, c, true);
      var id = a.action === 'rename' ? source.sheetId : write.data?.sheet_id;
      var extra = { action: a.action, status: 'unverified', sheet_title: title, url: shUrl(book.token) };
      if (source) extra.source_sheet_id = source.sheetId;
      var final;
      try { final = await shFormatWorkbook(book.token, c); }
      catch (e) { final = { err: e.message }; }
      var actual = !final.err && final.sheets.find(function (tab) {
        return tab.sheet_id === id && tab.title === title && tab.grid_properties && (!tab.resource_type || tab.resource_type === 'sheet');
      });
      if (actual && (a.action === 'rename' || !state.sheets.some(function (tab) { return tab.sheet_id === id; })) &&
        (a.action !== 'copy' || (actual.grid_properties.row_count === source.meta.grid_properties.row_count &&
          actual.grid_properties.column_count === source.meta.grid_properties.column_count &&
          final.sheets.some(function (tab) { return tab.sheet_id === source.sheetId && tab.title === source.meta.title; }))) &&
        (a.rows === undefined || actual.grid_properties.row_count === a.rows) &&
        (a.columns === undefined || actual.grid_properties.column_count === a.columns)) {
        return { result: shStructureTabResult(book, actual, Object.assign(extra, { status: 'verified', url: shUrl(book.token) + '?sheet=' + encodeURIComponent(id) })) };
      }
      extra.message = '未确认页签写入，请先查看工作簿页签，勿重复发送。' +
        (write.err ? ' ' + write.err : '') + (final.err ? ' ' + final.err : '');
      if (id) extra.sheet_id = id;
      return { result: extra };
    } finally {
      SH_STRUCTURE_WRITES.delete(book.token);
    }
  });

OP_RULES.sheet_edit_dimensions = ['mutation-confirm'];
OP_RULES.sheet_edit_tabs = ['mutation-confirm'];
