import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { randomUUID } from 'node:crypto';

const source = file => readFileSync(new URL('../cindy-herdr/' + file, import.meta.url), 'utf8');
const html = source('panel.html');
const tick = () => new Promise(r => setImmediate(r));
class El {
  constructor(tag) { this.tagName = tag.toUpperCase(); this.children = []; this.listeners = {}; this.attrs = {};
    this.className = this.value = this.ownText = ''; this.classList = { toggle() {} }; this.style = {}; }
  set textContent(s) { this.ownText = String(s); this.children = []; }
  get textContent() { return this.ownText + this.children.map(c => c.textContent).join(' '); }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(n => n !== this); this.parent = null; }
  append(...nodes) { for (const n of nodes) { n.remove(); this.children.push(n); n.parent = this; } }
  after(n) { const parent = this.parent; n.remove(); parent.children.splice(parent.children.indexOf(this) + 1, 0, n); n.parent = parent; }
  appendChild(n) { this.append(n); return n; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k]; }
  addEventListener(k, fn) { (this.listeners[k] ||= []).push(fn); }
  emit(k, args = {}) { for (const fn of this.listeners[k] || []) fn({ target: this, preventDefault() {}, ...args }); }
}
const tagged = (n, t) => all(n).filter(v => v.tagName === t.toUpperCase());
const all = n => [n, ...n.children.flatMap(all)];
const css = (n, c) => all(n).filter(v => v.className.split(' ').includes(c));
const profile = (id, status = 'unknown') => ({ id, label: 'Shared label', session: 'session', binding: 'grant-' + id,
  status, watch: { enabled: false, state: 'disabled' } });
const snapshot = (m, terminal = 't1') => ({ machine: m.id, session: m.session, binding: m.binding,
  workspaces: [{ workspace_id: 'w1', label: 'Workspace ' + (m.id || 'local') }],
  tabs: [], panes: [{ pane_id: 'w1:p1', workspace_id: 'w1', terminal_id: terminal, label: 'Pane',
    agent: 'codex', agent_status: 'blocked', title: 'Title' }], agents: [] });

// Run the actual panel.html entry scripts in order; only the host channel, clock and DOM are doubles.
async function mount(locale = 'en') {
  const nodes = {}, pending = [], sent = [], events = new Set(), timers = [];
  for (const match of html.matchAll(/<(\w+)[^>]*\bid="([^"]+)"[^>]*>/g)) {
    const n = nodes['#' + match[2]] = new El(match[1]);
    n.hidden = /\bhidden\b/.test(match[0]);
  }
  const tabs = ['herdr', 'tmux'].map(v => { const b = new El('button'); b.attrs['data-view'] = v; return b; });
  const document = {
    documentElement: new El('html'), querySelector: q => nodes[q] ||= new El('div'),
    querySelectorAll: q => q === '[data-view]' ? tabs : [], createElement: tag => new El(tag),
    createTextNode: s => { const n = new El('text'); n.textContent = s; return n; },
    createDocumentFragment: () => new El('fragment')
  };
  const s = vm.createContext({ document, crypto: { randomUUID }, fetch: async () => ({ json: async () => ({ context: { uiLocale: locale } }) }),
    setInterval: fn => timers.push(fn), setTimeout: () => 0, clearTimeout() {}, BroadcastChannel: class {
      addEventListener(_, fn) { events.add(fn); } removeEventListener(_, fn) { events.delete(fn); }
      postMessage(msg) { pending.push(msg); sent.push(msg); }
    } });
  s.self = s.window = s;
  for (const [, file] of html.matchAll(/<script src="\/([^"]+)"><\/script>/g)) vm.runInContext(source(file), s, { filename: file });
  await tick();
  const req = (action, id) => pending.find(v => v.action === action && (!id || v.machineId === id));
  async function reply(msg, data, code) {
    assert.ok(msg, 'expected a pending request');
    pending.splice(pending.indexOf(msg), 1);
    for (const fn of [...events]) fn({ data: { type: 'panel-response', reqId: msg.reqId, ok: !code,
      machineCode: code, message: code && 'Safe localized advice', data } });
    await tick();
  }
  const sections = () => css(nodes['#machines'], 'machine');
  const click = (row, cls) => css(row, cls)[0].emit('click');
  async function initial(list) {
    await reply(req('state'), snapshot({}));
    await reply(req('machineProfiles'), { machines: list });
  }
  async function load(row, m) {
    click(row, 'machine-heading'); click(row, 'machine-action');
    await reply(req('machineRefresh', m.id), snapshot(m));
  }
  return { s, nodes, sent, pending, timers, tabs, req, reply, sections, click, initial, load };
}

