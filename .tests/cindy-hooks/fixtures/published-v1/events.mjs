// 两种变化都会进入 running。保留变化名称才能区分开始与同轮恢复。
export const changeStates = Object.freeze({
  start: 'running',
  resume: 'running',
  wait_answer: 'waiting_answer',
  wait_authorization: 'waiting_authorization',
  complete: 'completed',
  fail: 'failed',
  cancel: 'cancelled',
});

export const terminalStates = new Set(['completed', 'failed', 'cancelled']);
