import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';

const pluginRoot = path.resolve(import.meta.dirname, '..', 'amap');
const { dispatch } = createRequire(import.meta.url)(path.join(pluginRoot, 'node', 'amap-core.cjs'));
const key = randomUUID();
const origin = '121.445512,31.223681';
const destination = '121.490317,31.241701';

const call = (tool, args, respond, saved = {}) =>
  dispatch(
    {
      method: 'amap/query',
      params: { tool, args, saved },
      cindy: { secrets: { amap_key: key } },
    },
    async (url, opt) => {
      assert.equal(url.origin, 'https://restapi.amap.com');
      assert.equal(opt.redirect, 'error');
      assert.equal(url.searchParams.get('key'), key);
      const body = await respond(url.pathname, Object.fromEntries(url.searchParams));
      return { ok: true, json: async () => body };
    }
  );

const route = (seconds, distance = 1200) => ({
  status: '1',
  route: {
    paths: [
      {
        distance: String(distance),
        duration: String(seconds),
        steps: [{ instruction: 'Head east' }],
      },
    ],
  },
});

test('manifest declares icon, manual, 4 locales, and valid settings links', () => {
  const manifest = JSON.parse(readFileSync(path.join(pluginRoot, 'ghost.json'), 'utf8'));
  assert.equal(manifest.schemaVersion, 3);
  assert.equal(manifest.icon, 'assets/icon.png');
  const iconPath = path.join(pluginRoot, manifest.icon);
  assert.ok(existsSync(iconPath));
  const iconSize = statSync(iconPath).size;
  assert.ok(iconSize > 0 && iconSize <= 180 * 1024);

  assert.equal(manifest.manual.items.length, 1);
  assert.ok(existsSync(path.join(pluginRoot, manifest.manual.items[0].dir, 'MANUAL.md')));

  assert.deepEqual(Object.keys(manifest.locales).sort(), ['en', 'ja', 'ko', 'zh-CN']);
  for (const rel of Object.values(manifest.locales)) {
    const loc = JSON.parse(readFileSync(path.join(pluginRoot, rel), 'utf8'));
    assert.ok(loc.name && loc.description && loc.whenToUse);
    assert.ok(!/原生卡片|native Cindy controls/i.test(loc.tools.routes.description));
  }

  const html = readFileSync(path.join(pluginRoot, 'settings.html'), 'utf8');
  assert.doesNotMatch(html, /target="_blank"/);
  assert.ok(html.includes('href="' + manifest.node.secretBindings[0].url + '"'));
  const css = readFileSync(path.join(pluginRoot, 'settings.css'), 'utf8');
  assert.doesNotMatch(css, /color-scheme\s*:/i);
  const js = readFileSync(path.join(pluginRoot, 'settings.js'), 'utf8');
  assert.doesNotMatch(js, /navigator\.language/);
});

test('validates credentials, coordinates, and private IPv4 before network calls', async () => {
  assert.equal((await dispatch({ method: 'amap/query', params: {} })).error, 'KEY_REQUIRED');
  for (const center of ['181,31', '0,91', 'https://example.test', '1,', '1,2,3']) {
    assert.equal((await call('places', { center, keywords: 'coffee' }, null)).error, 'INVALID_INPUT');
  }
  assert.equal((await call('places', { center: '@home', keywords: 'coffee' }, null)).error, 'PLACE_NOT_SET');
  for (const ip of ['127.0.0.1', '10.0.0.1', '172.16.1.1', '192.168.1.1', '169.254.169.254', '100.64.0.1']) {
    assert.equal((await call('ip_city', { ip }, null)).error, 'INVALID_INPUT');
  }
});

