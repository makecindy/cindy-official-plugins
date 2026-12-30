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

function login(tool, finish) {
  const win = process.platform === 'win32';
  const args = [tool.command, '--json','login'];
  const opts = { shell:false, windowsHide:true, detached:!win, stdio:['pipe','pipe','ignore'], env:{...process.env, BUTLER_MANUAL_OAUTH:'0'} };
  // BSD script assumes its parent already has a tty. Allocate just stdin
  // instead, preserving stdout as a JSON pipe, with no shell interpolation.
  if (!win) {
    const {resolveTool}=require('./tools.cjs');
    const py=resolveTool('python3');
    const expect=resolveTool('expect');
    if (py) args.unshift(py.command,'-I','-c','import os,sys; master,slave=os.openpty(); os.set_inheritable(master, True); os.dup2(slave, 0); os.execv(sys.argv[1],sys.argv[1:])');
    else if (expect) {
      opts.env.GP_BUTLER=tool.command;
      args.splice(0,args.length,expect.command,'-c','set timeout 300; spawn -noecho $env(GP_BUTLER) --json login; expect eof; exit [lindex [wait] 3]');
    } else throw new UserError('请在本机终端运行 butler login 后刷新。','AUTH');
  }
  const proc = spawn(args.shift(), args, opts);
  let settled = false, pending = '', ok = false, url = null;
  let ready, fail;
  const started = new Promise((resolve,reject)=>{ready=resolve;fail=reject;});
  function complete(success) {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    if (success) ready({ connected:true });
    else fail(new UserError('官方授权未完成。请重试，或在本机终端运行 butler login 后刷新。','AUTH'));
    finish(success);
  }
  function cancel() {
    if (settled) return;
    try { if (!win && proc.pid) process.kill(-proc.pid,'SIGTERM'); else proc.kill(); } catch { /* already closed */ }
    complete(false);
  }
  const timer = setTimeout(cancel, 300000);
  proc.on('error',()=>complete(false));
  proc.on('close',code=>complete(code===0 && ok && Boolean(identity())));
  proc.stdout.setEncoding('utf8').on('data',chunk=>{
    pending += chunk;
    if (pending.length > 65536) return cancel();
    const lines = pending.split('\n');
    pending = lines.pop();
    for (const line of lines) {
      let e;
      try { e = JSON.parse(line.trim()); } catch { continue; }
      if (e.type === 'login') {
        url = oauthURL(e.uri);
        if (!url) return cancel();
        ready({ url });
      }
      if (e.type === 'result') ok = result({code:0,stdout:line})?.status === 'success';
    }
  });
  return { started, cancel, get url(){return url;} };
}
module.exports = { login, oauthURL };
