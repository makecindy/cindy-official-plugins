/* -- 约会议:参会人忙闲与共同空闲 / 按关键词搜日程 -- */

// 官方契约(open.feishu.cn api_explorer 定义,用户身份可用,scope calendar:calendar 已有):
// - POST /calendar/v4/freebusy/list:body 传 user_id(配合 user_id_type)查一个人主日历的忙闲;
// - POST /calendar/v4/calendars/:calendar_id/events/search:query 必填,filter 可按时间、参与人、会议室过滤。
// 会议室忙闲与时段解析复用 calendar-rooms.js 的 crWindow / crFreebusy / crFreeSlots。

var CS_FREEBUSY_MAX_USERS = 20;

/** 校验并去重 ou_ 用户 open_id。 */
function csUserIds(value, field) {
  if (!Array.isArray(value) || !value.length) return { err: field + ' 必须是非空数组(ou_ 开头的 open_id,先用 contact_search 获取)' };
  var ids = [];
  for (var i = 0; i < value.length; i++) {
    var id = String(value[i] || '').trim();
    if (!id) return { err: field + '[' + i + '] 不能为空' };
    if (id.indexOf('ou_') !== 0) return { err: field + '[' + i + '] 只支持 ou_ 开头的用户 open_id(先用 contact_search 获取)' };
    if (ids.indexOf(id) < 0) ids.push(id);
  }
  return { ids: ids };
}

op(
  'calendar_freebusy',
  'calendar',
  '查一个或多个同事(含自己)在某时段的忙闲,返回每人的占用时段,以及所有人都空闲的共同空闲时段(common_free_slots)——约会议、找大家都有空的时间时用。user_ids 传 contact_search 拿到的 ou_ open_id(自己的用 whoami 获取),最多 20 人。只读,不会建日程。duration_minutes 表示需要的连续空闲时长,满足的共同时段放在 fitting_slots。有人查询失败时共同空闲只代表查到的人,会在 note 说明。',
  'user_ids*:arr<string>(ou_ open_id), start_time*:string, end_time*:string, time_zone?:string(默认 Asia/Shanghai), duration_minutes?:int(需要的连续空闲分钟数)',
  async function (a, c) {
    var users = csUserIds(a.user_ids, 'user_ids');
    if (users.err) return { err: users.err };
    if (users.ids.length > CS_FREEBUSY_MAX_USERS) return { err: 'user_ids 单次最多 ' + CS_FREEBUSY_MAX_USERS + ' 人' };
    var win = crWindow(a);
    if (win.err) return { err: win.err };
    var tz = win.tz;
    var people = [];
    var busyAll = [];
    var failed = [];
    // 忙闲只读且逐人独立:有界并发查询,再按 user_ids 顺序归并。
    var fbResults = await miscMapConcurrent(users.ids, CR_FREEBUSY_CONCURRENCY, function (userId) {
      return crFreebusy({ user_id: userId }, win.st, win.et, tz, c);
    });
    for (var i = 0; i < users.ids.length; i++) {
      var id = users.ids[i];
      var fb = fbResults[i];
      if (fb.err) {
        failed.push(id);
        people.push({ user_id: id, status: 'unknown', error: fb.err });
        continue;
      }
      busyAll = busyAll.concat(fb.merged);
      var status = 'free';
      if (fb.merged.length) status = crFreeSlots(fb.merged, win.st, win.et).length ? 'partly_busy' : 'busy';
      people.push({
        user_id: id,
        status: status,
        busy: fb.merged.map(function (span) { return crSlotView(span, tz); }),
      });
    }
    var data = {
      window: { start_time: crRfc(win.st, tz), end_time: crRfc(win.et, tz), time_zone: tz },
      rule: win.rule,
      people: people,
    };
    if (failed.length === users.ids.length) {
      data.note = '所有人的忙闲都查询失败,无法给出共同空闲时段';
      return { data: data };
    }
    busyAll.sort(function (x, y) { return x[0] - y[0]; });
    var merged = [];
    for (var j = 0; j < busyAll.length; j++) {
      var last = merged[merged.length - 1];
      if (last && busyAll[j][0] <= last[1]) last[1] = Math.max(last[1], busyAll[j][1]);
      else merged.push([busyAll[j][0], busyAll[j][1]]);
    }
    var common = crFreeSlots(merged, win.st, win.et);
    data.common_free_slots = common.map(function (slot) { return crSlotView(slot, tz); });
    data.fitting_slots = common
      .filter(function (slot) { return slot[1] - slot[0] >= win.need; })
      .map(function (slot) { return crSlotView(slot, tz); });
    if (failed.length) {
      data.note = failed.length + ' 人忙闲查询失败(status=unknown),共同空闲只代表查到的 ' +
        (users.ids.length - failed.length) + ' 人,不能说成所有人都有空';
    } else if (!data.fitting_slots.length) {
      data.note = '这个时段里没有所有人都满足时长的共同空闲';
    }
    return { data: data };
  },
);

