export function makeLesson(T) {
  const mesh = new T.Mesh(new T.IcosahedronGeometry(.42), new T.MeshStandardMaterial({color:0x54c5cc,flatShading:true}));
  mesh.position.set(0,1.6,-2.8);
  return {title:'点选立体物体',instruction:'点选晶体，查看它的名称。',background:0x183248,accent:'#86dce1',textScale:1,objects:[{name:'晶体',description:'转动视角，可以观察不同的面。',mesh}]};
}
