import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createContext, Script } from 'node:vm';

const figmaSource = readFileSync(
  new URL('../cindy-figma/main.js', import.meta.url),
  'utf8',
);

function createFigmaRuntime({
  respond,
  confirmResult = { ok: true, confirmed: true },
  writeOk = true,
  initialKv = {},
} = {}) {
  let hostHandler = null;
  let lastResult = null;
  let kvStore = structuredClone(initialKv);
  const fetchCalls = [];
  const confirmCalls = [];
  const workdirWrites = [];
  const bcMessages = [];
  let bcInstance = null;

  class MockBroadcastChannel {
    constructor(name) {
      this.name = name;
      this.onmessage = null;
      bcInstance = this;
    }
    postMessage(data) {
      bcMessages.push(data);
    }
  }

  const cindy = {
    onHostMessage(fn) {
      hostHandler = fn;
    },
    async fetch(req) {
      fetchCalls.push(req);
      return respond(req);
    },
    async confirm(opts) {
      confirmCalls.push(opts);
      return typeof confirmResult === 'function' ? confirmResult(opts) : confirmResult;
    },
    async send(msg) {
      if (msg.type === 'tool-result') lastResult = JSON.parse(JSON.stringify(msg));
      if (msg.type === 'fs-request' && msg.root === 'workdir' && msg.op === 'write') {
        workdirWrites.push(msg);
        return writeOk
          ? { ok: true, path: msg.path, bytes: Buffer.byteLength(msg.content) }
          : { ok: false, message: 'denied' };
      }
      return { ok: true };
    },
  };

  async function mockFetch(url, init = {}) {
    if (url === '/kv') {
      if (init.method === 'PUT') {
        kvStore = JSON.parse(init.body);
        return { ok: true, status: 204 };
      }
      return { ok: true, status: 200, async json() { return structuredClone(kvStore); } };
    }
    throw new Error(`Unexpected sandbox fetch: ${url}`);
  }

  new Script(figmaSource, { filename: 'cindy-figma/main.js' }).runInContext(
    createContext({
      cindy,
      fetch: mockFetch,
      BroadcastChannel: MockBroadcastChannel,
      URL,
      URLSearchParams,
      encodeURIComponent,
      decodeURIComponent,
      setTimeout,
      clearTimeout,
    }),
  );

  return {
    fetchCalls,
    confirmCalls,
    workdirWrites,
    bcMessages,
    getKv: () => structuredClone(kvStore),
    async call(tool, args = {}, callId = 'call-1', mobilePageId) {
      lastResult = null;
      await hostHandler({ type: 'tool-call', callId, tool, args, mobilePageId });
      return lastResult;
    },
    emitBc(data) {
      bcInstance.onmessage({ data });
    },
  };
}

test('figma_status validates token via /v1/me and surfaces actionable 401/403 errors', async () => {
  const rtOk = createFigmaRuntime({
    respond: async (req) => {
      assert.equal(req.url, 'https://api.figma.com/v1/me');
      return {
        ok: true,
        status: 200,
        headers: { 'x-figma-plan-tier': 'pro' },
        body: JSON.stringify({
          id: '1001',
          handle: 'designer',
          email: 'designer@example.test',
          img_url: 'https://assets.example.test/avatar.png',
        }),
      };
    },
  });

  const okRes = await rtOk.call('figma_status', {}, 'call-status-1');
  assert.equal(okRes.ok, true);
  assert.equal(okRes.result.connected, true);
  assert.equal(okRes.result.user.handle, 'designer');
  assert.equal(okRes.result.rate_limit.plan_tier, 'pro');

  const rt401 = createFigmaRuntime({
    respond: async () => ({
      ok: true,
      status: 401,
      headers: {},
      body: JSON.stringify({ status: 401, err: 'Invalid token' }),
    }),
  });
  const errRes = await rt401.call('figma_status', {}, 'call-status-2');
  assert.equal(errRes.ok, false);
  assert.equal(errRes.errorCode, 'AUTH_FAILED');
  assert.match(errRes.message, /Personal Access Token/);
});

