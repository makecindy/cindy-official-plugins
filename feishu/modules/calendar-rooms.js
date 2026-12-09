/* -- 会议室:按名字搜索 / 时段忙闲 / 日程上的会议室预订状态 -- */

// 官方契约(open.feishu.cn api_explorer 定义,用户身份可用):
// - POST /vc/v1/rooms/search:只支持 user_access_token,scope vc:room:readonly;
// - POST /calendar/v4/freebusy/list:body 传 room_id 查会议室忙闲,scope calendar:calendar;
// - 日程参与人 type=resource + room_id 即预订会议室;rsvp_status 表示预订结果。
// vc/v1/rooms 的 list/get/mget 与 room_levels 只支持应用身份,本插件不可用。

var CR_SEARCH_MAX_PAGE = 100;
var CR_FREEBUSY_DEFAULT_ROOMS = 20;
var CR_FREEBUSY_MAX_ROOMS = 50;
/** 逐间/逐人查忙闲的并发上限(calendar_freebusy 共用)。 */
var CR_FREEBUSY_CONCURRENCY = 5;
var CR_WINDOW_MAX_SECONDS = 90 * 24 * 3600;
var CR_ROOM_ID = /^omm_\S+$/;
var CR_AMBIGUOUS_NAMES_NOTE = '有同名会议室,名称里看不出楼栋/楼层;先问用户是哪栋楼,再用「楼栋 编号」(如「1号楼 301」)重新搜,不要自行挑一间';
var CR_SEARCH_NEXT_NOTE = '搜索尚未读完。请保留原查询条件，传入返回的 page_token 和 matched_by 续查。';
var CR_STATUS_TEXT = {
  accept: '预订成功',
  needs_action: '预约中(审批或系统处理中,稍后用 calendar_event_rooms 复查)',
  decline: '预订失败(时段冲突、无预订权限或审批被拒)',
  removed: '已从日程移除',
  tentative: '待定',
};

function crNormalize(text) {
  return String(text || '').toLowerCase().replace(/[\s\-_\/·.,，、()（）]+/g, '');
}

function crHasAmbiguousNames(rooms) {
  var idsByName = Object.create(null);
  return rooms.some(function (room) {
    var key = crNormalize(room.name);
    if (!key || !room.room_id) return false;
    if (idsByName[key] && idsByName[key] !== room.room_id) return true;
    idsByName[key] = room.room_id;
    return false;
  });
}

function crTokens(keyword) {
  return String(keyword || '').split(/[\s\-_\/·.,，、]+/).filter(function (t) { return t; });
}

/** unix 秒 → 指定时区的 RFC3339(带偏移),供忙闲结果展示与回传。 */
function crRfc(seconds, timeZone) {
  var offsetMin = tzOffsetMinutes(timeZone, seconds * 1000);
  var d = new Date((seconds + offsetMin * 60) * 1000);
  var pad = function (n) { return (n < 10 ? '0' : '') + n; };
  var abs = Math.abs(offsetMin);
  return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()) +
    'T' + pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()) + ':' + pad(d.getUTCSeconds()) +
    (offsetMin < 0 ? '-' : '+') + pad(Math.floor(abs / 60)) + ':' + pad(abs % 60);
}

function crRoomView(room) {
  var status = room.room_status || {};
  var view = {
    room_id: room.room_id,
    name: room.name,
    capacity: room.capacity,
    display_id: room.display_id || undefined,
    room_level_id: room.room_level_id || undefined,
    description: room.description || undefined,
    enabled: status.status !== false,
  };
  if (status.status === false) {
    view.disabled_reason = status.disable_reason || undefined;
    // disable_end_time 为 unix 秒,'0' 表示永久停用。
    if (status.disable_end_time === '0') view.disabled_until = 'permanent';
    else if (status.disable_end_time) view.disabled_until = status.disable_end_time;
  }
  if (Array.isArray(room.device) && room.device.length) {
    view.devices = room.device.map(function (d) { return d && d.name; }).filter(Boolean);
  }
  return view;
}

