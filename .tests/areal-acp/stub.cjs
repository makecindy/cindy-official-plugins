'use strict';

const fs = require('node:fs');
const assert = require('node:assert/strict');
const args = process.argv.slice(2);
if (args.includes('--version')) {
  console.log('areal 0.1.31');
} else if (args.includes('--help')) {
  console.log('--config --permissions --data-dir --no-session-name');
} else {
  assert.deepEqual(args.slice(0, 4), ['acp', '--permissions', 'ASK_PERMISSIONS', '--no-session-name']);
  const config = fs.readFileSync(args[args.indexOf('--config') + 1], 'utf8');
  assert.ok(!config.includes(process.env.AREAL_PROXY_KEY));
  assert.ok(!process.env.CINDY_HOST_MODEL_PROXY_TOKEN);
  assert.match(config, /api_key_env = "AREAL_PROXY_KEY"/);
  const model = 'local:' + JSON.parse(config.match(/^name = (.*)$/m)[1]);
  const sessionId = 'test-session';
  let bound = false;
  let mode = 'ask';
  const send = body => console.log(JSON.stringify({ jsonrpc: '2.0', ...body }));
  require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
    const { id, method, params } = JSON.parse(line);
    if (method === 'initialize') return send({ id, result: { protocolVersion: 1, agentInfo: { name: 'areal' } } });
    if (method === 'session/new' && model === 'local:crash') process.exit(1);
    if (method === 'session/new') bound = true;
    if (method === 'session/resume') mode = 'plan';
    if (method === 'session/set_config_option') {
      if (params.configId === 'mode') mode = params.value;
      if (params.configId === 'model') {
        assert.equal(mode, 'ask');
        assert.equal(params.value, model);
        bound = true;
      }
    }
    if (method === 'session/prompt') {
      assert.ok(bound);
      const text = params.prompt[0].text;
      if (text === 'disconnect') process.exit(1);
      if (text === 'last') {
        fs.writeSync(1, JSON.stringify({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } }) + '\n');
        process.exit(0);
      }
      if (text === 'stall') {
        process.on('SIGTERM', () => fs.writeFileSync('term', String(Date.now())));
        setInterval(() => {}, 1000);
      }
      if (text === 'env') {
        const { LANG, LC_ALL, HOME, PATH, UNRELATED } = process.env;
        return send({ id, result: { LANG, LC_ALL, HOME, PATH, UNRELATED } });
      }
      if (text === 'fail') {
        console.error(process.env.AREAL_PROXY_KEY);
        return send({ id, error: { code: -32603, message: config + process.env.AREAL_PROXY_KEY } });
      }
      return send({ id, result: { stopReason: 'end_turn', _meta: { modelId: model } } });
    }
    if (method === 'session/close') return send({ id, result: {} });
    const configOptions = [
      { id: 'mode', currentValue: mode, options: ['ask', 'plan', 'auto', 'full-access'].map(value => ({ value })) },
      { id: 'model', currentValue: model, options: [{ value: model }] },
    ];
    send({ id, result: { sessionId, configOptions } });
    send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'config_option_update', configOptions } } });
  });
}
