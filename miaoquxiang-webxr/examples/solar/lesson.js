const planets = [
  ['水星', '它绕太阳跑一圈，只要约 88 个地球日。', .175, ['#777377','#9f9691','#b9aea0']],
  ['金星', '它自转一圈的时间，比绕太阳一圈还长。', .23, ['#da984b','#ebbc72','#f6d99e']],
  ['地球', '你看到的蓝色是海洋，它覆盖了约七成地表。', .235, ['#2675a5','#46925d','#b6d3a2']],
  ['火星', '火星的日落是蓝色的，和我们熟悉的晚霞很不一样。', .20, ['#a44632','#d67247','#e7a071']],
  ['木星', '它身上的大红斑，是一场持续了至少一百多年的巨大风暴。', .31, ['#a26744','#dfb683','#f2d8af']],
  ['土星', '它的光环由无数碎块组成，大部分碎块都是冰。', .235, ['#bba173','#e1c99b','#efe0ba']],
  ['天王星', '它的自转轴几乎横着，看起来像是侧躺着绕太阳走。', .235, ['#5eafb4','#8bd4d4','#a6dfde']],
  ['海王星', '阳光从太阳出发，大约四个小时才能到达这里。', .225, ['#3456aa','#547bd0','#7494dc']]
];
function globeTexture(T, index, colors) {
  const surface=document.createElement('canvas');
  surface.width=512; surface.height=256;
  const ctx=surface.getContext('2d');
  let seed=101+index;
  const rand=()=>((seed=(1664525*seed+1013904223)>>>0)/4294967296);
  ctx.fillStyle=colors[1]; ctx.fillRect(0,0,512,256);
  if(index===2){
    ctx.fillStyle=colors[0]; ctx.fillRect(0,0,512,256);
    for(let i=0;i<20;i++){
      const cx=rand()*512,cy=30+rand()*196, radius=10+rand()*27;
      ctx.fillStyle=colors[1]; ctx.beginPath();
      for(let j=0;j<=16;j++){
        const a=j*Math.PI/8,r=radius*(.6+rand()*.5);
        ctx.lineTo(cx+Math.cos(a)*r*1.6,cy+Math.sin(a)*r);
      }
      ctx.fill();
    }
    ctx.fillStyle='#e8f3f4';ctx.fillRect(0,0,512,13);ctx.fillRect(0,243,512,13);
  } else if(index===0 || index===3){
    for(let i=0;i<900;i++){
      ctx.fillStyle=colors[i%3];ctx.globalAlpha=.25+rand()*.3;
      ctx.beginPath();ctx.ellipse(rand()*512,rand()*256,1+rand()*11,1+rand()*8,0,0,Math.PI*2);ctx.fill();
    }
  } else {
    for(let y=-6;y<256;){
      const h=1+rand()*(index===4?15:8),phase=rand()*6;
      ctx.fillStyle=colors[Math.floor(rand()*3)]; ctx.globalAlpha=index===4?.95:.48;
      ctx.beginPath();ctx.moveTo(0,y-h);
      for(let x=0;x<=512;x+=4)ctx.lineTo(x,y+Math.sin(x*Math.PI/128+phase)*2);
      ctx.lineTo(512,y-h-4);ctx.lineTo(0,y-h-4);ctx.fill(); y+=h;
    }
    if(index===4){
      ctx.globalAlpha=1;ctx.fillStyle='#ba6044';ctx.beginPath();ctx.ellipse(128,151,24,9,-.1,0,7);ctx.fill();
    }
  }
  const texture=new T.CanvasTexture(surface);texture.colorSpace=T.SRGBColorSpace;return texture;
}
export function makeLesson(T) {
  const decor=new T.Group(),stars=[];
  for(let i=1;i<=780;i++){
    const frac=n=>n-Math.floor(n);
    stars.push((frac(i*.61803398875)-.5)*24,(frac(i*.41421356237)-.5)*13+1.6,-6-frac(i*.73205080757)*10);
  }
  const sky=new T.BufferGeometry();
  sky.setAttribute('position',new T.Float32BufferAttribute(stars,3));
  decor.add(new T.Points(sky,new T.PointsMaterial({color:0xb4cada,size:.024})));
  const objects=planets.map(([name,description,radius,colors],i)=>{
    const mesh=new T.Group();
    mesh.position.set(((i%4)-1.5)*1.03,i<4?2.05:1.24,-3.6);
    const globe=new T.Mesh(new T.SphereGeometry(radius,56,36),new T.MeshStandardMaterial({map:globeTexture(T,i,colors),roughness:.98}));
    globe.rotation.z=i===6?1.4:.1;
    mesh.add(globe);
    if(i===5){
      const rings=new T.Group();rings.rotation.x=1.12;rings.rotation.y=.24;
      for(const [inner,outer,color] of [[1.26,1.53,0xb39972],[1.55,1.73,0xe2d4ad],[1.79,1.9,0xc2ad8e]]){
        rings.add(new T.Mesh(new T.RingGeometry(radius*inner,radius*outer,100),new T.MeshBasicMaterial({color,side:T.DoubleSide})));
      }mesh.add(rings);
    }
    return {name,description,mesh};
  });
  return {title:'太阳系漫游',instruction:'点选一颗行星，看看它叫什么，有什么特别之处。',accent:'#f4c77e',background:0x0e192b,textScale:1.25,objects,decor,
    animate(t){objects.forEach(({mesh},i)=>{mesh.children[0].rotation.y=t*.055+i*.2;});}};
}