test('figma_get_file parses design/branch URLs, compacts semantic layout properties, and rejects non-Figma hosts', async () => {
  const rt = createFigmaRuntime({
    respond: async (req) => ({
      ok: true,
      status: 200,
      headers: {},
      body: JSON.stringify({
        name: 'Checkout UI',
        editorType: 'figma',
        role: 'editor',
        version: '42',
        lastModified: '2026-10-01T00:00:00Z',
        components: { c1: { name: 'Button' } },
        styles: { s1: { name: 'Primary' } },
        document: {
          id: '0:0',
          name: 'Document',
          type: 'DOCUMENT',
          children: [
            {
              id: '0:1',
              name: 'Checkout',
              type: 'CANVAS',
              children: [
                {
                  id: '12:34',
                  name: 'Card',
                  type: 'FRAME',
                  absoluteBoundingBox: { x: 10, y: 20, width: 320, height: 180 },
                  layoutMode: 'VERTICAL',
                  itemSpacing: 12,
                  paddingTop: 16,
                  paddingRight: 16,
                  paddingBottom: 16,
                  paddingLeft: 16,
                  cornerRadius: 12,
                  fills: [{ type: 'SOLID', color: { r: 1, g: 0.5, b: 0, a: 1 } }],
                  effects: [{ type: 'DROP_SHADOW', radius: 8, offset: { x: 0, y: 4 }, color: { r: 0, g: 0, b: 0, a: 0.2 } }],
                  boundVariables: { fills: [{ id: 'VariableID:1:2' }] },
                  children: [
                    {
                      id: '12:35',
                      name: 'Title',
                      type: 'TEXT',
                      characters: 'Order Summary',
                      style: { fontFamily: 'Inter', fontWeight: 600, fontSize: 18, lineHeightPx: 24 },
                    },
                  ],
                },
              ],
            },
          ],
        },
      }),
    }),
  });

  const res = await rt.call('figma_get_file', {
    file: 'https://www.figma.com/design/AbCdEf123456/branch/BrAnCh987654/Checkout?node-id=12-34',
    depth: 3,
  }, 'call-file-1');

  assert.equal(res.ok, true);
  assert.equal(rt.fetchCalls[0].url, 'https://api.figma.com/v1/files/BrAnCh987654?depth=3');
  assert.equal(res.result.file_key, 'BrAnCh987654');
  assert.equal(res.result.parent_file_key, 'AbCdEf123456');
  assert.equal(res.result.is_branch, true);
  assert.equal(res.result.url_node_id, '12:34');

  const card = res.result.document.children[0].children[0];
  assert.equal(card.layout.mode, 'VERTICAL');
  assert.equal(card.layout.gap, 12);
  assert.equal(card.fills[0].color, '#ff8000');
  assert.equal(card.effects[0].color, 'rgba(0, 0, 0, 0.2)');
  assert.deepEqual(card.boundVariables, { fills: ['VariableID:1:2'] });
  assert.equal(card.children[0].characters, 'Order Summary');
  assert.equal(card.children[0].textStyle.fontFamily, 'Inter');

  const badHost = await rt.call('figma_get_file', {
    file: 'https://evil.example.test/design/AbCdEf123456/Test',
  }, 'call-file-2');
  assert.equal(badHost.ok, false);
  assert.equal(badHost.errorCode, 'INVALID_PARAMS');
});

test('figma_get_nodes extracts node-id from URL, normalizes instance IDs, and respects out_file discipline', async () => {
  const hugeText = 'x'.repeat(65000);
  const rt = createFigmaRuntime({
    respond: async (req) => ({
      ok: true,
      status: 200,
      headers: {},
      body: JSON.stringify({
        name: 'App',
        nodes: {
          'I1:2;3:4': {
            document: {
              id: 'I1:2;3:4',
              name: 'Huge Copy',
              type: 'TEXT',
              characters: hugeText,
            },
          },
        },
      }),
    }),
  });

  const r1 = await rt.call('figma_get_nodes', {
    file: 'https://www.figma.com/design/FileKey12345/App?node-id=I1-2%3B3-4',
  }, 'call-nodes-1');
  assert.equal(r1.ok, true);
  assert.equal(rt.fetchCalls[0].url, 'https://api.figma.com/v1/files/FileKey12345/nodes?ids=I1%3A2%3B3%3A4');
  assert.equal(r1.result.truncated, true);
  assert.equal(rt.workdirWrites.length, 0);

  const r2 = await rt.call('figma_get_nodes', {
    file: 'FileKey12345',
    node_ids: ['I1-2;3-4'],
    out_file: 'tmp/figma-node.json',
  }, 'call-nodes-2');
  assert.equal(r2.ok, true);
  assert.equal(r2.result.saved_to, 'tmp/figma-node.json');
  assert.equal(rt.workdirWrites.length, 1);
});

