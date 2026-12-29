const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
let W;
let H;
let SEA;
let sky;
let dots;

function resize() {
  W = innerWidth;
  canvas.width = W;
  canvas.height = innerHeight;
  H = innerHeight;
  SEA = H - Math.max(96,insetBottom+30);
  sky = ctx.createLinearGradient(0, 0, 0, SEA);
  sky.addColorStop(0, '#1b1147');
  sky.addColorStop(0.55, '#5a2a82');
  sky.addColorStop(1, '#ff8a6b');
  dots = Array.from({ length: 46 }, (_, i) => ({ x: (i * 97) % W, y: (i * 61) % (SEA * 0.7), r: 0.6 + (i % 3) * 0.5, p: i }));
}

let boat;
let target;
let items;
let sparks;
let score;
let misses;
let last = performance.now();
let wait;
let demo = true;

function restart() {
  boat = W / 2;
  target = W / 2;
  items = [{ x: W * 0.32, y: H * 0.3, speed: 150, spin: 0 }, { x: W * 0.7, y: H * 0.12, speed: 150, spin: 1 }];
  sparks = [];
  score = 0;
  misses = 0;
  wait = 0.6;
}

function star(x, y, r, turn) {
  ctx.beginPath();
  for (let i = 0; i < 10; i += 1) {
    const angle = turn - Math.PI / 2 + (i * Math.PI) / 5;
    const size = i % 2 ? r * 0.5 : r;
    ctx.lineTo(x + Math.cos(angle) * size, y + Math.sin(angle) * size);
  }
  ctx.closePath();
  ctx.fill();
}

function wave(y, color, speed, height, now) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(0, H);
  for (let x = 0; x <= W; x += 12) ctx.lineTo(x, y + Math.sin(x / 46 + now / speed) * height);
  ctx.lineTo(W, H);
  ctx.fill();
}

function update(dt) {
  if (!running) return;
  if (misses >= 5 && demo) restart();
  if (misses >= 5) return;
  if (demo && items.length) target = items.reduce((a, b) => (a.y > b.y ? a : b)).x;
  boat += (target - boat) * Math.min(1, dt * 9);
  wait -= dt;
  if (wait <= 0) {
    wait = Math.max(0.35, 0.95 - score * 0.015);
    items.push({ x: 30 + Math.random() * (W - 60), y: -20, speed: 160 + score * 4, spin: Math.random() * 6 });
  }
  for (const item of items) { item.y += item.speed * dt; item.spin += dt * 2; }
  items = items.filter((item) => {
    if (item.y > SEA - 34 && item.y < SEA + 14 && Math.abs(item.x - boat) < 54) {
      score += 1;
      if (!demo) recordCatch();
      for (let i = 0; i < 12; i += 1) sparks.push({ x: item.x, y: item.y, vx: Math.cos(i) * 130, vy: Math.sin(i * 2) * 90 - 90, life: 0.6 });
      return false;
    }
    if (item.y > H) { misses += 1; return false; }
    return true;
  });
  for (const s of sparks) { s.x += s.vx * dt; s.y += s.vy * dt; s.vy += 260 * dt; s.life -= dt; }
  sparks = sparks.filter((s) => s.life > 0);
}

function draw(now) {
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, W, H);
  for (const d of dots) {
    ctx.globalAlpha = 0.45 + Math.sin(now / 600 + d.p) * 0.35;
    ctx.fillStyle = '#fff';
    ctx.fillRect(d.x, d.y, d.r * 2, d.r * 2);
  }
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#ffe3b8';
  ctx.beginPath();
  ctx.arc(W * 0.74, SEA - 66, 46, 0, Math.PI * 2);
  ctx.fill();
  wave(SEA - 8, '#7c3a86', 900, 6, now);
  ctx.save();
  ctx.translate(boat, SEA + 2 + Math.sin(now / 420) * 4);
  ctx.rotate((target - boat) / 900);
  ctx.fillStyle = '#fff4e2';
  ctx.beginPath(); ctx.moveTo(-2, -74); ctx.lineTo(-2, -18); ctx.lineTo(-40, -18); ctx.fill();
  ctx.fillStyle = '#ffc96b';
  ctx.beginPath(); ctx.moveTo(4, -62); ctx.lineTo(4, -18); ctx.lineTo(34, -18); ctx.fill();
  ctx.fillStyle = '#e2543f';
  ctx.beginPath(); ctx.moveTo(-54, -12); ctx.lineTo(54, -12); ctx.lineTo(34, 18); ctx.lineTo(-34, 18); ctx.fill();
  ctx.restore();
  wave(SEA + 14, '#46247a', 700, 7, now + 900);
  wave(SEA + 44, '#2c1760', 560, 6, now);
  for (const item of items) {
    ctx.shadowColor = '#ffd86b';
    ctx.shadowBlur = 22;
    ctx.fillStyle = '#ffe07a';
    star(item.x, item.y, 18, item.spin);
  }
  ctx.shadowBlur = 0;
  ctx.fillStyle = '#ffe9a8';
  for (const s of sparks) { ctx.globalAlpha = s.life / 0.6; ctx.fillRect(s.x, s.y, 4, 4); }
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#fff';
  ctx.font = '700 40px system-ui';
  ctx.fillText(score, insetLeft+20, inset + 48);
  ctx.font = '14px system-ui';
  ctx.fillText(demo ? '点一下开始接星星' : `还能漏 ${5 - misses} 颗 · 最佳 ${best}`, insetLeft+20, inset + 72, Math.max(60,W-insetLeft-insetRight-40));
  if (misses >= 5) {
    ctx.font = '700 24px system-ui';
    ctx.fillText('这局结束，点“重来”再玩', 66, H / 2);
  }
}

