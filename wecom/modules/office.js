const officeErrors = {
  OFFICE_REQUIRED: '请先在企业微信插件设置中连接已有智能机器人或导入授权链接，没有机器人时可扫码创建。',
  OFFICE_FORBIDDEN: '请在企业微信确认该项权限已授权，并检查组织的使用限制。',
  OFFICE_BUSY: '企业微信暂时限制了请求频率，请稍后再试。',
  OFFICE_UNAVAILABLE: '未取得完整响应。请检查本地进程权限或在插件中测试连接。',
  OFFICE_RESULT_BLOCKED: '企微已返回结果，但其中包含本机连接的凭证，插件已拦截。这不是授权问题，无需重新授权。',
  OFFICE_REJECTED: '企微未接受这次请求。仅凭错误码无法确定具体原因。',
  INVALID_ARGUMENT: '请先用 office_tools 核对工具名称和参数。',
};

async function officeRequest(method, params, callId) {
  let response;
  try {
    response = await cindy.node.request({ method, params, timeoutMs: 29000,
      ...(callId ? { callId, cancelWithCall: true } : {}) });
  } catch { /* Do not include transport exceptions in visible errors. */ }
  if (response?.errorCode === 'PERMISSION_DENIED' && method !== 'mcp/read') {
    throw problem('OFFICE_REQUIRED', officeErrors.OFFICE_REQUIRED, { outcome: 'not_executed' });
  }
  if (!response?.ok || !object(response.result)) throw problem('OFFICE_UNAVAILABLE', officeErrors.OFFICE_UNAVAILABLE);
  return response.result;
}

function officeError(result) {
  const code = Object.hasOwn(officeErrors, result.errorCode) ? result.errorCode : 'OFFICE_UNAVAILABLE';
  const message = code === 'OFFICE_REJECTED' && result.hints?.length
    ? '企微拒绝了这次请求，返回的提示涉及「' + result.hints.join('」、「') + '」。'
    : officeErrors[code];
  return problem(code, message, { outcome: 'not_executed', status: result.status });
}

async function officeAccount() {
  const account = savedPersonal(await readLocal('/kv'));
  if (!account || !hasSecret(await readLocal('/secrets'), slotKey(account.slot))) return null;
  return account;
}

async function officeStatus(callId) {
  const account = await officeAccount();
  if (!account) return { status: 'not_configured' };
  if (await sharedOrgBot(account)) return { status: 'organization_bot', note: ORG_BOT_OFFICE };
  const result = await officeRequest('office/run' + account.slot,
    { binding: account.binding, operation: 'check' }, callId);
  if (result.status === 'connected') return { status: 'connected', modules: OFFICE_MODULES,
    note: '已验证机器人连接。实际可用范围取决于企微授权，目录不代表各项权限均已开通。' };
  return { status: result.errorCode === 'OFFICE_REQUIRED' ? 'authorization_failed' : 'connection_failed' };
}

async function officeProbe(callId) {
  const account = await officeAccount();
  if (!account) return { status: 'not_configured' };
  if (await sharedOrgBot(account)) return { status: 'organization_bot', note: ORG_BOT_OFFICE };
  const result = await officeRequest('office/run' + account.slot,
    { binding: account.binding, operation: 'probe' }, callId);
  if (result.status === 'connected' && Array.isArray(result.capabilities)) {
    return {
      status: 'connected', checkedAt: result.checkedAt,
      ...(result.identity ? { identity: result.identity } : {}),
      capabilities: result.capabilities,
    };
  }
  return { status: result.errorCode === 'OFFICE_REQUIRED' ? 'authorization_failed' : 'connection_failed' };
}

async function officeOperation(operation, input, callId) {
  const listing = operation === 'office_tools';
  const moduleAlias = { drive: 'disk', contacts: 'contact' };
  const params = listing
    ? { operation: 'list', module: moduleAlias[input.module] ?? input.module, tool: input.tool }
    : { operation: 'call', tool: input.tool, arguments: requireObject(input.arguments ?? {}) };
  const write = !listing && OFFICE_WRITES.has(params.tool);
  const known = OFFICE_READS.has(params.tool) || OFFICE_WRITES.has(params.tool);
  if (listing ? !OFFICE_MODULES.includes(params.module) ||
      (params.tool !== undefined && (!known || !params.tool.startsWith(params.module + '/'))) : !known) {
    throw problem('INVALID_ARGUMENT', officeErrors.INVALID_ARGUMENT);
  }
  // Reads mask credentials inside links. Writing that text back would replace the
  // original link in the user's document, so refuse before sending anything.
  if (write && /[?&](?:uaKey|apikey|access_token)=\[redacted\]/i.test(JSON.stringify(params.arguments))) {
    throw problem('INVALID_ARGUMENT', '内容里有读取时被打码的链接凭证，写回会覆盖原链接。请去掉这部分，或请用户在企业微信中修改。');
  }
  if (write && OFFICE_CONFIRM.has(params.tool)) {
    if (input.confirmed !== true) throw problem('CONFIRMATION_REQUIRED', '请先向用户确认具体对象与内容，再传 confirmed: true。');
    params.confirmed = true;
  }
  const account = await officeAccount();
  if (!account) throw problem('OFFICE_REQUIRED', officeErrors.OFFICE_REQUIRED);
  await refuseOrgBot(account);
  try {
    let result = await officeRequest('office/run' + account.slot, { binding: account.binding, ...params }, callId);
    if (result.errorCode === 'OUTCOME_UNKNOWN') throw outcomeUnknown(params.tool);
    if (result.ok === false && result.errorCode) throw officeError(result);
    const chunks = [];
    for (;;) {
      if (!result.ok || typeof result.body !== 'string') throw problem('OFFICE_UNAVAILABLE', officeErrors.OFFICE_UNAVAILABLE);
      chunks.push(result.body);
      if (!result.next) break;
      result = await officeRequest('mcp/read', { next: result.next }, callId);
    }
    const data = jsonBody(chunks.join(''));
    if (data === null) throw problem('OFFICE_UNAVAILABLE', officeErrors.OFFICE_UNAVAILABLE);
    return write ? { outcome: 'executed', result: data } : data;
  } catch (error) {
    if (write && error.outcome !== 'not_executed') throw outcomeUnknown(params.tool);
    throw error;
  }
}
