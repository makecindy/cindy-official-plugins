import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

const root = path.resolve(import.meta.dirname, '..', '..');
const settingsSource = fs.readFileSync(path.join(root, 'kiro-acp', 'settings.js'), 'utf8');
const settingsHtml = fs.readFileSync(path.join(root, 'kiro-acp', 'settings.html'), 'utf8');

function tick(ms = 0) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeFakeElement(id) {
  return {
    id,
    _textContent: '',
    children: [],
    hidden: false,
    disabled: false,
    value: '',
    className: '',
    style: {},
    attrs: {},
    listeners: {},
    scrollTop: 0,
    scrollHeight: 0,
    clientHeight: 0,
    get textContent() { return this._textContent + this.children.map((child) => child.textContent).join(''); },
    set textContent(value) { this._textContent = String(value); this.children = []; },
    appendChild(child) { this.children.push(child); return child; },
    setAttribute(name, value) { this.attrs[name] = String(value); },
    removeAttribute(name) { delete this.attrs[name]; },
    getAttribute(name) { return this.attrs[name]; },
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
    trigger(type) {
      for (const fn of this.listeners[type] || []) fn({ preventDefault() {}, target: this });
    },
  };
}

function makeChannelClass(posted) {
  const instances = [];
  class FakeChannel {
    constructor(name) {
      this.name = name;
      this.posted = [];
      this.onmessage = null;
      instances.push(this);
    }
    postMessage(message) {
      this.posted.push(message);
      posted.push(message);
      if (message.type === 'detect-request') {
        setTimeout(() => {
          this.deliver({ type: 'detect-ack', reqId: message.reqId });
          this.deliver({
            type: 'detect-result',
            reqId: message.reqId,
            snapshot: {
              ok: true,
              result: { installed: false, available: false },
              modelsCount: 0,
              modelsState: 'idle',
              engineMode: 'auto',
            },
          });
        }, 1);
      }
    }
    deliver(message) { if (typeof this.onmessage === 'function') this.onmessage({ data: message }); }
  }
  return { FakeChannel, instances };
}

async function loadSettings({ hostLocale = 'en', contextKey = 'uiLocale' } = {}) {
  const ids = [...settingsHtml.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]);
  const elements = {};
  for (const id of ids) elements[id] = makeFakeElement(id);
  const posted = [];
  const fetchCalls = [];
  const hostListeners = [];
  const requestKinds = [];
  const { FakeChannel, instances } = makeChannelClass(posted);
  const context = { [contextKey]: hostLocale };
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Promise,
    Object,
    Array,
    String,
    Boolean,
    Number,
    Math,
    JSON,
    Error,
    crypto: { randomUUID: () => 'req-' + Math.random().toString(16).slice(2) },
    document: {
      documentElement: { lang: '' },
      activeElement: null,
      getElementById: (id) => elements[id] || null,
      createElement: (tag) => makeFakeElement(tag),
    },
    fetch: (url) => {
      fetchCalls.push(url);
      if (url === '/harnesses/open-settings') return Promise.resolve({ ok: false, status: 405 });
      return Promise.resolve({ ok: true, status: 200 });
    },
    cindy: {
      request: (request) => {
        requestKinds.push(request && request.kind);
        return Promise.resolve({ ok: true, context: { ...context } });
      },
      onHostMessage: (fn) => hostListeners.push(fn),
    },
    BroadcastChannel: FakeChannel,
  };
  vm.runInNewContext(settingsSource, sandbox, { filename: 'settings.js' });
  await tick(30);
  const channel = instances[0];
  return {
    elements,
    posted,
    fetchCalls,
    hostListeners,
    requestKinds,
    channel,
    setHostLocale: (next) => { context[contextKey] = next; },
    documentLang: () => sandbox.document.documentElement.lang,
    selectLanguage(value) {
      elements['language-select'].value = value;
      elements['language-select'].trigger('change');
    },
  };
}