test('local list does not wait for discovery; expanding and timers never start SSH', async () => {
  const t = await mount();
  assert.deepEqual(t.sent.map(r => r.action), ['state', 'machineProfiles']);
  await t.reply(t.req('state'), snapshot({}));
  assert.match(t.nodes['#list'].textContent, /Workspace local/);
  assert.ok(html.indexOf('id="list"') < html.indexOf('id="machines"'));
  const a = profile('a'), b = profile('b');
  await t.reply(t.req('machineProfiles'), { machines: [a, b] });
  const [ra, rb] = t.sections();
  assert.match(ra.textContent, /Shared label · a/);
  assert.match(rb.textContent, /Shared label · b/);
  t.click(ra, 'machine-heading'); t.click(rb, 'machine-heading');
  t.timers[0]();
  await tick();
  assert.equal(t.sent.filter(r => !['machineProfiles','state'].includes(r.action)).length, 0);
  t.click(ra, 'machine-action'); t.click(rb, 'machine-action');
  await t.reply(t.req('machineRefresh', 'b'), snapshot(b));
  assert.match(rb.textContent, /Workspace b/);
  assert.ok(t.req('machineRefresh','a'), 'slow A must not block B');
  assert.equal(css(ra, 'machine-action')[0].disabled, true);
  t.click(ra, 'machine-heading');
  assert.equal(css(ra, 'machine-content')[0].hidden, true);
  assert.equal(css(rb, 'machine-content')[0].hidden, false);
});

test('watch and automation are independent explicit consent; refresh-all skips ungranted and auth-paused', async () => {
  const t = await mount(), a = profile('a'), b = profile('b'), c = profile('c');
  c.watch = { enabled: true, state: 'host_key' };
  await t.initial([a,b,c]); const [row] = t.sections(); t.click(row,'machine-heading');
  const [watch, auto] = tagged(row, 'input');
  watch.checked = true; watch.emit('change');
  const consent = t.req('machineWatchSet');
  assert.equal(consent.machineId, 'a'); assert.equal(consent.sessionId, a.session);
  assert.equal(consent.binding, a.binding); assert.equal(consent.enabled, true); assert.equal(consent.automation, undefined);
  await t.reply(consent, { enabled: true, automation: false, state: 'online' });
  auto.checked = true; auto.emit('change'); assert.equal(t.req('machineWatchSet').automation, true);
  await t.reply(t.req('machineWatchSet'), {enabled:true,automation:true,state:'online'});
  t.nodes['#refresh'].emit('click');
  assert.deepEqual(t.pending.filter(r => r.action === 'machineRefresh').map(v => [v.machineId, v.watchedOnly]), [['a',true]]);
  watch.checked = false; watch.emit('change'); assert.equal(t.req('machineWatchSet').enabled, false);
});

