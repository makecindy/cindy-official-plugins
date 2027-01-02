// Rebuild the self-contained Play adapter from the sibling official plugin.
// node .tests/game-publisher/sync-play.mjs [--check]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const src = path.join(repo, 'taptap-play');
const dest = path.join(repo, 'game-publisher');
const read = (root, file) => fs.readFileSync(path.join(root, file), 'utf8');
const json = (root, file) => JSON.parse(read(root, file));
const pretty = data => JSON.stringify(data, null, 2) + '\n';
const source = json(src, 'ghost.json');
const names = new RegExp('\\b(' + source.tools.map(t => t.name).join('|') + ')\\b', 'g');
const rename = s => s.replace(names, (id, _, i) => s[i-1]==="'" && s[i+id.length]==="'" ? id : 'manage_play(command='+id+')');
const commands=source.tools.filter(t=>t.name!=='open_studio');
const workbenchActions=['status','sync','resolve_sync','apply','reply','recheck','shots','rollback','follow','unfollow','resolve'];
const descriptions={
  en:'Manage TapTap Play games and Play Studio. Pass action for workbench flows (status, sync, resolve_sync, apply, reply, recheck, shots, rollback, follow, unfollow, resolve). Pass command for full Play Studio (command=describe for schemas): wishes, project init, device previews, covers, checks, verification, publishing, stats, player comments, update notes, versions, playtests, reviews and review server status (admins). Publishing is public; replies, rollbacks and follow schedules require explicit intent.',
  'zh-CN':'管理当前 TapTap Play 作品与 Play Studio。直接传 action 可操作多平台发行台流程（status 查版本与评审、sync/resolve_sync 同步、apply 申请推荐、reply/recheck 回复复核、shots 取截图、rollback 回退、follow/unfollow 跟进、resolve 核实）。传 command 可用完整 Play Studio（command=describe 查命令与参数），涵盖愿望立项、创建项目、多屏试玩、封面、检查、自检、发布、数据、查看和回复评论、更新公告、版本与测试链接，管理员可查审核服务器状态。发布即公开，回复、换版、回退和开关跟进需作者明确要求。',
  ja:'TapTap Play 作品管理と Play Studio。action でワークベンチ操作（status・sync・resolve_sync・apply・reply・recheck・shots・rollback・follow・unfollow・resolve）、command で Play Studio 全機能（command=describe で引数確認：企画、作成、端末プレビュー、カバー、テスト、公開、統計、コメントへの返信、更新のお知らせ、バージョン、審査、フォロー、管理者向けの審査サーバー状態）。公開や返信、復元、自動化は明示的な依頼時のみ。',
  ko:'TapTap Play 작품 관리 및 Play Studio. action으로 워크벤치 작업(status, sync, resolve_sync, apply, reply, recheck, shots, rollback, follow, unfollow, resolve), command로 Play Studio 전체 기능(command=describe로 인자 확인: 소원, 생성, 기기 비교, 표지, 테스트, 공개, 통계, 댓글 답글, 업데이트 소식, 버전, 심사, 추적, 관리자용 심사 서버 상태). 공개, 답글, 복원, 자동화는 명시적 요청 시에만 실행합니다.'
};
const schemas=Object.fromEntries(commands.map(t=>[t.name,{required:t.parameters.required||[],properties:Object.fromEntries(
  Object.entries(t.parameters.properties).map(([k,{title,description,...rest}])=>[k,rest])
)}]));
function studioTool(){
  const properties={
    command:{type:'string',enum:['describe',...Object.keys(schemas)]},
    topic:{type:'string',enum:Object.keys(schemas)},
    action:{type:'string',enum:[...workbenchActions]},
    gameKey:{type:'string'},
    succeeded:{type:'boolean'}
  };
  for(const {properties:props} of Object.values(schemas)){
    for(const [name,schema] of Object.entries(props)){
      const prev=properties[name];
      if(!prev) properties[name]=schema;
      else if(name==='action') properties[name]={type:'string',enum:[...new Set([...prev.enum,...schema.enum])]};
      else if(name==='limit') properties[name]={type:'integer'};
      else if(name==='before') properties[name]={anyOf:[{type:'string'},{type:'integer'}]};
      else assert.deepEqual(prev,schema);
    }
  }
  return {name:'manage_play',description:descriptions['zh-CN'],parameters:{type:'object',properties,additionalProperties:false}};
}
function patch(s, search, value) {
  assert.ok(s.includes(search), 'Play source changed, check adapter at ' + search);
  return s.replace(search, () => value);
}
export function sync(check = true) {
  let changed = [];
  function write(file, body) {
    const out = path.join(dest, file);
    if (fs.existsSync(out) && read(dest,file) === body) return;
    changed.push(file);
    if (check) return;
    fs.mkdirSync(path.dirname(out), {recursive:true});
    fs.writeFileSync(out, body);
  }
  const g = json(dest, 'ghost.json');
  const playNames = new Set(source.tools.map(t=>'play_'+t.name));
  const mergedTool = studioTool();
  const existingIdx = g.tools.findIndex(t=>t.name==='manage_play');
  const filtered = g.tools.filter(t=>!playNames.has(t.name) && t.name!=='play_studio' && t.name!=='manage_play');
  if (existingIdx >= 0) filtered.splice(Math.min(existingIdx, filtered.length), 0, mergedTool);
  else filtered.push(mergedTool);
  g.tools = filtered;
  g.tools.find(t=>t.name==='open_workbench').parameters.properties.playStudio={type:'boolean'};
  g.launch = source.launch;
  g.node.lifecycle = source.node.lifecycle;
  delete g.node.idleTimeoutSeconds;
  g.cindy = {...g.cindy, ...source.cindy};
  // The publisher also uses host tools Studio does not need, such as the browser.
  const hostTools = [...new Set([...source.agent.hostTools, ...(g.agent?.hostTools || [])])];
  g.agent = {...g.agent, ...source.agent, hostTools};
  g.notify = source.notify;
  g.manual = source.manual;
  delete g.mcpApps.ui.tools.play_open_studio;
  g.mcpApps.ui.tools.open_workbench={visibility:['app','model']};
  const menu = {...source.mcpApps.host.contributions[0],tool:'open_workbench',arguments:{playStudio:true}};
  menu.id = 'publisher-play-studio';
  menu.title = 'Play Studio · Game Publisher';
  g.mcpApps.host ??= {};
  g.mcpApps.host.contributions = [...(g.mcpApps.host.contributions || []).filter(x=>x.id!==menu.id), menu];
  write('ghost.json', pretty(g));
  for (const file of Object.values(source.locales)) {
    const loc = json(dest,file);
    for (const key of playNames) delete loc.tools[key];
    delete loc.tools.play_studio;
    loc.tools.manage_play={description:descriptions[path.basename(file,'.json')]};
    write(file, pretty(loc));
  }
  for (const item of source.manual.items) {
    const file = item.dir + '/MANUAL.md';
    const manual=rename(read(src,file)).replaceAll('ghost_id: "taptap-play"', 'ghost_id: "game-publisher"')
      .replace(/tool: "manage_play\(command=(\w+)\)", args: \{/g, 'tool: "manage_play", args: { command: "$1",');
    write(file, manual);
  }
  for(const [locale,file] of Object.entries(source.locales)){
    const loc=json(src,file);
    const index=Object.fromEntries(commands.map(t=>[t.name,loc.tools[t.name]]));
    write('worker/play/tools-'+locale+'.json',pretty(index));
  }

  // The host loads one sandbox script. Keep Studio variables scoped and consume
  // only Studio commands, its own card actions and the slash-named RPC events.
  const mark = '// BEGIN bundled Play Studio — generated by .tests/game-publisher/sync-play.mjs';
  const end = '// END bundled Play Studio';
  let main = read(dest,'main.js');
  if (main.includes(mark)) {
    assert.ok(main.indexOf(end)>main.indexOf(mark));
    main = main.slice(0,main.indexOf(mark))+main.slice(main.indexOf(end)+end.length);
  }
  let studio = rename(read(src,'main.js'))
    .replaceAll('TapTap Play 插件（taptap-play）','游戏发行台插件（game-publisher）')
    .replaceAll('TapTap Play plugin (taptap-play)','Game Publisher plugin (game-publisher)')
    .replaceAll('taptap-play-plugin.log','game-publisher-play.log');
  studio = patch(studio, 'cindy.onHostMessage(async function (msg) {','const dispatch = async function (msg) {');
  studio = patch(studio, '\n});\n\n// 旧版插件留下的进程内跟进', '\n};\n\n// 旧版插件留下的进程内跟进');
  // This new integration has no pre-scheduler records. Avoid starting a worker
  // at module evaluation just to scan the standalone plugin's legacy jobs.
  studio = studio.slice(0,studio.indexOf('// 旧版插件留下的进程内跟进'));
  studio = patch(studio, "function gcGear(open) {", "function gcGear(open, action = 'gc:settings', localLabel) {");
  studio = patch(studio,
    "const label = open ? L('收起设置', 'Hide settings') : L('跟进设置', 'Follow-up settings');",
    "const label = localLabel || (open ? L('收起设置', 'Hide settings') : L('跟进设置', 'Follow-up settings'));");
  studio = patch(studio,
    "data-ghost-action=\"gc:settings\" data-ghost-disclosure=\"${open ? 'open' : 'closed'}\"",
    "data-ghost-action=\"${esc(action)}\" ${localLabel ? `aria-expanded=\"${Boolean(open)}\"` : `data-ghost-disclosure=\"${open ? 'open' : 'closed'}\"`}");
  write('main.js', main.trimEnd()+'\n\n'+mark+'\nconst playSchemas = '+pretty(schemas)+';\nconst playStudio = (() => {\n'+studio.trimEnd()+
    '\nreturn { dispatch, openSidebar, lookSessions, nodeCall, phonePlayUrl, depositImage, cards: { journey: gcJourney, headline: gcHeadline, gear: gcGear, copy: gcCopy, poster: gcPoster, track: gcTrack, item: gcItem, time: shortTime, tones: GC_TONE, following: gcFollowingPill } };\n})();\n'+end+'\n');

  for (const file of fs.readdirSync(path.join(src,'node'))) {
    if (!/\.(?:m?js|cjs|json)$/.test(file)) continue;
    let s = read(src,'node/'+file);
    if (file==='worker.cjs') {
      s = s.replaceAll("join(__dirname, '..', 'vendor'", "join(__dirname, '..', '..', 'vendor'")
        .replaceAll('taptap-play-plugin.', 'game-publisher-play.')
        .replaceAll('node/worker.cjs','worker/index.cjs');
      s = patch(s, "const rl = readline.createInterface({ input: process.stdin });",'');
      const from = s.indexOf("rl.on('line', async line => {");
      const to = s.indexOf('  // JSON-RPC activity',from);
      assert.ok(from>0 && to>from);
      s = s.slice(0,from)+'async function dispatch(req) {\n'+s.slice(to);
      s = patch(s, '});\n\nwatchFollows();', '}\n\nwatchFollows();');
      s = patch(s, '  } finally { process.exit(0); }','  } finally { stopping = false; }');
      s = patch(s, "rl.on('close', stopWorker);", 'module.exports = {dispatch, stopWorker, closePreview: dir => studios.get(dir)?.close()};');
      s = patch(s, "for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.once(sig, stopWorker);",'');
      s = rename(s);
    }
    if (file === 'taptap-play.mjs') {
      const loader = s.match(/async function loadPlaywright\(dir\)\{[\s\S]*?\r?\n\}/);
      assert.ok(loader, 'Playwright loader changed, check the bundled adapter');
      s = patch(s, loader[0], [
        'async function loadPlaywright(){',
        '  const bundled = fileURLToPath(new URL("../../vendor/playwright-core", import.meta.url));',
        '  const configured = process.env.XD_QUALITY_PLAYWRIGHT;',
        '  const candidates = configured && path.isAbsolute(configured) ? [configured, bundled] : [bundled];',
        '  const tried = [];',
        '  for (const target of candidates) {',
        '    try {',
        '      const file = createRequire(import.meta.url).resolve(target);',
        '      const pw = await importFrom(file);',
        '      if (pw) return { pw, from: target };',
        '    } catch {}',
        '    tried.push(target === bundled ? "bundled Playwright" : "XD_QUALITY_PLAYWRIGHT");',
        '  }',
        '  return { pw: null, tried };',
        '}',
      ].join('\n'));
      s = patch(s, 'It is optional: install it next to the game folder (npm i playwright-core) or set XD_QUALITY_PLAYWRIGHT.',
        'Use the packaged browser driver or set XD_QUALITY_PLAYWRIGHT to an absolute path.');
    }
    if(file==='quality-browser.cjs')s=patch(s,"'../vendor/playwright-core'","'../../vendor/playwright-core'");
    if(file==='follow.cjs')s=s.replaceAll('taptap-play-follow','game-publisher-play-follow');
    if(file==='wish-followup.cjs')s=rename(s);
    write('worker/play/'+file,s.trimEnd()+'\n');
  }
  write('worker/play/THIRD-PARTY-LICENSES.txt',read(src,'THIRD-PARTY-LICENSES.txt'));
  if(check) assert.deepEqual(changed,[], 'Out of sync: '+changed.join(', '));
  return changed;
}
if (process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  console.log(sync(process.argv.includes('--check')));
}
