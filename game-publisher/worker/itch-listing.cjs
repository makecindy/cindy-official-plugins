'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {sha, UserError, writeJson, readJson} = require('./files.cjs');
const {resolvePlaywright, resolveBrowserExecutable} = require('./runtime-check.cjs');
const {TYPES} = require('./preview.cjs');
const {resource} = require('./itch-html.cjs');

const origin = 'https://listing.invalid';
const names = ['01-cover.png','02-gameplay.png','03-gameplay.png','04-gameplay.png'];
function metadata(files, file) {
  try { return JSON.parse(files.get(file).toString('utf8')) || {}; } catch { return {}; }
}
const clean = (v,n) => typeof v==='string' ? v.replace(/[\u0000-\u0009\u000b-\u001f]/g,' ').trim().slice(0,n) : '';
const english = (...values) => values.find(v=>typeof v==='string' && /[a-z]/i.test(v) && !/[\u3040-\u9fff\uac00-\ud7af]/u.test(v));
function englishMetadata(files) {
  const en=metadata(files,'locales/en.json');
  return {...en,...en._meta};
}
function listingBrief(files){
  const m=metadata(files,'game.json'), en=englishMetadata(files);
  const list=a=>Array.isArray(a)?a.slice(0,8).map(x=>clean(x,180)).filter(Boolean):[];
  return {id:clean(m.id,100),title:clean(m.title,100),desc:clean(m.desc,450),howto:list(m.howto),tags:list(m.tags),inputs:list(m.inputs),
    english:{title:clean(en.title,100),desc:clean(en.desc,450),howto:list(en.howto)}};
}
function copyFor(files,original,suggested={}) {
  const meta=metadata(files,'game.json'), en=englishMetadata(files);
  const slugify=v=>clean(v,120).toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
  const slug=slugify(suggested?.slug)||slugify(meta.id)||slugify(suggested?.title)||slugify(en.title)||slugify(original)||'web-game';
  const title=clean(suggested?.title,80)||clean(english(en.title,meta.title,original),80)||
    (slug==='web-game'?original:slug.split('-').map(w=>w[0].toUpperCase()+w.slice(1)).join(' '));
  const premise=clean(english(en.desc,en.description,meta.desc,meta.description),500);
  const tags=[meta.category,...(Array.isArray(meta.tags)?meta.tags:[])].join(' ');
  const genre=[[/竞速|赛车|racing/i,'racing'],[/解谜|益智|puzzle/i,'puzzle'],[/平台跳跃|platformer/i,'platform'],[/街机|arcade/i,'arcade'],[/策略|strategy/i,'strategy']].find(([r])=>r.test(tags))?.[1];
  const intro=premise || 'Play '+title+(genre?', a browser-based '+genre+' game.':' in your browser.');
  const shortDescription=clean(suggested?.shortDescription,120).replace(/\s+/g,' ')||
    (intro.length<=120?intro:intro.slice(0,119).replace(/\s+\S*$/,'')+'…');
  const how=Array.isArray(en.howto)?en.howto:meta.howto;
  const lines=Array.isArray(how)?how.filter(x=>english(x)).slice(0,5).map(x=>clean(x,200)):[];
  const controls=Array.isArray(meta.inputs)?['keyboard','mouse','touch'].filter(k=>meta.inputs.some(x=>k==='touch'?/^(tap|touch|drag|swipe)/.test(x):x===k)):[];
  const extra=[lines.length?'How to play\n'+lines.join('\n'):'',controls.length?'Controls: '+controls.join(', ')+'.':''].filter(Boolean).join('\n\n');
  const description=clean(suggested?.description,2000)||[clean(suggested?.shortDescription,120)||intro,extra].filter(Boolean).join('\n\n');
  return {title,slug,shortDescription,description};
}

