/* -- 普通电子表格的单元格图片和附件 -- */

var SH_CELL_MEDIA_MAX_BYTES = 20 * 1024 * 1024;
var SH_CELL_ATTACHMENT_MIME = {
  pdf: 'application/pdf',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  csv: 'text/csv',
  txt: 'text/plain',
  zip: 'application/zip',
};

function shCellMediaSource(a) {
  var media = Array.isArray(a.attachments) ? a.attachments : [];
  var handoffs = Array.isArray(a.cindy_handoff_files) ? a.cindy_handoff_files : [];
  var dir = a.dir_deposit;
  if (media.length + handoffs.length + (dir ? 1 : 0) !== 1) {
    return { err: '请用 ghost_call 的顶层 attachments 或 dir 交接且只交接一个文件' };
  }
  if (media.length) {
    var hash = extractHash(media[0]);
    if (!hash) return { err: '无有效的聊天媒体交接，请重新附上图片' };
    if (a.media_type !== 'image') return { err: '此交接只提供聊天图片。请通过聊天文件或本地单文件交接普通附件' };
    return { hash: hash, name: a.file_name };
  }
  if (handoffs.length) {
    var file = handoffs[0];
    if (!file || typeof file.ref !== 'string' || !/^handoff:[a-f0-9-]+$/.test(file.ref)) {
      return { err: '无有效的聊天文件交接，请重新附上文件' };
    }
    return { ref: file.ref, name: file.name, size: file.size, mime: file.mimeType };
  }
  if (dir.file_count !== 1 || !Array.isArray(dir.rel_paths) || dir.rel_paths.length !== 1 ||
    typeof dir.rel_paths[0] !== 'string' || typeof dir.token !== 'string' || !dir.token) {
    return { err: 'dir 必须是宿主已授权交接的单文件，请提供文件路径' };
  }
  return { token: dir.token, name: dir.rel_paths[0].split(/[\\/]/).pop(), size: dir.total_bytes };
}

async function shUploadCellMedia(source, target, image, callId) {
  var url = API + '/open-apis/drive/v1/medias/upload_all';
  var fields = {
    file_name: source.name, parent_type: image ? 'sheet_image' : 'sheet_file',
    parent_node: target.token, size: '{bytes}',
  };
  if (source.hash) return uploadMedia(url, [source.hash], 'file', fields, callId);
  if (source.token) return uploadWorkdirFile(url, source.token, 'file', fields, callId);
  return parseUploadResponse(await cindy.fetch({
    url: url, method: 'POST', callId: callId, timeoutMs: 300000,
    upload: { handoff: [source.ref], field: 'file', fields: fields },
  }));
}

async function shReadMediaCell(target, callId) {
  var response = await shFormatInvoke(target, 'get_cell_ranges', shFormatInput(target, {
    ranges: [target.cellRange], value_render_option: 'formula', cell_limit: 1,
  }), callId, false);
  if (response.err) return response;
  var ranges = response.data.ranges;
  if (!response.data.has_more && Array.isArray(ranges) && ranges.length === 1) {
    var range = ranges[0];
    if (range && !range.truncated && typeof range.actual_range === 'string' &&
      Array.isArray(range.cells) && range.cells.length === 1 &&
      Array.isArray(range.cells[0]) && range.cells[0].length === 1) {
      var split = shSplitRange(range.actual_range);
      var cell = range.cells[0][0];
      if ((!split.prefix || split.prefix === target.sheetId) &&
        (split.body === target.cellRange || split.body === target.cellRange + ':' + target.cellRange) && shObject(cell)) {
        return { cell: cell };
      }
    }
  }
  return { err: '飞书没有完整返回指定单元格' };
}

