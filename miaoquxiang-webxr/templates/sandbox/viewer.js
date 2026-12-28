import * as T from './vendor/three.module.min.js';
import { makeScene } from './scene.js';
import { createXrDistance, simulationFor } from './xr-distance.js';
import { createXrPointers } from './xr-pointer.js';

const spec = makeScene(T);
const element = id => document.getElementById(id);
document.title = element('title').textContent = spec.title;
element('instruction').textContent = spec.instruction;
document.documentElement.style.setProperty('--accent', spec.accent || '#7fd8dd');

const canvas = element('world');
const renderer = new T.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(2, devicePixelRatio));
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType('local-floor');

const scene = new T.Scene();
const subject = new T.Group();
scene.add(subject);
scene.background = new T.Color(spec.background ?? 0x132635);

const camera = new T.PerspectiveCamera(50, 1, 0.05, 100);
camera.position.set(0, 1.58, 0);

scene.add(new T.HemisphereLight(0xffffff, 0x5c7285, 1.7));
const keyLight = new T.DirectionalLight(0xfff4df, 2.3);
keyLight.position.set(1.5, 4.2, 3.0);
scene.add(keyLight);

if (spec.decor) subject.add(spec.decor);

const entries = new Map();
let selectedNode = null;
for (const obj of spec.objects) {
  entries.set(obj.mesh, obj);
  subject.add(obj.mesh);
}

function labelPanel(width, height, physicalWidth) {
  const surface = document.createElement('canvas');
  surface.width = width;
  surface.height = height;
  const ctx = surface.getContext('2d');
  const texture = new T.CanvasTexture(surface);
  texture.colorSpace = T.SRGBColorSpace;
  const mesh = new T.Mesh(
    new T.PlaneGeometry(physicalWidth, (physicalWidth * height) / width),
    new T.MeshBasicMaterial({ map: texture }),
  );
  function draw(text, initialSize) {
    let lines;
    let size = initialSize;
    do {
      ctx.font = '600 ' + size + 'px "Microsoft YaHei", sans-serif';
      lines = [''];
      for (const letter of text) {
        const i = lines.length - 1;
        if (ctx.measureText(lines[i] + letter).width > width - 48) lines.push(letter);
        else lines[i] += letter;
      }
      if (lines.length * size * 1.28 <= height - 10 || size <= 14) break;
      size -= 2;
    } while (true);
    ctx.fillStyle = '#132431';
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = spec.accent || '#7fd8dd';
    ctx.fillRect(0, 0, 8, height);
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    ctx.fillStyle = '#ffffff';
    lines.forEach((line, i) => ctx.fillText(line, width / 2, height / 2 + (i - (lines.length - 1) / 2) * size * 1.28));
    texture.needsUpdate = true;
  }
  subject.add(mesh);
  return { mesh, draw };
}

const textScale = spec.textScale || 1;
const notice = labelPanel(1024, 200, 1.9);
notice.mesh.position.set(0, 0.62, -2.55);
notice.mesh.userData.informationOnly = true;
notice.draw(spec.instruction, 38 * textScale);

const leave = labelPanel(320, 92, 0.48);
leave.mesh.position.set(0, 2.02, -2.6);
leave.draw('退出 XR', 46);
notice.mesh.visible = leave.mesh.visible = false;

function subjectBounds() {
  const bounds = new T.Box3();
  const nodes = [...entries.keys(), notice.mesh, leave.mesh];
  if (spec.decor) nodes.push(spec.decor);
  for (const mesh of nodes) bounds.union(new T.Box3().setFromObject(mesh));
  return bounds.expandByScalar(0.05);
}

const xrDistance = createXrDistance(renderer, subject, subjectBounds, report);
const ray = new T.Raycaster();
const targets = [...entries.keys(), leave.mesh, notice.mesh];

function findHit(caster) {
  return caster.intersectObjects(targets.filter(target => target.visible), true)[0];
}

function setHighlight(node, active) {
  if (!node?.material?.emissive) return;
  node.material.emissive.setHex(active ? 0x264857 : 0x000000);
}