test('settings language preview follows host locale and defaults to Auto', async () => {
  const ui = await loadSettings({ hostLocale: 'zh-CN' });
  const el = ui.elements;
  assert.equal(el['language-select'].value, 'auto');
  assert.equal(ui.documentLang(), 'zh-CN');
  assert.equal(el['language-label'].textContent, '语言');
  assert.equal(el['language-option-auto'].textContent, '自动');
  assert.equal(el['language-option-zh-cn'].textContent, '中文');
  assert.equal(el['language-option-en'].textContent, 'EN');
  assert.equal(el['language-option-ja'].textContent, '日本語');
  assert.equal(el['language-option-ko'].textContent, '한국어');
  assert.equal(el['cli-title'].textContent, 'CLI 更新');
});

test('settings language preview switches in memory and reverts to the host locale on Auto or reopen', async () => {
  const ui = await loadSettings({ hostLocale: 'zh-CN' });
  const el = ui.elements;
  const postedBefore = ui.posted.length;
  const fetchBefore = ui.fetchCalls.length;
  const requestsBefore = ui.requestKinds.length;

  ui.selectLanguage('en');
  assert.equal(el['language-select'].value, 'en');
  assert.equal(ui.documentLang(), 'en');
  assert.equal(el['language-label'].textContent, 'Language');
  assert.equal(el['language-option-auto'].textContent, 'Auto');
  assert.equal(el['cli-title'].textContent, 'CLI updates');
  assert.equal(el['path-title'].textContent, 'Kiro CLI location');
  await tick(5);
  assert.equal(ui.posted.length, postedBefore, 'switching preview must not send channel requests');
  assert.equal(ui.fetchCalls.length, fetchBefore, 'switching preview must not call a persistence endpoint');
  assert.equal(ui.requestKinds.length, requestsBefore, 'switching preview must not change the host language');

  ui.selectLanguage('ja');
  assert.equal(ui.documentLang(), 'ja');
  assert.equal(el['language-label'].textContent, '言語');
  assert.equal(el['language-option-auto'].textContent, '自動');
  assert.equal(el['cli-title'].textContent, 'CLI の更新');

  ui.selectLanguage('ko');
  assert.equal(ui.documentLang(), 'ko');
  assert.equal(el['language-label'].textContent, '언어');
  assert.equal(el['language-option-auto'].textContent, '자동');
  assert.equal(el['cli-title'].textContent, 'CLI 업데이트');

  ui.selectLanguage('auto');
  assert.equal(el['language-select'].value, 'auto');
  assert.equal(ui.documentLang(), 'zh-CN');
  assert.equal(el['language-label'].textContent, '语言');
  assert.equal(el['cli-title'].textContent, 'CLI 更新');

  // Auto follows later host language changes.
  ui.setHostLocale('ja');
  ui.hostListeners[0]({ type: 'host-context-changed' });
  await tick(10);
  assert.equal(ui.documentLang(), 'ja');
  assert.equal(el['cli-title'].textContent, 'CLI の更新');

  // A manual preview stays selected across host changes; returning to Auto follows the latest host.
  ui.selectLanguage('en');
  ui.setHostLocale('ko');
  ui.hostListeners[0]({ type: 'host-context-changed' });
  await tick(10);
  assert.equal(ui.documentLang(), 'en');
  assert.equal(el['cli-title'].textContent, 'CLI updates');
  ui.selectLanguage('auto');
  assert.equal(ui.documentLang(), 'ko');
  assert.equal(el['cli-title'].textContent, 'CLI 업데이트');

  // Reopening the page starts from Auto again and follows the current host language.
  const reopened = await loadSettings({ hostLocale: 'zh-CN' });
  assert.equal(reopened.elements['language-select'].value, 'auto');
  assert.equal(reopened.documentLang(), 'zh-CN');
  assert.equal(reopened.elements['cli-title'].textContent, 'CLI 更新');
});

