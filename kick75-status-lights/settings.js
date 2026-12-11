'use strict';

const STRINGS = {
  'zh-CN': {
    enable: '启用键盘灯效提醒',
    waiting: '等待确认颜色',
    running: '运行中颜色',
    done: '完成颜色',
    error: '出错颜色',
    hold: '完成保持',
    seconds: '秒',
    brightness: '亮度',
    save: '保存',
    test: '试灯',
    saving: '保存中…',
    saved: '已保存，立即生效',
    saveFailed: '保存失败',
    testSent: '已发送试灯请求',
    hint: '灯效：等待确认=青色常亮，运行中=橙色闪烁，完成=绿色慢呼吸，出错=常亮。需要 USB 有线连接，并退出 NuPhyIO。'
  },
  en: {
    enable: 'Enable keyboard light alerts',
    waiting: 'Waiting color',
    running: 'Running color',
    done: 'Done color',
    error: 'Error color',
    hold: 'Done hold',
    seconds: 's',
    brightness: 'Brightness',
    save: 'Save',
    test: 'Test',
    saving: 'Saving…',
    saved: 'Saved and applied',
    saveFailed: 'Save failed',
    testSent: 'Test requested',
    hint: 'Effects: waiting = solid cyan, running = orange blink, done = slow green breathing, error = solid. Requires a USB data connection and NuPhyIO closed.'
  },
  ja: {
    enable: 'キーボードライト通知を有効にする',
    waiting: '確認待ちの色',
    running: '実行中の色',
    done: '完了の色',
    error: 'エラーの色',
    hold: '完了表示の保持',
    seconds: '秒',
    brightness: '明るさ',
    save: '保存',
    test: 'テスト',
    saving: '保存中…',
    saved: '保存して反映しました',
    saveFailed: '保存に失敗しました',
    testSent: 'テストを送信しました',
    hint: '効果：確認待ち＝水色で点灯、実行中＝オレンジの点滅、完了＝緑のゆっくりした呼吸、エラー＝点灯。USB データ接続が必要で、NuPhyIO は終了してください。'
  },
  ko: {
    enable: '키보드 조명 알림 사용',
    waiting: '확인 대기 색상',
    running: '실행 중 색상',
    done: '완료 색상',
    error: '오류 색상',
    hold: '완료 유지',
    seconds: '초',
    brightness: '밝기',
    save: '저장',
    test: '테스트',
    saving: '저장 중…',
    saved: '저장되어 적용되었습니다',
    saveFailed: '저장 실패',
    testSent: '테스트를 요청했습니다',
    hint: '효과: 확인 대기=청록색 점등, 실행 중=주황색 점멸, 완료=초록색 느린 호흡, 오류=점등. USB 데이터 연결이 필요하며 NuPhyIO를 종료하세요.'
  }
};

const DEFAULTS = {
  enabled: true,
  waiting: '#24aad3',
  running: '#e27513',
  done: '#44ae57',
  error: '#ff0000',
  holdSeconds: 10,
  brightness: 100
};

const $ = (selector) => document.querySelector(selector);
const channel = new BroadcastChannel('kick75-status-lights');
let strings = STRINGS.en;

function applyLocale(locale) {
  strings = STRINGS[locale] || STRINGS.en;
  document.documentElement.lang = STRINGS[locale] ? locale : 'en';
  for (const node of document.querySelectorAll('[data-i18n]')) {
    const key = node.getAttribute('data-i18n');
    if (strings[key]) node.textContent = strings[key];
  }
}

function toHexColor(value, fallback) {
  const text = String(value || '').trim();
  return /^#[0-9a-f]{6}$/i.test(text) ? text.toLowerCase() : fallback;
}

function toNumber(value, fallback, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.round(number)));
}

function readForm() {
  return {
    enabled: $('#enabled').checked,
    waiting: toHexColor($('#waiting').value, DEFAULTS.waiting),
    running: toHexColor($('#running').value, DEFAULTS.running),
    done: toHexColor($('#done').value, DEFAULTS.done),
    error: toHexColor($('#error').value, DEFAULTS.error),
    holdSeconds: toNumber($('#holdSeconds').value, DEFAULTS.holdSeconds, 3, 60),
    brightness: toNumber($('#brightness').value, DEFAULTS.brightness, 10, 100)
  };
}

function fillForm(config) {
  const merged = Object.assign({}, DEFAULTS, config || {});
  $('#enabled').checked = merged.enabled !== false;
  $('#waiting').value = toHexColor(merged.waiting, DEFAULTS.waiting);
  $('#running').value = toHexColor(merged.running, DEFAULTS.running);
  $('#done').value = toHexColor(merged.done, DEFAULTS.done);
  $('#error').value = toHexColor(merged.error, DEFAULTS.error);
  $('#holdSeconds').value = toNumber(merged.holdSeconds, DEFAULTS.holdSeconds, 3, 60);
  $('#brightness').value = toNumber(merged.brightness, DEFAULTS.brightness, 10, 100);
  $('#brightnessValue').textContent = $('#brightness').value + '%';
}

fetch('/app-context')
  .then((response) => response.json())
  .then((context) => applyLocale(context && context.context && context.context.locale))
  .catch(() => applyLocale('en'));

fetch('/kv')
  .then((response) => response.json())
  .then((config) => fillForm(config))
  .catch(() => fillForm(DEFAULTS));

$('#brightness').addEventListener('input', () => {
  $('#brightnessValue').textContent = $('#brightness').value + '%';
});

$('#save').onclick = async () => {
  const config = readForm();
  $('#status').textContent = strings.saving;
  const response = await fetch('/kv', { method: 'PUT', body: JSON.stringify(config) });
  if (!response.ok) {
    $('#status').textContent = strings.saveFailed + ' (' + response.status + ')';
    return;
  }
  $('#status').textContent = strings.saved;
  channel.postMessage({ type: 'settings-changed' });
};

$('#test').onclick = () => {
  $('#status').textContent = strings.testSent;
  channel.postMessage({ type: 'test' });
};

channel.onmessage = (event) => {
  if (event.data && event.data.type === 'locale') applyLocale(event.data.locale);
};