test('remote details have no write controls, same-name local and remote panes cannot share a draft or late read', async () => {
  const t = await mount(), a = profile('a'), b = profile('b');
  await t.initial([a,b]); const [ra, rb] = t.sections();
  css(t.nodes['#list'], 'chip')[0].emit('click');
  const localRead = t.req('read');
  t.nodes['#term-input'].value = 'local-only draft';
  await t.load(ra, a); await t.load(rb, b);
  t.click(ra, 'chip'); const readA = t.req('machineReadPane','a');
  assert.equal(readA.paneId, 'w1:p1'); assert.equal(readA.terminalId, 't1');
  assert.ok(t.nodes['#detail'].hidden && t.nodes['#term-input'].disabled);
  assert.equal(t.nodes['#term-input'].value, '');
  assert.doesNotMatch(html.split('<section id="remote-detail"')[1].split('</section>')[0], /<input|focus-pane|send-keys/);
  for (const key of ['Enter','ArrowUp','Tab','c']) t.nodes['#term-input'].emit('keydown',{key,ctrlKey:key==='c'});
  await tick(); assert.equal(t.sent.filter(r => /send|submit|prompt|focus/.test(r.action)).length, 0);
  t.click(rb, 'chip'); const readB = t.req('machineReadPane','b');
  const screen = (m, text) => ({ machine:m.id, session:m.session, binding:m.binding, pane_id:'w1:p1', terminal_id:'t1', text });
  await t.reply(readB, screen(b,'<b>B fixture</b>'));
  await t.reply(readA, screen(a,'A fixture')); await t.reply(localRead,{text:'L fixture'});
  assert.equal(t.nodes['#remote-output'].textContent,'<b>B fixture</b>'); assert.equal(t.nodes['#remote-output'].children.length,0);
  t.click(rb, 'chip');
  await t.reply(t.req('machineReadPane','b'), screen(a,'wrong machine'));
  assert.match(t.nodes['#remote-output'].textContent, /changed/);
  css(t.nodes['#list'],'chip')[0].emit('click');
  assert.ok(t.nodes['#remote-detail'].hidden && !t.nodes['#term-input'].disabled);
  await t.reply(t.req('read'), { text:'local fixture' }); assert.equal(t.nodes['#detail-body'].textContent,'local fixture');
  assert.equal(t.nodes['#term-input'].value,'');
  t.tabs[1].emit('click'); assert.equal(t.nodes['#machines'].hidden,true); assert.ok(t.req('tmux_state'));
});

test('replaced terminal and rebound/removed profiles retire selections, old screens and in-flight snapshot results', async () => {
  const t = await mount(), a = profile('a');
  await t.initial([a]); const [row] = t.sections(); await t.load(row,a); t.click(row,'chip');
  const oldRead = t.req('machineReadPane');
  t.click(row, 'machine-action'); await t.reply(t.req('machineRefresh'),snapshot(a,'t2'));
  await t.reply(oldRead,{machine:'a',session:a.session,binding:a.binding,pane_id:'w1:p1',terminal_id:'t1',text:'retired'});
  assert.ok(t.nodes['#remote-detail'].hidden); assert.equal(t.nodes['#remote-output'].textContent,'');
  t.click(row, 'machine-action'); const slow = t.req('machineRefresh');
  t.timers[0](); await t.reply(t.req('machineProfiles'),{machines:[{...a,binding:'rebound'}]});
  assert.notEqual(t.sections()[0],row);
  await t.reply(slow,snapshot(a)); assert.doesNotMatch(t.sections()[0].textContent,/Workspace a/);
  t.timers[0](); await t.reply(t.req('machineProfiles'),{machines:[]}); assert.deepEqual(t.sections(),[]);
});

test('offline/cache and diagnostic labels for authentication, host-key and version failure remain per machine', async () => {
  const t = await mount(), a = profile('a');
  await t.initial([a]); const [row] = t.sections(); await t.load(row,a);
  for (const [code, label] of [['MACHINE_OFFLINE','Offline'],['MACHINE_AUTH_REQUIRED','Authentication required'],
    ['MACHINE_HOST_KEY','Verify SSH host key'],['MACHINE_INCOMPATIBLE','Incompatible version']]) {
    t.click(row,'machine-action'); await t.reply(t.req('machineRefresh'), null, code);
    assert.ok(row.textContent.includes(label)); assert.match(row.textContent,/last successful snapshot/);
    assert.match(row.textContent,/Workspace a/); assert.match(row.textContent,/Last updated/);
    assert.match(css(row,'machine-diag')[0].textContent,/Safe localized advice/);
  }
});

for (const lang of ['zh-CN','en','ja','ko']) test('machine UI follows host locale: ' + lang, async () => {
  const t = await mount(lang), a = profile('a');
  await t.initial([a]); const [row] = t.sections();
  const words = t.s.HerdrMachineStrings[lang];
  assert.ok(Object.keys(words).length > 20);
  for (const key of ['local','watch','automation','diagnostics','refresh','unknown','readOnly']) assert.ok(words[key]);
  assert.match(t.nodes['#local-machine'].textContent, new RegExp(words.local));
  assert.ok(row.textContent.includes(words.diagnostics)); assert.ok(row.textContent.includes(words.watch));
});