wop('sheet_insert_cell_media', 'sheet',
  '向一个空白单元格插入原生单元格图片或普通附件（例如 PDF、XLSX）。先与用户确认。请调用同名顶层工具以接收聊天文件',
  SH_TARGET_DOC + ', sheet*:string(页签 ID 或标题), range*:string(单个 A1 单元格), media_type*:image|attachment, file_name?:string(聊天图片原文件名), image_width?:integer, image_height?:integer(图片原始像素宽高)',
  async function (a, c) {
    var image = a.media_type === 'image';
    if (!image && a.media_type !== 'attachment') return { err: 'media_type 必须是 image 或 attachment' };
    if (typeof a.sheet !== 'string' || !a.sheet.trim() ||
      typeof a.range !== 'string' || !/^\$?[A-Z]+\$?[1-9]\d*$/i.test(a.range.trim())) {
      return { err: '请提供明确的 sheet 和单个 A1 单元格，如 D12' };
    }
    if (image && ![a.image_width, a.image_height].every(function (n) { return Number.isSafeInteger(n) && n > 0; })) {
      return { err: '插入图片需要原始像素宽高 image_width 和 image_height，均为正整数' };
    }
    var source = shCellMediaSource(a);
    if (source.err) return source;
    if (typeof source.name !== 'string' || !source.name.trim() || /[/\\\x00-\x1f]/.test(source.name)) {
      return { err: '需要原文件名（含扩展名，不带路径）。聊天图片请传 file_name' };
    }
    if (!source.hash && (!Number.isSafeInteger(source.size) || source.size < 1 || source.size > SH_CELL_MEDIA_MAX_BYTES)) {
      return { err: '飞书单元格上传只接受大于 0 字节且不超过 20 MiB 的单文件' };
    }
    var target = await shFormatTarget(a, c);
    if (target.err) return target;
    if (!shMergeMatches(target.meta, target, [])) return { err: '目标是合并单元格或无法确认其合并状态' };
    var before = await shReadMediaCell(target, c);
    if (before.err) return before;
    var cell = before.cell;
    if (cell.value != null || cell.formula != null || cell.rich_text?.length || cell.multiple_values?.length) {
      return { err: '目标单元格已有内容，请选择空白单元格' };
    }

    var upload = await shUploadCellMedia(source, target, image, c);
    var token = upload.data && upload.data.file_token;
    if (upload.err || typeof token !== 'string' || !token) {
      return { err: '未获得有效的飞书素材回执，未发送单元格写入' + (upload.err ? '。' + upload.err : '') };
    }
    var ext = source.name.split('.').pop().toLowerCase();
    var mime = source.mime && source.mime !== 'application/octet-stream' ? source.mime :
      Object.prototype.hasOwnProperty.call(SH_CELL_ATTACHMENT_MIME, ext) ? SH_CELL_ATTACHMENT_MIME[ext] : 'application/octet-stream';
    // 飞书 CLI 的原生 embed-image / attachment 结构。只写 rich_text，不改变样式。
    var part = image
      ? { type: 'embed-image', text: '', image_token: token, image_width: a.image_width, image_height: a.image_height }
      : { type: 'attachment', text: source.name, attachment_name: source.name,
        attachment_token: token, file_size: source.size, mime_type: mime };
    var write = await shFormatInvoke(target, 'set_cell_range', shFormatInput(target, {
      range: target.cellRange, cells: [[{ rich_text: [part] }]], allow_overwrite: false,
    }), c, true);
    var result = Object.assign({}, target.result, { media_type: a.media_type, file_name: source.name });
    // 写请求即使结果未知，也只能用目标格回读判成功，不能再发一次写请求。
    var after;
    try { after = await shReadMediaCell(target, c); }
    catch (e) { after = { err: e.message }; }
    var stored = after.cell && after.cell.rich_text;
    var one = Array.isArray(stored) && stored.length === 1 ? stored[0] : null;
    if (one && one.type === part.type && (image
      ? one.image_token === token && one.image_width === part.image_width && one.image_height === part.image_height
      : one.attachment_token === token && one.text === source.name)) {
      return { result: Object.assign(result, { inserted: true }) };
    }
    return { result: Object.assign(result, {
      inserted: false,
      message: '素材上传成功，但未确认单元格插入。请先在飞书核对目标格，避免重复上传。' +
        (write.err ? ' ' + write.err : '') + (after.err ? ' ' + after.err : ''),
    }) };
  });

OP_RULES.sheet_insert_cell_media = ['mutation-confirm'];
