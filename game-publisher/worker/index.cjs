'use strict';
if (['__taptap_confirm_publish', '__taptap_cli', '__taptap_quality'].includes(process.argv[2])) {
  require('./play/worker.cjs');
  return;
}
const readline = require('node:readline');
const { Service } = require('./service.cjs');
const studio = require('./play/worker.cjs');

const service = new Service();
const sessionUI = require('./red-session.cjs');
service.red.onSessionLogin=params=>reply({method:'red.session.login',params});
const itch = new (require('./itch-session.cjs').ItchSession)(service);
itch.notify=params=>reply({method:'itch.session.login',params});
const methods = {
  itchListing:p=>itch.workbench(p),
  itchPage:p=>itch.openWithListing(p),
  itchMaterial:p=>itch.material(p),
  itchRetake:p=>itch.retake(p),
  itchState:p=>itch.state(p),
  itchRemote:p=>itch.remote(p),
  itchConnect:p=>itch.connect(p),
  itchCancel:p=>itch.cancel(p),
  itchReceipt:p=>itch.receipt(p),
  itchPrepare:p=>itch.prepare(p),
  itchStart:p=>itch.start(p),
  itchExport:p=>{itch.get(p,true);return service.exportPackage(p.session,'itch',p.gameKey);},
  itchResolve:p=>{
    const {g}=itch.get(p,true);
    const a=service.attempts(g,'itch').at(-1);
    if (!a || a.id!==p.attemptId || a.state!=='unknown') return {ok:false};
    return service.resolveUnknown(p.session,'itch',p.succeeded===true);
  },
  redLoginReceipt: p => service.red.loginReceipt(p),
  redPage: p => sessionUI.open(service,p),
  redResume: p => service.red.connect({...p,resume:true}),
  redImage: p => sessionUI.artwork(service,p),
  redSave: p => sessionUI.save(service,p),
  redDisable: p => service.red.disable(p),
  redConnect: p => service.red.connect(p),
  redPoll: p => service.red.poll(p),
  redForm: p => service.red.form(p),
  redDraft: p => service.red.saveDraft(p),
  redReviewStatus: p => service.red.reviewStatus(p),
  redPrepare: p => service.red.prepare(p),
  redRetry: p => service.red.retry(p),
  redStart: p => service.red.start(p),
  redResult: p => service.red.result(p),
  state: async (p) => {
    const res = await service.state(p.session, {
      refresh: Boolean(p.refresh),
      wait: Boolean(p.wait),
      ...(typeof p.waitMs === 'number' ? { waitMs: p.waitMs } : {}),
      ...(p.platform ? { platform: p.platform } : {}),
    });
    const platform=res?.platforms?.find(x=>x.id==='itch');
    if(platform && !platform.needsTool && !platform.workId && platform.next?.task==='itch'){
      const hint=itch.connectionHint(p.session,res.game?.key);
      if(hint)Object.assign(platform,hint);
    }
    if (p.cardId && res && typeof res === 'object') {
      const tracked = service.trackSessionCard(p.session, p.cardId, p.preview || 'original');
      res.prevCardId = tracked.prev;
      res.prevCardIds = tracked.prevList;
    }
    return res;
  },
  bind: (p) => {
    const g = service.bind(p.session, p.dir);
    const tracked = p.cardId ? service.trackSessionCard(p.session, p.cardId, p.preview || 'original') : null;
    return { key:g.key, dir: g.dir, title: service.title(g), ...(tracked ? { prevCardId: tracked.prev, prevCardIds: tracked.prevList } : {}) };
  },
  sample: (p) => {
    const g = service.useSample(p.session);
    const tracked = p.cardId ? service.trackSessionCard(p.session, p.cardId, p.preview || 'original') : null;
    return { key:g.key, dir: g.dir, title: service.title(g), ...(tracked ? { prevCardId: tracked.prev, prevCardIds: tracked.prevList } : {}) };
  },
  check: async (p) => {
    const res = service.check(p.session, p.platform, { target: p.target });
    if (p.platform === 'taptap' && typeof p.guideTopic === 'string' && p.guideTopic.trim()) {
      const topic = p.guideTopic.trim();
      try {
        const guide = await service.playGuide(p.session, topic);
        return { ...res, officialGuide: guide.text.slice(0, 24000), guideTopic: guide.topic || topic };
      } catch (err) {
        return { ...res, guideTopic: topic, guideError: err.message || '读取指南失败，可尝试 guideTopic="topics" 查看可用主题。' };
      }
    }
    return res;
  },
  build: (p) => service.build(p.session, p.platform, p.gameKey, { target: p.target }),
  prepare: (p) => service.prepareAction(p.session, p.platform, p.step, p.gameKey),
  run: (p) => service.runAction(p.session, p.ticket, { openBrowser: Boolean(p.openBrowser) }),
  resolve: (p) => service.resolveUnknown(p.session, p.platform, p.succeeded === true, p.gameKey),
  follow: (p) => service.followUp(p.session, p.platform),
  releasePoster: (p) => service.releasePoster(p.session, p),
  platformStatus: (p) => service.platformStatus(p.session, p.platform, p.gameKey),
  douyinStyleCheck: (p) => service.douyinStyleCheck(p.session, p),
  bilibiliCloud: (p) => service.bilibiliCloud(p.session, { refresh: p.refresh === true }),
  logout: (p) => service.logoutPlatform(p.session, p.platform),
  export: (p) => service.exportPackage(p.session, p.platform, p.gameKey, p.digest),
  reveal: (p) => service.reveal(p.session, p.platform),
  settings: (p) => service.saveSettings(p.session, p.platform, p.values),
  prompt: (p) => ({ text: service.prompt(p.session, p.platform, p.task, p.issues) }),
  switch: (p) => service.switchGame(p.session, p.key),
  applyPlayCover: (p) => service.applyPlayCover(p.session,p.gameKey,p.image),
  xhsCapabilities: (p) => service.xhsCapabilities(p.session,p.gameKey),
  materials: (p) => service.materials(p.session,p),
  thumb: (p) => service.saveThumb(p.session, p.image),
  data: (p) => service.data(p.session, {
    platform: p.platform, days: p.days, workId: p.workId, gameKey: p.gameKey, report: p.report,
    listWorks: p.listWorks === true, page: p.page, demo: p.demo === true, refresh: p.refresh === true,
  }),
  playerReport: (p) => service.playerData.report(p.session, p),
  redStatsQuery: (p) => {
    if (p.gameKey) service.requireGame(p.session, p.gameKey);
    return require('./red-stats.cjs').redStatsQuery(p);
  },
  redStatsResult: (p) => {
    if (p.gameKey) service.requireGame(p.session, p.gameKey);
    return require('./red-stats.cjs').redStatsResult(p);
  },
  history: (p) => service.liveVersions(p.session,p.gameKey),
  playPublishPrepare: p => service.publishSession(p.session,{platform:'taptap',gameKey:p.gameKey,step:'publish',title:p.title,submitForReview:p.submitForReview===true},true),
  playPublishFinish: p => service.finishPublication(p.session,p.ticket),
  playStatus: p => service.play.status(p.session,p.gameKey),
  playShots: p => service.play.shots(p.session,p),
  playPrepare: p => service.play.prepare(p.session,p),
  playExecute: p => service.play.execute(p.session,p.ticket),
  playTracking: p => service.play.tracking(p.session,p),
  playSchedule: p => require('./play-follow.cjs').save(service,p),
  douyinCloud: (p) => service.douyinCloud(p.session, { qr: p.qr === true, refresh: p.refresh === true }),
  guide: (p) => service.playGuide(p.session, p.topic),
  quality: (p) => service.startQuality(p.session,p.quick === true),
  image: (p) => service.thumbImage(p.session, p.id),
  shot: (p) => service.qualityShot(p.session, p.file),
  saveVersion: (p) => service.saveVersion(p.session, p.label),
  describeVersion: (p) => service.describeVersion(p.session, p.id),
  restoreVersion: (p) => service.restoreVersion(p.session, p.id),
  share: (p) => service.startShare(p.session, p.variant || 'original'),
  stopShare: () => service.stopShare(),
  trialSelection: p => service.trialSelection(p.session, p),
  phone: async p => {
    if (p.stop) { if (p.gameKey) service.requireGame(p.session, p.gameKey); service.preview.mobile.delete(p.session); return { stopped:true }; }
    const game = service.requireGame(p.session, p.gameKey);
    if (p.variant !== 'original') service.platform(p.variant);
    await service.preview.start();
    return { gameKey:game.key,url:service.preview.mobileLink(p.session,{key:game.key,title:service.title(game)},p.variant,p.wall,p.locale) };
  },
  playDocs:({locale,topic})=>{
    const lang=['zh-CN','en','ja','ko'].includes(locale)?locale:'en';
    const docs=require('./play/tools-'+lang+'.json');
    if(topic && Object.hasOwn(docs,topic))return {[topic]:docs[topic]};
    return Object.fromEntries(Object.entries(docs).map(([name,v])=>[name,{description:v.description}]));
  },
  studioTarget:p=>service.studioTarget(p.session,p.gameKey),
  studioSave:p=>service.studioTarget(p.session,p.gameKey,true,studio.closePreview),
  startEdit: (p) => service.startEdit(p.session, p.platform),
  saveEdit: (p) => service.saveEdit(p.session, p.platform),
  publishSession: (p) => service.publishSession(p.session, p),
  verifyRuntime: (p) => service.verifyRuntime(p.session, p),
  setMaterial: (p) => service.setPlatformMaterialAsync(p.session, p),
  loginStart: (p) => service.startLogin(p.session, p),
  loginStatus: (p) => service.loginStatus(p.session, p),
  loginCancel: (p) => service.cancelLogin(p.session, p),
  toolInstallPrepare: (p) => service.prepareToolInstall(p.session, p),
  toolInstallRun: (p) => service.runToolInstall(p.session, p.ticket),
};

