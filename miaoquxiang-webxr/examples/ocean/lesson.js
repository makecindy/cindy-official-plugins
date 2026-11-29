export function makeLesson(T) {
  const decor = new T.Group();
  function oval(parent, color, center, size, tilt = 0) {
    const shape = new T.Mesh(new T.SphereGeometry(1, 36, 24), new T.MeshStandardMaterial({color, roughness:0.72}));
    shape.position.set(...center);
    shape.scale.set(...size);
    shape.rotation.z = tilt;
    parent.add(shape);
    return shape;
  }
  function eye(parent, x, y, z, r) {
    oval(parent, 0xffefd2, [x,y,z], [r,r,r*.55]);
    oval(parent, 0x183045, [x,y,z+r*.48], [r*.58,r*.68,r*.19]);
    oval(parent, 0xffffff, [x+r*.19,y+r*.25,z+r*.63], [r*.16,r*.16,r*.11]);
  }

  const fish = new T.Group();
  oval(fish,0xef782d,[-.36,.02,0],[.16,.2,.09],-.25);
  oval(fish,0xed6927,[0,0,0],[.35,.23,.17]);
  for (const x of [-.19,.09]) {
    const cross = Math.sqrt(1-(x/.35)**2);
    oval(fish,0xfff3d7,[x,0,0],[.067,.236*cross,.177*cross]);
  }
  oval(fish,0xe87622,[-.03,-.04,.16],[.105,.058,.035],.38);
  eye(fish,.22,.06,.135,.055);
  fish.position.set(-1.12,1.62,-2.9);

  const turtle = new T.Group();
  for(const side of [-1,1]) {
    oval(turtle,0x63b794,[.13,-.035,side*.23],[.12,.055,.21],-.24);
    oval(turtle,0x63b794,[-.22,-.05,side*.16],[.105,.04,.11]);
  }
  oval(turtle,0xadd495,[0,-.02,0],[.34,.115,.23]);
  oval(turtle,0x3c8c67,[-.02,.05,0],[.32,.15,.23]);
  for(const x of [-.17,0,.15]) oval(turtle,0x82af69,[x,.167-Math.abs(x)*.2,.008],[.072,.036,.084]);
  oval(turtle,0x83c69d,[.32,.04,0],[.16,.113,.123]);
  eye(turtle,.373,.079,.093,.039);
  turtle.rotation.x=.32;
  turtle.rotation.y=-.26;
  turtle.position.set(0,1.64,-2.85);

  const octopus = new T.Group();
  for(let i=0;i<8;i++) {
    const a=i*Math.PI/4;
    const points = [[.09,-.09],[.16,-.23],[.27,-.27],[.32,-.205]].map(([r,h])=>new T.Vector3(r*Math.cos(a),h,r*Math.sin(a)));
    const arm = new T.Mesh(new T.TubeGeometry(new T.CatmullRomCurve3(points),18,.041,12,false),new T.MeshStandardMaterial({color:0xc878a1}));
    octopus.add(arm);
    oval(octopus,0xc878a1,points[3].toArray(),[.041,.041,.041]);
  }
  oval(octopus,0xd684ab,[0,.07,0],[.23,.26,.19]);
  for(const x of [-.091,.091]) eye(octopus,x,.058,.167,.045);
  octopus.position.set(1.12,1.64,-2.9);

  oval(decor,0x437b79,[0,-.19,-3.6],[5,.49,1.9]);
  for(let i=0;i<22;i++) {
    const x=-3.4+i*.32, z=-3.8-.26*Math.cos(i*2);
    oval(decor,0x618d82,[x,.24,z],[.13+i%3*.035,.079,.11]);
    if(i%3===0) {
      for(const n of [-1,0,1]) oval(decor,0x358c79,[x+n*.075,.43,z],[.035,.18+.07*Math.cos(i+n),.04],-.33*n);
    }
  }
  const objects = [
    {name:'小丑鱼', description:'它身上有白色条带，常在海葵的触手间躲藏。',mesh:fish},
    {name:'海龟', description:'它用鳍状的前肢划水，游一阵就要浮上海面呼吸。',mesh:turtle},
    {name:'章鱼', description:'它有八条腕，每条腕上都有吸盘，可以抓牢食物。',mesh:octopus}
  ];
  return {title:'珊瑚礁里的邻居',instruction:'点一点你喜欢的海洋动物，看看它叫什么、有什么本领。',background:0x174f65,accent:'#99e5c8',textScale:1.25,objects,decor,
    animate(time){objects.forEach(({mesh},i)=>{mesh.position.y=1.6+.037*Math.sin(time*.9+i);});}
  };
}