async function crSearchPage(keyword, a, pageToken, callId) {
  var body = { keyword: keyword, search_level_name: a.search_level_name !== false };
  if (a.room_level_id) body.room_level_id = String(a.room_level_id);
  var size = Number(a.page_size);
  body.page_size = size >= 1 && size <= CR_SEARCH_MAX_PAGE ? Math.floor(size) : 20;
  if (pageToken) body.page_token = pageToken;
  var result = await calendarReadList({
    url: API + '/open-apis/vc/v1/rooms/search' + qs({ user_id_type: 'open_id' }),
    method: 'POST',
    readOnly: true,
    body: body,
    callId: callId,
  }, 'rooms', '会议室搜索结果');
  if (result.err) return result;
  if (result.data.rooms.length > body.page_size) {
    return { err: '会议室搜索结果未读全:飞书返回的会议室数量超过请求的分页大小' };
  }
  var page = calendarReadPage(result.data, pageToken, '会议室搜索结果');
  if (page.err) return page;
  return Object.assign({ rooms: result.data.rooms }, page);
}

/**
 * 按关键词搜会议室。精确关键词无结果且含多段(如「1号楼 301」实际名为「1号楼 3F-301」)时,
 * 用最长片段搜索,只保留名称同时包含全部片段的会议室。
 * page_token 和 matched_by 一起标识续页,避免把片段搜索的标记交给精确搜索。
 */
async function crSearchRooms(a, callId) {
  var keyword = String(a.keyword || '').trim();
  var fallback = a.matched_by === 'token_fallback';
  var tokens = crTokens(keyword);
  if (fallback && (!a.page_token || tokens.length < 2)) {
    return { err: '片段搜索续页需要原多段关键词和 page_token' };
  }
  var r;
  if (!fallback) {
    r = await crSearchPage(keyword, a, a.page_token, callId);
    if (r.err) return r;
    fallback = !a.page_token && !r.rooms.length && !r.has_more && tokens.length > 1;
  }
  if (fallback) {
    var longest = tokens.slice().sort(function (x, y) { return y.length - x.length; })[0];
    r = await crSearchPage(longest, a, a.page_token, callId);
    if (r.err) return r;
  }
  if (fallback) {
    var want = tokens.map(crNormalize);
    r.rooms = r.rooms.filter(function (room) {
      var name = crNormalize(room.name);
      return want.every(function (t) { return name.indexOf(t) >= 0; });
    });
  }
  r.matched_by = fallback ? 'token_fallback' : 'keyword';
  return r;
}

function crMergeBusy(items, st, et) {
  var spans = [];
  for (var i = 0; i < items.length; i++) {
    var item = items[i];
    if (!item || typeof item.start_time !== 'string' || typeof item.end_time !== 'string') return null;
    var s = Math.floor(Date.parse(item.start_time) / 1000);
    var e = Math.floor(Date.parse(item.end_time) / 1000);
    if (!isFinite(s) || !isFinite(e) || e < s) return null;
    s = Math.max(s, st);
    e = Math.min(e, et);
    if (e > s) spans.push([s, e]);
  }
  spans.sort(function (x, y) { return x[0] - y[0]; });
  var merged = [];
  for (var j = 0; j < spans.length; j++) {
    var last = merged[merged.length - 1];
    if (last && spans[j][0] <= last[1]) last[1] = Math.max(last[1], spans[j][1]);
    else merged.push([spans[j][0], spans[j][1]]);
  }
  return merged;
}

function crFreeSlots(merged, st, et) {
  var free = [];
  var cursor = st;
  for (var i = 0; i < merged.length; i++) {
    if (merged[i][0] > cursor) free.push([cursor, merged[i][0]]);
    cursor = Math.max(cursor, merged[i][1]);
  }
  if (et > cursor) free.push([cursor, et]);
  return free;
}