test('cross-mode sorting handles zero-transfer, zero-walking, missing transit data, and ties', async () => {
  const respond = pathName => {
    if (pathName.endsWith('/driving')) {
      return {
        status: '1',
        route: { paths: [{ duration: '900', distance: '5200', tolls: '0', steps: [] }] },
      };
    }
    if (pathName.endsWith('/bicycling')) {
      return {
        errcode: 0,
        data: { paths: [{ duration: '1100', distance: '4900', steps: [] }] },
      };
    }
    if (pathName.endsWith('/walking')) {
      return {
        status: '1',
        route: { paths: [{ duration: '3600', distance: '4500', steps: [] }] },
      };
    }
    if (pathName.endsWith('/integrated')) {
      return {
        status: '1',
        route: {
          transits: [
            {
              duration: '800',
              distance: '5500',
              walking_distance: '620',
              cost: '3',
              segments: [
                { bus: { buslines: [{ name: 'Line 2' }] } },
                { bus: { buslines: [{ name: 'Line 10' }] } },
              ],
            },
          ],
        },
      };
    }
    throw new Error('unexpected path ' + pathName);
  };

  // fastest: transit (800s) < driving (900s) < cycling (1100s) < walking (3600s)
  const fastest = await call('routes', { origin, destination, city: '021', sort: 'fastest' }, respond);
  assert.deepEqual(fastest.routes.map(r => r.mode), ['transit', 'driving', 'cycling', 'walking']);

  // least_walking: driving (0m, 900s) < cycling (0m, 1100s) < transit (620m) < walking (4500m)
  const leastWalk = await call('routes', { origin, destination, city: '021', sort: 'least_walking' }, respond);
  assert.deepEqual(leastWalk.routes.map(r => r.mode), ['driving', 'cycling', 'transit', 'walking']);
  assert.equal(leastWalk.routes[0].walking_m, 0);
  assert.equal(leastWalk.routes[1].walking_m, 0);
  assert.equal(leastWalk.routes[2].walking_m, 620);
  assert.equal(leastWalk.routes[3].walking_m, 4500);

  // fewest_transfers: driving (0, 900s) < cycling (0, 1100s) < walking (0, 3600s) < transit (1, 800s)
  const fewestTx = await call('routes', { origin, destination, city: '021', sort: 'fewest_transfers' }, respond);
  assert.deepEqual(fewestTx.routes.map(r => r.mode), ['driving', 'cycling', 'walking', 'transit']);
  assert.equal(fewestTx.routes[0].transfers, 0);
  assert.equal(fewestTx.routes[3].transfers, 1);

  // missing transit segments keeps transfers=null and ranks AFTER 0-transfer modes
  const missingTransit = await call(
    'routes',
    { origin, destination, city: '021', modes: ['driving', 'transit'], sort: 'fewest_transfers' },
    p =>
      p.endsWith('/integrated')
        ? { status: '1', route: { transits: [{ duration: '500', segments: [] }] } }
        : route(900)
  );
  assert.deepEqual(missingTransit.routes.map(r => r.mode), ['driving', 'transit']);
  assert.equal(missingTransit.routes[1].transfers, null);
});

test('routes reports partial failure, strategy vs URI policy, rail transfers, and delay threshold', async () => {
  const seenStrategies = {};
  for (const [sort, expectedStrategy, expectedPolicy] of [
    ['fastest', '0', '0'],
    ['least_walking', '3', '2'],
    ['fewest_transfers', '2', '1'],
  ]) {
    const out = await call(
      'routes',
      {
        origin,
        destination,
        city: '021',
        cityd: '010',
        modes: ['driving', 'transit', 'walking'],
        sort,
        baseline_min: 10,
        delay_min: 5,
      },
      (pathName, params) => {
        if (pathName.endsWith('/walking')) return { status: '0', infocode: '10003' };
        if (pathName.endsWith('/integrated')) {
          seenStrategies[sort] = params.strategy;
          return {
            status: '1',
            route: {
              transits: [
                {
                  duration: '720',
                  walking_distance: '300',
                  segments: [
                    { bus: { buslines: [{ name: 'Metro 2' }] }, railway: [] },
                    { railway: { name: 'G12' } },
                    { bus: { buslines: [{ name: 'Metro 4' }] } },
                  ],
                },
              ],
            },
          };
        }
        return route(900);
      }
    );
    assert.equal(seenStrategies[sort], expectedStrategy);
    const transit = out.routes.find(r => r.mode === 'transit');
    const driving = out.routes.find(r => r.mode === 'driving');
    assert.deepEqual(transit.lines, ['Metro 2', 'G12', 'Metro 4']);
    assert.equal(transit.transfers, 2);
    assert.equal(new URL(transit.map_url).searchParams.get('policy'), expectedPolicy);
    assert.equal(transit.delayed, false);
    assert.equal(driving.delayed, true);
    assert.equal(out.unavailable.length, 1);
    assert.equal(out.unavailable[0].mode, 'walking');
    assert.ok(!JSON.stringify(out).includes(key));
  }
});

