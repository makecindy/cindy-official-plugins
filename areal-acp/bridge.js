'use strict';

const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const fs = require('node:fs');
const path = require('node:path');
const { detect, toolPath } = require('./resolve-areal.js');
const { storageRoot, session, launchConfig, route } = require('./session-state.js');

function optionsForHost(options, model) {
  return options.map(option => {
    if (option.id === 'mode') {
      if (!['ask', 'plan'].includes(option.currentValue)) throw new Error('Unexpected permissions');
      return { ...option, options: option.options.filter(o => ['ask', 'plan'].includes(o.value)) };
    }
    if (option.id === 'model') {
      if (option.currentValue !== 'local:' + model) throw new Error('Unexpected model');
      return { ...option, currentValue: model, options: [{ value: model, name: model }] };
    }
    return option;
  });
}

function start() {
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const controller = new AbortController();
  const pending = new Map();
  const reverse = new Set();
  let next = 0;
  let init, child, target, state, config, sid, commands;
  let phase = 'init';

  const send = frame => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\n');
  const fail = (id, code = -32603) => {
    if (id != null) send({ id, error: { code, message: code === -32602
      ? 'Invalid AReaL session or option.' : 'AReaL request failed. Check the local installation and Cindy model connection.' } });
  };
  const forward = frame => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\n');

  let termTimer, killTimer;
  function terminate() {
    if (!child || killTimer) return;
    clearTimeout(termTimer);
    child.kill('SIGTERM');
    // Cindy gives the bridge 2 seconds, including cleanup and stdout drain.
    killTimer = setTimeout(() => child?.kill('SIGKILL'), 1200).unref();
  }

  function interrupt() {
    terminate();
    stop();
  }

  function stop() {
    if (phase === 'stopping') return;
    phase = 'stopping';
    controller.abort();
    input.close();
    if (child) {
      child.stdin.end();
      if (!killTimer) termTimer = setTimeout(terminate, 2300).unref();
    } else finish();
  }

  function finish() {
    try {
      if (config) fs.rmSync(config, { force: true });
      if (state?.register && !sid) fs.rmSync(state.dir, { force: true, recursive: true });
    } catch { process.exitCode = 1; }
    clearTimeout(termTimer);
    clearTimeout(killTimer);
    // A close rejects pending RPCs. Let their promise continuations write the
    // final frames before draining stdout and exiting Cindy's utility process.
    setImmediate(() => {
      const done = () => process.exit(process.exitCode || 0);
      if (process.stdout.destroyed || process.stdout.writableEnded) return done();
      process.stdout.once('error', done);
      setTimeout(done, 250);
      try { process.stdout.write('', done); }
      catch { done(); }
    });
  }

  function request(method, params, opening = false) {
    return new Promise((resolve, reject) => {
      const id = ++next;
      const timer = opening && setTimeout(() => {
        pending.delete(id);
        reject(new Error('Startup timeout'));
      }, 25000);
      pending.set(id, { resolve, reject, timer });
      forward({ method, params, id });
    });
  }

  function receive(line) {
    const frame = JSON.parse(line);
    if (!frame.method) {
      const call = pending.get(frame.id);
      if (!call) return;
      pending.delete(frame.id);
      clearTimeout(call.timer);
      if (frame.error) call.reject({ code: frame.error.code });
      else call.resolve(frame.result);
      return;
    }
    const params = frame.params;
    if (phase === 'opening' && params?.update?.sessionUpdate === 'available_commands_update') {
      commands = frame;
      return;
    }
    if (phase !== 'ready' || params?.sessionId !== sid) return;
    if (frame.method === 'session/update') {
      const update = params.update;
      if (update.configOptions) update.configOptions = optionsForHost(update.configOptions, target.model);
    } else if (['session/request_permission', 'elicitation/create'].includes(frame.method)) {
      reverse.add(frame.id);
    } else return;
    send(frame);
  }

  async function open(method, params) {
    const resume = method === 'session/resume';
    if (resume && typeof params.sessionId !== 'string') throw new Error('Missing session');
    state = session(storageRoot(), params.cwd, resume ? params.sessionId : undefined);
    const detected = await detect({ workspace: state.cwd, signal: controller.signal });
    if (!detected.available || controller.signal.aborted) throw new Error('No executable');
    const dir = state.dir;
    config = launchConfig(dir, target);
    child = spawn(detected.binary, [
      'acp', '--permissions', 'ASK_PERMISSIONS', '--no-session-name', '--data-dir', dir, '--config', config,
    ], {
      cwd: dir, stdio: ['pipe', 'pipe', 'ignore'],
      env: {
        HOME: dir, PATH: toolPath(process.env.PATH, state.cwd), AREAL_PROXY_KEY: target.token,
        LANG: process.env.LANG, LC_ALL: process.env.LC_ALL,
        AREAL_HARNESS_HOME: path.join(dir, 'home'), AREAL_HARNESS_SERVICE_HOME: path.join(dir, 'service'),
        AREAL_CORE_HOME: path.join(dir, 'core'), AREAL_GUI_USER_DATA: path.join(dir, 'gui'),
      },
    });
    child.on('error', stop);
    child.stdin.on('error', stop);
    createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', line => {
      try { receive(line); } catch { stop(); }
    });
    child.once('close', code => {
      child = null;
      for (const call of pending.values()) {
        clearTimeout(call.timer);
        call.reject(new Error('Disconnected'));
      }
      pending.clear();
      if (code !== 0) process.exitCode = 1;
      if (phase !== 'stopping') stop();
      else finish();
    });

    const hello = await request('initialize', init, true);
    if (hello.protocolVersion !== 1 || hello.agentInfo?.name !== 'areal') throw new Error('Wrong CLI');
    const opened = await request(method, {
      cwd: state.cwd, mcpServers: params.mcpServers ?? [], ...(resume && { sessionId: params.sessionId }),
    }, true);
    const sessionId = opened.sessionId;
    let options = opened.configOptions;
    if (resume) {
      if (sessionId !== params.sessionId) throw new Error('Wrong session');
      const set = (configId, value) => request('session/set_config_option', { sessionId, configId, value }, true);
      await set('mode', 'ask');
      // Even when the model id matches, the stored thread may still point at yesterday's proxy.
      options = (await set('model', 'local:' + target.model)).configOptions;
    }
    const configOptions = optionsForHost(options, target.model);
    if (!configOptions.some(o => o.id === 'mode' && o.currentValue === 'ask')
      || !configOptions.some(o => o.id === 'model') || controller.signal.aborted) throw new Error('Unsafe state');
    state.register?.(sessionId);
    sid = sessionId;
    phase = 'ready';
    return { sessionId, configOptions };
  }

  async function handle({ id, method, params = {}, result, error }) {
    if (!method) {
      if (child && reverse.delete(id)) forward({ id, result, error });
      return;
    }
    if (method === 'session/cancel') {
      if (phase === 'ready' && params.sessionId === sid) forward({ method, params });
      else if (phase === 'opening') stop();
      return;
    }
    if (id == null) return;
    if (method === 'initialize' && phase === 'init') {
      if (process.argv.length > 2 || params.protocolVersion !== 1) throw new Error('Unsupported launch');
      target = route(process.env);
      init = params;
      phase = 'waiting';
      // Workspace and native id arrive only after initialize. Advertise just the
      // subset implemented by this bridge, then negotiate with the CLI on open.
      return send({ id, result: {
        protocolVersion: 1, authMethods: [],
        agentInfo: { name: 'areal-acp', version: require('./ghost.json').version, title: 'AReaL Harness' },
        agentCapabilities: {
          loadSession: false, sessionCapabilities: { resume: {}, close: {} },
          promptCapabilities: { image: true, embeddedContext: true }, mcpCapabilities: { http: true },
        },
      } });
    }
    if (phase === 'waiting' && ['session/new', 'session/resume'].includes(method)) {
      phase = 'opening';
      const opened = await open(method, params);
      send({ id, result: opened });
      if (commands?.params?.sessionId === sid) send(commands);
      return;
    }
    if (phase !== 'ready' || params.sessionId !== sid) return fail(id, -32602);
    if (method === 'session/set_config_option') {
      const { configId, value } = params;
      if (configId === 'mode' && !['ask', 'plan'].includes(value)) return fail(id, -32602);
      if (configId === 'model') {
        if (value !== target.model) return fail(id, -32602);
        params.value = 'local:' + value;
      }
      if (!['mode', 'model', 'reasoning_effort'].includes(configId)) return fail(id, -32602);
    } else if (!['session/prompt', 'session/close'].includes(method)) return fail(id, -32601);
    const response = await request(method, params);
    if (response?.configOptions) response.configOptions = optionsForHost(response.configOptions, target.model);
    if (response?._meta?.modelId) response._meta.modelId = target.model;
    send({ id, result: response });
    if (method === 'session/close') stop();
  }

  input.on('line', line => {
    let frame;
    try { frame = JSON.parse(line); }
    catch { return stop(); }
    handle(frame).catch(err => {
      fail(frame?.id, Number.isInteger(err?.code) ? err.code : -32603);
      if (phase !== 'ready') stop();
    });
  });
  input.on('close', stop);
  process.on('SIGTERM', interrupt);
  process.on('SIGINT', interrupt);
  process.stdout.on('error', stop);
}

module.exports = { start, optionsForHost };