/** 解析忙闲查询时段与所需连续时长;供会议室和参会人忙闲共用。 */
function crWindow(a) {
  var tz = a.time_zone || 'Asia/Shanghai';
  var stStr = parseTs(a.start_time, tz);
  if (!stStr) return { err: 'start_time 无法解析:' + a.start_time + '(支持 Unix 秒/毫秒、RFC3339、或 "YYYY-MM-DD HH:mm" 配合 time_zone)' };
  var etStr = parseTs(a.end_time, tz);
  if (!etStr) return { err: 'end_time 无法解析:' + a.end_time + '(格式同 start_time)' };
  var st = Number(stStr);
  var et = Number(etStr);
  if (et <= st) return { err: 'end_time 必须晚于 start_time' };
  if (et - st > CR_WINDOW_MAX_SECONDS) return { err: '查询时段不能超过 90 天' };
  var duration = a.duration_minutes === undefined || a.duration_minutes === null || a.duration_minutes === ''
    ? null : Number(a.duration_minutes);
  if (duration !== null && (!(duration >= 1) || Math.floor(duration) !== duration)) return { err: 'duration_minutes 需为正整数' };
  if (duration !== null && duration * 60 > et - st) return { err: 'duration_minutes 超过了查询时段长度' };
  return {
    tz: tz, st: st, et: et,
    need: duration !== null ? duration * 60 : et - st,
    rule: duration !== null ? '有连续 ' + duration + ' 分钟空闲即算可用' : '整个时段都空闲才算可用',
  };
}

function crSlotView(slot, tz) {
  return { start_time: crRfc(slot[0], tz), end_time: crRfc(slot[1], tz), minutes: (slot[1] - slot[0]) / 60 };
}

/** 查一个会议室(omm_)或一个用户(ou_)的忙闲;target 形如 { room_id } 或 { user_id }。 */
async function crFreebusy(target, st, et, timeZone, callId) {
  var body = { time_min: crRfc(st, timeZone), time_max: crRfc(et, timeZone) };
  if (target.room_id) body.room_id = target.room_id;
  else body.user_id = target.user_id;
  var r = await api({
    url: API + '/open-apis/calendar/v4/freebusy/list' + (target.user_id ? qs({ user_id_type: 'open_id' }) : ''),
    method: 'POST',
    readOnly: true,
    body: body,
    callId: callId,
    requireEnvelope: true,
  });
  if (r.err) return { err: r.err };
  var data = r.envelope && r.envelope.data;
  var list = data && data.freebusy_list;
  if (!Array.isArray(list)) return { err: '飞书忙闲响应缺少 freebusy_list,无法判断' };
  var merged = crMergeBusy(list, st, et);
  if (!merged) return { err: '飞书忙闲响应时间无法解析,无法判断' };
  return { merged: merged, raw: list };
}

/** 读日程参与人里的会议室(type=resource),自动翻页;返回状态与可读说明。 */
async function crReadEventRooms(calId, eventId, callId) {
  var rooms = [];
  var token = '';
  var seenTokens = Object.create(null);
  for (var page = 0; page < 20; page++) {
    var r = await api({
      url: API + '/open-apis/calendar/v4/calendars/' + encodeURIComponent(calId) +
        '/events/' + encodeURIComponent(eventId) + '/attendees' +
        qs({ user_id_type: 'open_id', page_size: 100, page_token: token }),
      callId: callId,
      requireEnvelope: true,
    });
    if (r.err) return { err: '参与人列表未读全:' + r.err };
    var d = r.envelope && r.envelope.data;
    if (!d || !Array.isArray(d.items) || typeof d.has_more !== 'boolean') {
      return { err: '飞书参与人列表或分页字段缺失,会议室状态未读全' };
    }
    var pagination = calendarReadPage(d, token, '参与人列表');
    if (pagination.err) return pagination;
    var items = d.items;
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (!it || typeof it.type !== 'string' || !it.type) return { err: '飞书参与人类型缺失,会议室状态未读全' };
      if (it.type !== 'resource') continue;
      if (typeof it.room_id !== 'string' || !CR_ROOM_ID.test(it.room_id)) {
        return { err: '飞书参与人列表中的会议室 ID 无效,会议室状态未读全' };
      }
      rooms.push({
        attendee_id: it.attendee_id,
        room_id: it.room_id,
        name: it.display_name,
        rsvp_status: it.rsvp_status,
        status_text: Object.prototype.hasOwnProperty.call(CR_STATUS_TEXT, it.rsvp_status)
          ? CR_STATUS_TEXT[it.rsvp_status] : '未知状态',
      });
    }
    if (!pagination.has_more) return { rooms: rooms };
    if (seenTokens[pagination.page_token]) {
      return { err: '参与人分页 token 异常,会议室状态未读全' };
    }
    token = pagination.page_token;
    seenTokens[token] = true;
  }
  return { err: '参与人超过 2000 条仍未读完,会议室状态未读全' };
}

