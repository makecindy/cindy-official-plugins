const tools = {
  artifact: 'Artifact',
  artifact_data: 'ArtifactData',
  artifact_comments: 'ArtifactComments',
};
const writeActions = {
  artifact: new Set(['publish', 'call', 'delete']),
  artifact_data: new Set(['set', 'update', 'delete', 'str_replace', 'batch']),
  artifact_comments: new Set(['reply', 'resolve', 'reopen']),
};
const maxNodeRequestBytes = 256 * 1024;
const argsPartChars = 32 * 1024;
const maxArgsChars = 8 * 1024 * 1024;
let ownerScope;

function getScope() {
  ownerScope ??= (async () => {
    const response = await fetch('/kv');
    if (!response.ok) throw new Error('Could not read plugin storage.');
    const saved = await response.json();
    if (saved.runtimeScope) return saved.runtimeScope;
    const runtimeScope = crypto.randomUUID();
    const written = await fetch('/kv', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...saved, runtimeScope }),
    });
    if (!written.ok) throw new Error('Could not initialize plugin storage.');
    return runtimeScope;
  })().catch(error => {
    ownerScope = undefined;
    throw error;
  });
  return ownerScope;
}

function request(method, params, options = {}) {
  return cindy.node.request({ method, params, ...options });
}

async function stageWriteArgs(params) {
  if (!((params.tool === 'Artifact' && params.args.url && (params.args.action ?? 'publish') === 'publish') ||
        (params.tool === 'ArtifactData' && params.args.action === 'batch'))) return params;
  const requestJson = JSON.stringify(params);
  if (requestJson.length <= maxNodeRequestBytes && new TextEncoder().encode(requestJson).length <= maxNodeRequestBytes) return params;

  const { args, ...call } = params;
  const json = JSON.stringify(args);
  if (json.length > maxArgsChars) throw new Error('This artifact write exceeds the supported input size.');
  const transfer = crypto.randomUUID();
  const parts = Math.ceil(json.length / argsPartChars);
  // Even a part that needs six bytes per character after JSON escaping fits in one Node request.
  try {
    for (let index = 0; index < parts; index++) {
      const content = json.slice(index * argsPartChars, (index + 1) * argsPartChars);
      const result = await request('artifact/args-part', { transfer, session: call.session, index, parts, content });
      if (!result?.ok) throw new Error(result?.message ?? 'Open Artifact could not transfer the write input.');
    }
  } catch (error) {
    // The worker also expires incomplete transfers when the caller goes away.
    void request('artifact/args-discard', { transfer, session: call.session }).catch(() => {});
    throw error;
  }
  return { ...call, argsTransfer: transfer };
}

async function resolveDestination(session) {
  if (typeof session !== 'string' || !session.trim()) return null;
  const target = await cindy.targets.resolve({ session });
  if (target?.kind === 'task' && target.id === session) return { kind: 'task', id: session };
  if (target?.kind === 'bot' && typeof target.id === 'string' && target.id.trim()) {
    return { kind: 'bot', id: target.id };
  }
  return null;
}

async function answerHost({ method, params }) {
  const { id, session, url, text, requestKey } = params;
  let answer = method === 'artifact/wake' ? 'failed' : false;
  try {
    if (method === 'artifact/open') {
      // The Node worker checks the attached task before sending this event.
      if (typeof session === 'string' && session) {
        const opened = await cindy.preview({ url, sessionId: session, reuseExisting: true });
        answer = opened?.ok === true;
      }
    } else if (method === 'artifact/confirm-adopt') {
      const target = await resolveDestination(session);
      if (target) {
        const title = params.title.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim().slice(0, 70) || 'Untitled work';
        const destination = target.kind === 'bot'
          ? `bot ${target.id.replace(/[\p{Cc}\p{Cf}]/gu, ' ').slice(0, 64)}`
          : `task ${session.slice(0, 64)}`;
        const previous = params.owner?.replace(/^cindy:/, '').replace(/[\p{Cc}\p{Cf}]/gu, ' ').slice(0, 64);
        const action = previous ? `Transfer “${title}” from task ${previous} to ${destination}?` : `Adopt “${title}” into ${destination}?`;
        const consent = await cindy.confirm({
          body: `${action} New comments and edit requests will go to that ${target.kind}.`,
          danger: params.owner !== null,
        });
        if (consent?.ok === true && consent.confirmed === true) {
          const current = await resolveDestination(session);
          answer = current?.kind === target.kind && current.id === target.id;
        }
      }
    } else {
      const target = await resolveDestination(session);
      if (target) {
        const result = await cindy.targets.send({
          target, requestKey, text, delivery: 'queue',
        });
        if (result?.accepted === true) answer = 'queued';
      }
    }
  } finally {
    await request('host/complete', { id, answer });
  }
}

