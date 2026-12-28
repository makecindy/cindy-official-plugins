export function makeScene(T) {
  const base = new T.Mesh(
    new T.CylinderGeometry(0.95, 1.05, 0.12, 32),
    new T.MeshStandardMaterial({ color: 0x203746, roughness: 0.78, metalness: 0.12 }),
  );
  base.position.set(0, 0.96, -2.6);

  const ring = new T.Mesh(
    new T.TorusGeometry(0.96, 0.015, 12, 48),
    new T.MeshStandardMaterial({ color: 0x7fd8dd, roughness: 0.35, metalness: 0.4 }),
  );
  ring.rotation.x = Math.PI / 2;
  ring.position.set(0, 1.03, -2.6);

  const decor = new T.Group();
  decor.add(base, ring);

  const crystal = new T.Mesh(
    new T.OctahedronGeometry(0.28, 0),
    new T.MeshStandardMaterial({ color: 0x54c5cc, roughness: 0.25, metalness: 0.25, flatShading: true }),
  );
  crystal.position.set(-0.36, 1.38, -2.55);

  const beacon = new T.Mesh(
    new T.DodecahedronGeometry(0.24, 0),
    new T.MeshStandardMaterial({ color: 0xf0b265, roughness: 0.32, metalness: 0.2, flatShading: true }),
  );
  beacon.position.set(0.38, 1.34, -2.55);

  return {
    title: 'WebXR 互动沙盘',
    instruction: '点选沙盘上的目标查看详情；进入 XR 后支持滚轮或摇杆调距。',
    background: 0x132635,
    accent: '#7fd8dd',
    textScale: 1,
    decor,
    objects: [
      { id: 'crystal', name: '青蓝晶体', description: '用于展示主体的几何轮廓与选中反馈。', mesh: crystal },
      { id: 'beacon', name: '琥珀信标', description: '与左侧目标配合，验证多目标点选与状态切换。', mesh: beacon },
    ],
    animate(seconds) {
      crystal.rotation.y = seconds * 0.65;
      crystal.position.y = 1.38 + Math.sin(seconds * 1.8) * 0.035;
      beacon.rotation.y = -seconds * 0.55;
      beacon.position.y = 1.34 + Math.cos(seconds * 1.6) * 0.03;
    },
  };
}