/**
 * 写入会议室后回读预订状态。needs_action 多为审批或异步处理中,稍等一次再读;
 * 回读失败时如实报告“已提交、状态未知”,不把请求成功当成预订成功。
 */
async function crVerifyRoomBooking(calId, eventId, roomIds, callId) {
  var read = await crReadEventRooms(calId, eventId, callId);
  var pick = function (res) {
    return (res.rooms || []).filter(function (room) { return roomIds.indexOf(room.room_id) >= 0; });
  };
  if (!read.err && pick(read).some(function (room) { return room.rsvp_status === 'needs_action'; })) {
    await sleep(1500);
    var again = await crReadEventRooms(calId, eventId, callId);
    if (!again.err) read = again;
  }
  if (read.err) {
    return {
      booking_confirmed: false,
      booking_state: 'unknown',
      booking_note: '会议室预订状态未知，回读失败:' + read.err + '。请稍后用 calendar_event_rooms 复查,不要重复添加。',
    };
  }
  var rooms = pick(read);
  var missing = roomIds.filter(function (id) {
    return !rooms.some(function (room) { return room.room_id === id; });
  });
  var allBooked = !missing.length && rooms.length > 0 && rooms.every(function (room) { return room.rsvp_status === 'accept'; });
  var anyFailed = rooms.some(function (room) { return room.rsvp_status === 'decline' || room.rsvp_status === 'removed'; });
  var anyUnknown = missing.length > 0 || rooms.some(function (room) {
    return !Object.prototype.hasOwnProperty.call(CR_STATUS_TEXT, room.rsvp_status);
  });
  var out = {
    rooms: rooms,
    booking_confirmed: allBooked,
    booking_state: allBooked ? 'booked' : (anyFailed ? 'failed' : (anyUnknown ? 'unknown' : 'pending')),
  };
  if (missing.length) out.missing_room_ids = missing;
  if (!allBooked) {
    out.booking_note = anyFailed
      ? '有会议室预订失败,常见原因是时段已被占用、无该会议室预订权限或审批被拒;失败的会议室仍挂在日程上,可用 calendar_attendees_remove 按 attendee_id 移除。'
      : '预订尚未确认(预约中或未回读到),请稍后用 calendar_event_rooms 复查,不要重复添加。';
  }
  return out;
}

/** 校验并去重 omm_ 会议室 ID。 */
function crRoomIds(value, field) {
  if (value === undefined || value === null) return { ids: [] };
  if (!Array.isArray(value)) return { err: field + ' 必须是数组' };
  var ids = [];
  for (var i = 0; i < value.length; i++) {
    var id = typeof value[i] === 'string' ? value[i].trim() : '';
    if (!CR_ROOM_ID.test(id)) return { err: field + '[' + i + '] 需要有效的 omm_ 会议室 room_id(先用 calendar_room_search 获取)' };
    if (ids.indexOf(id) < 0) ids.push(id);
  }
  if (ids.length > 100) return { err: field + ' 单次最多 100 个会议室' };
  return { ids: ids };
}

/** 会议室参与人(type=resource);需审批的会议室带上预订理由。 */
function crRoomAttendees(ids, approvalReason) {
  var reason = approvalReason === undefined || approvalReason === null ? '' : String(approvalReason).trim();
  return ids.map(function (id) {
    var item = { type: 'resource', room_id: id };
    if (reason) item.approval_reason = reason;
    return item;
  });
}