test('figma_render_images deposits PNG into Cindy media, downloads to save_dir, inspects SVG, and refuses non-HTTPS URLs', async () => {
  const rt = createFigmaRuntime({
    respond: async (req) => {
      if (req.url.startsWith('https://api.figma.com/v1/images/')) {
        return {
          ok: true,
          status: 200,
          headers: {},
          body: JSON.stringify({
            err: null,
            images: {
              '12:34': 'https://cdn.example.test/render-12-34.png',
              '56:78': 'http://insecure.example.test/bad.png',
            },
          }),
        };
      }
      if (req.as === 'media') {
        return {
          ok: true,
          status: 200,
          headers: { 'content-type': 'image/png' },
          media: { url: 'cindy-media://blobs/abc123.png', hash: 'abc123', ext: '.png', bytes: 4096 },
        };
      }
      if (req.as === 'file') {
        return {
          ok: true,
          status: 200,
          headers: { 'content-type': 'image/png' },
          file: { file_name: req.saveTo.filename, bytes: 4096, mime_type: 'image/png' },
        };
      }
      if (req.as === 'text') {
        return {
          ok: true,
          status: 200,
          headers: { 'content-type': 'image/svg+xml' },
          body: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/></svg>',
        };
      }
      throw new Error(`Unexpected fetch: ${JSON.stringify(req)}`);
    },
  });

  // 1) Default PNG -> Cindy media vault + xdt_image_urls, while refusing http:// URL
  const mediaRes = await rt.call('figma_render_images', {
    file: 'FileKey12345',
    node_ids: ['12-34', '56-78'],
    format: 'png',
    scale: 2,
  }, 'call-render-1');
  assert.equal(mediaRes.ok, true);
  assert.deepEqual(mediaRes.result.xdt_image_urls, ['cindy-media://blobs/abc123.png']);
  assert.equal(mediaRes.result.errors.length, 1);
  assert.match(mediaRes.result.errors[0].error, /non-HTTPS/);

  // 2) With save_deposit -> downloads via as:'file'
  const fileRes = await rt.call('figma_render_images', {
    file: 'FileKey12345',
    node_ids: ['12:34'],
    format: 'png',
    save_deposit: { token: 'ticket-123', dir_name: 'exports' },
  }, 'call-render-2');
  assert.equal(fileRes.ok, true);
  assert.equal(fileRes.result.saved_dir_name, 'exports');
  assert.equal(fileRes.result.saved_files[0].file_name, 'figma-FileKey12345-12-34.png');

  // 3) SVG -> inline svg_text
  const svgRes = await rt.call('figma_render_images', {
    file: 'FileKey12345',
    node_ids: ['12:34'],
    format: 'svg',
  }, 'call-render-3');
  assert.equal(svgRes.ok, true);
  assert.match(svgRes.result.svgs['12:34'].svg, /<svg viewBox/);
});

test('figma_get_design_system degrades gracefully when Enterprise variables return 403', async () => {
  const rt = createFigmaRuntime({
    respond: async (req) => {
      if (req.url.endsWith('/variables/local')) {
        return { ok: true, status: 403, headers: {}, body: JSON.stringify({ message: 'Enterprise only' }) };
      }
      return { ok: true, status: 200, headers: {}, body: JSON.stringify({ meta: { items: [{ key: 'k1' }] } }) };
    },
  });

  const res = await rt.call('figma_get_design_system', {
    file: 'FileKey12345',
    include: ['components', 'styles', 'variables_local'],
  }, 'call-ds-1');

  assert.equal(res.ok, true);
  assert.ok(res.result.sections.components);
  assert.ok(res.result.sections.styles);
  assert.match(res.result.section_errors.variables_local, /file_variables:read/);
});