test('real-time transport is independently opt-in and unavailable bridges never expose a switch', async () => {
  const t = await mount(), a = profile('a'), b = profile('b');
  a.watch = b.watch = { enabled:true, automation:true, state:'online' };
  a.bridgeAvailable = true;
  await t.initial([a,b]);
  const [ra,rb] = t.sections(); t.click(ra,'machine-heading'); t.click(rb,'machine-heading');
  const rt = tagged(ra,'input')[2], blocked = tagged(rb,'input')[2];
  assert.equal(rt.checked,false); assert.equal(rt.parent.hidden,false); assert.equal(blocked.parent.hidden,true);
  assert.equal(t.req('machineWatchSet'),undefined);
  blocked.checked = true; blocked.emit('change'); assert.equal(t.req('machineWatchSet'),undefined);
  rt.checked = true; rt.emit('change');
  const req = t.req('machineWatchSet','a');
  assert.equal(req.enabled,undefined); assert.equal(req.realtime,true); assert.equal(req.automation,undefined);
  await t.reply(req,{enabled:true,realtime:true,automation:true,state:'online',transport:'polling',transportCode:'MACHINE_INCOMPATIBLE'});
  assert.match(css(ra,'machine-diag')[0].textContent,/Snapshot polling/);
  assert.doesNotMatch(css(ra,'machine-diag')[0].textContent,/Live/);
  assert.match(css(ra,'machine-diag')[0].textContent,/Incompatible version/);
});

const watched = (m, version, state = 'online') => ({ ...m, status: state, watch: {
  enabled: true, state, snapshotVersion: version, lastSuccessAt: 1700000000000 + version * 1000
} });
const captured = (m, version, status = 'working', terminal = 't1') => {
  const r = snapshot(m, terminal);
  return { ...r, version, capturedAt: 1700000000000 + version * 1000,
    panes: r.panes.map(p => ({ ...p, agent_status: status })) };
};
async function catalogTick(t, machines) {
  t.timers[0]();
  await tick();
  await t.reply(t.req('machineProfiles'), { machines });
}

test('enabled watch updates pane metadata from cache only, without manual refresh or timestamp inflation', async () => {
  const t = await mount(), a = profile('a'), b = profile('b');
  await t.initial([watched(a, 1), b]);
  assert.equal(t.pending.filter(r => r.action === 'machineCached').length, 1);
  const [row] = t.sections(), request = t.req('machineCached','a');
  assert.equal(request.sessionId, a.session); assert.equal(request.binding, a.binding);
  t.click(row,'machine-heading');
  await t.reply(request, captured(a,1));
  assert.match(row.textContent, /working/);
  const meta = css(row,'machine-meta')[0];
  assert.ok(meta.textContent.includes(new Date(captured(a,1).capturedAt).toLocaleString('en')));
  await catalogTick(t,[watched(a,1),b]); assert.equal(t.req('machineCached'), undefined);
  await catalogTick(t,[watched(a,2),b]);
  assert.match(meta.textContent,/last successful snapshot/);
  await t.reply(t.req('machineCached','a'), captured(a,2,'blocked'));
  assert.match(row.textContent,/blocked/); assert.doesNotMatch(meta.textContent,/last successful snapshot/);
  assert.ok(meta.textContent.includes(new Date(captured(a,2).capturedAt).toLocaleString('en')));
  await catalogTick(t,[watched(a,2,'offline'),b]); assert.match(row.textContent,/Offline/);
  assert.match(meta.textContent,/last successful snapshot/); assert.match(row.textContent,/blocked/);
  assert.equal(t.sent.filter(r => r.action === 'machineRefresh' || r.action === 'machineReadPane').length, 0);
  assert.equal(t.sent.filter(r => r.machineId === 'b').length, 0);
});

