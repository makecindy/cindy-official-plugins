import * as T from './vendor/three.module.min.js';
import {activeXrViews} from './xr-distance.js';

const cursorSize = .012;
const edgeDepth = 1.25;

export function createXrPointers(renderer, scene, findHit, activate, getDistance, report) {
  const visuals = new Map();
  const ray = new T.Raycaster();
  const end = new T.Vector3();
  const local = new T.Vector3();
  const world = new T.Matrix4();
  const inputMatrix = new T.Matrix4();
  const beamDirection = new T.Vector3(0,0,-1);
  const head = new T.Matrix4();
  const clip = new T.Matrix4();
  const viewPoint = new T.Vector4();
  const center = new T.Vector4();
  const step = new T.Vector4();
  const direction = new T.Vector2();
  const axis = new T.Vector3(0,0,1);
  const turning = new T.Quaternion();
  const beamGeometry = new T.BufferGeometry().setFromPoints([new T.Vector3(),new T.Vector3(0,0,-1)]);
  const dotGeometry = new T.SphereGeometry(1,12,8);
  const arrowGeometry = new T.CircleGeometry(1,3);
  const beamMaterial = new T.LineBasicMaterial({color:0xe7f7ff,transparent:true,opacity:.55,depthWrite:false});
  const dotMaterial = new T.MeshBasicMaterial({color:0xaee7f1});
  const hitMaterial = new T.MeshBasicMaterial({color:0xffdc91});
  const arrowMaterial = new T.MeshBasicMaterial({color:0xffdc91,depthTest:false,depthWrite:false});

  function sourceRay(frame, source, space) {
    const pose = frame.getPose(source.targetRaySpace, space);
    if (!pose) return false;
    inputMatrix.fromArray(pose.transform.matrix);
    ray.ray.origin.setFromMatrixPosition(inputMatrix);
    ray.ray.direction.copy(beamDirection).transformDirection(inputMatrix);
    return true;
  }

  function visual(source) {
    if (!visuals.has(source)) {
      const group = new T.Group();
      const beam = new T.Line(beamGeometry,beamMaterial);
      const dot = new T.Mesh(dotGeometry,dotMaterial);
      const arrow = new T.Mesh(arrowGeometry,arrowMaterial);
      group.name = 'xr-pointer-' + source.handedness;
      arrow.renderOrder = 10;
      group.add(beam,dot,arrow);
      scene.add(group);
      visuals.set(source,{group,beam,dot,arrow});
    }
    return visuals.get(source);
  }

  function showEdge(arrow, pose, views) {
    if (views.some(view => {
      world.fromArray(view.transform.inverse.matrix);
      viewPoint.set(end.x,end.y,end.z,1).applyMatrix4(world);
      if (viewPoint.z >= 0) return false;
      viewPoint.applyMatrix4(clip.fromArray(view.projectionMatrix));
      return Math.max(Math.abs(viewPoint.x),Math.abs(viewPoint.y),Math.abs(viewPoint.z)) <= viewPoint.w;
    })) return false;

    local.copy(end).applyMatrix4(world.fromArray(pose.transform.inverse.matrix));
    direction.set(Math.atan2(local.x,-local.z),Math.atan2(local.y,Math.hypot(local.x,local.z))).normalize();
    head.fromArray(pose.transform.matrix);
    let edge = Infinity;
    for (const view of views) {
      clip.fromArray(view.projectionMatrix)
        .multiply(world.fromArray(view.transform.inverse.matrix))
        .multiply(head);
      center.set(0,0,-edgeDepth,1).applyMatrix4(clip);
      step.set(direction.x,direction.y,0,0).applyMatrix4(clip);
      for (const component of ['x','y']) {
        for (const side of [-1,1]) {
          const room = .84*center.w - side*center[component];
          const motion = side*step[component] - .84*step.w;
          if (motion > 0) edge = Math.min(edge,room/motion);
        }
      }
    }
    if (!Number.isFinite(edge) || edge <= 0) return false;
    arrow.position.set(direction.x*edge,direction.y*edge,-edgeDepth).applyMatrix4(head);
    arrow.quaternion.setFromRotationMatrix(head).multiply(turning.setFromAxisAngle(axis,Math.atan2(direction.y,direction.x)));
    arrow.scale.setScalar(cursorSize);
    return true;
  }

  function update(frame) {
    if (!frame) return;
    const space = renderer.xr.getReferenceSpace();
    const pose = space && frame.getViewerPose(space);
    const views = pose ? activeXrViews(renderer,pose) : [];
    const sources = new Set(frame.session.inputSources);
    for (const [source,{group}] of visuals) {
      if (sources.has(source)) group.visible = false;
      else {
        scene.remove(group);
        visuals.delete(source);
      }
    }
    if (!views.length) return;
    for (const source of sources) {
      if (!sourceRay(frame,source,space)) continue;
      const {group,beam,dot,arrow} = visual(source);
      group.visible = true;
      const hit = findHit(ray);
      const distance = hit?.distance ?? getDistance();
      ray.ray.at(distance,end);
      beam.position.copy(ray.ray.origin);
      beam.quaternion.setFromUnitVectors(beamDirection,ray.ray.direction);
      beam.scale.z = distance;
      dot.position.copy(end);
      dot.scale.setScalar(Math.max(.004,distance*.0024));
      dot.material = hit && !hit.object.userData.informationOnly ? hitMaterial : dotMaterial;
      arrow.visible = showEdge(arrow,pose,views);
      dot.visible = !arrow.visible;
    }
  }

  function select(event) {
    const space = renderer.xr.getReferenceSpace();
    if (!space || !sourceRay(event.frame,event.inputSource,space)) {
      report('暂时无法点选',new Error('当前输入缺少射线姿态 · '+event.inputSource.handedness));
      return;
    }
    activate(findHit(ray));
  }
  let session;
  renderer.xr.addEventListener('sessionstart', () => {
    session = renderer.xr.getSession();
    session.addEventListener('select',select);
  });
  renderer.xr.addEventListener('sessionend', () => {
    session?.removeEventListener('select',select);
    session = undefined;
    for (const {group} of visuals.values()) scene.remove(group);
    visuals.clear();
  });
  return {update};
}