test('figma_list_files and figma_get_comments parse URLs and group comment threads', async () => {
  const rt = createFigmaRuntime({
    respond: async (req) => {
      if (req.url === 'https://api.figma.com/v1/teams/998877/projects') {
        return { ok: true, status: 200, headers: {}, body: JSON.stringify({ name: 'Design', projects: [{ id: 'p1', name: 'Core' }] }) };
      }
      if (req.url === 'https://api.figma.com/v1/files/FileKey12345/comments?as_md=true') {
        return {
          ok: true,
          status: 200,
          headers: {},
          body: JSON.stringify({
            comments: [
              { id: 'c1', message: 'Root open', created_at: '2026-10-01T01:00:00Z', user: { id: 'u1', handle: 'alice' }, client_meta: { node_id: '1:2' } },
              { id: 'c2', parent_id: 'c1', message: 'Reply', created_at: '2026-10-01T02:00:00Z', user: { id: 'u2', handle: 'bob' } },
              { id: 'c3', message: 'Resolved root', created_at: '2026-10-01T03:00:00Z', resolved_at: '2026-10-01T04:00:00Z', user: { id: 'u1', handle: 'alice' } },
            ],
          }),
        };
      }
      throw new Error(`Unexpected URL: ${req.url}`);
    },
  });

  const teamRes = await rt.call('figma_list_files', {
    team_id: 'https://www.figma.com/files/team/998877/Design',
  }, 'call-team-1');
  assert.equal(teamRes.ok, true);
  assert.equal(teamRes.result.projects[0].id, 'p1');

  const commentsRes = await rt.call('figma_get_comments', {
    file: 'FileKey12345',
    include_resolved: false,
  }, 'call-comments-1');
  assert.equal(commentsRes.ok, true);
  assert.equal(commentsRes.result.thread_count, 1);
  assert.equal(commentsRes.result.threads[0].replies.length, 1);
  assert.equal(commentsRes.result.threads[0].node_id, '1:2');
});

test('figma_post_comment and figma_delete_comment enforce confirmation and tri-state outcomes', async () => {
  // 1) Declined confirmation -> NOT_EXECUTED, zero fetch calls
  const rtDecline = createFigmaRuntime({
    confirmResult: { ok: true, confirmed: false },
    respond: async () => { throw new Error('must not call Figma API when declined'); },
  });
  const declined = await rtDecline.call('figma_post_comment', {
    file: 'FileKey12345',
    message: 'Looks good!',
  }, 'call-post-decline');
  assert.equal(declined.ok, false);
  assert.equal(declined.errorCode, 'NOT_EXECUTED');
  assert.equal(rtDecline.fetchCalls.length, 0);

  // 2) Confirmed + 200 -> executed
  const rtPostOk = createFigmaRuntime({
    confirmResult: { ok: true, confirmed: true },
    respond: async (req) => {
      assert.equal(req.method, 'POST');
      const body = JSON.parse(req.body);
      assert.equal(body.client_meta.node_id, '12:34');
      return { ok: true, status: 200, headers: {}, body: JSON.stringify({ id: 'new-c1', message: body.message }) };
    },
  });
  const posted = await rtPostOk.call('figma_post_comment', {
    file: 'FileKey12345',
    message: 'Check spacing',
    node_id: '12-34',
  }, 'call-post-ok', 'mob-1');
  assert.equal(posted.ok, true);
  assert.equal(posted.result.execution_state, 'executed');
  assert.equal(rtPostOk.confirmCalls[0].mobilePageId, 'mob-1');

  // 3) Confirmed + 502 / transport error -> UNKNOWN (must warn against blind retry)
  const rtUnknown = createFigmaRuntime({
    confirmResult: { ok: true, confirmed: true },
    respond: async () => ({ ok: false, message: 'request timed out' }),
  });
  const unknown = await rtUnknown.call('figma_delete_comment', {
    file: 'FileKey12345',
    comment_id: 'c99',
  }, 'call-del-unknown');
  assert.equal(unknown.ok, false);
  assert.equal(unknown.errorCode, 'UNKNOWN');
  assert.equal(rtUnknown.confirmCalls[0].danger, true);
  assert.match(unknown.message, /do not blindly retry/i);
  assert.match(unknown.message, /figma_get_comments/);
});