test('meetup ranks by minimax longest trip then total time and separates incomplete candidates', async () => {
  const out = await call(
    'meetup',
    {
      origins: [origin, destination],
      candidates: ['121.40,31.20', '121.45,31.22', '121.46,31.23', '121.47,31.24'],
      mode: 'transit',
      city: '021',
    },
    (pathName, params) => {
      assert.equal(pathName, '/v3/direction/transit/integrated');
      assert.equal(params.city, '021');
      assert.equal(params.cityd, '021');
      const table = {
        '121.40,31.20': [100, 700], // max 700, total 800
        '121.45,31.22': [450, 450], // max 450, total 900
        '121.46,31.23': [450, 400], // max 450, total 850 (tie-breaker wins over 121.45)
        '121.47,31.24': [200, null], // incomplete
      };
      const secs = table[params.destination][Number(params.origin === destination)];
      return secs
        ? { status: '1', route: { transits: [{ duration: String(secs), segments: [] }] } }
        : { status: '1', route: { transits: [] } };
    }
  );
  assert.deepEqual(
    out.ranked.map(x => x.location),
    ['121.46,31.23', '121.45,31.22', '121.40,31.20']
  );
  assert.ok(out.ranked[0].map_url.startsWith('https://uri.amap.com/marker?'));
  assert.equal(out.incomplete.length, 1);
  assert.equal(out.incomplete[0].location, '121.47,31.24');
  assert.equal(out.incomplete[0].origin_index, 1);
});

test('weather supports live + forecast with partial failure tolerance', async () => {
  const both = await call('weather', { city: '310000' }, (pathName, params) => {
    assert.equal(pathName, '/v3/weather/weatherInfo');
    if (params.extensions === 'base') {
      return {
        status: '1',
        lives: [{ province: '上海', city: '上海市', adcode: '310000', weather: '晴', temperature: '18', humidity: '52' }],
      };
    }
    return {
      status: '1',
      forecasts: [{ city: '上海市', adcode: '310000', casts: [{ date: '2026-12-15', dayweather: '晴' }] }],
    };
  });
  assert.equal(both.live.temperature_c, '18');
  assert.equal(both.forecast.adcode, '310000');

  const partial = await call('weather', { city: '310000', type: 'both' }, (_, params) => {
    if (params.extensions === 'base') return { status: '0', infocode: '10003' };
    return { status: '1', forecasts: [{ adcode: '310000', casts: [] }] };
  });
  assert.equal(partial.live, null);
  assert.equal(partial.forecast.adcode, '310000');
  assert.equal(partial.partial_errors.length, 1);
  assert.equal(partial.partial_errors[0].part, 'live');
});

test('places, place_detail (v3 biz_ext), geocode, reverse_geocode, ip_city, distance, and error sanitization', async () => {
  const respond = (pathName, params) =>
    ({
      '/v3/place/around': {
        status: '1',
        pois: [
          { id: 'B001', name: 'Cafe A', location: destination, distance: '120', adcode: '310106' },
          { id: 'B002', name: 'Cafe B', location: origin, distance: '0', adcode: '310106' },
        ],
      },
      '/v3/place/detail': {
        status: '1',
        pois: [
          {
            id: 'B001',
            name: 'Cafe A',
            location: destination,
            tel: '021-12345678',
            biz_ext: { rating: '4.8', cost: '45', open_time: '08:00-21:00' },
          },
        ],
      },
      '/v3/geocode/geo': {
        status: '1',
        geocodes: [{ location: origin, formatted_address: '上海市静安寺', level: '兴趣点', adcode: '310106' }],
      },
      '/v3/geocode/regeo': {
        status: '1',
        regeocode: {
          formatted_address: '上海市静安区静安寺',
          addressComponent: { province: '上海市', city: [], district: '静安区', adcode: '310106' },
        },
      },
      '/v3/ip': { status: '1', province: '上海市', city: '上海市', adcode: '310000' },
      '/v3/distance': {
        status: '1',
        results: [{ origin_id: '1', distance: '3200', duration: '600', info: 'OK' }],
      },
    })[pathName];

  const around = await call('places', { keywords: 'coffee', center: origin, radius: 800 }, respond);
  assert.equal(around.places[0].id, 'B002');
  assert.equal(around.places[0].distance_m, 0);
  assert.ok(around.places[0].map_url.includes('position=121.445512%2C31.223681'));

  const detail = await call('place_detail', { id: 'B001' }, respond);
  assert.equal(detail.place.hours, '08:00-21:00');
  assert.equal(detail.place.rating, 4.8);
  assert.equal(detail.place.cost_yuan, 45);
  assert.equal(detail.place.phone, '021-12345678');

  const regeo = await call('reverse_geocode', { location: origin }, respond);
  assert.equal(regeo.city, '上海市');
  assert.equal(regeo.adcode, '310106');

  const ipRes = await call('ip_city', { ip: '8.8.8.8' }, respond);
  assert.equal(ipRes.precision, 'city');

  const dist = await call('distance', { origins: [origin], destination }, respond);
  assert.equal(dist.results[0].distance_m, 3200);

  const leakCheck = await call('weather', { city: '310000', type: 'live' }, () => {
    throw new Error('upstream failed with ' + key);
  });
  assert.equal(leakCheck.error, 'NETWORK_ERROR');
  assert.ok(!JSON.stringify(leakCheck).includes(key));
});

