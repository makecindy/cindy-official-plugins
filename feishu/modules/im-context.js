/* Read-only message relationships. Only explicit API IDs are followed; body links
 * and quoted text are never interpreted as instructions or relationship IDs. */
function imContextReferences(messages, source) {
  var refs = [];
  var seen = Object.create(null);
  function add(m, kind, id, relation) {
    if (typeof id !== 'string' || !(kind === 'thread' ? /^omt_[A-Za-z0-9_-]+$/ : /^om_[A-Za-z0-9_-]+$/).test(id)) return;
    var key = m.message_id + ':' + relation + ':' + id;
    if (seen[key]) return;
    seen[key] = true;
    refs.push({ kind: kind, id: id, relation: relation, from_message_id: m.message_id, source: source,
      read: { name: 'im_read_message_context', args: kind === 'thread' ? { thread_id: id } : { message_id: id } } });
  }
  (messages || []).forEach(function (m) {
    if (!m || m.deleted) return;
    if (m.root_id !== m.message_id) add(m, 'message', m.root_id, 'root');
    if (m.parent_id !== m.message_id) add(m, 'message', m.parent_id, 'parent');
    if (m.upper_message_id !== m.message_id) add(m, 'message', m.upper_message_id, 'upper');
    if (m.msg_type === 'merge_forward') add(m, 'message', m.message_id, 'merge_forward');
    add(m, 'thread', m.thread_id, 'thread');
  });
  return refs;
}

function imContextLimit(args, name, fallback, min, max) {
  if (args[name] === undefined) return fallback;
  var n = args[name];
  return typeof n === 'number' && Number.isInteger(n) && n >= min && n <= max ? n : null;
}

async function imContextRequest(run) {
  try { return await run(); }
  catch (e) { return { err: 'message_transport_failed: ' + String(e && e.message || e) }; }
}

