// Loaded into the plugin logic page together with main.js by the Forge build.
(() => {
  const PAGE = 3;
  const MAX_ROWS = 256;
  const INVENTORY_MS = 60000;
  const unknown = () => ({ state: 'unknown', turnId: null });

  function project(runtime, id) {
    if (runtime?.ok !== true || runtime.session_id !== id) return unknown();
    const states = {
      running: 'running', completed: 'completed', error: 'failed', cancelled: 'cancelled'
    };
    let state = states[runtime.phase];
    if (runtime.phase === 'needs-interaction') {
      if (runtime.interaction_kind === 'permission') state = 'waiting_authorization';
      if (runtime.interaction_kind === 'ask_user_question') state = 'waiting_answer';
      // Desktop 0.1.160 omits interaction_kind from the runtime tool, but the
      // live projection's safeSessionActionSummary emits these fixed strings.
      if (runtime.interaction_kind == null && runtime.source === 'live') {
        if (runtime.current_action_summary === '等待权限确认') state = 'waiting_authorization';
        if (runtime.current_action_summary === '等待用户回答') state = 'waiting_answer';
      }
    }
    const turnId = Number.isSafeInteger(runtime.turn_generation) && runtime.turn_generation >= 0
      ? String(runtime.turn_generation) : runtime.started_at;
    if (!Object.hasOwn(states, runtime.phase) && runtime.phase !== 'needs-interaction') return unknown();
    if (typeof turnId !== 'string' || !turnId) return unknown();
    if (!state && runtime.phase === 'needs-interaction') return { ...unknown(), coarseWaitTurn: turnId };
    return state ? { state, turnId } : unknown();
  }

  // Host replies can be MCP errors (rejected by call) or business errors (ok:false).
  function responseError(result) {
    return new Error(result?.errorCode || 'HOST_UNAVAILABLE');
  }
  function backoff(failures) {
    return Math.min(300000, 15000 * 2 ** Math.min(5, failures - 1));
  }

  class HookPoller {
    constructor({ call, onSample, onList, getInterval, getSelected, getState, getCachedIds, now = Date.now }) {
      Object.assign(this, { call, onSample, onList, getInterval, getSelected, getState, getCachedIds, now });
      this.devices = new Map();
      this.rows = new Map();
      this.busyTasks = new Set();
      this.unavailableRows = new Set();
      this.nextDevice = 0;
      this.inventoryDue = 0;
      this.inventoryFailures = 0;
      this.epoch = 0;
      this.inFlight = null;
      this.currentProbe = null;
      this.retiredSelection = null;
      this.running = false;
      this.stopped = false;
    }

    start() {
      this.running = true;
      this.stopped = false;
      return this.refresh();
    }
    stop() {
      this.stopped = true;
      this.running = false;
      this.epoch++;
      clearTimeout(this.timer);
    }
    invalidate(id) {
      if (this.currentProbe?.id === id) this.currentProbe.invalid = true;
    }
    refresh() {
      if (this.stopped) return Promise.resolve();
      if (this.inFlight) return this.inFlight;
      clearTimeout(this.timer);
      this.inFlight = this.cycle(this.epoch).finally(() => {
        this.inFlight = null;
        if (this.running) {
          const delay = Math.max(5000, Math.min(120000, Number(this.getInterval()) || 15000));
          this.timer = setTimeout(() => this.refresh().catch(() => {}), delay);
        }
      });
      return this.inFlight;
    }

    retire(id) {
      this.rows.delete(id);
      this.busyTasks.delete(id);
      this.unavailableRows.delete(id);
    }
    // Once a device is known to be unreachable, invalidate its bounded cached
    // snapshots. There is no follow-up request against the disconnected device.
    async unavailable(device, epoch) {
      // A foreground probe can finish before (or without) a directory row.
      // The bounded publisher cache is authoritative about visible peer states.
      const ids = device.key !== 'local' && this.getCachedIds ? this.getCachedIds() : this.rows.keys();
      for (const id of ids) {
        if (epoch !== this.epoch) return;
        const owner = id.includes('::') ? id.split('::')[0] : 'local';
        if (owner !== device.key) continue;
        this.busyTasks.delete(id);
        if (this.getState(id) !== 'unknown') this.unavailableRows.add(id);
      }
    }
    async discover(epoch) {
      if (this.now() < this.inventoryDue) return;
      let result;
      try {
        result = await this.call('list_history_devices', {});
        if (result?.ok !== true || !Array.isArray(result.devices)) throw responseError(result);
      } catch (error) {
        if (epoch !== this.epoch) return;
        this.inventoryError = this.errorCode(error);
        this.inventoryDue = this.now() + backoff(++this.inventoryFailures);
        for (const d of this.devices.values()) {
          d.online = false;
          await this.unavailable(d, epoch);
        }
        return;
      }
      if (epoch !== this.epoch) return;
      this.inventoryFailures = 0;
      this.inventoryError = '';
      this.inventoryDue = this.now() + INVENTORY_MS;
      const seen = new Set();
      for (const item of result.devices) {
        if (!item || typeof item.deviceId !== 'string' || !item.deviceId) continue;
        const key = item.local ? 'local' : item.deviceId;
        const device = this.devices.get(key) || { key, cursor: null, pages: 0, failures: 0, retryAt: 0 };
        device.name = (item.deviceName || key).slice(0, 128);
        if (item.available === true && !device.online) {
          device.retryAt = 0;
          device.failures = 0;
          device.runtimeDue = 0;
          device.runtimeFailures = 0;
          device.runtimeError = '';
        }
        device.online = item.available === true;
        this.devices.set(key, device);
        seen.add(key);
      }
      for (const [key, device] of this.devices) {
        if (epoch !== this.epoch) return;
        if (!seen.has(key) || !device.online) await this.unavailable(device, epoch);
        if (!seen.has(key)) this.devices.delete(key);
      }
    }

    errorCode(error) {
      const code = error?.code || error?.message;
      return typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(code) ? code : 'HOST_UNAVAILABLE';
    }

    // List one device per cycle, rotating even when a device has more pages.
    // Every fourth page revisits the head to discover newly active sessions.
    async listPage(device, epoch) {
      const head = device.pages > 0 && device.pages % 4 === 0;
      const args = { device: device.key, time_field: 'activity', order: 'desc', limit: PAGE };
      if (!head && device.cursor) args.cursor = device.cursor;
      let group;
      try {
        const result = await this.call('list_sessions', args);
        group = device.key === 'local' ? result : result?.groups?.find(g => g.deviceId === device.key);
        if (result?.ok !== true || group?.ok !== true || !Array.isArray(group.sessions)) {
          throw responseError(group || result);
        }
      } catch (error) {
        if (epoch === this.epoch) {
          device.error = this.errorCode(error);
          device.retryAt = this.now() + backoff(++device.failures);
          await this.unavailable(device, epoch);
        }
        return [];
      }
      if (epoch !== this.epoch) return [];
      device.pages++;
      // Runtime failures on this device have a separate cooldown.
      device.failures = 0;
      device.retryAt = 0;
      device.error = '';
      if (!head) device.cursor = group.hasMore && typeof group.nextCursor === 'string' ? group.nextCursor : null;
      const ids = [];
      for (const item of group.sessions.slice(0, PAGE)) {
        const id = item.id;
        if (typeof id !== 'string' || !id || id.length > 512) continue;
        if (device.key === 'local' ? id.includes('::') : !id.startsWith(device.key + '::')) continue;
        if (item.status !== 'active' || item.hiddenAt) {
          if (id === this.getSelected()) this.retiredSelection = id;
          // Foreground probes can publish a state before discovery creates a row.
          // An offline peer can also reconnect before its queued withdrawals drain.
          if (this.getState(id) !== 'unknown' || this.unavailableRows.has(id)) {
            await this.onSample(id, unknown());
            if (epoch !== this.epoch) return [];
          }
          this.retire(id);
          continue;
        }
        if (id === this.retiredSelection) this.retiredSelection = null;
        const row = this.rows.get(id) || {};
        this.rows.delete(id);
        Object.assign(row, { id, title: String(item.title || id).slice(0, 160), device: device.name, deviceId: device.key });
        this.rows.set(id, row);
        ids.push(id);
      }
      while (this.rows.size > MAX_ROWS) {
        const evict = [...this.rows.keys()].find(id => id !== this.getSelected() && !this.busyTasks.has(id))
          || [...this.rows.keys()].find(id => id !== this.getSelected());
        this.retire(evict);
      }
      return ids;
    }

    async sample(id, epoch) {
      const row = this.rows.get(id);
      const deviceKey = row?.deviceId || (id.includes('::') ? id.split('::')[0] : 'local');
      const device = this.devices.get(deviceKey);
      let snapshot = unknown();
      let sampledTurn;
      const probe = { id, invalid: false };
      this.currentProbe = probe;
      try {
        if (device?.online && device.retryAt <= this.now() && !(device.runtimeDue > this.now())) {
          const result = await this.call('get_session_runtime', { session_id: id });
          if (!result?.ok) throw responseError(result);
          snapshot = project(result, id);
          if (snapshot.state !== 'unknown') {
            sampledTurn = { generation: result.turn_generation,
              startedAtMs: typeof result.started_at === 'string' ? Date.parse(result.started_at) : null };
          }
          device.runtimeFailures = 0;
          device.runtimeError = '';
        }
      } catch (error) {
        if (epoch !== this.epoch || probe.invalid) return;
        const code = this.errorCode(error);
        if (code !== 'NOT_FOUND') {
          device.runtimeError = code;
          device.runtimeFailures = (device.runtimeFailures || 0) + 1;
          device.runtimeDue = this.now() + backoff(device.runtimeFailures);
          await this.unavailable(device, epoch);
        }
      } finally {
        if (this.currentProbe === probe) this.currentProbe = null;
      }
      if (epoch !== this.epoch || probe.invalid) return;
      this.unavailableRows.delete(id);
      await this.onSample(id, snapshot, sampledTurn);
      const busy = !!snapshot.coarseWaitTurn
        || ['running', 'waiting_answer', 'waiting_authorization'].includes(this.getState(id));
      if (busy) this.busyTasks.add(id);
      else this.busyTasks.delete(id);
    }
    async cycle(epoch) {
      await this.discover(epoch);
      if (epoch !== this.epoch) return;
      const sampled = new Set();
      if (this.retiredSelection !== this.getSelected()) this.retiredSelection = null;
      const take = async id => {
        if (!id || id === this.retiredSelection || sampled.has(id) || epoch !== this.epoch) return;
        sampled.add(id);
        await this.sample(id, epoch);
      };
      await take(this.getSelected());
      // Drain stale snapshots gradually even when all devices go offline at once.
      // Selected rows were already handled above and never wait for this backlog.
      for (const id of [...this.unavailableRows].slice(0, PAGE)) {
        if (epoch !== this.epoch) return;
        this.unavailableRows.delete(id);
        await this.onSample(id, unknown());
      }
      const available = [...this.devices.values()].filter(d => d.online && d.retryAt <= this.now() && !(d.runtimeDue > this.now()));
      if (epoch !== this.epoch) return;
      // Probe one previously busy task as well as the selected task and this page.
      // Move it to the tail before probing so every still-busy task gets a turn.
      const busy = this.busyTasks.values().next().value;
      if (busy) {
        this.busyTasks.delete(busy);
        this.busyTasks.add(busy);
        await take(busy);
      }
      if (available.length && epoch === this.epoch) {
        const device = available[this.nextDevice++ % available.length];
        for (const id of await this.listPage(device, epoch)) await take(id);
      }
      // Selection can change while awaiting a host call. Take its current
      // snapshot once without recursively running another full discovery cycle.
      await take(this.getSelected());
      if (epoch !== this.epoch) return;
      const rows = [...this.rows.values()].filter(row => this.devices.get(row.deviceId)?.online)
        .map(({ id, title, device }) => ({ id, title, device }));
      const devices = [...this.devices.values()];
      const error = this.inventoryError || devices.find(d => d.error || d.runtimeError);
      const reason = typeof error === 'string' ? error : error?.error || error?.runtimeError;
      const total = devices.length;
      const online = devices.filter(d => d.online).length;
      const status = `已授权设备 ${total} 台，在线 ${online} 台`
        + (reason ? `；部分状态未知（${reason}）` : '');
      await this.onList(rows, status, { total, online, reason });
    }
  }
  globalThis.HookPoller = HookPoller;
})();