function frame(now) {
  update(Math.min(0.05, (now - last) / 1000));
  last = now;
  draw(now);
  requestAnimationFrame(frame);
}

canvas.addEventListener('pointerdown', (event) => { if (demo && !inPlay) { demo = false; restart(); } target = event.offsetX; });
canvas.addEventListener('pointermove', (event) => { if (!demo) target = event.offsetX; });
addEventListener('keydown', (event) => {
  if (event.key === 'ArrowLeft') target = Math.max(30, target - 46);
  if (event.key === 'ArrowRight') target = Math.min(W - 30, target + 46);
});
addEventListener('resize', () => { const early = H < 200; resize(); if (early) restart(); });
let insetLeft=0, insetRight=0, insetBottom=0;
let running = true, inset = 0, best = 0, inPlay = false;
const post = (type, extra = {}) => parent.postMessage({ __g:1, type, ...extra }, '*');
const red = window.xhs?.miniTool;
const b = window.toy;
const safe = ({top=0,left=0,right=0,bottom=0}) => {
  inset=top;insetLeft=left;insetRight=right;insetBottom=bottom;
  SEA=H-Math.max(96,bottom+30);
  document.getElementById('restart').style.right=(right+12)+'px';
  document.getElementById('restart').style.top = (inset+10)+'px';
};
function recordCatch() {
  best = Math.max(best,score);
  if (inPlay) {
    post('store',{data:{best}});
    post('haptic',{kind:'impact',style:'light'});
  }
  if (red) {
    red.vibrateShort({type:'light'}).catch(()=>{});
    red.setStorage({key:'best',data:String(best)}).catch(()=>{});
  }
  if (b) b.setCloudStorage({best:String(best)}).catch(()=>{});
  (red||b)?.submitScore({score}).catch(()=>{});
}
if (b) {
  b.isSupport('onContainerChange').then(ok=>{if(ok)b.onContainerChange(state=>safe(state.safeArea));});
  b.isSupport('onPlayerChange').then(ok=>{if(ok)b.onPlayerChange(state=>{if(!demo) running = !state.duration || state.playing || !state.position;});});
  b.getCloudStorage(['best']).then(v=>{best=Number(v.best)||0;}).catch(()=>{});
}
if (red) {
  document.getElementById('restart').addEventListener('click',restart);
  const measure=()=>red.getWindowInfo().then(g=>safe({
    top:Math.max(g.safeArea.top,...Object.values(g.menuButtons).map(v=>v?.bottom||0)),
    left:Math.max(g.safeArea.left,g.gestureArea.right),right:g.windowWidth-g.safeArea.right,bottom:g.windowHeight-g.safeArea.bottom
  }));
  measure();addEventListener('resize',measure);
  red.getStorage({key:'best'}).then(v=>{best=Number(v.data)||0;}).catch(()=>{});
  red.onGyroscopeChange(({y})=>{target=Math.max(0,Math.min(W,boat+y*70));});
  red.startGyroscope({interval:'game'}).catch(()=>{});
}
try { best = Number(JSON.parse(window.name || '{}').feedStore?.best)||0; } catch {}
addEventListener('message',e=>{
  const m=e.data;
  if(e.source!==parent || m?.__h!==1) return;
  inPlay=true;
  if(m.safe) safe(m.safe);
  if(m.type==='run')running=!!m.on;
  if(m.type==='restart')restart();
  if(m.type==='mode'||m.type==='init'){
    if(m.mode==='human' && demo){post('level',{level:'harbor',event:'start'});running=true;}
    demo=m.mode!=='human';
    if(m.save?.best)best=Number(m.save.best);
  }
});
window.xdPreview?.panel({'重新开始':restart,'测试得分':()=>{score+=10;recordCatch();},'进入结算':()=>{misses=5;}});
resize();
restart();
requestAnimationFrame(frame);
if(parent!==window) {
  post('ready');
  setInterval(()=>{if(inPlay && running)post('state',{score,over:misses>=5});},500);
}