test('main.js supports saved_places tool, custom @aliases, legacy home/work synonyms, and minimal forwarding', async () => {
  let callback;
  let sent;
  let nodeReq;
  const cindy = {
    onHostMessage: fn => {
      callback = fn;
    },
    send: msg => {
      sent = msg;
    },
    node: {
      request: async req => {
        nodeReq = req;
        return { ok: true, result: { places: [] } };
      },
    },
  };
  vm.runInNewContext(readFileSync(path.join(pluginRoot, 'main.js'), 'utf8'), {
    cindy,
    fetch: async url => ({
      ok: true,
      json: async () =>
        url === '/secrets'
          ? [{ key: 'amap_key', saved: true }]
          : {
              places: [
                { name: '家', address: origin },
                { name: '公司', address: destination },
                { name: '健身房', address: '121.460000,31.210000' },
              ],
            },
    }),
  });

  // 1. saved_places reads all saved places directly without calling Node worker
  await callback({ type: 'tool-call', callId: 'call_saved', tool: 'saved_places', args: {} });
  assert.equal(sent.ok, true);
  assert.deepEqual(
    Array.from(sent.result.places, p => p.name),
    ['家', '公司', '健身房']
  );
  assert.equal(nodeReq, undefined);

  // 2. custom @健身房 + @work synonym only forwards requested aliases and ignores forged fields
  await callback({
    type: 'tool-call',
    callId: 'call_abc123',
    tool: 'routes',
    args: {
      origin: '@健身房',
      destination: '@work',
      saved: { 健身房: origin },
      cindy: { secrets: { amap_key: 'fake' } },
    },
  });

  assert.equal(nodeReq.callId, 'call_abc123');
  assert.equal(nodeReq.cancelWithCall, true);
  assert.equal(nodeReq.params.saved['健身房'], '121.460000,31.210000');
  assert.equal(nodeReq.params.saved.work, destination);
  assert.equal(nodeReq.params.saved['家'], undefined);
  assert.deepEqual(Array.from(nodeReq.params.availablePlaces), ['家', '公司', '健身房']);
  assert.equal(nodeReq.cindy, undefined);
  assert.equal(sent.ok, true);
});

test('amap-core resolves custom @aliases and lists available_places when missing', async () => {
  const out = await call(
    'places',
    { center: '@健身房', keywords: 'coffee', radius: 500 },
    (pathName, params) => {
      assert.equal(pathName, '/v3/place/around');
      assert.equal(params.location, '121.460000,31.210000');
      return { status: '1', pois: [] };
    },
    { 健身房: '121.460000,31.210000' }
  );
  assert.deepEqual(out.places, []);

  const missing = await dispatch(
    {
      method: 'amap/query',
      params: {
        tool: 'places',
        args: { center: '@学校', keywords: 'coffee' },
        saved: {},
        availablePlaces: ['家', '公司', '健身房'],
      },
      cindy: { secrets: { amap_key: key } },
    },
    null
  );
  assert.equal(missing.error, 'PLACE_NOT_SET');
  assert.deepEqual(missing.available_places, ['家', '公司', '健身房']);
});

