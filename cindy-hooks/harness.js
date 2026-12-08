// Only bounded lifecycle metadata crosses the local command boundary.
(() => {
  const fields = {
    'did-session-created': [], 'did-session-archived': [], 'did-session-switched': [],
    'did-turn-start': ['model'], 'did-turn-end': ['model', 'durationMs', 'endReason'],
    'did-thinking-start': ['blockId'], 'did-thinking-end': ['blockId'],
    'did-approval-start': ['requestId'], 'did-approval-end': ['requestId'],
    'did-user-input-start': ['requestId'], 'did-user-input-end': ['requestId'],
    'did-message-created': ['messageId', 'role', 'createdAt'],
  };
  const recovery = {
    'claude-code': { PreCompact: ['trigger'], PostCompact: ['trigger'], Stop: ['stop_hook_active'], StopFailure: ['error'] },
    codex: { contextCompaction: [], 'turn/completed': ['status'], error: ['willRetry'] },
    pi: { auto_retry_start: ['attempt'], auto_retry_end: ['success'], compaction_start: [],
      compaction_end: ['aborted'], agent_settled: ['aborted'] },
  };
  const toolEvents = new Set(['tool_use', 'tool_result', 'tool_result_full', 'agent_task_update', 'error']);
  function pick(data, keys) {
    const meta = {};
    for (const key of keys) {
      const value = data?.[key];
      if (typeof value === 'string' && value.length <= 256) meta[key] = value;
      if (typeof value === 'boolean' || Number.isFinite(value)) meta[key] = value;
    }
    return meta;
  }

  globalThis.harnessPacket = ({ name, seq, data }) => {
    if (typeof name !== 'string' || typeof data?.sessionId !== 'string' || !data.sessionId || data.sessionId.length > 512) return null;
    let event = name;
    let meta;
    let source;
    if (name === 'did-native-recovery') {
      source = data.engine === 'cc' ? 'claude-code' : data.engine;
      if (typeof source !== 'string' || !Object.hasOwn(recovery, source) ||
          typeof data.nativeEvent !== 'string' || !Object.hasOwn(recovery[source], data.nativeEvent)) return null;
      event = data.nativeEvent;
      meta = pick(data.metadata, recovery[source][event]);
    } else if (name === 'did-task-state-changed') {
      meta = pick(data.state, ['status', 'changedAtMs']);
      if (data.state?.activity === null) meta.activity = null;
      else if (data.state?.activity) meta.activity = pick(data.state.activity,
        ['phase', 'turnGeneration', 'interactionKind', 'recordStatus', 'currentTurnActive', 'workingPhase',
         'startedAtMs', 'lastActivityAtMs', 'attention', 'gracefulStopState', 'source']);
    } else if (name === 'did-tool-execution') {
      if (!toolEvents.has(data.eventType)) return null;
      source = data.source;
      event = data.eventType;
      meta = pick(data.payload, ['toolName', 'toolUseId', 'isError', 'taskId', 'parentToolUseId', 'status']);
      const ids = data.payload?.toolUseIds;
      if (Array.isArray(ids)) {
        meta.toolUseIds = ids.slice(0, 8).filter(id => typeof id === 'string' && id.length <= 128);
        if (meta.toolUseIds.length !== ids.length) meta.truncated = true;
      }
      if (data.truncated === true) meta.truncated = true;
    } else {
      if (!Object.hasOwn(fields, name)) return null;
      source = data.agent;
      meta = pick(data, fields[name]);
      if (name === 'did-turn-end' && data.usage) {
        meta.usage = pick(data.usage, ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheCreationTokens']);
      }
    }
    const engine = source === 'cc' ? 'claude-code' : source;
    return { v: 1, hook_event_name: 'HarnessEvent', kind: 'observation', session_id: data.sessionId,
      seq, hostEvent: name, event, ...(typeof engine === 'string' && Object.hasOwn(recovery, engine) ? { engine } : {}), metadata: meta };
  };
})();