test('settings language preview covers all four COPY dictionaries and falls back to English for unknown locales', async () => {
  const expected = {
    en: ['Language', 'Auto', 'CLI updates'],
    'zh-CN': ['语言', '自动', 'CLI 更新'],
    ja: ['言語', '自動', 'CLI の更新'],
    ko: ['언어', '자동', 'CLI 업데이트'],
  };
  for (const [locale, [label, auto, cliTitle]] of Object.entries(expected)) {
    const ui = await loadSettings({ hostLocale: locale });
    assert.equal(ui.elements['language-label'].textContent, label, `${locale} label`);
    assert.equal(ui.elements['language-option-auto'].textContent, auto, `${locale} auto`);
    assert.equal(ui.elements['cli-title'].textContent, cliTitle, `${locale} CLI title`);
    assert.equal(ui.documentLang(), locale);
  }
  const fallback = await loadSettings({ hostLocale: 'zh-TW' });
  assert.equal(fallback.documentLang(), 'en');
  assert.equal(fallback.elements['language-select'].value, 'auto');
  assert.equal(fallback.elements['cli-title'].textContent, 'CLI updates');
});

test('settings language preview preserves an unsaved custom path draft', async () => {
  const ui = await loadSettings({ hostLocale: 'zh-CN' });
  const el = ui.elements;
  ui.channel.deliver({
    type: 'snapshot-updated',
    snapshot: {
      ok: true,
      result: { installed: true, available: false, source: 'chosen', path: '/opt/old/kiro-cli' },
      engineMode: 'auto',
    },
  });
  assert.equal(el['path-input'].value, '/opt/old/kiro-cli');

  el['path-input'].value = '/opt/draft/kiro-cli';
  ui.selectLanguage('en');
  assert.equal(el['path-title'].textContent, 'Kiro CLI location');
  assert.equal(el['path-input'].value, '/opt/draft/kiro-cli');

  ui.selectLanguage('auto');
  ui.setHostLocale('ja');
  ui.hostListeners[0]({ type: 'host-context-changed' });
  await tick(10);
  assert.equal(el['path-title'].textContent, 'Kiro CLI の場所');
  assert.equal(el['path-input'].value, '/opt/draft/kiro-cli');
});

test('settings language preview re-renders operation feedback in the new language', async () => {
  const ui = await loadSettings({ hostLocale: 'zh-CN' });
  const el = ui.elements;

  el['path-input'].value = '/missing/kiro-cli';
  el['path-form'].trigger('submit');
  await tick(5);
  const pathRequest = ui.posted.filter((message) => message.type === 'path-request').at(-1);
  assert.ok(pathRequest);
  ui.channel.deliver({ type: 'path-ack', reqId: pathRequest.reqId });
  ui.channel.deliver({
    type: 'path-result',
    reqId: pathRequest.reqId,
    result: { ok: false, error: 'not-found', detail: '/missing/kiro-cli' },
  });
  await tick(5);
  assert.equal(el['path-feedback'].textContent, '该路径下未找到文件。 (/missing/kiro-cli)');
  ui.selectLanguage('en');
  assert.equal(el['path-feedback'].textContent, 'No file was found at that path. (/missing/kiro-cli)');

  el['engine-select'].value = 'v3';
  el['engine-select'].trigger('change');
  await tick(5);
  const engineRequest = ui.posted.filter((message) => message.type === 'engine-mode-request').at(-1);
  assert.ok(engineRequest);
  ui.channel.deliver({ type: 'engine-mode-ack', reqId: engineRequest.reqId });
  ui.channel.deliver({
    type: 'engine-mode-result',
    reqId: engineRequest.reqId,
    result: { ok: true, mode: 'v3' },
  });
  await tick(5);
  assert.equal(el['engine-feedback'].textContent, 'Saved. New tasks will use this mode.');
  ui.selectLanguage('ja');
  assert.equal(el['engine-feedback'].textContent, '保存しました。新しいタスクはこのモードを使用します。');
});

test('settings language preview is memory-only and never reads browser or system language', () => {
  assert.doesNotMatch(settingsHtml, /<script(?![^>]*\bsrc=)[^>]*>/i);
  assert.doesNotMatch(settingsHtml, /\son[a-z]+\s*=/i);
  assert.doesNotMatch(settingsSource, /\blocalStorage\b|\bsessionStorage\b|\bindexedDB\b/);
  assert.doesNotMatch(settingsSource, /\bnavigator\.(?:language|languages)\b/);
  assert.match(settingsSource, /var previewLocale = 'auto';/);
});