// Draw in a separate, blank document. Game scripts never receive the artwork or the copy.
async function compose({src,title}) {
  const img = new Image();
  img.src=src;
  await img.decode();
  const c=document.createElement('canvas'), ctx=c.getContext('2d');
  c.width=title?1260:img.width;
  c.height=title?1000:img.height;
  const scale=Math.max(c.width/img.width,c.height/img.height);
  ctx.drawImage(img,(c.width-img.width*scale)/2,(c.height-img.height*scale)*.58,img.width*scale,img.height*scale);
  if(title){
    const shade=ctx.createLinearGradient(0,0,0,480);
    shade.addColorStop(0,'rgba(5,16,36,.82)');
    shade.addColorStop(1,'rgba(5,16,36,0)');
    ctx.fillStyle=shade;ctx.fillRect(0,0,c.width,480);
    ctx.save();
    const parts=title.toUpperCase().split(/\s+/);
    const tail=parts.length>1?parts.pop():'';
    const first=parts.join(' ')+(tail?' ':'');
    let size=176;
    do {ctx.font='italic 1000 '+size+'px "Arial Black", Arial, sans-serif';size-=3;} while(ctx.measureText(first+tail).width>1110 && size>24);
    const w=ctx.measureText(first+tail).width;
    ctx.translate(630,105+size*.62);
    ctx.scale(Math.min(1,1110/w),1);
    ctx.shadowColor='rgba(5,15,28,.68)';ctx.shadowBlur=22;ctx.shadowOffsetY=9;
    ctx.fillStyle='white';ctx.fillText(first,-w/2,0);
    ctx.fillStyle='#ffcf49';ctx.fillText(tail,-w/2+ctx.measureText(first).width,0);
    ctx.restore();
  }
  const cover=title?c.toDataURL('image/png'):null;
  const small=document.createElement('canvas');
  small.width=320;small.height=Math.round(320*c.height/c.width);
  const x=small.getContext('2d');
  x.drawImage(c,0,0,small.width,small.height);
  const thumb=small.toDataURL('image/jpeg',.79);
  x.drawImage(c,0,0,24,14);
  const pix=x.getImageData(0,0,24,14).data;
  const samples=Array.from(pix).filter((_,i)=>i%4!==3);
  const mean=samples.reduce((a,b)=>a+b)/samples.length;
  return {thumb,cover,samples,blank:samples.every(v=>Math.abs(v-mean)<6) ||
    samples.every((v,i)=>Math.abs(v-samples[i%3])<6)};
}
function coverSource(files) {
  const name=[metadata(files,'game.json').cover,'cover.webp','cover.jpg','cover.jpeg','cover.png','poster.webp']
    .find(n=>typeof n==='string' && /\.(webp|png|jpe?g)$/i.test(n) && files.get(n)?.length<=8*1024*1024);
  return name?'data:image/'+name.split('.').pop().toLowerCase().replace(/^jpg$/,'jpeg')+';base64,'+files.get(name).toString('base64'):null;
}

async function capture(pw,files,title,art) {
  const executablePath=resolveBrowserExecutable(pw.chromium);
  if(!executablePath)throw new UserError('未找到 Chrome 或 Edge，安装后可重新取景。');
  const browser=await pw.chromium.launch({executablePath,headless:true,timeout:12000,args:['--mute-audio','--disable-background-networking']});
  const timer=setTimeout(()=>browser.close().catch(()=>{}),35000);
  const pictures=[];
  try {
    const studio=await browser.newPage();
    const context=await browser.newContext({viewport:{width:1280,height:720},serviceWorkers:'block',acceptDownloads:false});
    await context.route('**/*',route=>{
      const url=new URL(route.request().url());
      if (url.href==='https://page.invalid/') return route.fulfill({contentType:'text/html',body:
        '<!doctype html><style>html,body,iframe{width:100%;height:100%;border:0;margin:0;display:block;overflow:hidden}</style><iframe sandbox="allow-scripts allow-same-origin allow-forms allow-pointer-lock" src="'+origin+'/html/index.html"></iframe>'});
      if (url.origin!==origin || !url.pathname.startsWith('/html/')) return route.abort();
      let key;
      try {key=decodeURIComponent(url.pathname.slice(6));}catch{return route.abort();}
      const body=files.get(key);
      if(!body)return route.abort();
      const asset=resource(key,body,TYPES);
      return route.fulfill({body,contentType:asset.type,
        headers:{...asset.headers,'Content-Security-Policy':"default-src 'self' data: blob: 'unsafe-inline' 'unsafe-eval'; connect-src 'self' data: blob:; form-action 'none'; base-uri 'self'; object-src 'none'"}});
    });
    await context.routeWebSocket?.('**/*',socket=>socket.close());
    const page=await context.newPage();
    page.setDefaultTimeout(7000);
    const shots=[];
    try {
      await page.goto('https://page.invalid/',{waitUntil:'load',timeout:10000});
      await page.locator('iframe').focus();
      await page.waitForTimeout(950);
      const start=page.frameLocator('iframe').getByRole('button',{name:/^(play|start|start game|开始|开始游戏|开玩|进入游戏)$/i}).first();
      if(await start.isVisible())await start.click({timeout:1200});
      else await page.keyboard.press('Space');
      for(const [key,delay] of [['ArrowRight',1000],['ArrowDown',1600],['ArrowLeft',1800],['ArrowUp',1400],['Space',1500],['ArrowRight',1200]]){
        await page.keyboard.press(key);
        await page.waitForTimeout(delay);
        const bytes=await page.screenshot({type:'png',timeout:6000});
        const src='data:image/png;base64,'+bytes.toString('base64');
        const {thumb,samples,blank}=await studio.evaluate(compose,{src});
        if(blank||shots.some(s=>s.samples.reduce((sum,v,i)=>sum+Math.abs(v-samples[i]),0)/samples.length<2))continue;
        shots.push({src,thumb,bytes,samples,slot:shots.length+1});
        if(shots.length===3)break;
      }
    } catch { /* A slow game may still have a usable cover or partial set. */ }
    for(const src of [art,shots[0]?.src].filter(Boolean)){
      try {
        const {cover,thumb}=await studio.evaluate(compose,{src,title});
        pictures.push({slot:0,thumb,bytes:Buffer.from(cover.split(',')[1],'base64')});
        break;
      } catch { /* Invalid artwork falls back to a game frame. */ }
    }
    pictures.push(...shots);
    return pictures;
  } finally { clearTimeout(timer);await browser.close().catch(()=>{}); }
}

