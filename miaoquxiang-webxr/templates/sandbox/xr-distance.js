import * as T from './vendor/three.module.min.js';

const clipPlanes = [
  [1, 0, 0, .92], [-1, 0, 0, .92],
  [0, 1, 0, .92], [0, -1, 0, .92],
  [0, 0, 1, 1], [0, 0, -1, 1],
];

function distanceRange(bounds, pose, views) {
  const head = new T.Vector3().copy(pose.transform.position);
  const center = bounds.getCenter(new T.Vector3());
  const origin = new T.Vector3(head.x - center.x, 0, head.z - center.z);
  const neutral = new T.Matrix4().makeTranslation(head.x, head.y, head.z)
    .multiply(new T.Matrix4().fromArray(pose.transform.inverse.matrix));
  let near = .05;
  let limit = Infinity;
  for (const view of views) {
    const camera = neutral.clone().multiply(new T.Matrix4().fromArray(view.transform.matrix)).invert();
    const clip = new T.Matrix4().fromArray(view.projectionMatrix).multiply(camera);
    const step = new T.Vector4(0, 0, -1, 0).applyMatrix4(clip);
    for (const x of [bounds.min.x, bounds.max.x]) {
      for (const y of [bounds.min.y, bounds.max.y]) {
        for (const z of [bounds.min.z, bounds.max.z]) {
          const point = new T.Vector4(x + origin.x, y, z + origin.z, 1).applyMatrix4(clip);
          for (const [a, b, c, d] of clipPlanes) {
            const value = a * point.x + b * point.y + c * point.z + d * point.w;
            const slope = a * step.x + b * step.y + c * step.z + d * step.w;
            if (!Number.isFinite(value + slope)) return null;
            if (slope > 1e-8) near = Math.max(near, -value / slope);
            else if (slope < -1e-8) limit = Math.min(limit, -value / slope);
            else if (value < 0) return null;
          }
        }
      }
    }
  }
  if (!Number.isFinite(near) || limit < near) return null;
  const preferred = Math.min(limit, near * 1.12);
  return { origin, near, preferred, far: Math.min(limit, preferred * 1.30) };
}


// Only the browser reference view uses this synthetic projection. The immersive
// path below reads the actual projection and pose for every active XR view.
export function simulationFor(renderer, camera, getBounds) {
  if (new URLSearchParams(location.search).get('webxrSimulation') !== '45') return () => {};
  const original = camera.clone();
  const notify = result => {
    window.__webxrSimulation = result;
    if (parent !== window) parent.postMessage({ type: 'webxr-simulation', result }, '*');
  };
  renderer.xr.addEventListener('sessionstart', () => {
    camera.position.copy(original.position);
    camera.fov = original.fov;
    camera.updateProjectionMatrix();
    notify({ active: false });
  });
  return () => {
    if (renderer.xr.isPresenting) return;
    camera.fov = 45;
    camera.updateProjectionMatrix();
    const head = original.position;
    const inverse = new T.Matrix4().makeTranslation(-head.x, -head.y, -head.z);
    const pose = { transform: { position: head, inverse: { matrix: inverse.elements } } };
    const views = [-.032, .032].map(offset => ({
      transform: { matrix: new T.Matrix4().makeTranslation(head.x + offset, head.y, head.z).elements },
      projectionMatrix: camera.projectionMatrix.elements,
    }));
    const bounds = getBounds();
    const range = !bounds.isEmpty() && distanceRange(bounds, pose, views);
    if (!range) {
      notify({ active: true, fits: false, verticalFov: camera.fov, reason: '无法在模拟视野内容纳主体和控件' });
      return;
    }
    // Move only the desktop camera. Keep authored coordinates intact for XR.
    camera.position.copy(head).sub(range.origin);
    camera.position.z += range.preferred;
    camera.updateMatrixWorld(true);
    const checks = ['near', 'preferred', 'far'].map(key => {
      const distance = range[key];
      const shift = range.origin.clone();
      shift.z -= distance;
      const box = bounds.clone().translate(shift);
      const fits = views.every(view => {
        const eye = new T.Matrix4().fromArray(view.transform.matrix).invert();
        const clip = camera.projectionMatrix.clone().multiply(eye);
        for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) {
          for (const z of [box.min.z, box.max.z]) {
            const p = new T.Vector3(x, y, z).applyMatrix4(clip);
            if (!(Math.max(Math.abs(p.x), Math.abs(p.y)) <= .920001 && Math.abs(p.z) <= 1.000001)) return false;
          }
        }
        return true;
      });
      return { key, distance, fits };
    });
    notify({ active: true, verticalFov: camera.fov, aspect: camera.aspect, eyeSeparation: .064,
      fits: checks.every(check => check.fits), checks });
  };
}

export function activeXrViews(renderer, pose) {
  const cameras = renderer.xr.getCamera().cameras;
  return pose.views.filter((_, index) => {
    const viewport = cameras[index]?.viewport;
    return viewport?.z > 0 && viewport.w > 0;
  });
}

export function createXrDistance(renderer, root, getBounds, report) {
  const authored = root.position.clone();
  let range;
  let distance;
  let previousTime;
  let reported = false;
  function place() {
    root.position.copy(authored).add(range.origin);
    root.position.z -= distance;
    root.updateMatrixWorld(true);
  }
  function move(amount) {
    if (!range || !Number.isFinite(amount)) return;
    distance = T.MathUtils.clamp(distance + amount * range.preferred, range.near, range.far);
    place();
  }
  function update(time, frame) {
    if (!frame) return;
    if (!range) {
      const space = renderer.xr.getReferenceSpace();
      const pose = space && frame.getViewerPose(space);
      if (!pose) return;
      const views = activeXrViews(renderer, pose);
      if (!views.length) return;
      const bounds = getBounds();
      range = bounds.isEmpty() ? null : distanceRange(bounds, pose, views);
      if (!range) {
        if (!reported) report('计算 XR 摆位失败', new Error('实际视图无法容纳主体和控件 · 有效视图 ' + views.length));
        reported = true;
        return;
      }
      distance = range.preferred;
      place();
    }
    const seconds = previousTime === undefined ? 0 : Math.min((time - previousTime) / 1000, .05);
    previousTime = time;
    for (const {gamepad} of frame.session.inputSources) {
      const axis = gamepad?.mapping === 'xr-standard' ? gamepad.axes[3] : 0;
      if (Math.abs(axis) > .15) {
        move(axis * seconds * .65);
        break;
      }
    }
  }
  window.addEventListener('wheel', event => {
    if (!renderer.xr.isPresenting || !range) return;
    event.preventDefault();
    const pixels = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? innerHeight : 1);
    move(pixels * .001);
  }, {passive: false});
  renderer.xr.addEventListener('sessionend', () => {
    root.position.copy(authored);
    root.updateMatrixWorld(true);
    range = undefined;
    previousTime = undefined;
    reported = false;
  });
  return { update, get distance() { return range ? distance : undefined; } };
}