test('a late cache cannot replace a manual snapshot, a revoked grant or a different terminal selection', async () => {
  const t = await mount(), a = profile('a');
  await t.initial([watched(a,1)]);
  const [row] = t.sections(), first = t.req('machineCached');
  t.click(row,'machine-heading'); t.click(row,'machine-action');
  await t.reply(t.req('machineRefresh'),captured(a,2,'done'));
  await t.reply(first,captured(a,1,'working'));
  assert.match(row.textContent,/done/); assert.doesNotMatch(row.textContent,/working/);
  t.click(row,'chip');
  const oldRead = t.req('machineReadPane');
  await catalogTick(t,[watched(a,3)]);
  await t.reply(t.req('machineCached'),captured(a,3,'blocked','t2'));
  assert.ok(t.nodes['#remote-detail'].hidden);
  await t.reply(oldRead, { machine:a.id,session:a.session,binding:a.binding,pane_id:'w1:p1',terminal_id:'t1',text:'obsolete' });
  assert.equal(t.nodes['#remote-output'].textContent,'');
  await catalogTick(t,[watched(a,4)]);
  const late = t.req('machineCached');
  await catalogTick(t,[a]);
  await t.reply(late,captured(a,4,'working'));
  assert.match(row.textContent,/blocked/); assert.doesNotMatch(row.textContent,/working/);
  await catalogTick(t,[watched(a,5)]);
  const stale = t.req('machineCached');
  await catalogTick(t,[{...watched(a,6),binding:'new'}]);
  await t.reply(stale,captured(a,5,'working'));
  assert.doesNotMatch(t.sections()[0].textContent,/working/);
});

test('cache misses and malformed/wrong-generation replies retain the original snapshot and do not fall back to SSH', async () => {
  const t = await mount(), a = profile('a');
  await t.initial([watched(a,1)]);
  const [row] = t.sections();
  t.click(row,'machine-heading');
  await t.reply(t.req('machineCached'),captured(a,1,'done'));
  for (const version of [2,3,4]) {
    await catalogTick(t,[watched(a,version)]);
    const value = version === 2 ? null : version === 3 ? { ...captured(a,version), session: 'different' } : captured(a,1);
    await t.reply(t.req('machineCached'),value);
    assert.match(row.textContent,/done/); assert.match(row.textContent,/last successful snapshot/);
  }
  assert.equal(t.sent.filter(r => r.action === 'machineRefresh' || r.action === 'machineReadPane').length, 0);
});

test('catalog outage preserves revocation and blocks all new grants',async()=>{
  const t=await mount(),a=profile('a'),b=profile('b');
  a.watch={enabled:true,automation:true,revision:'R1'};
  await t.initial([a,b]);
  const [first,second]=t.sections();
  t.click(first,'machine-heading');
  t.timers[0]();
  await t.reply(t.req('machineProfiles'),null,'MACHINE_CLI_MISSING');
  const [watch,auto]=tagged(first,'input');
  assert.equal(watch.disabled,false);
  assert.equal(auto.disabled,true);
  assert.equal(tagged(second,'input')[0].disabled,true);
  watch.checked=false;watch.emit('change');
  const q=t.req('machineWatchSet');
  assert.equal(q.enabled,false);
  assert.equal(q.revision,'R1');
  await t.reply(q,{enabled:false,revision:'R2'});
  assert.equal(watch.disabled,true);
  const stop=css(t.nodes['#machines'],'machine-action').at(-1);
  assert.equal(stop.hidden,false);
  stop.emit('click');
  await t.reply(t.req('machineStopAll'),{stopped:true});
});

test('an obsolete panel sends only the changed option and reloads after rejection',async()=>{
  const t=await mount(), a=profile('a');
  a.watch={enabled:true,automation:true,realtime:true,revision:'obsolete'};
  a.bridgeAvailable=true;
  assert.equal(t.req('machineProfiles').visible,true);
  const panelId=t.req('machineProfiles').panelId;
  await t.initial([a]);
  const [row]=t.sections();
  t.click(row,'machine-heading');
  const [watch,auto]=tagged(row,'input');
  auto.checked=false;
  auto.emit('change');
  const req=t.req('machineWatchSet');
  assert.equal(req.revision,'obsolete');
  assert.equal(req.automation,false);
  assert.equal(req.enabled,undefined);
  assert.equal(req.realtime,undefined);
  await t.reply(req,null,'MACHINE_STALE_WATCH');
  await t.reply(t.req('machineProfiles'),{machines:[profile('a')]});
  assert.equal(watch.checked,false);
  assert.equal(auto.parent.hidden,true);
  t.tabs[1].emit('click');
  assert.equal(t.req('machinePresence').visible,false);
  assert.equal(t.req('machinePresence').panelId,panelId);
});
