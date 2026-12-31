'use strict';
// Video and HID use native panel axes. Public view coordinates are upright.
(() => {
  const turns=rotation=>({'rot0':0,'rot90':1,'rot180':2,'rot270':3}[rotation]??0);
  function orientedScreen(raw){const quarter=turns(raw.rotation)%2;return {...raw,width:quarter?raw.height:raw.width,height:quarter?raw.width:raw.height};}
  function nativePoint(x,y,screen){
    x/=screen.width;y/=screen.height;
    switch(turns(screen.rotation)){case 1:return [y,1-x];case 2:return [1-x,1-y];case 3:return [1-y,x];default:return [x,y];}
  }
  function orientImage(src,rotation){
    const turn=turns(rotation);if(!turn)return src;
    const width=turn%2?src.height:src.width,height=turn%2?src.width:src.height,data=new Uint8Array(width*height*4);
    for(let y=0;y<src.height;y++)for(let x=0;x<src.width;x++){
      const dx=turn===1?src.height-1-y:turn===2?src.width-1-x:y;
      const dy=turn===1?x:turn===2?src.height-1-y:src.width-1-x;
      data.set(src.data.subarray((y*src.width+x)*4,(y*src.width+x+1)*4),(dy*width+dx)*4);
    }
    return {width,height,data};
  }
  function drawFrame(canvas,ctx,picture,screen){
    const w=picture.displayWidth||picture.width,h=picture.displayHeight||picture.height,turn=turns(screen.rotation);
    const width=turn%2?h:w,height=turn%2?w:h;
    if(canvas.width!==width||canvas.height!==height){canvas.width=width;canvas.height=height;}
    ctx.save();
    try{ctx.translate(width/2,height/2);ctx.rotate(turn*Math.PI/2);ctx.drawImage(picture,-w/2,-h/2,w,h);}finally{ctx.restore();}
  }
  const api={turns,orientedScreen,nativePoint,orientImage,drawFrame};
  if(typeof module!=='undefined')module.exports=api;else window.PhysicalGeometry=api;
})();