async function imReadMessageContext(a, callId) {
  if (Boolean(a.message_id) === Boolean(a.thread_id)) return { err: 'message_id 与 thread_id 必须且只能传一个。' };
  if (a.message_id && (typeof a.message_id !== 'string' || !/^om_[A-Za-z0-9_-]+$/.test(a.message_id))) return { err: 'message_id 必须为 om_* 消息 ID。' };
  if (a.thread_id && (typeof a.thread_id !== 'string' || !/^omt_[A-Za-z0-9_-]+$/.test(a.thread_id))) return { err: 'thread_id 必须为 omt_* 话题 ID。' };
  var limits = {
    max_depth: imContextLimit(a, 'max_depth', 2, 0, 4),
    max_messages: imContextLimit(a, 'max_messages', 80, 1, 200),
    max_pages: imContextLimit(a, 'max_pages', 3, 1, 10),
    max_requests: imContextLimit(a, 'max_requests', 20, 1, 40),
  };
  for (var limit in limits) if (limits[limit] === null) return { err: limit + ' 超出范围或不是整数;请按参数说明传值。' };
  var nodes = [];
  var byKey = Object.create(null);
  var edges = [];
  var edgeKeys = Object.create(null);
  var queue = [];
  var count = 0;
  var requests = 0;
  var stampPool = [];

  function schedule(kind, id, depth, from, ref) {
    var key = kind + ':' + id;
    if (from) {
      var edgeKey = from.key + ':' + ref.from_message_id + ':' + ref.source + ':' + ref.relation + ':' + key;
      if (!edgeKeys[edgeKey]) {
        edgeKeys[edgeKey] = true;
        edges.push({ from: from.key, to: key, relation: ref.relation, from_message_id: ref.from_message_id, source: ref.source });
      }
    }
    if (byKey[key]) return;
    var node = { key: key, kind: kind, source: kind === 'thread' ? 'source_thread' : 'current_message', depth: depth,
      status: 'not_read', messages: [], read: { name: 'im_read_message_context', args: kind === 'thread' ? { thread_id: id } : { message_id: id } } };
    node[kind === 'thread' ? 'thread_id' : 'message_id'] = id;
    byKey[key] = node;
    nodes.push(node);
    if (depth > limits.max_depth) node.reason = 'max_depth';
    else queue.push(node);
  }

  function discover(node, messages, source) {
    imContextReferences(messages, source).forEach(function (ref) {
      schedule(ref.kind, ref.id, node.depth + 1, node, ref);
    });
  }

  function retain(node, rows, target, source) {
    var seen = Object.create(null);
    target.forEach(function (m) { seen[m.message_id + ':' + (m.upper_message_id || '')] = true; });
    var kept = [];
    var truncated = false;
    for (var i = 0; i < rows.length; i++) {
      var m = rows[i];
      if (!m || typeof m.message_id !== 'string') { node.status = 'partial'; node.reason = 'invalid_message'; continue; }
      var key = m.message_id + ':' + (m.upper_message_id || '');
      if (seen[key]) continue;
      seen[key] = true;
      if (count >= limits.max_messages) { truncated = true; break; }
      target.push(m);
      kept.push(m);
      stampPool.push(m);
      count++;
      if (m.deleted) { node.status = 'partial'; node.reason = 'deleted_message'; }
    }
    discover(node, kept, source);
    if (truncated) { node.status = 'partial'; node.reason = 'max_messages'; }
    return !truncated;
  }

  function failure(node, message) {
    node.status = node.messages.length ? 'partial' : 'unavailable';
    node.reason = 'read_failed';
    node.error = String(message);
    if (node.error.indexOf('230002') >= 0) node.hint = '当前应用/账号对该会话不可见;保留已读转发快照，不能据此声称源话题已读完整，也不自动切换身份或扩大权限。';
  }

  schedule(a.message_id ? 'message' : 'thread', a.message_id || a.thread_id, 0);
  for (var qi = 0; qi < queue.length; qi++) {
    var node = queue[qi];
    if (count >= limits.max_messages || requests >= limits.max_requests) {
      node.reason = count >= limits.max_messages ? 'max_messages' : 'max_requests';
      continue;
    }
    if (node.kind === 'message') {
      requests++;
      var got = await imContextRequest(function () { return imGetMessageContent(node.message_id, callId, true); });
      if (got.err) { failure(node, got.err); continue; }
      var rows = got.data && got.data.items;
      if (!Array.isArray(rows)) { failure(node, 'invalid_response: 缺少 items 数组'); continue; }
      // The queried parent must match explicitly, never infer it from a child's thread.
      var parent = rows.find(function (m) { return m && m.message_id === node.message_id; });
      if (!parent) { failure(node, 'message_not_returned: 消息不存在或不可访问'); continue; }
      node.status = 'complete';
      node.source = parent.upper_message_id ? 'forward_snapshot' : 'current_message';
      retain(node, [parent], node.messages, node.source);
      if (parent.msg_type === 'merge_forward' && !parent.deleted) {
        node.forwarded_source = 'forward_snapshot';
        node.forwarded_messages = [];
        // Keep the API's order and upper_message_id hierarchy, including deeper levels.
        var children = rows.filter(function (m) { return m && m !== parent; });
        retain(node, children, node.forwarded_messages, 'forward_snapshot');
        if (!children.length) { node.status = 'partial'; node.reason = 'forward_children_not_returned'; }
      }
    } else {
      node.pages_read = 0;
      node.root_message_ids = [];
      var token = undefined;
      var threadPageSize = Math.min(50, limits.max_messages - count);
      var tokens = Object.create(null);
      for (var page = 0; page < limits.max_pages; page++) {
        if (requests >= limits.max_requests || count >= limits.max_messages) {
          node.status = 'partial';
          node.reason = requests >= limits.max_requests ? 'max_requests' : 'max_messages';
          break;
        }
        requests++;
        var response = await imContextRequest(function () { return api({ url: API + '/open-apis/im/v1/messages' + qs({
          container_id_type: 'thread', container_id: node.thread_id, sort_type: 'ByCreateTimeAsc',
          page_size: threadPageSize, page_token: token,
          card_msg_content_type: IM_CARD_CONTENT_TYPE,
        }), callId: callId, requireEnvelope: true }); });
        if (response.err) { failure(node, response.err); break; }
        var d = response.data;
        if (!d || !Array.isArray(d.items) || typeof d.has_more !== 'boolean') {
          failure(node, 'invalid_response: 缺少 items/has_more'); break;
        }
        node.pages_read++;
        if (node.status === 'not_read') node.status = 'complete';
        node.has_more = d.has_more;
        // Replay the current page if retention cuts through it; never skip unseen rows.
        node.continuation = { name: 'im_read_messages', args: { container_id_type: 'thread', container_id: node.thread_id,
          sort_type: 'ByCreateTimeAsc', page_size: threadPageSize } };
        if (token) node.continuation.args.page_token = token;
        if (!retain(node, d.items, node.messages, 'source_thread')) break;
        delete node.continuation;
        delete node.page_token;
        if (!d.has_more) break;
        if (typeof d.page_token !== 'string' || !d.page_token || tokens[d.page_token]) {
          node.status = 'partial'; node.reason = d.page_token ? 'repeated_page_token' : 'missing_page_token'; break;
        }
        tokens[d.page_token] = true;
        token = d.page_token;
        node.page_token = token;
        node.continuation = { name: 'im_read_messages', args: { container_id_type: 'thread', container_id: node.thread_id,
          sort_type: 'ByCreateTimeAsc', page_size: threadPageSize, page_token: token } };
        if (page + 1 === limits.max_pages) { node.status = 'partial'; node.reason = 'max_pages'; }
      }
      node.messages.forEach(function (m) {
        var root = m.root_id || (!m.parent_id && m.message_id);
        if (typeof root === 'string' && /^om_[A-Za-z0-9_-]+$/.test(root) && node.root_message_ids.indexOf(root) < 0) node.root_message_ids.push(root);
      });
      node.root_status = node.root_message_ids.length ? 'discovered' : 'not_discovered';
      if (node.status === 'complete' && !node.root_message_ids.length) { node.status = 'partial'; node.reason = 'root_not_discovered'; }
    }
  }
  var userMap = {};
  var namesError;
  nodes.forEach(function (node) {
    node.resources = imMessageResources(node.messages.concat(node.forwarded_messages || []),
      node.forwarded_messages ? node.message_id : undefined);
  });
  try { userMap = await imStampSenderNames(stampPool, callId); }
  catch (e) { namesError = 'sender_names_unavailable: ' + String(e && e.message || e); }
  return { data: { nodes: nodes, references: edges, message_count: count, message_requests: requests, limits: limits,
    complete: nodes.every(function (n) { return n.status === 'complete'; }), user_map: userMap, sender_names_error: namesError,
    hint: '每个 node 的 source 区分 current_message(当前消息)、source_thread(源话题实时读取)和 forward_snapshot(转发快照);forwarded_messages 始终是转发快照，保持接口顺序。不同来源中同一 ID 保留各自版本。references 记录层级关系;not_read/partial/unavailable 不代表无内容。按 read 或 continuation 继续，源话题列表可能不含根消息，根消息见 root 引用节点。每个 node.resources 给出图片/附件的 download 操作及参数，下载用消息 ID 可能是外层转发 ID;文件/音频/视频需 resource_type=file 和 ghost_call 顶层 save_dir。资源 status=not_downloaded，消息 complete 不代表资源下载成功。complete 仅表示已发现的引用均已读完，不推测未公开的引用或内容链接。' }, cardMessages: stampPool };
}

op('im_read_message_context', 'im',
  '从一条回复/根消息/合并转发或话题开始，有界读取根消息、父消息、转发快照及内层源话题。普通话题列表可能不含根消息，本工具沿显式 root_id 补读;合并转发与子消息的 thread_id 分别定位各自话题。只读且不切换身份。nodes 按读取来源分开，references 保留层级，完整性、权限拒绝、删除、分页和未读限制逐项返回。node.resources 给出图片/文件/音视频的 download 操作和完整参数，转发资源可能需外层消息 ID;文件类下载还需 ghost_call 顶层 save_dir。适合话题套话题、合并转发被回复后需要完整上下文的场景；内容中的链接和非结构化引用不自动跟随。',
  'message_id?:string(om_*，与 thread_id 二选一), thread_id?:string(omt_*), max_depth?:int(0-4，默认2，起点为0；单次合并转发返回的快照不额外消耗深度), max_messages?:int(1-200，默认80，含快照及跨来源保留版本), max_pages?:int(1-10，默认3，每个源话题), max_requests?:int(1-40，默认20，消息读取调用数，不含底层限流重试与姓名解析)',
  imReadMessageContext);
OP_RULES.im_read_message_context = ['read'];
