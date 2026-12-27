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

// A failed live wake can go to the inbox, a waiting tool or neither. Only the
// daemon knows which happened. Keep this notice independent of message content.
const wakeNotices = {
  'zh-CN': {
    not_sent: '未发起自动唤醒。\n原对话没回应，再提醒查看作品留言。',
    unknown: '无法确认入队。\n请回原对话核对进度，先别重发。',
  },
  en: {
    not_sent: 'The original chat wasn’t woken automatically. If there’s no reply, ask Cindy there to check the artifact’s feedback.',
    unknown: 'We couldn’t confirm your message was queued. Check the original chat before resending.',
  },
  ja: {
    not_sent: '自動呼び出しは行っていません。元の会話で返信がなければ、作品のコメントと依頼の確認を頼んでください。',
    unknown: '依頼がキューに入ったか確認できません。再送する前に元の会話で進捗を確認してください。',
  },
  ko: {
    not_sent: '자동으로 호출하지 않았습니다. 원래 대화에 답변이 없으면 작품의 댓글과 요청을 확인해 달라고 하세요.',
    unknown: '요청이 대기열에 들어갔는지 확인할 수 없습니다. 다시 보내기 전에 원래 대화에서 진행 상황을 확인하세요.',
  },
};

const recentWakeNotices = new Map();
const wakeNoticeWindowMs = 60000;
const maxWakeNotices = 128;

async function showWakeStatus(status, requestKey) {
  if (status !== 'not_sent' && status !== 'unknown') return;
  // The worker hashes the original session into requestKey. Suppress only
  // repeated notices, including replays while the first locale lookup is pending.
  if (typeof requestKey === 'string' && /^open-artifact:[a-f0-9]{64}$/.test(requestKey)) {
    const now = Date.now();
    for (const [key, time] of recentWakeNotices) {
      if (time > now || now - time >= wakeNoticeWindowMs) recentWakeNotices.delete(key);
    }
    const key = `${requestKey}:${status}`;
    if (recentWakeNotices.has(key)) return;
    if (recentWakeNotices.size >= maxWakeNotices) recentWakeNotices.delete(recentWakeNotices.keys().next().value);
    recentWakeNotices.set(key, now);
  }
  let locale;
  try {
    const { context } = await cindy.request({ kind: 'app-context' });
    locale = context?.uiLocale ?? context?.locale;
  } catch { /* Use English when the host language is unavailable. */ }
  const copy = Object.hasOwn(wakeNotices, locale) ? wakeNotices[locale] : wakeNotices.en;
  await cindy.send({ type: 'notify', text: copy[status], tone: 'warning' });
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
  const unsent = params.expiresAt === undefined ? 'failed' : 'not_sent';
  let answer = method === 'artifact/wake' ? unsent : false;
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
      if (target && (params.expiresAt === undefined || Date.now() < params.expiresAt)) {
        answer = 'failed'; // A missing send acknowledgement is inconclusive.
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
  if (msg.type === 'event' && msg.name === 'node-notification') {
    if (msg.method === 'artifact/wake-status') {
      await showWakeStatus(msg.params?.status, msg.params?.requestKey).catch(() => {});
    } else if (msg.method === 'artifact/open' || msg.method === 'artifact/wake' || msg.method === 'artifact/confirm-adopt') {
      await answerHost(msg).catch(() => {});
    }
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
