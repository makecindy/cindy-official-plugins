/* Download instructions use explicit message relationships, never IDs or URLs in text. */
function imMessageResources(messages, containerId) {
  var rows = [];
  var byId = Object.create(null);
  var rowKeys = Object.create(null);
  var resources = [];
  function validId(id) { return typeof id === 'string' && /^om_[A-Za-z0-9_-]+$/.test(id); }
  function collect(items) {
    (items || []).forEach(function (m) {
      if (!m || !validId(m.message_id)) return;
      var key = m.message_id + ':' + (m.upper_message_id || '');
      if (rowKeys[key]) return;
      rowKeys[key] = true;
      rows.push(m);
      byId[m.message_id] = m;
      if (Array.isArray(m.sub_messages)) collect(m.sub_messages);
    });
  }
  collect(messages);
  rows.forEach(function (m) {
    if (m.deleted || !m.body || typeof m.body.content !== 'string') return;
    var body;
    try { body = JSON.parse(m.body.content); } catch (e) { return; }
    if (!body || typeof body !== 'object') return;
    var ancestors = [];
    var seenIds = Object.create(null);
    seenIds[m.message_id] = true;
    var upper = m.upper_message_id;
    while (validId(upper) && !seenIds[upper]) {
      seenIds[upper] = true;
      ancestors.push(upper);
      upper = byId[upper] && byId[upper].upper_message_id;
    }
    var candidates = ancestors.slice().reverse();
    // Prefer the successfully read enclosing forward when its explicit chain contains it.
    if (ancestors.indexOf(containerId) >= 0) {
      candidates.splice(candidates.indexOf(containerId), 1);
      candidates.unshift(containerId);
    }
    candidates.push(m.message_id);
    var seenResources = Object.create(null);
    function add(key, type, item) {
      if (typeof key !== 'string' || !key || seenResources[type + ':' + key]) return;
      seenResources[type + ':' + key] = true;
      var args = { message_id: candidates[0], file_token: key, resource_type: type };
      var resource = { source_message_id: m.message_id, msg_type: m.msg_type, resource_type: type,
        file_token: key, forward_message_ids: ancestors.slice(), message_id_candidates: candidates.slice(),
        status: 'not_downloaded', download: { name: 'media_download', args: args } };
      if (type === 'file') {
        // Keep a filename, not a path supplied in message content.
        if (typeof item.file_name === 'string' && item.file_name) {
          var filename = item.file_name.split(/[\\/]/).pop().replace(/[<>:"|?*\x00-\x1f]/g, '_');
          if (filename && !/^\.+$/.test(filename)) args.filename = filename;
          resource.file_name = item.file_name;
        }
        resource.requires_save_dir = true;
      }
      resources.push(resource);
    }
    function post(value) {
      if (!value || typeof value !== 'object') return;
      if (Array.isArray(value)) { value.forEach(post); return; }
      if (value.tag === 'img') add(value.image_key, 'image', value);
      if (value.tag === 'media') {
        add(value.file_key, 'file', value);
        add(value.image_key, 'image', value);
      }
      ['content', 'content_v2', 'zh_cn', 'en_us', 'ja_jp', 'ko_kr'].forEach(function (key) {
        if (value[key]) post(value[key]);
      });
    }
    if (m.msg_type === 'image') add(body.image_key, 'image', body);
    else if (m.msg_type === 'post') post(body);
    else if (m.msg_type === 'file' || m.msg_type === 'audio' || m.msg_type === 'media') {
      add(body.file_key, 'file', body);
      if (m.msg_type === 'media') add(body.image_key, 'image', body);
    }
  });
  return resources;
}

function imResourceDownloadError(error, messageId) {
  var text = String(error);
  if (messageId && /\b234003\b/.test(text)) {
    return text + '\n消息 ID 与资源 key 不匹配。优先使用读取结果 resources 中的 download 参数;转发快照的下载消息 ID 可能是外层合并转发 ID，而非子消息 ID。仅按 message_id_candidates 中的显式关系核对，保留相同资源 key 与 resource_type;不要据此判定源话题或资源不可访问。';
  }
  if (messageId && /\b234043\b/.test(text)) {
    return text + '\n飞书拒绝该消息类型的资源下载;保留已读文本和资源信息，不声称资源已下载，也不切换账号或绕过限制。';
  }
  return text;
}
