import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { buffer } from 'node:stream/consumers';
import { changeStates } from './events.mjs';

const states = new Set(['unknown', ...Object.values(changeStates)]);
const unknown = { turnId: null, state: 'unknown' };

function positiveInteger(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function nonemptyString(value) {
  return typeof value === 'string' && value.length > 0;
}

function validate(event) {
  if (event?.v !== 1) {
    throw new Error('通知的 v 必须为数值 1');
  }
  if (event.hook_event_name === 'SelectedSessionChanged') {
    if (event.kind !== 'snapshot' || !positiveInteger(event.selectionSeq)) {
      throw new Error('选中会话通知需要快照和正整数 selectionSeq');
    }
    if (event.session_id === null) {
      if (['revision', 'turnId', 'state', 'change'].some(key => Object.hasOwn(event, key))) {
        throw new Error('清空选择时须省略 revision、turnId、state 和 change');
      }
      return;
    }
  } else if (event.hook_event_name !== 'TaskStateChanged') {
    throw new Error('未知通知类型');
  }
  if (!nonemptyString(event.session_id) || !positiveInteger(event.revision)) {
    throw new Error('任务需要非空 session_id 和正整数 revision');
  }
  if (!states.has(event.state) ||
      (event.state === 'unknown' ? event.turnId !== null : !nonemptyString(event.turnId))) {
    throw new Error('state 或 turnId 无效');
  }
  if (event.kind === 'snapshot' && !Object.hasOwn(event, 'change')) return;
  if (event.kind === 'change' && typeof event.change === 'string' &&
      Object.hasOwn(changeStates, event.change) && changeStates[event.change] === event.state) return;
  throw new Error('kind、change 与 state 不匹配');
}

async function loadState(path) {
  try {
    const saved = JSON.parse(await readFile(path, 'utf8'));
    return { ...saved, sessions: new Map(saved.sessions) };
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return { selectedSessionId: null, selectionSeq: 0, sessions: new Map() };
  }
}

// 模拟宿主逐条调用本命令。临时文件与目标同目录，替换前保持上次完整状态。
async function saveState(path, state) {
  const temporary = path + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temporary, JSON.stringify({ ...state, sessions: [...state.sessions] }), {
      flag: 'wx',
    });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

function applyEvent(state, event) {
  if (event.hook_event_name === 'SelectedSessionChanged') {
    if (event.selectionSeq <= state.selectionSeq) return null;
    state.selectedSessionId = event.session_id;
    state.selectionSeq = event.selectionSeq;
    if (event.session_id === null) return null;
  }
  const previous = state.sessions.get(event.session_id);
  const lastRevision = previous?.revision ?? 0;
  const { revision, turnId } = event;
  const repairsGap = event.kind === 'snapshot' && previous?.needsSnapshot;
  if (revision < lastRevision || (revision === lastRevision && !repairsGap)) return null;

  if (event.kind === 'change' && (previous?.needsSnapshot || revision !== lastRevision + 1)) {
    // 记住已见的最高版本，避免用更旧的快照拼出一个过期的前台状态。
    state.sessions.set(event.session_id, { revision, view: unknown, needsSnapshot: true });
    return null;
  }
  const view = { turnId, state: event.state };
  state.sessions.set(event.session_id, { revision, view, needsSnapshot: false });
  if (event.kind === 'snapshot') return null;
  if (turnId === previous?.view.turnId && view.state === previous.view.state) return null;
  return event.change;
}

async function main() {
  const path = process.argv[2];
  if (!path) throw new Error('用法：node receiver.mjs <状态文件>');
  const input = await buffer(process.stdin);
  const event = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(input));
  validate(event);
  const state = await loadState(path);
  const action = applyEvent(state, event);
  await saveState(path, state);
  const confirmedEmpty = state.selectionSeq > 0 && state.selectedSessionId === null;
  const view = confirmedEmpty ? null : (state.sessions.get(state.selectedSessionId)?.view ?? unknown);
  console.log(JSON.stringify({
    hook_event_name: event.hook_event_name,
    session_id: event.session_id,
    selected_session_id: state.selectedSessionId,
    view, action,
  }));
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
