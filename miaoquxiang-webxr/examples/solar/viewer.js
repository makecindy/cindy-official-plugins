import * as T from './vendor/three.module.min.js';
import {makeLesson} from './lesson.js';
import {createXrDistance} from './xr-distance.js';
import {createXrPointers} from './xr-pointer.js';

const lesson = makeLesson(T);
const element = id => document.getElementById(id);
document.title = element('title').textContent = lesson.title;
element('instruction').textContent = lesson.instruction;
element('instruction').style.fontSize = lesson.textScale + 'rem';
document.documentElement.style.setProperty('--accent', lesson.accent);
element('feedback').style.fontSize = (1.12 * lesson.textScale) + 'rem';
const canvas = element('world');
const renderer = new T.WebGLRenderer({canvas, antialias:true});
renderer.setPixelRatio(Math.min(2, devicePixelRatio));
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType('local-floor');
const scene = new T.Scene();
const subject = new T.Group();
scene.add(subject);
scene.background = new T.Color(lesson.background);
const camera = new T.PerspectiveCamera(52,1,.05,100);
camera.position.set(0,1.6,0);
scene.add(new T.HemisphereLight(0xffffff,0x8194a9,1.8));
const light = new T.DirectionalLight(0xfff2d8,2.4);
light.position.set(1,4,3);
scene.add(light);
if (lesson.decor) scene.add(lesson.decor);
const entries = new Map();
for (const obj of lesson.objects) {
  entries.set(obj.mesh,obj);
  subject.add(obj.mesh);
}

function labelPanel(width,height,physicalWidth) {
  const surface = document.createElement('canvas');
  surface.width=width;
  surface.height=height;
  const ctx=surface.getContext('2d');
  const texture=new T.CanvasTexture(surface);
  texture.colorSpace=T.SRGBColorSpace;
  const mesh=new T.Mesh(new T.PlaneGeometry(physicalWidth,physicalWidth*height/width), new T.MeshBasicMaterial({map:texture}));
  function draw(text,initialSize) {
    let lines;
    let size=initialSize;
    do {
      ctx.font='600 '+size+'px "Microsoft YaHei", sans-serif';
      lines=[''];
      for (const letter of text) {
        const i=lines.length-1;
        if (ctx.measureText(lines[i]+letter).width > width-48) lines.push(letter);
        else lines[i]+=letter;
      }
      if(lines.length*size*1.28<=height-10 || size<=14) break;
      size-=2;
    } while(true);
    ctx.fillStyle='#132431';ctx.fillRect(0,0,width,height);
    ctx.fillStyle=lesson.accent;ctx.fillRect(0,0,6,height);
    ctx.textBaseline='middle';ctx.textAlign='center';ctx.fillStyle='#ffffff';
    lines.forEach((line,i)=>ctx.fillText(line,width/2,height/2+(i-(lines.length-1)/2)*size*1.28));
    texture.needsUpdate=true;
  }
  subject.add(mesh);
  return {mesh,draw};
}
const notice=labelPanel(1024,200,2.0);
notice.mesh.position.set(0,.73,-2.95);
notice.mesh.userData.informationOnly = true;
notice.draw(lesson.instruction+' · 滚轮调距',40*lesson.textScale);
const leave=labelPanel(320,92,.52);
leave.mesh.position.set(0,2.28,-2.8);
leave.draw('退出 XR',47);
notice.mesh.visible=leave.mesh.visible=false;
function subjectBounds() {
  const bounds = new T.Box3();
  for (const mesh of [...entries.keys(), notice.mesh, leave.mesh]) {
    bounds.union(new T.Box3().setFromObject(mesh));
  }
  return bounds.expandByScalar(.05);
}
const xrDistance = createXrDistance(renderer, subject, subjectBounds, report);

const ray=new T.Raycaster();
const targets=[...entries.keys(),leave.mesh,notice.mesh];
function findHit(caster) {
  return caster.intersectObjects(targets.filter(target=>target.visible),true)[0];
}
function activate(first) {
  if(!first) return;
  let node=first.object;
  if(node===leave.mesh) {
    endSession();
    return;
  }
  while(node && !entries.has(node)) node=node.parent;
  if(!node) return;
  const item=entries.get(node);
  const message=item.name+' · '+item.description;
  element('feedback').textContent=message;
  notice.draw(message,40*lesson.textScale);
}
canvas.addEventListener('click',event=>{
  if(renderer.xr.isPresenting) return;
  const r=canvas.getBoundingClientRect();
  ray.setFromCamera(new T.Vector2(2*(event.clientX-r.left)/r.width-1,1-2*(event.clientY-r.top)/r.height),camera);
  activate(findHit(ray));
});
const xrPointers = createXrPointers(renderer,scene,findHit,activate,()=>xrDistance.distance ?? 3,report);
function resize(){
  if(renderer.xr.isPresenting) return;
  const {width,height}=canvas.getBoundingClientRect();
  renderer.setSize(width,height,false);
  camera.aspect=width/height;
  camera.zoom=Math.min(1,camera.aspect/1.4);
  camera.updateProjectionMatrix();
}
new ResizeObserver(resize).observe(canvas);
resize();
renderer.setAnimationLoop((time,frame)=>{
  lesson.animate?.(time/1000);
  xrDistance.update(time,frame);
  xrPointers.update(frame);
  renderer.render(scene,camera);
});
const button=element('xr');
function report(stage,error){
  element('error').textContent=stage+' · '+error.message;
  console.error(stage,error);
}
async function endSession(){
  try {await renderer.xr.getSession()?.end();} catch(error){report('退出 XR 失败',error);}
}
renderer.xr.addEventListener('sessionstart',()=>{
  camera.zoom=1;
  camera.updateProjectionMatrix();
  notice.mesh.visible=leave.mesh.visible=true;
  button.textContent='退出 XR';
});
renderer.xr.addEventListener('sessionend',()=>{
  notice.mesh.visible=leave.mesh.visible=false;
  camera.position.set(0,1.6,0);
  camera.quaternion.identity();
  button.textContent='进入 XR';
  resize();
});
button.addEventListener('click',async()=>{
  if(renderer.xr.isPresenting){await endSession();return;}
  let session;
  button.disabled=true;
  try{
    element('error').textContent='';
    session=await navigator.xr.requestSession('immersive-vr',{requiredFeatures:['local-floor']});
    await renderer.xr.setSession(session);
  } catch(error){
    report('进入 XR 失败',error);
    if(session) await session.end().catch(e=>report('结束未就绪的会话失败',e));
  } finally {button.disabled=false;}
});
try {
  const supported=await navigator.xr?.isSessionSupported('immersive-vr');
  button.disabled=!supported;
  button.textContent=supported?'进入 XR':'当前浏览器无可用 XR';
} catch(error){button.textContent='XR 检测失败';report('检测 XR 失败',error);}