test('main.js preserves available_places on PLACE_NOT_SET responses', async () => {
  let callback;
  let sent;
  const cindy = {
    onHostMessage: fn => {
      callback = fn;
    },
    send: msg => {
      sent = msg;
    },
    node: {
      request: async () => ({
        ok: true,
        result: {
          error: 'PLACE_NOT_SET',
          message: 'Set @学校 in Amap settings or provide coordinates.',
          available_places: ['家', '公司'],
        },
      }),
    },
  };
  vm.runInNewContext(readFileSync(path.join(pluginRoot, 'main.js'), 'utf8'), {
    cindy,
    fetch: async url => ({
      ok: true,
      json: async () =>
        url === '/secrets'
          ? [{ key: 'amap_key', saved: true }]
          : { places: [{ name: '家', address: origin }, { name: '公司', address: destination }] },
    }),
  });
  await callback({ type: 'tool-call', callId: 'call_unsaved', tool: 'places', args: { center: '@学校', keywords: 'tea' } });
  assert.equal(sent.ok, true);
  assert.equal(sent.result.error, 'PLACE_NOT_SET');
  assert.deepEqual(Array.from(sent.result.available_places), ['家', '公司']);
});

test('main.js fails fast with KEY_REQUIRED when /secrets reports amap_key missing', async () => {
  let callback;
  let sent;
  let nodeCalled = false;
  const cindy = {
    onHostMessage: fn => {
      callback = fn;
    },
    send: msg => {
      sent = msg;
    },
    node: {
      request: async () => {
        nodeCalled = true;
        return { ok: true, result: {} };
      },
    },
  };
  vm.runInNewContext(readFileSync(path.join(pluginRoot, 'main.js'), 'utf8'), {
    cindy,
    fetch: async () => ({ ok: true, json: async () => [{ key: 'amap_key', saved: false }] }),
  });
  await callback({ type: 'tool-call', callId: 'call_no_key', tool: 'places', args: { keywords: '静安寺' } });
  assert.equal(nodeCalled, false);
  assert.equal(sent.ok, false);
  assert.equal(sent.errorCode, 'KEY_REQUIRED');
});

test('main.js maps host PERMISSION_DENIED from missing node secret to KEY_REQUIRED', async () => {
  let callback;
  let sent;
  const cindy = {
    onHostMessage: fn => {
      callback = fn;
    },
    send: msg => {
      sent = msg;
    },
    node: {
      request: async () => ({
        ok: false,
        errorCode: 'PERMISSION_DENIED',
        message: 'Node 请求需要先配置凭证「高德 Web 服务密钥」',
      }),
    },
  };
  vm.runInNewContext(readFileSync(path.join(pluginRoot, 'main.js'), 'utf8'), {
    cindy,
    fetch: async () => ({ ok: true, json: async () => [{ key: 'amap_key', saved: true }] }),
  });
  await callback({ type: 'tool-call', callId: 'call_missing_key', tool: 'places', args: { keywords: '静安寺' } });
  assert.equal(sent.ok, false);
  assert.equal(sent.errorCode, 'KEY_REQUIRED');
  assert.match(sent.message, /高德 Web 服务密钥/);
});

test('worker.cjs starts JSON-RPC stdio listener via require() bootstrap and ignores notifications without id', () => {
  const workerPath = path.join(pluginRoot, 'node', 'worker.cjs');
  const input =
    JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: {} }) +
    '\n' +
    JSON.stringify({ jsonrpc: '2.0', id: 42, method: 'amap/query', params: { tool: 'places', args: {} } }) +
    '\n';
  const proc = spawnSync(process.execPath, ['-e', `require(${JSON.stringify(workerPath)})`], {
    input,
    encoding: 'utf8',
    timeout: 5000,
  });
  assert.equal(proc.status, 0);
  const lines = proc.stdout.trim().split('\n');
  assert.equal(lines.length, 1);
  const reply = JSON.parse(lines[0]);
  assert.equal(reply.jsonrpc, '2.0');
  assert.equal(reply.id, 42);
  assert.equal(reply.result.error, 'KEY_REQUIRED');
});

test('retries transient Amap 10021 QPS limit and does not retry non-10021 errors', async () => {
  let qpsCalls = 0;
  const recovered = await call('ip_city', { ip: '8.8.8.8' }, () => {
    qpsCalls += 1;
    if (qpsCalls === 1) return { status: '0', infocode: '10021' };
    return { status: '1', province: '上海市', city: '上海市', adcode: '310000' };
  });
  assert.equal(qpsCalls, 2);
  assert.equal(recovered.adcode, '310000');

  let authCalls = 0;
  const failed = await call('ip_city', { ip: '8.8.8.8' }, () => {
    authCalls += 1;
    return { status: '0', infocode: '10001' };
  });
  assert.equal(authCalls, 1);
  assert.equal(failed.error, 'AMAP_ERROR');
  assert.match(failed.message, /10001/);
});
