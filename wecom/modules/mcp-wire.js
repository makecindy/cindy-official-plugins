// The settings page, sandbox and local transport use the same target restrictions.
const MCP_RESPONSE_LIMIT = 8 * 1024 * 1024;
const MCP_HOSTS = ['qyapi.weixin.qq.com', 'mcp.work.weixin.qq.com'];
const MCP_VERSIONS = new Set(['2025-11-25', '2025-06-18', '2025-03-26', '2026-07-28']);

function mcpTarget(url) {
  if (!url || url.protocol !== 'https:' || !MCP_HOSTS.includes(url.hostname) ||
      url.port || url.username || url.password || url.hash) return null;
  return /^\/mcp(?:\/(?:bot\/|robot-)([a-z][a-z0-9-]{0,31}))?\/?$/.exec(url.pathname);
}

function rpcResponse(message, id) {
  return message !== null && typeof message === 'object' && message.jsonrpc === '2.0' && message.id === id &&
    (Object.hasOwn(message, 'result') !== Object.hasOwn(message, 'error'));
}

// Incrementally split SSE lines. Keep a terminal CR until the next chunk so
// CRLF split across chunks is treated as one newline, not a blank event.
function sseReader(id) {
  let pending = '';
  let data = [];
  return (chunk, eof = false) => {
    pending += chunk;
    let start = 0;
    for (;;) {
      const end = pending.slice(start).search(/[\r\n]/);
      if (end < 0) break;
      const index = start + end;
      const cr = pending[index] === '\r';
      if (cr && index + 1 === pending.length && !eof) break;
      const line = pending.slice(start, index);
      start = index + (cr && pending[index + 1] === '\n' ? 2 : 1);
      if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
      if (!line && data.length) {
        let message;
        try { message = JSON.parse(data.join('\n')); } catch { /* ignore malformed events */ }
        data = [];
        if (rpcResponse(message, id)) return message;
      }
    }
    pending = pending.slice(start);
    return null;
  };
}

if (typeof module !== 'undefined') {
  module.exports = { mcpTarget, sseReader, rpcResponse, MCP_RESPONSE_LIMIT, MCP_VERSIONS };
}