function folder(s,g,id) {
  if(!/^[a-f0-9]{32}$/.test(id||''))throw new UserError('请重新打开首发资料。');
  return path.join(s.home,'materials',g.key,'itch',id);
}
function imageFile(s,g,id,slot) {
  if(!Number.isInteger(slot)||!names[slot])throw new UserError('图片编号无效。');
  const file=path.join(folder(s,g,id),names[slot]);
  const st=fs.lstatSync(file,{throwIfNoEntry:false});
  if(!st?.isFile()||st.size>4*1024*1024)throw new UserError('图片已失效，请重新取景。');
  return file;
}
function currentFile(s,g) {
  return path.join(s.home,'materials',g.key,'itch','current.json');
}
function preview(s,g,plan) {
  let current;
  try { current=readJson(currentFile(s,g),null); } catch { /* The generated index is disposable. */ }
  if (current?.version===1 && current.digest===plan.packageHash && /^[a-f0-9]{32}$/.test(current.id)) {
    const copy=copyFor(plan.files,s.title(g),current.copy);
    try {
      const images=readJson(folder(s,g,current.id)+'.json',[]);
      if (images.length<=4 && images.every(i=>imageFile(s,g,current.id,i.slot) && /^data:image\/jpeg;base64,/.test(i.thumb)))
        return {copy,images};
    } catch { /* Discard missing or expired local artwork, keeping edited copy. */ }
    return {copy,images:[]};
  }
  return {copy:copyFor(plan.files,s.title(g)),images:[]};
}

async function prepare(s,g,suggested,retake=false) {
  const original=s.previewOriginal(g), plan=s.analyse(g,'itch');
  const copy=copyFor(plan.files,s.title(g),suggested ?? preview(s,g,plan).copy);
  const art=coverSource(plan.files)||coverSource(original);
  const id=sha(JSON.stringify([3,plan.packageHash,copy,art&&sha(art)])).slice(0,32);
  const remember=()=>writeJson(currentFile(s,g),{version:1,id,digest:plan.packageHash,copy});
  const dir=folder(s,g,id);
  const index=dir+'.json';
  if(!retake){
    try {
      const cached=readJson(index,null);
      if(cached?.length===4 && cached.every((v,i)=>v.slot===i && imageFile(s,g,id,i))){remember();return {id,dir,copy,images:cached};}
    }catch { /* Regenerate an incomplete cache. */ }
  }
  const listing={id,dir,copy,images:[]};
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,'listing.txt'),['Title',copy.title,'','Project URL',copy.slug,'','Short description',copy.shortDescription,'','Description',copy.description,''].join('\n'));
  remember();
  // Only use trusted tooling, never require modules from the game being published.
  const pw=resolvePlaywright(s.home,s.playwrightOverride);
  if(!pw)return {...listing,warning:'缺少 Playwright，文案已就绪。可让 Cindy 配置截图工具后重新取景。'};
  try{
    const pics=await capture(pw,plan.files,copy.title,art);
    for(const {bytes,slot,thumb} of pics){
      fs.writeFileSync(path.join(dir,names[slot]),bytes);
      listing.images.push({slot,thumb});
    }
    writeJson(index,listing.images);
    if(pics.length<4)listing.warning='仅保留已取得的不同画面。可重新取景，或在作品页自行补图。';
  }catch(e){listing.warning=e instanceof UserError?e.message:'未能完成取景，文案仍可复制。请检查本机浏览器后重试。';}
  return listing;
}
module.exports={prepare,preview,imageFile,folder,copyFor,listingBrief,names};