const reply = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);

readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  let request;
  try { request = JSON.parse(line); } catch { return; }
  if (request.id === undefined) return;
  // The embedded Studio already emits complete JSON-RPC replies and heartbeats.
  if (typeof request.method==='string' && request.method.includes('/')) return studio.dispatch(request);
  const method = typeof request.method === 'string' && Object.hasOwn(methods, request.method) ? methods[request.method] : null;
  if (!method) {
    reply({ id: request.id, error: { code: -32601, message: 'Method not found' } });
    return;
  }
  const extended = (request.method.startsWith('play') && request.method !== 'playDocs')
    || ['toolInstallRun', 'publishSession', 'platformStatus', 'douyinStyleCheck'].includes(request.method);
  const heartbeat = extended ? setInterval(() => reply({ method: 'worker/heartbeat', params: {} }), 60_000) : null;
  heartbeat?.unref();
  try {
    const value = await method(request.params || {});
    reply({ id: request.id, result: { ok: true, value } });
  } catch (error) {
    const known = error.name === 'Error' && typeof error.code === 'string' && !error.syscall;
    if (!known) process.stderr.write(`${request.method}: ${error.stack}\n`);
    reply({ id: request.id, result: { ok: false, code: known ? error.code : 'INTERNAL', message: known ? error.message : `处理时出错：${error.message}`.slice(0, 300), ...(known && error.data ? { data: error.data } : {}) } });
  } finally {
    if (heartbeat) clearInterval(heartbeat);
  }
}).on('close', shutdown);
let stopping=false;
function shutdown(){
  if(stopping)return;
  stopping=true;
  itch.active?.job.cancel('interrupted');
  Promise.allSettled([service.close(),studio.stopWorker()]).finally(()=>process.exit(0));
}
for (const sig of ['SIGTERM','SIGINT','SIGHUP']) process.once(sig, shutdown);