op(
  'calendar_event_search',
  'calendar',
  '按关键词搜索日历里的日程(标题等),可再按时间范围、参与人或会议室过滤——找「明天那个周会」「和 XX 的评审会」拿 event_id 时用。只读。要按时间看某天的全部日程用 calendar_list_events(重复日程加 expand_recurring:true)。',
  'query*:string(搜索关键词), start_time?:string, end_time?:string, time_zone?:string(默认 Asia/Shanghai), user_ids?:arr<string>(ou_,日程需包含其中至少一人), room_ids?:arr<string>(omm_,日程需包含其中至少一间), calendar_id?:string(默认 primary), page_size?:int, page_token?:string',
  async function (a, c) {
    var query = String(a.query || '').trim();
    if (!query) return { err: '需要 query(搜索关键词)' };
    var tz = a.time_zone || 'Asia/Shanghai';
    var filter = {};
    if (a.start_time !== undefined && a.start_time !== null && a.start_time !== '') {
      var st = parseTs(a.start_time, tz);
      if (!st) return { err: 'start_time 无法解析:' + a.start_time };
      filter.start_time = { timestamp: st };
    }
    if (a.end_time !== undefined && a.end_time !== null && a.end_time !== '') {
      var et = parseTs(a.end_time, tz);
      if (!et) return { err: 'end_time 无法解析:' + a.end_time };
      filter.end_time = { timestamp: et };
    }
    if (filter.start_time && filter.end_time && Number(filter.end_time.timestamp) <= Number(filter.start_time.timestamp)) {
      return { err: 'end_time 必须晚于 start_time' };
    }
    if (a.user_ids !== undefined && a.user_ids !== null) {
      var users = csUserIds(a.user_ids, 'user_ids');
      if (users.err) return { err: users.err };
      filter.user_ids = users.ids;
    }
    var rooms = crRoomIds(a.room_ids, 'room_ids');
    if (rooms.err) return { err: rooms.err };
    if (rooms.ids.length) filter.room_ids = rooms.ids;
    var body = { query: query };
    if (Object.keys(filter).length) body.filter = filter;
    var calId = a.calendar_id || 'primary';
    var r = await calendarReadList({
      url: API + '/open-apis/calendar/v4/calendars/' + encodeURIComponent(calId) + '/events/search' +
        qs({ user_id_type: 'open_id', page_size: a.page_size, page_token: a.page_token }),
      method: 'POST',
      readOnly: true,
      body: body,
      callId: c,
    }, 'items', '日程搜索结果');
    if (r.err) return { err: r.err };
    var d = r.data;
    // 搜索接口只返回 page_token，没有 has_more。空串表示没有续页。
    if (d.page_token != null && d.page_token !== '' && !calendarPageTokenAdvances(d.page_token, a.page_token)) {
      return { err: '日程搜索结果未读全:飞书未返回有效的下一页标记' };
    }
    var data = { events: d.items, page_token: d.page_token || undefined };
    if (!data.events.length) {
      data.note = data.page_token
        ? '本页没有匹配项，搜索尚未读完。请用原条件和 page_token 续查。'
        : '本页没有匹配的日程';
    }
    return { data: data };
  },
);

RULES['calendar-schedule'] = [
  '### 约会议与找日程',
  '',
  '- 约会议:contact_search 拿参会人 open_id → calendar_freebusy 查共同空闲(fitting_slots)→ 需要会议室时在候选时段用 calendar_room_freebusy 找空会议室 → 把时间、参会人、会议室、是否开视频会议整理给用户确认 → calendar_create_event 一次带上 attendee_open_ids、room_ids、video_meeting。',
  '- 有人忙闲 status=unknown 时,不能说「大家都有空」,只说查到的人有空并点名查询失败的人。',
  '- 找已有日程:知道时间用 calendar_list_events(重复日程只返回母事件,要看某天实际的会传 expand_recurring:true);只知道名字用 calendar_event_search。搜到多个相近日程时列给用户选,不要自行挑一个去改。',
  '- 母事件的 event_id 代表整个重复系列:对它改时间、加人或订会议室会作用于整个系列,执行前向用户说清楚。',
].join('\n');

OP_RULES.calendar_freebusy = ['calendar-schedule'];
OP_RULES.calendar_event_search = ['calendar-schedule'];
