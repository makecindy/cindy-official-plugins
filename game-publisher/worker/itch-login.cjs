'use strict';
const { spawn } = require('node:child_process');
const { UserError } = require('./files.cjs');
const { result, identity } = require('../platforms/itch.cjs');

// butler rejects non-terminal stdin on Unix. Give only the explicit login
// command a PTY. JSON mode reports the authorization URL without opening it.
function oauthURL(raw) {
  try {
    const u = new URL(raw);
    const p = u.searchParams;
    if (u.origin === 'https://itch.io' && u.pathname === '/user/oauth' && !u.username && !u.password && !u.hash &&
        p.get('client_id') === 'butler' && p.get('scope') === 'wharf' && p.get('response_type') === 'token' &&
        /^http:\/\/127\.0\.0\.1:\d{1,5}\/oauth\/callback$/.test(p.get('redirect_uri')) &&
        [...p].length === 4) return u.href;
  } catch { /* Reject unexpected responses without logging them. */ }
  return null;
}

// Never retain or forward raw CLI diagnostics, including callback URLs.
const failures=Object.freeze({
  denied:'浏览器已返回，itch.io 没有通过账号校验。请确认官网账号后重新授权。',
  network:'butler 无法完成联网校验。请检查本机到 api.itch.io 的网络连接后重试。',
  storage:'butler 未能把授权保存在本机，请检查当前用户的 itch 配置目录和写入权限。',
  verify:'浏览器已返回，butler 校验授权失败，尚不能上传。',
  timeout:'等待官网授权超过 5 分钟。请重新点击授权登录，使用新打开的页面。',
  cancelled:'已取消授权。',
  interrupted:'授权期间发行台进程中断。请重新点击授权登录。',
  launch:'本机未能启动 butler 登录，请检查官方工具和终端组件。',
  callback:'官方授权地址未通过检查，未打开浏览器。',
  incomplete:'butler 没有返回完整的本机登录结果，请刷新后核对。',
});
function loginFailure(message) {
  if (typeof message!=='string') return '';
  if (/could not save api key|could not create directory|permission denied|read-only file system|no space left/i.test(message)) return 'storage';
  if (/\b40[13]\b|unauthorized|invalid (?:api )?(?:token|key)|forbidden/i.test(message)) return 'denied';
  if (/timeout|timed out|deadline exceeded|network|certificate|connection (?:refused|reset)|no such host|TLS handshake|dial tcp|unexpected EOF/i.test(message)) return 'network';
  if (/retrieving wharf status|validating credentials/i.test(message)) return 'verify';
  return '';
}
function login(tool, finish) {
  const win = process.platform === 'win32';
  const args = [tool.command, '--json','--context-timeout=45','login'];
  const opts = { shell:false, windowsHide:true, detached:!win, stdio:['pipe','pipe','pipe'], env:{...process.env, BUTLER_MANUAL_OAUTH:'0'} };
  // BSD script assumes its parent already has a tty. Allocate just stdin
  // instead, preserving stdout as a JSON pipe, with no shell interpolation.
  if (!win) {
    const {resolveTool}=require('./tools.cjs');
    const py=resolveTool('python3');
    const expect=resolveTool('expect');
    if (py) args.unshift(py.command,'-I','-c','import os,sys; master,slave=os.openpty(); os.set_inheritable(master, True); os.dup2(slave, 0); os.execv(sys.argv[1],sys.argv[1:])');
    else if (expect) {
      opts.env.GP_BUTLER=tool.command;
      args.splice(0,args.length,expect.command,'-c','set timeout 300; spawn -noecho $env(GP_BUTLER) --json --context-timeout=45 login; expect eof; exit [lindex [wait] 3]');
    } else throw new UserError('请在本机终端运行 butler login 后刷新。','AUTH');
  }
  const proc = spawn(args.shift(), args, opts);
  let settled = false, pending = '', ok = false, url = null;
  let ready, fail, reason='';
  const started = new Promise((resolve,reject)=>{ready=resolve;fail=reject;});
  function complete(success, cause='incomplete') {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    if (success) ready({ connected:true });
    else fail(new UserError(failures[cause],'AUTH'));
    finish(success,success?'':cause);
  }
  function cancel(cause='cancelled') {
    if (settled) return;
    try { if (!win && proc.pid) process.kill(-proc.pid,'SIGTERM'); else proc.kill(); } catch { /* already closed */ }
    complete(false,cause);
  }
  const timer = setTimeout(()=>cancel('timeout'), 300000);
  proc.on('error',()=>complete(false,'launch'));
  proc.stderr.setEncoding('utf8').on('data',chunk=>{ reason=loginFailure(chunk)||reason; });
  proc.on('close',(code,signal)=>{
    const saved=Boolean(identity());
    complete(code===0 && ok && saved && reason!=='storage',
      reason || (signal?'interrupted':ok && !saved?'storage':'incomplete'));
  });
  proc.stdout.setEncoding('utf8').on('data',chunk=>{
    pending += chunk;
    if (pending.length > 65536) return cancel('incomplete');
    const lines = pending.split('\n');
    pending = lines.pop();
    for (const line of lines) {
      let e;
      try { e = JSON.parse(line.trim()); } catch { continue; }
      if (e.type === 'login') {
        url = oauthURL(e.uri);
        if (!url) return cancel('callback');
        ready({ url });
      }
      if (e.type==='log' || e.type==='error') reason=loginFailure(e.message)||reason;
      if (e.type === 'result') ok = result({code:0,stdout:line})?.status === 'success';
    }
  });
  return { started, cancel, get url(){return url;} };
}
module.exports = { login, oauthURL, failures, loginFailure };
