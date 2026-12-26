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
  saveFile,
  localStorage,
  initialKv = {},
} = {}) {
  let hostHandler = null;
  let lastResult = null;
  let kvStore = structuredClone(initialKv);
  const fetchCalls = [];
  const confirmCalls = [];
  const workdirWrites = [];
  const savedFiles = [];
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
      if (msg.type === 'fs-request' && msg.root === 'save' && msg.op === 'write') {
        savedFiles.push(msg);
        return saveFile ? saveFile(msg) : { ok: true, path: msg.path, bytes: Buffer.byteLength(msg.content) };
      }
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
      TextEncoder,
      localStorage,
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
    savedFiles,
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

test('figma_post_comment and figma_delete_comment use unified host approval and preserve tri-state outcomes', async () => {
  const manifest = JSON.parse(readFileSync(new URL('../cindy-figma/ghost.json', import.meta.url), 'utf8'));
  assert.equal(manifest.confirm, undefined);
  const approvals = new Map(manifest.tools.map((tool) => [tool.name, tool.approval]));
  assert.equal(approvals.get('figma_post_comment'), 'each-call');
  assert.equal(approvals.get('figma_delete_comment'), 'each-call');
  assert.equal(approvals.get('figma_get_comments'), 'auto');

  // 1) Invalid input -> NOT_EXECUTED, zero fetch calls
  const rtInvalid = createFigmaRuntime({
    respond: async () => { throw new Error('must not call Figma API on invalid input'); },
  });
  const invalid = await rtInvalid.call('figma_post_comment', {
    file: 'FileKey12345',
    message: '   ',
  }, 'call-post-invalid');
  assert.equal(invalid.ok, false);
  assert.equal(invalid.errorCode, 'NOT_EXECUTED');
  assert.equal(rtInvalid.fetchCalls.length, 0);

  // 2) Direct POST + 200 -> executed without plugin-side confirm dialog
  const rtPostOk = createFigmaRuntime({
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
  assert.equal(rtPostOk.confirmCalls.length, 0);

  // 3) Transport error -> UNKNOWN (must warn against blind retry)
  const rtUnknown = createFigmaRuntime({
    respond: async () => ({ ok: false, message: 'request timed out' }),
  });
  const unknown = await rtUnknown.call('figma_delete_comment', {
    file: 'FileKey12345',
    comment_id: 'c99',
  }, 'call-del-unknown');
  assert.equal(unknown.ok, false);
  assert.equal(unknown.errorCode, 'UNKNOWN');
  assert.equal(rtUnknown.confirmCalls.length, 0);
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

const exampleKey = 'DesignKey123';
const ticket = { token: 'save-ticket-for-test', dir_name: 'assets' };
const exportArgs = { file_key: exampleKey, save_deposit: ticket };
const jsonReply = (data, status = 200) => ({ ok: true, status, body: JSON.stringify(data) });
const fileReply = (req, name = req.saveTo.filename) => ({ ok: true, status: 200, file: { file_name: name, bytes: 120 } });

test('export_nodes_json preserves full REST JSON and honours versions, paths and host filename collisions', async () => {
  const raw = {
    name: 'Large artboard', version: '123',
    nodes: { 'I1:2;3:4': {
      document: { id: 'I1:2;3:4', visible: false, children: [{ fillGeometry: [{ path: 'M1 2' }] }] },
      componentSets: { '3:5': { key: 'AABBCCDD', remote: true } },
    } },
  };
  const body = JSON.stringify(raw, null, 2);
  const rt = createFigmaRuntime({
    respond: () => ({ ok: true, status: 200, body }),
    saveFile: req => ({ ok: true, path: 'nodes (1).json', bytes: Buffer.byteLength(req.content) }),
  });
  const saved = await rt.call('export_nodes_json', {
    url: 'https://www.figma.com/design/DesignKey123/branch/Branch123/Preview?node-id=I1-2%3B3-4&version-id=123',
    filename: 'nodes.json', save_deposit: ticket,
  }, 'export-tree');
  assert.equal(saved.ok, true);
  const request = new URL(rt.fetchCalls[0].url);
  assert.equal(request.pathname, '/v1/files/Branch123/nodes');
  assert.deepEqual(Object.fromEntries(request.searchParams), { ids: 'I1:2;3:4', version: '123', geometry: 'paths' });
  assert.equal(rt.fetchCalls[0].callId, 'export-tree');
  assert.equal(rt.savedFiles[0].token, ticket.token);
  assert.equal(rt.savedFiles[0].content, body);
  assert.equal(rt.workdirWrites.length, 0);
  assert.equal(saved.result.nodes_checked, true);
  assert.equal(saved.result.file.renamed_from, 'nodes.json');
  assert.equal(saved.result.file.file_name, 'nodes (1).json');
  assert.doesNotMatch(JSON.stringify(saved), /save-ticket|fillGeometry/);
  const missing = await rt.call('export_nodes_json', { ...exportArgs, geometry: false, node_ids: ['I1:2;3:4', '3:5'] });
  assert.equal(missing.errorCode, 'NODE_NOT_FOUND');
  assert.equal(new URL(rt.fetchCalls[1].url).searchParams.has('geometry'), false);
  assert.equal(rt.savedFiles.length, 1);
});

test('untrusted filenames, malformed IDs and missing tickets never trigger a read or save', async () => {
  const rt = createFigmaRuntime();
  const base = { ...exportArgs, node_ids: ['1:2'] };
  for (const filename of ['../file.json', 'C:\\out.json', 'file.json.exe', 'CON.json', 'NUL.backup.json']) {
    assert.equal((await rt.call('export_nodes_json', { ...base, filename })).errorCode, 'BAD_FILENAME');
  }
  for (const [tool, overrides] of [
    ['export_nodes_json', { node_ids: ['1:2&depth=1'] }], ['export_nodes_json', { geometry: 'false' }],
    ['export_nodes_json', { node_ids: [] }], ['export_nodes_json', { version: '1&depth=2' }],
    ['render_nodes', { scale: 4.1 }], ['render_nodes', { scale: '2' }], ['render_nodes', { format: 'svg' }],
    ['render_nodes', { use_absolute_bounds: 'no' }], ['render_nodes', { node_ids: Array(17).fill('1:2') }],
    ['download_image_fills', { image_refs: ['../images'] }], ['download_image_fills', { image_refs: [] }],
    ['lookup_library_components', { component_keys: ['123:456'] }],
    ['lookup_library_components', { component_keys: Array.from({ length: 17 }, (_, i) => 'component' + i) }],
    ['find_files', { team: 'https://example.test/team/4123' }], ['find_files', {}],
  ]) assert.equal((await rt.call(tool, { ...base, ...overrides })).ok, false, tool);
  for (const tool of ['export_nodes_json', 'render_nodes', 'download_image_fills']) {
    const denied = await rt.call(tool, { ...base, image_refs: ['01234567'], save_deposit: undefined });
    assert.equal(denied.errorCode, 'SAVE_DIR_REQUIRED');
  }
  assert.equal(rt.fetchCalls.length, 0);
  assert.equal(rt.savedFiles.length, 0);
});

test('oversized and truncated JSON use direct download, pin the revision and distinguish unchecked nodes', async () => {
  const args = { ...exportArgs, node_ids: ['1:2'] };
  const rt = createFigmaRuntime({
    respond: req => req.as === 'file' ? fileReply(req) : {
      ok: true, status: 200, truncated: true,
      body: '{"name":"Screen","version":"876","nodes":{"1:2":{"document":{"version":"misleading"',
    },
  });
  for (const pin of [undefined, '456']) {
    const r = await rt.call('export_nodes_json', { ...args, version: pin }, 'large-save');
    assert.equal(r.result.streamed, true);
    assert.equal(r.result.nodes_checked, false);
    assert.equal(r.result.file.file_name, 'figma-nodes.json');
    const download = rt.fetchCalls.at(-1);
    assert.equal(download.as, 'file');
    assert.equal(download.callId, 'large-save');
    assert.equal(download.saveTo.token, ticket.token);
    assert.deepEqual(new URL(download.url).searchParams.getAll('version'), [pin || '876']);
  }
  assert.equal(rt.savedFiles.length, 0);
  const large = createFigmaRuntime({
    respond: req => req.as === 'file' ? fileReply(req) : jsonReply({
      version: '457', nodes: { '1:2': { document: { characters: '界'.repeat(5700000) } } },
    }),
  });
  const result = await large.call('export_nodes_json', args);
  assert.equal(result.result.nodes_checked, true);
  assert.equal(result.result.streamed, true);
  assert.equal(large.savedFiles.length, 0);
  assert.equal(new URL(large.fetchCalls.at(-1).url).searchParams.get('version'), '457');
});

test('invalid, denied and failed file exports do not report success', async () => {
  const args = { ...exportArgs, node_ids: ['1:2'] };
  for (const [response, code] of [
    [jsonReply({}, 403), 'FORBIDDEN'], [jsonReply({}, 429), 'RATE_LIMITED'],
    [jsonReply({ nodes: { '1:2': null } }), 'NODE_NOT_FOUND'], [jsonReply({}), 'BAD_RESPONSE'],
    [{ ok: true, status: 200, body: '{' }, 'BAD_RESPONSE'],
  ]) {
    const rt = createFigmaRuntime({ respond: () => response });
    assert.equal((await rt.call('export_nodes_json', args)).errorCode, code);
    assert.equal(rt.fetchCalls.length, 1);
    assert.equal(rt.savedFiles.length, 0);
  }
  const failed = createFigmaRuntime({
    respond: () => jsonReply({ nodes: { '1:2': { document: {} } } }),
    saveFile: () => ({ ok: false, errorCode: 'DISK_FULL', message: 'full' }),
  });
  assert.equal((await failed.call('export_nodes_json', args)).errorCode, 'DISK_FULL');
  const streamed = createFigmaRuntime({
    respond: req => req.as === 'file' ? jsonReply({}, 403) : { ok: true, status: 200, body: '{', truncated: true },
  });
  assert.equal((await streamed.call('export_nodes_json', args)).errorCode, 'FORBIDDEN');
  assert.equal(streamed.savedFiles.length, 0);
});

test('render_nodes and download_image_fills save only requested assets and keep usable partial results', async () => {
  const rt = createFigmaRuntime({
    respond: req => {
      if (req.as === 'file') {
        if (req.url.endsWith('fail')) throw new Error('signed-url-parameters');
        return fileReply(req, req.saveTo.filename === 'aaaabbbb' ? 'aaaabbbb (1)' : undefined);
      }
      return req.url.includes('/files/') ? jsonReply({ meta: { images: {
        aaaabbbb: 'https://cdn.example.test/a', '1234bcde': 'https://cdn.example.test/b',
        '9999aaaa': 'https://cdn.example.test/other',
      } } }) : jsonReply({ images: {
        '1:2': 'https://cdn.example.test/image', 'I3:4;5:6': 'https://cdn.example.test/instance',
        '7:8': null, '7:9': 'http://cdn.example.test/insecure', '7:10': 'https://cdn.example.test/fail',
      } });
    },
  });
  const render = await rt.call('render_nodes', {
    ...exportArgs, node_ids: ['1:2', '1-2', 'I3-4;5-6', '7:8', '7:9', '7:10'], version: '300', scale: 2, use_absolute_bounds: false,
  }, 'save-renders');
  assert.deepEqual(Object.fromEntries(new URL(rt.fetchCalls[0].url).searchParams), {
    ids: '1:2,I3:4;5:6,7:8,7:9,7:10', version: '300', scale: '2', use_absolute_bounds: 'false', format: 'png',
  });
  assert.deepEqual(render.result.saved.map(f => f.file_name), ['1-2@2r.png', 'I3-4_5-6@2r.png']);
  assert.deepEqual(render.result.empty, ['7:8']);
  assert.deepEqual(render.result.failed.map(f => f.node_id), ['7:9', '7:10']);
  assert.equal(rt.fetchCalls.length, 4);
  assert.ok(rt.fetchCalls.every(req => req.callId === 'save-renders'));
  const defaults = await rt.call('render_nodes', { ...exportArgs, node_ids: ['1:2'] });
  assert.equal(defaults.result.saved[0].file_name, '1-2@1.png');
  const fills = await rt.call('download_image_fills', { ...exportArgs, image_refs: ['aaaabbbb', 'aaaabbbb', 'ccccdddd'] });
  assert.deepEqual(fills.result.not_found, ['ccccdddd']);
  assert.equal(fills.result.saved[0].renamed_from, 'aaaabbbb');
  assert.equal(fills.result.saved[0].file_name, 'aaaabbbb (1)');
  const downloads = rt.fetchCalls.filter(r => r.as === 'file');
  assert.ok(downloads.every(req => !req.headers && req.saveTo.token === ticket.token));
  assert.equal(downloads.filter(req => req.url.endsWith('/a')).length, 1);
  assert.ok(!downloads.some(req => req.url.endsWith('/other') || req.url.endsWith('/b')));
  assert.doesNotMatch(JSON.stringify([render, fills]), /signed-url-parameters|save-ticket|cdn\.example/);
  const none = await rt.call('download_image_fills', { ...exportArgs, image_refs: ['9999bbbb'] });
  assert.equal(none.errorCode, 'EXPORT_FAILED');
});

test('render_nodes supports a full 16-file ticket without changing preview naming', async () => {
  const ids = Array.from({ length: 16 }, (_, i) => '1:' + i);
  const rt = createFigmaRuntime({ respond: req => req.as === 'file' ? fileReply(req) :
    jsonReply({ images: Object.fromEntries(ids.map(id => [id, 'https://cdn.example.test/image'])) }) });
  const r = await rt.call('render_nodes', { ...exportArgs, node_ids: ids, format: 'jpg', scale: 0.5 });
  assert.equal(r.result.saved.length, 16);
  assert.equal(r.result.saved[15].file_name, '1-15@0.5.jpg');
  assert.equal(rt.fetchCalls.length, 17);
});

test('lookup_library_components distinguishes unavailable, missing, and partial failures and saves raw metadata on request', async () => {
  const metadata = { meta: {
    file_key: 'Library123', node_id: '4:5', name: 'Switch', description: 'Switches',
    thumbnail_url: 'https://cdn.example.test/private', user: { handle: 'omitted' },
    containing_frame: { pageName: 'Controls', name: 'Inputs', containingComponentSet: { name: 'Toggle', nodeId: '2:3' } },
  } };
  const rt = createFigmaRuntime({ respond: req => {
    const key = req.url.split('/').at(-1);
    const code = { gone0001: 404, deny0001: 403, fail0001: 500, wait0001: 429 }[key];
    return code ? jsonReply({}, code) : jsonReply(metadata);
  } });
  const args = { component_set_keys: ['gone0001', 'deny0001'], component_keys: ['found001', 'fail0001', 'found001'] };
  const r = await rt.call('lookup_library_components', args);
  assert.equal(rt.savedFiles.length, 0);
  assert.equal(rt.fetchCalls.length, 4);
  assert.equal(rt.fetchCalls[0].url, 'https://api.figma.com/v1/component_sets/gone0001');
  assert.equal(rt.fetchCalls[2].url, 'https://api.figma.com/v1/components/found001');
  assert.deepEqual(r.result.not_found, [{ kind: 'component_set', key: 'gone0001' }]);
  assert.deepEqual(r.result.unavailable, [{ kind: 'component_set', key: 'deny0001' }]);
  assert.equal(r.result.failed[0].key, 'fail0001');
  assert.equal(r.result.found[0].link, 'https://www.figma.com/design/Library123?node-id=4-5');
  assert.equal(r.result.found[0].page, 'Controls');
  assert.deepEqual(r.result.found[0].component_set, { name: 'Toggle', node_id: '2:3' });
  assert.doesNotMatch(JSON.stringify(r.result), /cdn\.example|omitted/);
  const partial = await rt.call('lookup_library_components', {
    save_deposit: ticket, component_set_keys: ['found001', 'wait0001', 'later001'],
  });
  assert.equal(rt.savedFiles.length, 1);
  assert.equal(rt.savedFiles[0].path, 'found001.json');
  assert.deepEqual(JSON.parse(rt.savedFiles[0].content), metadata);
  assert.deepEqual(partial.result.remaining.map(k => k.key), ['wait0001', 'later001']);
  assert.equal(partial.result.interrupted.errorCode, 'RATE_LIMITED');
  assert.equal(rt.fetchCalls.length, 6);
});

test('lookup_library_components stops on an invalid credential, missing scope or rate limit without saving error bodies', async () => {
  for (const [status, err, code, count] of [
    [401, 'Expired', 'AUTH_EXPIRED', 1], [403, 'Invalid scope', 'SCOPE_MISSING', 1],
    [429, 'Wait', 'RATE_LIMITED', 1], [403, 'Unavailable', 'UNAVAILABLE', 2], [500, 'Oops', 'LOOKUP_FAILED', 2],
  ]) {
    const rt = createFigmaRuntime({ respond: () => jsonReply({ err }, status) });
    const r = await rt.call('lookup_library_components', { component_keys: ['first001', 'second02'], save_deposit: ticket });
    assert.equal(r.errorCode, code);
    assert.equal(rt.fetchCalls.length, count);
    assert.equal(rt.savedFiles.length, 0);
    if (code === 'SCOPE_MISSING') assert.match(r.message, /library_assets:read/);
  }
});

test('find_files searches nested folders, handles cycles, refreshes and isolates account and team caches', async () => {
  const storage = new Map();
  const localStorage = {
    getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key),
  };
  let user = 'a';
  let title = 'Settings';
  let version = 1;
  const respond = req => {
    const path = new URL(req.url).pathname;
    if (path === '/v1/me') return user ? jsonReply({ id: user, email: 'private@example.test' }) : jsonReply({}, 403);
    if (path.startsWith('/v2/teams/')) return jsonReply({ folders: [{ id: '10', name: 'Product ' + version }] });
    if (path === '/v2/folders/10/files') return jsonReply({ files: [{ key: 'Welcome1', name: 'Welcome' }] });
    if (path === '/v2/folders/10/folders') return jsonReply({ folders: [{ id: '20', name: 'Account' }] });
    if (path === '/v2/folders/20/files') return jsonReply({ files: [
      { key: 'Account2', name: title, last_modified: '2026-05-01', thumbnail_url: 'https://cdn.example.test/private' },
    ] });
    if (path === '/v2/folders/20/folders') return jsonReply({ folders: [{ id: '10', name: 'Cycle' }] });
    throw new Error('Unexpected endpoint: ' + path);
  };
  const args = { team: 'https://www.figma.com/files/100/team/42', keyword: 'account SETTINGS' };
  let rt = createFigmaRuntime({ localStorage, respond });
  const first = await rt.call('find_files', args, 'search');
  assert.equal(first.result.list_complete, true);
  assert.equal(first.result.folders_listed, 2);
  assert.equal(first.result.match_count, 1);
  assert.equal(first.result.matches[0].folder, 'Product 1 / Account');
  assert.equal(first.result.matches[0].link, 'https://www.figma.com/design/Account2');
  assert.equal(rt.fetchCalls.length, 6);
  assert.ok(rt.fetchCalls.every(r => r.callId === 'search' && r.method === 'GET'));
  assert.doesNotMatch([...storage.values()].join(''), /private|example\.test|Account2|Welcome1|2026-05-01/);
  rt = createFigmaRuntime({ localStorage, respond });
  title = 'Changed';
  const cached = await rt.call('find_files', args);
  assert.equal(cached.result.cached, true);
  assert.deepEqual(rt.fetchCalls.map(r => new URL(r.url).pathname), [
    '/v2/teams/42/folders', '/v1/me', '/v2/folders/10/folders', '/v2/folders/20/files',
  ]);
  assert.equal(cached.result.matches[0].name, 'Changed');
  assert.equal(cached.result.partial_keywords, true);
  const updated = await rt.call('find_files', { ...args, refresh: true });
  assert.equal(updated.result.partial_keywords, true);
  assert.equal(updated.result.matches[0].name, 'Changed');
  assert.equal(updated.result.cached, false);
  title = 'Other';
  user = 'b';
  const other = await rt.call('find_files', args);
  assert.equal(other.result.cached, false);
  assert.equal(other.result.matches[0].name, 'Other');
  version++;
  assert.equal((await rt.call('find_files', args)).result.cached, false);
  assert.equal((await rt.call('find_files', { team: '43' })).result.folders[1].file_count, 1);
  assert.equal((await rt.call('find_files', args)).result.cached, false);
  user = null;
  assert.equal((await rt.call('find_files', args)).result.cache, 'none');
  rt.emitBc({ type: 'clear-folder-index' });
  assert.equal(storage.size, 0);
});

test('find_files resumes a partial index once after rate limiting and flags inaccessible folders', async () => {
  let attempt = 0;
  const rt = createFigmaRuntime({ respond: req => {
    switch (new URL(req.url).pathname) {
      case '/v1/me': return jsonReply({ id: 'a' });
      case '/v2/teams/42/folders': return jsonReply({ folders: [{ id: '1', name: 'One' }, { id: '2', name: 'Two' }] });
      case '/v2/folders/1/files': return jsonReply({ files: [{ key: 'Example1', name: 'Match' }] });
      case '/v2/folders/1/folders': return attempt++ === 0 ? jsonReply({}, 429) : jsonReply({ folders: [] });
      case '/v2/folders/2/files': return jsonReply({}, 403);
      default: throw new Error('Unexpected request');
    }
  } });
  const args = { team: '42', keyword: 'Match' };
  const first = await rt.call('find_files', args);
  assert.equal(first.result.list_complete, false);
  assert.match(first.result.note, /429/);
  assert.equal(rt.fetchCalls.length, 4);
  const second = await rt.call('find_files', args);
  assert.equal(second.result.skipped, 1);
  assert.equal(second.result.remaining, 0);
  assert.equal(second.result.list_complete, false);
  assert.equal(second.result.files_listed, 1);
  assert.equal(rt.fetchCalls.filter(r => r.url.endsWith('/1/files')).length, 2);
  assert.equal(second.result.matches[0].file_key, 'Example1');
});

test('find_files never returns cached file metadata or stale ancestor names after access changes', async () => {
  let files = [{ key: 'PrivateKey', name: 'Draft private' }, { key: 'PublicKey', name: 'Draft public' }];
  let child = 'Secret area';
  let fileStatus = 200;
  const rt = createFigmaRuntime({ respond: req => {
    switch (new URL(req.url).pathname) {
      case '/v1/me': return jsonReply({ id: 'same' });
      case '/v2/teams/42/folders': return jsonReply({ folders: [{ id: '1', name: 'Root' }] });
      case '/v2/folders/1/folders': return jsonReply({ folders: child ? [{ id: '2', name: child }] : [] });
      case '/v2/folders/2/folders': return jsonReply({ folders: [{ id: '3', name: 'Nested' }] });
      case '/v2/folders/3/folders': return jsonReply({ folders: [] });
      case '/v2/folders/1/files':
      case '/v2/folders/2/files': return jsonReply({ files: [] });
      case '/v2/folders/3/files': return jsonReply({ files }, fileStatus);
      default: throw new Error('Unexpected endpoint');
    }
  } });
  const args = { team: '42', keyword: 'draft private' };
  assert.equal((await rt.call('find_files', args)).result.matches[0].file_key, 'PrivateKey');
  files = [{ key: 'PublicKey', name: 'Draft revised', last_modified: '2026-06-01' }];
  child = 'Current area';
  const fresh = await rt.call('find_files', args);
  assert.equal(fresh.result.cached, true);
  assert.equal(fresh.result.files_listed, 1);
  assert.equal(fresh.result.match_count, 1);
  assert.equal(fresh.result.partial_keywords, true);
  assert.equal(fresh.result.matches[0].folder, 'Root / Current area / Nested');
  assert.equal(fresh.result.matches[0].name, 'Draft revised');
  assert.equal(fresh.result.matches[0].last_modified, '2026-06-01');
  assert.doesNotMatch(JSON.stringify(fresh), /PrivateKey|Secret area|Draft private/);
  for (const status of [403, 404, 429]) {
    fileStatus = status;
    const before = rt.fetchCalls.length;
    const denied = await rt.call('find_files', args);
    assert.equal(denied.result.match_count, 0);
    assert.equal(denied.result.files_listed, 0);
    assert.equal(denied.result.list_complete, false);
    assert.doesNotMatch(JSON.stringify(denied), /PrivateKey|PublicKey|Secret area|Draft revised/);
    if (status === 429) {
      assert.match(denied.result.note, /429/);
      assert.equal(rt.fetchCalls.slice(before).at(-1).url.endsWith('/3/files'), true);
    }
  }
  fileStatus = 200;
  child = null;
  const before = rt.fetchCalls.length;
  await rt.call('find_files', { ...args, out_file: 'results.json' });
  const saved = JSON.parse(rt.workdirWrites.at(-1).content);
  assert.deepEqual(saved.matches, []);
  assert.equal(saved.files_listed, 0);
  assert.ok(!rt.fetchCalls.slice(before).some(r => /folders\/[23]\//.test(r.url)));
  const listing = await rt.call('find_files', { team: '42' });
  assert.deepEqual(listing.result.folders, [{ id: '1', path: 'Root', file_count: 0 }]);
  assert.doesNotMatch(JSON.stringify([saved, listing]), /Secret area|Current area|Nested|PrivateKey|PublicKey/);
});

test('find_files drops a denied ancestor before ranking live matches from other folders', async () => {
  let denied = false;
  const rt = createFigmaRuntime({ respond: req => {
    switch (new URL(req.url).pathname) {
      case '/v1/me': return jsonReply({ id: 'same' });
      case '/v2/teams/42/folders': return jsonReply({ folders: [{ id: '1', name: 'Root' }, { id: '2', name: 'Other' }] });
      case '/v2/folders/1/files': return jsonReply({ files: [] });
      case '/v2/folders/1/folders': return denied ? jsonReply({}, 403) : jsonReply({ folders: [{ id: '3', name: 'Internal' }] });
      case '/v2/folders/2/files': return jsonReply({ files: [{ key: 'SharedKey', name: 'Alpha' }] });
      case '/v2/folders/3/files': return jsonReply({ files: [{ key: 'RestrictedKey', name: 'Alpha Beta' }] });
      case '/v2/folders/2/folders':
      case '/v2/folders/3/folders': return jsonReply({ folders: [] });
      default: throw new Error('Unexpected endpoint');
    }
  } });
  const args = { team: '42', keyword: 'alpha beta' };
  assert.equal((await rt.call('find_files', args)).result.matches[0].file_key, 'RestrictedKey');
  denied = true;
  const before = rt.fetchCalls.length;
  const result = (await rt.call('find_files', args)).result;
  assert.equal(result.list_complete, false);
  assert.equal(result.skipped, 1);
  assert.equal(result.partial_keywords, true);
  assert.deepEqual(result.matches.map(m => m.file_key), ['SharedKey']);
  const listing = (await rt.call('find_files', { team: '42' })).result;
  assert.deepEqual(listing.folders.map(f => f.id), ['1', '2']);
  assert.doesNotMatch(JSON.stringify([result, listing]), /RestrictedKey|Internal|Alpha Beta/);
  assert.ok(!rt.fetchCalls.slice(before).some(r => r.url.includes('/folders/3/')));
});

test('find_files rechecks cached results after a partial scan and stops on failed verification', async () => {
  let phase = 0;
  const rt = createFigmaRuntime({ respond: req => {
    switch (new URL(req.url).pathname) {
      case '/v1/me': return jsonReply({ id: 'same' });
      case '/v2/teams/42/folders': return jsonReply({ folders: [{ id: '1', name: 'Root' }] });
      case '/v2/folders/1/files': return jsonReply({ files: phase ? [] : [{ key: 'OldKey', name: 'Match old' }] });
      case '/v2/folders/1/folders': return phase === 2 ? jsonReply({}, 429) : jsonReply({ folders: [{ id: '2', name: 'Child' }] });
      case '/v2/folders/2/files': return phase ? jsonReply({ files: [{ key: 'NewKey', name: 'Match new' }] }) : jsonReply({}, 429);
      case '/v2/folders/2/folders': return jsonReply({ folders: [] });
      default: throw new Error('Unexpected endpoint');
    }
  } });
  const args = { team: '42', keyword: 'match' };
  const partial = await rt.call('find_files', args);
  assert.equal(partial.result.remaining, 1);
  assert.equal(partial.result.matches[0].file_key, 'OldKey');
  phase = 1;
  const resumed = await rt.call('find_files', args);
  assert.equal(resumed.result.list_complete, true);
  assert.deepEqual(resumed.result.matches.map(m => m.file_key), ['NewKey']);
  assert.doesNotMatch(JSON.stringify(resumed), /OldKey|Match old/);
  phase = 2;
  const limited = await rt.call('find_files', args);
  assert.equal(limited.result.list_complete, false);
  assert.match(limited.result.note, /429/);
  assert.equal(rt.fetchCalls.at(-1).url.endsWith('/1/folders'), true);
  assert.deepEqual(limited.result.matches, []);
  assert.doesNotMatch(JSON.stringify(limited), /OldKey|NewKey|Child/);
});

test('layer details retain source component keys and use relative positions with an explicit tree budget', async () => {
  const rt = createFigmaRuntime({ respond: () => jsonReply({
    nodes: { '1:2': {
      componentSets: { '9:8': { key: 'switch000', remote: true } },
      document: { id: '1:2', type: 'FRAME', absoluteBoundingBox: { x: -100, y: 40, width: 200, height: 20 },
        children: Array.from({ length: 80 }, (_, i) => ({
          id: '1:' + (i + 3), type: 'TEXT', name: 'Label', characters: 'A', style: { fontSize: 14 },
          absoluteBoundingBox: { x: -88, y: 42.25, width: 12, height: 10 },
        })),
      },
    } },
  }) });
  const args = { file: exampleKey, node_ids: ['1:2'], depth: 20, max_chars: 2000 };
  const r = await rt.call('figma_get_nodes', { ...args, detail: 'outline' });
  assert.equal(new URL(rt.fetchCalls[0].url).searchParams.get('depth'), '20');
  assert.match(r.result.tree, /\n  <text id="1:3" name="Label" x="12" y="2.25"/);
  assert.equal((r.result.tree.match(/<text /g) || []).length + Number(r.result.tree.match(/more="(\d+)"/)[1]), 80);
  assert.doesNotMatch(r.result.tree, /textStyle/);
  assert.equal(r.result.nodes_truncated, true);
  const full = await rt.call('figma_get_nodes', { ...args, detail: 'full' });
  assert.equal(full.result.nodes['1:2'].componentSets['9:8'].key, 'switch000');
  assert.deepEqual(full.result.nodes['1:2'].document.children[0].relative, { x: 12, y: 2.25 });
  assert.ok(full.result.nodes['1:2'].document.children[0].textStyle);
});

test('saved outlines escape layer content, fold hidden children and keep each node on one line', async () => {
  const rt = createFigmaRuntime({ respond: () => jsonReply({ nodes: { '1:2': { document: {
    id: '1:2', type: 'FRAME', name: 'Title"\n<frame id="injected">',
    children: [
      { id: '1:3', type: 'TEXT', name: 'Name', characters: 'line\nnext & more' },
      { id: '1:4', type: 'GROUP', visible: false, children: [{ id: '1:5', type: 'TEXT', name: 'Hidden' }] },
    ],
  } } } }) });
  const r = await rt.call('figma_get_nodes', { file: exampleKey, node_ids: ['1:2'], detail: 'outline', out_file: 'tree.json' });
  assert.equal(r.result.saved_to, 'tree.json');
  const { tree } = JSON.parse(rt.workdirWrites[0].content);
  assert.equal(tree.split('\n').length, 4);
  assert.match(tree, /Title&quot; &lt;frame/);
  assert.match(tree, /text="line next &amp; more"/);
  assert.match(tree, /hidden="true" more="1"/);
  assert.doesNotMatch(tree, /<frame id="injected"|Hidden/);
});

test('node comment filters preserve replies and link pinning validates node-id without plugin confirm', async () => {
  let postedBody = null;
  const rt = createFigmaRuntime({
    respond: (req) => {
      if (req.method === 'POST') {
        postedBody = JSON.parse(req.body);
        return jsonReply({ id: 'posted-1', message: postedBody.message });
      }
      return jsonReply({ comments: [
        { id: 'old', created_at: '2026-01-01', client_meta: { node_id: '1:2' } },
        { id: 'new', created_at: '2026-04-01', client_meta: { node_id: '1:2' } },
        { id: 'reply', parent_id: 'new' },
        { id: 'other', created_at: '2026-05-01', client_meta: { node_id: '2:2' } },
      ] });
    },
  });
  const file = 'https://www.figma.com/design/DesignKey123?node-id=1-2';
  const r = await rt.call('figma_get_comments', { file, node_id: '1-2', limit: 1 });
  assert.equal(r.result.matching_threads, 2);
  assert.equal(r.result.threads[0].id, 'new');
  assert.equal(r.result.threads[0].replies[0].id, 'reply');
  const posted = await rt.call('figma_post_comment', { file, message: 'Example', pin_to_link_node: true });
  assert.equal(posted.ok, true);
  assert.equal(postedBody.client_meta.node_id, '1:2');
  assert.equal(rt.confirmCalls.length, 0);
  const invalid = await rt.call('figma_post_comment', { file: exampleKey, message: 'Example', pin_to_link_node: true });
  assert.equal(invalid.errorCode, 'NOT_EXECUTED');
  assert.equal(rt.confirmCalls.length, 0);
  assert.equal(rt.fetchCalls.length, 2);
});