cindy.onHostMessage(async msg => {
  if (msg.type === 'event' && msg.name === 'node-notification' &&
      (msg.method === 'artifact/open' || msg.method === 'artifact/wake' || msg.method === 'artifact/confirm-adopt')) {
    await answerHost(msg).catch(() => {});
    return;
  }
  if (msg.type !== 'tool-call' || !Object.hasOwn(tools, msg.tool)) return;
  const { session_context: ctx, ...args } = msg.args ?? {};
  const reply = data => cindy.send({ type: 'tool-result', callId: msg.callId, ...data });
  const cloudPublication = msg.tool === 'artifact' && args.action === 'share' && args.cloud !== undefined;
  const action = msg.tool === 'artifact' ? args.action ?? 'publish' : args.action;
  const statusField = cloudPublication ? 'publicationStatus' :
    writeActions[msg.tool].has(action) ? 'executionStatus' : undefined;
  if (!ctx?.session_id || !ctx.workdir_is_local || !ctx.workdir || ctx.workdir_is_read_only) {
    await reply({
      ok: false, errorCode: 'LOCAL_WORKSPACE_REQUIRED', message: 'Open Artifact needs a writable local task workspace.',
      ...(statusField ? { result: { [statusField]: 'not_executed' } } : {}),
    });
    return;
  }
  const session = ctx.session_id;
  const longWait = msg.tool === 'artifact_comments' && args.action === 'wait';
  const progress = longWait ? setInterval(() => {
    void cindy.send({ type: 'tool-progress', callId: msg.callId }).catch(() => {});
  }, 45000) : undefined;
  let result;
  let forwarded = false;
  try {
    const scope = await getScope();
    const params = await stageWriteArgs({
      scope, session, workspace: ctx.workdir, tool: tools[msg.tool], args, statusField,
    });
    forwarded = true;
    result = await request('artifact/call', params,
      longWait ? { timeoutMs: 120000, maxTotalMs: 630000 } : { timeoutMs: 120000 });
  } catch (error) {
    result = !forwarded && error instanceof Error ? { message: error.message } : null;
  } finally {
    if (progress !== undefined) clearInterval(progress);
  }
  const output = result?.ok ? result.result : undefined;
  const pending = output?.messages ?? result?.data?.messages;
  const feedback = Array.isArray(pending) && pending.length ? { messages: pending } : {};
  if (statusField) {
    const prefix = cloudPublication ? 'ARTIFACT_SHARE' : 'ARTIFACT_WRITE';
    const cloud = output?.cloud;
    const confirmed = output && typeof output === 'object' && !Array.isArray(output) && !output.error &&
      (!cloudPublication || (cloud?.remote === args.cloud && typeof cloud?.view_url === 'string' && cloud.view_url));
    if (confirmed) {
      await reply({ ok: true, result: { ...output, [statusField]: cloudPublication ? 'published' : 'completed' } });
    } else if (!forwarded || result?.data?.[statusField] === 'not_executed' ||
        (!result?.ok && result?.errorCode === 'INVALID_REQUEST')) {
      await reply({
        ok: false, errorCode: `${prefix}_NOT_EXECUTED`,
        message: result?.message ?? (cloudPublication ? 'Open Artifact could not start the cloud publication.' : 'Open Artifact could not start the write.'),
        result: { ...feedback, [statusField]: 'not_executed' },
      });
    } else if (statusField === 'executionStatus' && output?.executionStatus === 'not_executed' &&
        output.error?.code === 'conflict' && output.current) {
      await reply({
        ok: false, errorCode: 'OPEN_ARTIFACT_ERROR', message: output.error.message,
        result: output,
      });
    } else {
      const detail = typeof output?.error === 'string' ? output.error : output?.error?.message ?? result?.message;
      const writeMessage = 'The write may have completed. Check the artifact or the remote before trying again.';
      await reply({
        ok: false, errorCode: `${prefix}_UNKNOWN`,
        message: cloudPublication
          ? 'The artifact may have been published. Check the remote or the Share panel before trying again.'
          : typeof detail === 'string' && detail ? `${detail} ${writeMessage}` : writeMessage,
        result: { ...feedback, [statusField]: 'unknown' },
      });
    }
    return;
  }
  if (!result?.ok) {
    await reply({
      ok: false, errorCode: 'ARTIFACT_CALL_FAILED', message: result?.message ?? 'Open Artifact could not complete the request.',
      ...(feedback.messages ? { result: feedback } : {}),
    });
    return;
  }
  if (output?.error && Object.keys(output).filter(key => key !== 'messages').length === 1) {
    const message = typeof output.error === 'string' ? output.error : output.error.message;
    await reply({ ok: false, errorCode: 'OPEN_ARTIFACT_ERROR', message: message ?? 'Open Artifact rejected the request.', result: output });
    return;
  }
  await reply({ ok: true, result: output });
});