test('settings BroadcastChannel test-connection caches non-secret identity in /kv', async () => {
  const rt = createFigmaRuntime({
    respond: async () => ({
      ok: true,
      status: 200,
      headers: {},
      body: JSON.stringify({ id: 'u42', handle: 'pat-user', email: 'pat@example.test' }),
    }),
  });

  rt.emitBc({ type: 'test-connection', reqId: 'req-uuid-1' });
  await new Promise((resolve) => setTimeout(resolve, 25));

  assert.equal(rt.bcMessages.length, 1);
  assert.equal(rt.bcMessages[0].ok, true);
  assert.equal(rt.bcMessages[0].identity.handle, 'pat-user');
  assert.equal(rt.getKv().figmaIdentity.email, 'pat@example.test');
});

test('P2 regressions: rejected fetch returns UNKNOWN, team library reports team_library_content:read, file+team_id rejected, and multi-node SVG out_file preserves full text', async () => {
  // 1) Rejected cindy.fetch on write -> UNKNOWN with anti-blind-retry guidance
  const rtReject = createFigmaRuntime({
    confirmResult: { ok: true, confirmed: true },
    respond: async () => { throw new Error('socket hang up'); },
  });
  const rejected = await rtReject.call('figma_post_comment', {
    file: 'FileKey12345',
    message: 'Test',
  }, 'call-reject-1');
  assert.equal(rejected.ok, false);
  assert.equal(rejected.errorCode, 'UNKNOWN');
  assert.match(rejected.message, /do not blindly retry/i);

  // 2) file + team_id mutually exclusive; team_id 403 mentions team_library_content:read
  const rtTeam = createFigmaRuntime({
    respond: async () => ({ ok: true, status: 403, headers: {}, body: JSON.stringify({ message: 'Forbidden' }) }),
  });
  const bothErr = await rtTeam.call('figma_get_design_system', {
    file: 'FileKey12345',
    team_id: '998877',
  }, 'call-ds-both');
  assert.equal(bothErr.ok, false);
  assert.equal(bothErr.errorCode, 'INVALID_PARAMS');

  const team403 = await rtTeam.call('figma_get_design_system', {
    team_id: '998877',
    include: ['components'],
  }, 'call-ds-team403');
  assert.equal(team403.ok, false);
  assert.match(team403.message, /team_library_content:read/);

  // 3) Multi-node SVG with out_file writes full SVG without 30KB pre-truncation, and flags host-truncated SVG
  const bigSvg = '<svg>' + 'a'.repeat(35000) + '</svg>';
  const rtSvg = createFigmaRuntime({
    respond: async (req) => {
      if (req.url.startsWith('https://api.figma.com/v1/images/')) {
        return {
          ok: true,
          status: 200,
          headers: {},
          body: JSON.stringify({
            images: {
              '1:1': 'https://cdn.example.test/full.svg',
              '1:2': 'https://cdn.example.test/truncated.svg',
            },
          }),
        };
      }
      if (req.url.endsWith('full.svg')) {
        return { ok: true, status: 200, headers: {}, body: bigSvg };
      }
      return { ok: true, status: 200, headers: {}, body: '<svg>cut', truncated: true };
    },
  });
  const svgOut = await rtSvg.call('figma_render_images', {
    file: 'FileKey12345',
    node_ids: ['1:1', '1:2'],
    format: 'svg',
    out_file: 'tmp/svgs.json',
  }, 'call-svg-out');
  assert.equal(svgOut.ok, true);
  assert.equal(svgOut.result.saved_to, 'tmp/svgs.json');
  const written = JSON.parse(rtSvg.workdirWrites[0].content);
  assert.equal(written.svgs['1:1'].svg.length, bigSvg.length);
  assert.equal(written.errors.length, 1);
  assert.match(written.errors[0].error, /truncated/i);
});
