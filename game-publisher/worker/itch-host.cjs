'use strict';
const http=require('node:http');
const {randomUUID}=require('node:crypto');

// Use a real isolated localhost origin. A synthetic browser route cannot reliably
// embed loopback resources in browsers with local network access checks.
class ItchHost {
  constructor(){this.pages=new Map();}
  async start(){
    this.server=http.createServer((req,res)=>{
      const entry=this.pages.get(req.url);
      if (req.method!=='GET'||!entry||req.headers.host!==this.host) return res.writeHead(404).end();
      if (entry.once) this.pages.delete(req.url);
      res.writeHead(200,{'content-type':'text/html; charset=utf-8','referrer-policy':'no-referrer','cache-control':'no-store',
        'x-content-type-options':'nosniff','x-frame-options':'DENY'}).end(entry.html);
    });
    await new Promise((ok,fail)=>this.server.once('error',fail).listen(0,'127.0.0.1',ok));
    this.host='127.0.0.1:'+this.server.address().port;
    this.server.unref();
  }
  async page(html,once=false){
    this.starting??=this.start().catch(err=>{this.starting=null;throw err;});
    await this.starting;
    const path='/'+randomUUID();
    this.pages.set(path,{html,once});
    while(this.pages.size>48)this.pages.delete(this.pages.keys().next().value);
    return 'http://'+this.host+path;
  }
  close(){
    this.server?.closeAllConnections?.();
    this.server?.close();
    this.pages.clear();
    this.starting=null;
  }
}

// This lightweight shell is used outside the workbench. The mobile Cindy
// sandbox may not allow nested frames, so launch the package in the same view.
function launchPage({src='./index.html',layout='fullscreen',direct=false,poster=''}) {
  const full=layout==='fullscreen';
  const escape=v=>String(v).replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;');
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="referrer" content="no-referrer">
  <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><link rel="icon" href="data:,"><title>itch.io · HTML5</title>
  <style>body{font:16px system-ui;margin:0;color:#28262b;background:#f7f6f6;display:grid;place-items:center;min-height:100dvh}
  main{width:min(960px,94vw)}strong{display:block;margin-bottom:12px}
  section{display:grid;position:relative;place-items:center;overflow:hidden;aspect-ratio:16/9;background:#22212a;color:white}
  img{position:absolute;width:100%;height:100%;object-fit:cover;opacity:.62}
  button,a{font:700 18px system-ui;position:relative;color:#fff;border:0;border-radius:6px;background:#d73045;padding:14px 24px;text-decoration:none;cursor:pointer}
  iframe{width:100%;height:100%;border:0;display:block}
  section.full{position:fixed;inset:0;aspect-ratio:auto}#expand{position:absolute;bottom:10px;right:10px;font-size:14px;padding:8px;background:#15141cda}
  @media(orientation:portrait){section{aspect-ratio:3/4;max-height:74dvh}section.full{max-height:none}}</style>
  <main><strong>itch.io · HTML5</strong><section>${poster?'<img src="'+escape(poster)+'" alt="">':''}<a href="${escape(src)}">${full?'Launch game':'Run game'}</a></section>
  <p>${direct?'请在手机上核对触控、方向和声音。':'本机嵌入预览'}</p></main>
  ${direct?'':`<script>
  const box=document.querySelector("section"),link=box.querySelector("a");
  function run(e){
    e?.preventDefault();
    const f=document.createElement("iframe");
    f.title="itch.io"; f.allow="autoplay; fullscreen; gamepad";f.scrolling="no";
    f.setAttribute("sandbox","allow-scripts allow-same-origin allow-pointer-lock allow-forms");
    f.src=link.href;
    box.replaceChildren(f);
    if(${full})box.classList.add("full");
    const btn=document.createElement("button");btn.id="expand";
    const update=()=>{btn.textContent=box.classList.contains("full")?"退出全屏":"全屏";f.focus();};
    const exit=()=>{
      if (!box.classList.contains("full")) return;
      box.classList.remove("full");
      if(${full}){
        window.removeEventListener("message",onMessage);
        box.replaceChildren(link);link.focus();
      } else update();
    };
    const onMessage=e=>{
      if(e.source===f.contentWindow && e.origin===new URL(link.href).origin &&
        e.data?.__gamePublisher===1 && e.data.type==="exitEmbed")exit();
    };
    window.addEventListener("message",onMessage);
    btn.onclick=()=>{if(box.classList.contains("full"))exit();else{box.classList.add("full");update();}};
    box.append(btn);update();
  }
  link.onclick=run;
  if(${layout==='autostart'})run();
  </script>`}</html>`;
}
module.exports={ItchHost,launchPage};