op(
  'calendar_room_search',
  'calendar',
  '按名字搜索飞书会议室,拿到 room_id(omm_)、容量、设施和是否启用——查忙闲、给日程订会议室前的第一步。keyword 可以是会议室名、编号或楼层/楼栋等层级名(默认连层级名一起搜,如「1号楼」可列出 1号楼 下的会议室)。精确关键词无结果且含多段时自动按片段兜底。',
  'keyword*:string, room_level_id?:string(omb_ 层级 ID,限定在该层级下搜), search_level_name?:bool(默认 true,同时匹配层级名), page_size?:int(1-100,默认 20), page_token?:string, matched_by?:keyword|token_fallback(续页时沿用上次返回值)',
  async function (a, c) {
    if (!a.keyword || !String(a.keyword).trim()) return { err: '需要 keyword(会议室名称、编号或楼栋/楼层名)' };
    var res = await crSearchRooms(a, c);
    if (res.err) return { err: res.err };
    var data = {
      rooms: res.rooms.map(crRoomView),
      has_more: res.has_more,
      page_token: res.page_token,
      matched_by: res.matched_by,
    };
    if (data.has_more) data.note = CR_SEARCH_NEXT_NOTE;
    else if (!data.rooms.length) data.note = '本页没有匹配的会议室';
    if (crHasAmbiguousNames(res.rooms)) {
      data.ambiguous_names = true;
      data.note = (data.note ? data.note + ';' : '') + CR_AMBIGUOUS_NAMES_NOTE;
    }
    return { data: data };
  },
);

op(
  'calendar_room_freebusy',
  'calendar',
  '查一个或多个飞书会议室在某时段的忙闲,返回每间会议室的占用时段、空闲时段,以及满足时长的可用会议室清单。传 room_ids(来自 calendar_room_search)或直接传 keyword(先搜索再逐间查,最多 50 间)。只读,不会预订。duration_minutes 不传时以整个时段都空闲为可用。占用时段的标题按你的日历权限返回,可能为空。',
  'start_time*:string, end_time*:string, time_zone?:string(默认 Asia/Shanghai), room_ids?:arr<string>(omm_), keyword?:string(未传 room_ids 时先搜索), room_level_id?:string, search_level_name?:bool(默认 true,同时匹配层级名), duration_minutes?:int(需要的连续空闲分钟数), max_rooms?:int(keyword 模式每页最多查几间,默认 20,上限 50), page_token?:string(关键词搜索续页), matched_by?:keyword|token_fallback(续页时沿用上次返回值)',
  async function (a, c) {
    var win = crWindow(a);
    if (win.err) return { err: win.err };
    var tz = win.tz;
    var st = win.st;
    var et = win.et;

    var parsed = crRoomIds(a.room_ids, 'room_ids');
    if (parsed.err) return { err: parsed.err };
    var targets = parsed.ids.map(function (id) { return { room_id: id }; });
    var found;
    var ambiguousNames = false;
    if (!targets.length) {
      if (!a.keyword || !String(a.keyword).trim()) return { err: '需要 room_ids 或 keyword 之一' };
      var limit = Number(a.max_rooms);
      limit = limit >= 1 ? Math.min(Math.floor(limit), CR_FREEBUSY_MAX_ROOMS) : CR_FREEBUSY_DEFAULT_ROOMS;
      found = await crSearchRooms({
        keyword: a.keyword, room_level_id: a.room_level_id, search_level_name: a.search_level_name,
        page_size: limit, page_token: a.page_token, matched_by: a.matched_by,
      }, c);
      if (found.err) return { err: found.err };
      ambiguousNames = crHasAmbiguousNames(found.rooms);
      targets = found.rooms.map(crRoomView).filter(function (room) { return room.enabled; });
    } else if (targets.length > CR_FREEBUSY_MAX_ROOMS) {
      return { err: 'room_ids 单次最多 ' + CR_FREEBUSY_MAX_ROOMS + ' 个' };
    }

    var need = win.need;
    var results = [];
    var available = [];
    var failed = 0;
    // 忙闲只读且逐间独立:有界并发查询,再按会议室顺序归并。
    var fbResults = await miscMapConcurrent(targets, CR_FREEBUSY_CONCURRENCY, function (target) {
      return crFreebusy({ room_id: target.room_id }, st, et, tz, c);
    });
    for (var i = 0; i < targets.length; i++) {
      var room = targets[i];
      var fbRes = fbResults[i];
      var item = { room_id: room.room_id, name: room.name, capacity: room.capacity };
      if (fbRes.err) {
        failed++;
        item.status = 'unknown';
        item.error = fbRes.err;
        results.push(item);
        continue;
      }
      var free = crFreeSlots(fbRes.merged, st, et);
      var fits = free.some(function (slot) { return slot[1] - slot[0] >= need; });
      item.status = fbRes.merged.length ? (fits ? 'partly_free' : 'busy') : 'free';
      item.available = fits;
      item.busy = fbRes.raw.map(function (b) {
        var view = { start_time: b.start_time, end_time: b.end_time };
        if (b.summary) view.summary = b.summary;
        return view;
      });
      item.free_slots = free.map(function (slot) { return crSlotView(slot, tz); });
      results.push(item);
      if (fits) available.push(ambiguousNames ? room.room_id : (room.name || room.room_id));
    }
    var data = {
      window: { start_time: crRfc(st, tz), end_time: crRfc(et, tz), time_zone: tz },
      rule: win.rule,
      available_rooms: available,
      rooms: results,
    };
    var notes = [];
    if (found) {
      data.has_more = found.has_more;
      data.page_token = found.page_token;
      data.matched_by = found.matched_by;
      if (found.has_more) notes.push(CR_SEARCH_NEXT_NOTE);
      else if (!targets.length) notes.push('本页没有已启用的匹配会议室');
    }
    if (ambiguousNames) {
      data.ambiguous_names = true;
      notes.push(CR_AMBIGUOUS_NAMES_NOTE);
    }
    if (failed) notes.push(failed + ' 间会议室忙闲查询失败(status=unknown),不能当作空闲');
    if (notes.length) data.note = notes.join(';');
    return { data: data };
  },
);