function activate(first) {
  if (!first) return;
  let node = first.object;
  if (node === leave.mesh) {
    endSession();
    return;
  }
  while (node && !entries.has(node)) node = node.parent;
  if (!node) return;
  if (selectedNode && selectedNode !== node) setHighlight(selectedNode, false);
  selectedNode = node;
  setHighlight(selectedNode, true);
  const item = entries.get(node);
  const message = item.name + ' · ' + item.description;
  element('feedback').textContent = message;
  notice.draw(message, 38 * textScale);
}

canvas.addEventListener('click', event => {
  if (renderer.xr.isPresenting) return;
  const r = canvas.getBoundingClientRect();
  ray.setFromCamera(new T.Vector2((2 * (event.clientX - r.left)) / r.width - 1, 1 - (2 * (event.clientY - r.top)) / r.height), camera);
  activate(findHit(ray));
});

const xrPointers = createXrPointers(renderer, scene, findHit, activate, () => xrDistance.distance ?? 2.6, report);

const simulate = simulationFor(renderer, camera, subjectBounds);
function resize() {
  if (renderer.xr.isPresenting) return;
  const { width, height } = canvas.getBoundingClientRect();
  if (!width || !height) return;
  renderer.setSize(width, height, false);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
  simulate();
}
new ResizeObserver(resize).observe(canvas);
resize();

renderer.setAnimationLoop((time, frame) => {
  spec.animate?.(time / 1000);
  xrDistance.update(time, frame);
  xrPointers.update(frame);
  renderer.render(scene, camera);
});

const button = element('xr');
function report(stage, error) {
  element('error').textContent = stage + ' · ' + (error?.message || String(error));
  console.error(stage, error);
}
async function endSession() {
  try { await renderer.xr.getSession()?.end(); } catch (error) { report('退出 XR 失败', error); }
}

renderer.xr.addEventListener('sessionstart', () => {
  notice.mesh.visible = leave.mesh.visible = true;
  button.textContent = '退出 XR';
});
renderer.xr.addEventListener('sessionend', () => {
  notice.mesh.visible = leave.mesh.visible = false;
  camera.position.set(0, 1.58, 0);
  camera.quaternion.identity();
  button.textContent = '进入 XR';
  resize();
});

button.addEventListener('click', async () => {
  if (renderer.xr.isPresenting) { await endSession(); return; }
  let session;
  button.disabled = true;
  try {
    element('error').textContent = '';
    session = await navigator.xr.requestSession('immersive-vr', { requiredFeatures: ['local-floor'] });
    await renderer.xr.setSession(session);
  } catch (error) {
    report('进入 XR 失败', error);
    if (session) await session.end().catch(e => report('结束未就绪的会话失败', e));
  } finally {
    button.disabled = false;
  }
});

// Expose lightweight verification hooks for automated visual/interaction QA.
window.__webxrProbe = {
  getState: () => ({
    title: spec.title,
    selected: selectedNode ? entries.get(selectedNode)?.id || entries.get(selectedNode)?.name : null,
    objectCount: entries.size,
    presenting: renderer.xr.isPresenting,
    xrDistance: xrDistance.distance ?? null,
    feedback: element('feedback').textContent,
    error: element('error').textContent,
  }),
  getTargets: () => {
    const rect = canvas.getBoundingClientRect();
    camera.updateMatrixWorld(true);
    return [...entries.entries()].map(([mesh, item]) => {
      const worldPos = new T.Vector3();
      mesh.getWorldPosition(worldPos);
      const projected = worldPos.clone().project(camera);
      return {
        id: item.id || item.name,
        name: item.name,
        visible: projected.z >= -1 && projected.z <= 1 && Math.abs(projected.x) <= 1 && Math.abs(projected.y) <= 1,
        clientX: rect.left + ((projected.x + 1) / 2) * rect.width,
        clientY: rect.top + ((1 - projected.y) / 2) * rect.height,
      };
    });
  },
};

try {
  const supported = await navigator.xr?.isSessionSupported('immersive-vr');
  button.disabled = !supported;
  button.textContent = supported ? '进入 XR' : '当前浏览器无可用 XR';
} catch (error) {
  button.textContent = 'XR 检测失败';
  report('检测 XR 失败', error);
}
