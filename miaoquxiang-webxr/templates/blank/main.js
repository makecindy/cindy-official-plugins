import * as T from './vendor/three.module.min.js';
import { createXrDistance, simulationFor } from './xr-distance.js';

const canvas = document.getElementById('world');
const button = document.getElementById('xr');
const errorEl = document.getElementById('error');

const renderer = new T.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(2, devicePixelRatio));
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType('local-floor');

const scene = new T.Scene();
scene.background = new T.Color(0x111d29);
const subject = new T.Group();
scene.add(subject);

const camera = new T.PerspectiveCamera(50, 1, 0.05, 100);
camera.position.set(0, 1.55, 0);

scene.add(new T.HemisphereLight(0xffffff, 0x5c7285, 1.7));
const light = new T.DirectionalLight(0xfff4df, 2.2);
light.position.set(1.5, 4, 3);
scene.add(light);

const cube = new T.Mesh(
  new T.BoxGeometry(0.42, 0.42, 0.42),
  new T.MeshStandardMaterial({ color: 0x67ccd4, roughness: 0.3, metalness: 0.2 }),
);
cube.position.set(0, 1.45, -2.4);
subject.add(cube);

function report(stage, error) {
  errorEl.textContent = stage + ' · ' + (error?.message || String(error));
  console.error(stage, error);
}

const xrDistance = createXrDistance(
  renderer,
  subject,
  () => new T.Box3().setFromObject(subject).expandByScalar(0.05),
  report,
);

const simulate = simulationFor(renderer, camera, () => new T.Box3().setFromObject(subject).expandByScalar(0.05));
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
  cube.rotation.y = time * 0.0006;
  xrDistance.update(time, frame);
  renderer.render(scene, camera);
});

renderer.xr.addEventListener('sessionstart', () => { button.textContent = '退出 XR'; });
renderer.xr.addEventListener('sessionend', () => {
  camera.position.set(0, 1.55, 0);
  camera.quaternion.identity();
  button.textContent = '进入 XR';
  resize();
});

button.addEventListener('click', async () => {
  if (renderer.xr.isPresenting) {
    await renderer.xr.getSession()?.end().catch(error => report('退出 XR 失败', error));
    return;
  }
  let session;
  button.disabled = true;
  try {
    errorEl.textContent = '';
    session = await navigator.xr.requestSession('immersive-vr', { requiredFeatures: ['local-floor'] });
    await renderer.xr.setSession(session);
  } catch (error) {
    report('进入 XR 失败', error);
    if (session) await session.end().catch(() => {});
  } finally {
    button.disabled = false;
  }
});

try {
  const supported = await navigator.xr?.isSessionSupported('immersive-vr');
  button.disabled = !supported;
  button.textContent = supported ? '进入 XR' : '当前浏览器无可用 XR';
} catch (error) {
  button.textContent = 'XR 检测失败';
  report('检测 XR 失败', error);
}
