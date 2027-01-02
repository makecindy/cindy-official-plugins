'use strict';
const fs = require('node:fs');
const path = require('node:path');
const home = process.env.FAKE_CLI_HOME;
const name = process.argv[2];
const args = process.argv.slice(3);
const mode = JSON.parse(fs.readFileSync(path.join(home, 'mode.json'), 'utf8'))[name] || {};
fs.appendFileSync(path.join(home, 'calls.log'), `${JSON.stringify({ name, args, cwd: process.cwd() })}\n`);
const out = (value, code = 0) => { process.stdout.write(`${JSON.stringify(value)}\n`); process.exitCode = code; };
const err = (message, code = 1) => { process.stderr.write(`${message}\n`); process.exitCode = code; };
const has = (flag) => args.includes(flag);

function effect(kind, success) {
  const how = mode[kind];
  if (how === 'network') return err('network timeout while uploading');
  if (how === 'silent') return undefined;
  if (how === 'empty') return out({});
  if (how === 'login') return err('登录态已失效，请执行 toy login');
  if (how === 'reject') return err('标题包含不支持的内容');
  if (how === 'hang') return setInterval(() => {}, 1000);
  if (how && typeof how === 'object') return out(how, 1);
  return success();
}

if (name === 'toy') {
  if (args[0] === 'whoami') {
    if (mode.denied) err('TOY_AUTH_DENIED 当前账号未在 Toy CLI 白名单内');
    else if (mode.anonymous) err('登录态已失效，请执行 `toy login`');
    else out({ uname: mode.account || '测试账号' });
  } else if (args[0] === 'stats') {
    if (mode.statsFail) err('统计服务暂时不可用');
    else out(mode.statsShape || { list: [{ date: '2026-12-26', pv: 200, uv: 100 }, { date: '2026-12-25', pv: 150, uv: 80, uv_retained_1d: 8, retention_1d: 0.1 }], dyn_stat: { like: 5, favorite: 4, comment: 3, share: 2 } });
  } else if (args[0] === '--help-json') {
    const flags = mode.hideVisibility?[]:[{ name: '--title' }, { name: '--visibility', choices: ['link-only', 'public'] }, { name: '--poster' }, { name: '--icon' }];
    out({ commands: [{ path: ['create'], flags: [...flags, { name: '--category', choices: ['GAME'] }] }, { path: ['update'], flags }] });
  } else if (args[0] === 'mylist') {
    if (mode.listExpired) err('登录态已失效，请执行 `toy login`');
    else out({ ok: true, items: mode.mylist || [{ id: 'T100', title: '小测试', status_text: '审核中', visibility: 'public', url: 'https://www.bilibili.com/toy/T100' }] });
  } else if (args[0] === 'review-info') {
    if (mode.reviewFail) err('查询审核信息失败');
    else out(mode.reviewInfo || { id: 'T100', version: '1.0.0', result: '已驳回', reason: '封面含外链文字，请修改后重提' });
  } else if (args[0] === 'notify') {
    out(mode.notifications || { items: [{ id: 'n1', category_name: '审核通知', title: '作品审核结果', content: '请调整封面后重试', created_at: '2026-12-31' }] });
  } else if (args[0] === 'video') {
    out(mode.videos || { items: [{ bvid: 'BV1xx411c7mD', title: '街区甩尾实机演示' }] });
  } else if (args[0] === 'logout') {
    out({ ok: true, logged_out: true });
  } else if (has('--yes')) effect('submit', () => out({ id: 'T100', status: 'reviewing', preview_url: 'https://example.test/preview/index.html' }));
  else effect('preview', () => out({ preview_url: 'https://example.test/preview/index.html' }));
} else if (name === 'taptap-play') {
  if (args[0] === 'whoami') out(mode.anonymous ? { signedIn: false } : { signedIn: true, user: { name: '测试账号' }, package: { bytes: 33554432 }, termsAccepted: true });
  else if (args[0] === 'check') out({ ok: !mode.block, issues: mode.block ? [{ level: 'block', message: '封面有文字' }] : [] }, mode.block ? 1 : 0);
  else if (args[0] === 'publish') {
    effect('publish', () => {
      if (!has('--public')) {
        return out({ ok: false, error: 'public_required', message: 'Nothing uploaded. Use --public only when the author explicitly requests public release.' }, 1);
      }
      const snapshot = mode.snapshot || 's1';
      fs.writeFileSync(path.join(args[1], '.taptap-play.json'), JSON.stringify({ game: 'g1', base: snapshot }));
      const submitReview = has('--submit-review');
      out({
        ok: true,
        snapshot,
        ...(submitReview ? {
          applied: true,
          application: { status: 'queued', position: 12, kind: 'update' },
          liveLink: { url: 'https://example.test/g/g1', snapshot: 's0' },
        } : {}),
        game: {
          url: 'https://example.test/g/g1',
          community: mode.pending ? {} : { url: 'https://example.test/g1', snapshot },
        },
      });
    });
  } else if (args[0] === 'stats') {
    if (mode.statsFail) err('metrics temporarily unavailable');
    else out({ days: Number(args[args.indexOf('--days') + 1]), totals: { impressions: 1000, play: 5000 }, games: [{ id: 'g1', title: '小测试', impressions: 1000, skips: 400, took: 350, takeovers: 380, players: 300, actors: 700, back: 70, effectivePlayers: 250, deepPlayers: 180, longPlayers: 60, heavyPlayers: 5, medianPlayerPlay: 42, likes: 9, bookmarks: 3, comments: 1, fails: 4, loadP50Ms: 900, loadP90Ms: 2500, byPlatform: { mobile: { impressions: 800, took: 300, medianPlayerPlay: 40, fails: 3, rates: { avgLoadMs: 1100 } } } }],
      bySrc: { feed: { impressions: 900, took: 300 } }, byLang: [{ lang: 'zh-CN', players: 280, impressions: 900 }], languageCoverage: { complete: true, missing: ['ko'] }, frames: { totals: { samples: 100, buckets: { lt20: 2, lt28: 3, lt45: 10, lt55: 15, full: 70 } } },
      reference: { take: { good: 32, top: 40 }, play: { good: 90, top: 180 }, back: { good: 11, top: 20 } }, trends: { overview: { current: { totals: { impressions: 1000, players: 300 } }, previous: { sameTime: { impressions: 800, players: 330 } } }, live: { g1: 2 } },
      comments: [{ id: 1, body: '<img src=x onerror=alert(1)>好玩', nickname: '玩家', createdAt: '2026-12-20T00:00:00Z', likes: 1, replies: 0 }] });
  } else if (args[0] === 'playtest' && args[1] === 'show') out({snapshot:'snap-b',testBuild:{url:mode.playUrl||'https://play.taptap.com/p/demo',snapshot:mode.snapshot||'snap-b',expiresAt:mode.expiresAt}});
  else if (args[0] === 'history') out({ items: [{ id: 'snap-b', live: true, liveAt: '2026-12-20T00:00:00Z', bytes: 90000 }, { id: 'snap-a', liveAt: '2026-12-10T00:00:00Z', recommended: true, bytes: 80000 }] });
  else if (args[0] === 'guide') {
    if(process.env.GP_DIRECT==='1') process.exitCode=require('node:child_process').spawnSync(process.execPath,[require.resolve('../../game-publisher/worker/play/taptap-play.mjs'),'guide'],{stdio:'inherit'}).status;
    else out({ guide:'Test Play Guide' });
  }
  else if (args[0] === 'quality') {
    const dir = args[args.indexOf('--out') + 1];
    const report = { generatedAt: new Date().toISOString(), browser: { used: true }, observations: [{ id: 'a', level: 'fix', title: '小屏上按钮被挡住', finding: '360×640 上重来按钮在平台按钮下面。', suggestion: '下移 60 像素。', gate: 'recommend' }, { id: 'b', level: 'consider', title: '首次加载偏慢', finding: '弱网下用了 6 秒。', suggestion: '压缩音乐。' }], sizes: [{ width: 390, height: 844, shots: [{ file: 'play.jpg' }] }], demoCheck: { items: [{ id: 'takeover', title: '点一下接手', status: 'pass', measuredMs: 80, targetMs: 150 }] }, review: { languages: [] } };
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify(report));
    fs.writeFileSync(path.join(dir, 'play.jpg'), Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAA//EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AN//Z', 'base64'));
    out(report);
  } else if (args[0] === 'status') out({ game: { id:'g1', community: { url: 'https://example.test/g1', snapshot: 's1' } } });
} else if (name === 'redminitool') {
  const next=value=>fs.writeFileSync(path.join(home,'mode.json'),JSON.stringify({redminitool:{...mode,...value}}));
  if(args[0]==='agent-management'){
    next({disabled:args[1]==='off'});out({data:{agentManagement:args[1]}});
  }else if(args[0]==='logout'){
    next({loggedIn:false});out({data:{loggedOut:true}});
  }else if(args[0]==='login' && mode.scan){
    const tmp=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'redminitool-login-'));
    const qrCodePath=path.join(tmp,'auth-qr.png');
    fs.writeFileSync(qrCodePath,Buffer.from('89504e470d0a1a0a','hex'));
    const cleanup=()=>fs.rmSync(tmp,{recursive:true,force:true});
    process.once('exit',cleanup);process.once('SIGTERM',()=>process.exit(1));
    process.stderr.write('AUTH_PRO');
    setTimeout(()=>process.stderr.write('MPT:'+JSON.stringify({qrCodePath,userCode:'123456',...(mode.authUrl!==undefined?{authorizeH5Url:mode.authUrl}:{}),expiresAt:Date.now()+30000})+'\n'),20);
    setTimeout(()=>{next({loggedIn:true});out({authenticated:true});},mode.scan);
  }else if (mode.flow && mode.loggedIn && !mode.disabled) {
    const file=args[args.indexOf('--file')+1];
    if(args[0]==='auth')out({data:{status:'authenticated',identitySnapshot:{displayName:'作者'}}});
    else if(args[0]==='whoami')out({data:{creatorId:mode.creator||'author1',displayName:'作者'}});
    else if(args[0]==='config')out({data:{categories:[{code:'game',name:'休闲玩法'}],authorizations:[{code:'apiCloudStore'}],advancedAbilityOptions:[{code:'apiCloudStore'}],configs:{canSetReward:'true'}}});
    else if(args[0]==='list')out({data:{apps:mode.apps||[],total:mode.apps?.length||0}});
    else if(args[0]==='status')out({data:mode.apps?.[0]});
    else if(args[0]==='upload'){
      const x=fs.readFileSync(file),hash=alg=>require('node:crypto').createHash(alg).update(x).digest('hex');
      const meta={md5:hash('md5'),sha256:hash('sha256')};
      out({data:has('--dry-run')?{dryRun:true,file:meta}:{...meta,fileId:'id-'+path.basename(file),...(mode.mismatch?{md5:'wrong'}:{})}});
    }else if(args[0]==='preview'||args[0]==='submit'){
      const body=JSON.parse(fs.readFileSync(file,'utf8'));
      if(!body.pkgFileId||args[0]==='submit'&&!body.iconFileId||!body.md5||!body.version||('source' in body))err('bad payload');
      else if(has('--dry-run'))out({data:{dryRun:true}});
      else if(!has('--yes'))err('confirmation missing');
      else if(args[0]==='preview'){
        fs.writeFileSync(args[args.indexOf('--qr-out')+1],'preview');
        out({data:{previewUrl:'https://example.test/preview'}});
      }else if(mode.redReject){
        process.stderr.write('RED_SUBMIT_REASON:realname:4567\n');
        out({ok:false,error:{code:'API_REJECTED',message:'服务端拒绝请求，请检查参数与账号权限'}},1);
      }else if(mode.uncertain)err('network timeout');
      else if(!body.coverFileId||!body.categories?.length||!body.appId&&body.paySetting?.payMode!==0)err('missing fields');
      else out({data:{appId:body.appId||'red-id'}});
    }else err('unsupported');
  }else if (mode.fchmod) err('EPERM: operation not permitted, fchmod');
  else if (mode.disabled) out({ ok: false, error: { code: 'CAPABILITY_DISABLED', message: '当前项目未开启 Agent 托管。请停止管理操作，由用户决定是否开启。' } }, 1);
  else if (args[0] === 'auth') out(mode.unavailable ? { status: 'unavailable', reason: 'keychain_locked' } : mode.loggedIn ? { status: 'authenticated', nickname: '小红书作者' } : { status: 'anonymous' });
  else if (mode.dry && has('--dry-run')) out({ data: { dryRun: true } });
  else if (mode.upload && args[0] === 'upload' && has('--yes')) out({ data: { fileId: 'xhs-pkg-1' } });
  else err('CAPABILITY_DISABLED 小工具管理能力暂未开放');
} else if (name === 'douyin-interact-bridge-cli') {
  if (args[0] === 'auth' && args[1] === 'status') {
    if (mode.denied) out({ ok: false, logged_in: true, access_granted: false, status_code: '40380', message: '尚未开通抖音小站使用资格' }, 1);
    else if (mode.anonymous) out({ ok: false, logged_in: false, error: '未登录，请执行 douyin-interact-bridge-cli login --json' }, 4);
    else out({ ok: true, logged_in: true, access_granted: true, nickname: mode.account || '抖音创作者' });
  } else if (args[0] === 'check') {
    const updFlag = path.join(home, 'dy-self-updated.flag');
    if (mode.selfUpdateOnce && !fs.existsSync(updFlag)) {
      fs.writeFileSync(updFlag, '1');
      process.stdout.write('自动更新：本机的 skill /tmp/douyin-interact-bridge-skill（1.3.1）不是最新版本 1.3.3，下载替换…\n');
      out({ ok: false, error: 'skill douyin-interact-bridge-skill 已自动更新到 1.3.3，原命令还没有执行', exit_code: 3, skills_updated: ['/tmp/douyin-interact-bridge-skill'] }, 3);
    } else if (mode.selfUpdateStuck) {
      process.stdout.write('自动更新：本机的 skill /tmp/douyin-interact-bridge-skill（1.3.1）不是最新版本 1.3.3，下载替换…\n');
      out({ ok: false, error: 'skill douyin-interact-bridge-skill 已自动更新到 1.3.3，原命令还没有执行', exit_code: 3, skills_updated: ['/tmp/douyin-interact-bridge-skill'] }, 3);
    } else if (mode.checkLocalOk) out({ ok: true, errors: [], warnings: mode.warnings || [] }, 0);
    else if (mode.anonymous) out({ ok: false, error: '未登录' }, 4);
    else if (mode.denied) out({ ok: false, status_code: '40380', message: '尚未开通资格' }, 1);
    else if (mode.block) out({ ok: false, errors: [{ rule: 'h5.external-url', file: 'index.html', line: 12, message: '禁止加载外部资源', fix: '将外链资源打包到本地' }], warnings: mode.warnings || [] }, 5);
    else out({ ok: true, errors: [], warnings: mode.warnings || [] });
  } else if (args[0] === 'pack' || args[0] === 'pack-pc') {
    if (mode.packFail) out({ ok: false, error: 'PC 打包校验失败：检测到不支持的 Godot 引擎' }, 5);
    else {
      const outIdx = args.indexOf('--out');
      const zipFile = outIdx >= 0 ? args[outIdx + 1] : path.join(home, `${args[0]}.zip`);
      fs.mkdirSync(path.dirname(zipFile), { recursive: true });
      fs.writeFileSync(zipFile, Buffer.from('PK\x05\x06' + '\0'.repeat(18), 'binary'));
      out({ ok: true, zip_path: zipFile, size: 22 });
    }
  } else if (args[0] === 'upload') {
    effect('upload', () => {
      if (mode.alreadyPublished) return out({ ok: false, error: '作品 dy-task-88 已经投稿，投稿后不能再换包' }, 2);
      const stateDir = path.join(args[1], '.douyin-interact-bridge-cli');
      fs.mkdirSync(stateDir, { recursive: true });
      fs.writeFileSync(path.join(stateDir, 'state.json'), JSON.stringify({ task_id: mode.taskId || 'dy-task-1' }));
      out({ ok: true, task_id: mode.taskId || 'dy-task-1', preview_url: 'https://creator.douyin.com/doubridge/preview/dy-task-1', ...(mode.uploadExtra || {}) });
    });
  } else if (args[0] === 'upload-pc') {
    effect('upload', () => {
      if (mode.alreadyPublished) return out({ ok: false, error: '作品 dy-pc-88 已经投稿，投稿后不能再换包' }, 2);
      if (args[1] && !args[1].startsWith('--') && fs.existsSync(args[1]) && fs.statSync(args[1]).isDirectory()) {
        const stateDir = path.join(args[1], '.douyin-interact-bridge-cli');
        fs.mkdirSync(stateDir, { recursive: true });
        fs.writeFileSync(path.join(stateDir, 'state.json'), JSON.stringify({ task_id: mode.taskId || 'dy-pc-1' }));
      }
      out({
        ok: true,
        task_id: mode.taskId || 'dy-pc-1',
        version: mode.version || 'v2',
        preview_url: `https://creator.douyin.com/doubridge/preview/${mode.taskId || 'dy-pc-1'}`,
        pc_cover_uri: 'tos-pc-cover-1',
        ...(mode.uploadExtra || {}),
      });
    });
  } else if (args[0] === 'style-check') {
    if (mode.styleCheckFail) out({ ok: false, error: '首屏文字过密，请精简按钮', style_checks: { status: 'failed', warnings: ['首屏文字过密'] } }, 5);
    else {
      const idx = args.indexOf('--task');
      const id = idx >= 0 ? args[idx + 1] : (mode.taskId || 'dy-task-1');
      out({ ok: true, task_id: id, version: mode.version || 'v2', style_checks: mode.styleCheckResult || { status: 'passed', warnings: [] } });
    }
  } else if (args[0] === 'open') {
    const idx = args.indexOf('--task');
    const id = idx >= 0 ? args[idx + 1] : (mode.taskId || 'dy-task-1');
    out({ ok: true, url: mode.openUrl || `https://creator.douyin.com/doubridge/open/${id}` });
  } else if (args[0] === 'logout') {
    out({ ok: true, logged_out: true });
  } else if (args[0] === 'publish') {
    effect('publish', () => {
      const code = mode.publishCode ?? 0;
      out({ ok: true, task_id: mode.taskId || 'dy-task-1', publish_url: 'https://creator.douyin.com/doubridge/publish/dy-task-1' }, code);
    });
  } else if (args[0] === 'list') {
    if (mode.listExpired) out({ ok: false, error: '还没登录' }, 4);
    else out({
      ok: true,
      tasks: mode.tasks || [
        { task_id: 'dy-task-1', title: '当前测试游戏', stage_text: '处理成功', publish_status_text: '未投稿', url: 'https://creator.douyin.com/doubridge/task/dy-task-1', version: '1.0.2' },
        { task_id: 'dy-task-2', title: '已上线旧作', stage_text: '处理成功', publish_status_text: '已投稿', published: true, url: 'https://creator.douyin.com/doubridge/task/dy-task-2', version: '1.0.0' },
      ],
    });
  } else if (args[0] === 'status') {
    if (mode.statusExpired) out({ ok: false, error: '还没登录' }, 4);
    else {
      const idx = args.indexOf('--task');
      const id = idx >= 0 ? args[idx + 1] : (mode.taskId || 'dy-task-1');
      out({
        ok: true,
        ...(mode.statusOmitUrl ? {} : { url: `https://creator.douyin.com/doubridge/task/${id}` }),
        publish_status_text: mode.publishStatusText || '未投稿',
        fail_reason: mode.failReason || '',
        ...(mode.styleChecks ? { style_checks: mode.styleChecks } : {}),
        task: {
          task_id: mode.statusTaskId || id,
          stage_text: mode.stageText || '处理成功',
          version: mode.version || '1.0.2',
        },
      });
    }
  } else if (args[0] === 'real-device-preview') {
    if (mode.qrFail) out({ ok: false, error: '版本仍在处理中，暂不能生成真机预览码' }, 5);
    else if (mode.qrSchema) out({ ok: true, task_id: args[1], preview_schema: 'snssdk1128://microgame?app_id=tt_mock_123' });
    else {
      const qrFile = path.join(home, mode.qrBad ? 'dy-qr-bad.txt' : 'dy-qr.png');
      if (mode.qrBad) {
        fs.writeFileSync(qrFile, 'not a png');
      } else {
        fs.writeFileSync(qrFile, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==', 'base64'));
      }
      out({ ok: true, task_id: mode.qrTaskId || args[1], qr_path: qrFile });
    }
  }
}