op(
  'calendar_event_rooms',
  'calendar',
  '读回某个日程上的会议室及预订状态:accept=预订成功,needs_action=预约中(审批或处理中),decline=预订失败,removed=已移除。返回的 attendee_id 可交给 calendar_attendees_remove 取消会议室。',
  'event_id*:string, calendar_id?:string(默认 primary)',
  async function (a, c) {
    if (!a.event_id) return { err: '需要 event_id' };
    var calId = a.calendar_id || 'primary';
    var read = await crReadEventRooms(calId, a.event_id, c);
    if (read.err) return { err: read.err };
    var data = { event_id: a.event_id, calendar_id: calId, rooms: read.rooms };
    if (!read.rooms.length) data.note = '该日程上没有会议室';
    return { data: data };
  },
);

RULES['calendar-room'] = [
  '### 会议室查询与预订',
  '',
  '- 流程:calendar_room_search 按名字拿 room_id → calendar_room_freebusy 查目标时段忙闲 → 用户确认后 calendar_attendees_add 传 room_ids 加到已有日程(新日程用 calendar_create_event 的 room_ids)→ 以工具回读的 booking_state 汇报。',
  '- 用户说的名字和飞书里的不一定一致(如「1号楼 301」实际是「1号楼 3F-301」);搜到多间相近的会议室时把候选列给用户选,不要自行挑一间去订。会议室名可能只是编号(如「202」)、不含楼栋:按楼栋名搜到的结果可以用用户说的楼栋称呼;ambiguous_names=true 时先问清楼栋再搜。',
  '- 忙闲 status=unknown 的会议室不能说成空闲;只说「查询失败」。',
  '- 搜索或按关键词查忙闲时,只要 has_more=true 就还有下一页,即使本页为空。原条件、page_token 和 matched_by 一起续查。确认只有一个匹配项前先读完各页,用 room_id 区分同名会议室。',
  '- 订会议室会占用公共资源,也会更新日程(need_notification 默认 true 会通知参与人):执行前按 mutation-confirm 确认日程、会议室、时段和是否通知参与人。用户只问有没有空时只查不订。',
  '- 只有 booking_state=booked(rsvp_status=accept)才说「订好了」;pending 说「已提交、预约中」,failed 说明失败并询问是否移除或换一间;unknown 说状态未知,不要重复添加。',
  '- 取消会议室:calendar_event_rooms 拿 attendee_id,再用 calendar_attendees_remove 移除(同样先确认)。',
].join('\n');

OP_RULES.calendar_room_search = ['calendar-room'];
OP_RULES.calendar_room_freebusy = ['calendar-room'];
OP_RULES.calendar_event_rooms = ['calendar-room'];
