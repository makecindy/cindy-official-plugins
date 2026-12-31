const WECOM_CONTENT_HOSTS = new Set([
  'doc.weixin.qq.com',
  'drive.weixin.qq.com',
  'wedrive.weixin.qq.com',
]);

const WECOM_CONTENT_TYPES = new Set(['text', 'markdown', 'ooxml', 'xmind', 'svg']);

function parseWecomContentUrl(raw) {
  const input = textField(raw, 'url', 500);
  let parsed;
  try { parsed = new URL(input); } catch {
    throw problem('INVALID_ARGUMENT', '请提供有效的企业微信文档或微盘 HTTPS 链接。');
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || !WECOM_CONTENT_HOSTS.has(parsed.hostname)) {
    throw problem('INVALID_ARGUMENT', '仅支持企业微信官方链接（doc.weixin.qq.com / drive.weixin.qq.com / wedrive.weixin.qq.com）。');
  }
  // Links copied from WeCom normally carry scode. It is a share code that the
  // API ignores, not a credential, so drop it instead of refusing the link.
  for (const key of [...parsed.searchParams.keys()]) {
    if (/^(?:uaKey|apikey|access_token)$/i.test(key)) {
      throw problem('INVALID_ARGUMENT', '该链接包含敏感凭证参数，请不要通过 open_url 传入。');
    }
    if (/^scode$/i.test(key)) parsed.searchParams.delete(key);
  }
  parsed.hash = '';
  const url = parsed.href;
  const host = parsed.hostname;
  const path = parsed.pathname.toLowerCase();
  if (host === 'drive.weixin.qq.com' || host === 'wedrive.weixin.qq.com') {
    return { url, kind: 'disk', host, path };
  }
  if (path.startsWith('/sheet/')) return { url, kind: 'sheet', host, path };
  if (path.startsWith('/smartsheet/')) return { url, kind: 'smartsheet', host, path };
  if (path.startsWith('/mind/')) return { url, kind: 'mind', host, path };
  if (path.startsWith('/flowchart/')) return { url, kind: 'flowchart', host, path };
  return { url, kind: 'doc', host, path };
}

async function openWecomUrl(input, callId) {
  const target = parseWecomContentUrl(input.url);
  let tool;
  let args;
  if (target.kind === 'disk') {
    if (input.scope === 'folder_children') {
      tool = 'disk/files/list';
      args = { scope: 'folder_children', url: target.url };
      if (Number.isInteger(input.limit) && input.limit >= 1 && input.limit <= 100) args.limit = input.limit;
    } else {
      tool = 'disk/files/get';
      args = { url: target.url };
    }
  } else if (target.kind === 'sheet') {
    tool = 'sheet/get';
    args = { docid: target.url };
  } else if (target.kind === 'smartsheet') {
    tool = 'smartsheet/get';
    args = { docid: target.url };
  } else if (target.kind === 'mind') {
    tool = 'doc/minds/get';
    args = { docid: target.url };
  } else if (target.kind === 'flowchart') {
    tool = 'doc/flowcharts/pages/list';
    args = { docid: target.url };
  } else {
    tool = 'doc/contents/get';
    args = { docid: target.url };
    if (input.content_type !== undefined) {
      if (typeof input.content_type !== 'string' || !WECOM_CONTENT_TYPES.has(input.content_type)) {
        throw problem('INVALID_ARGUMENT', 'content_type 仅支持 text / markdown / ooxml / xmind / svg。');
      }
      args.content_type = input.content_type;
    }
  }
  const data = await officeOperation('office_call', { tool, arguments: args }, callId);
  return { url: target.url, kind: target.kind, tool, data };
}
