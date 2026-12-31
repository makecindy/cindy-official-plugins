'use strict';
const trialViewport = (() => {
  const rect = (left,top,width,height) => ({left,top,width,height,right:left+width,bottom:top+height});
  const type = device => device==='desktop'?'desktop':['tablet','pad','fold','wide'].includes(device)?'tablet':'phone';
  function insets(device,w,h) {
    if (device==='desktop') return {top:0,bottom:0,side:0};
    if (type(device)==='tablet') return {top:24,bottom:20,side:0};
    if (device==='small') return {top:20,bottom:0,side:0};
    if (w>h) return {top:0,bottom:21,side:47};
    return {top:device==='large'?59:47,bottom:34,side:0};
  }
  function playSafe(mode,device,w,h,strip) {
    const {top,bottom}=insets(device,w,h);
    if(strip)return {top:52,bottom:device==='wide'?97:110,right:0};
    if(device==='desktop')return {top:52,bottom:76,right:0};
    return {top:device==='fold'?82:52+top,bottom:device==='fold'?110:76+bottom,right:mode==='ai'?60:0};
  }
  function playStart(mode,safe,visit,muted) {
    return [
      {__h:1,type:'init',mode,safe,muted,aiSkill:0.8,seed:7},
      {__h:1,type:'run',on:true,visit},
      {__h:1,type:'mode',mode},
      {__h:1,type:'safe',safe},
    ];
  }
  function resolveLayout(id,device,w,h,selected) {
    if(id==='douyin')return selected==='detail'?'detail':'feed';
    if(id!=='bilibili')return selected;
    if(device==='desktop')return 'normal';
    if(type(device)==='phone'&&w>h)return 'immersive';
    return selected==='video'&&type(device)!=='phone'?'normal':selected;
  }
  function windowHeight(id,device,w,h,layout,ratio) {
    if(id==='bilibili')return toyFrame(device,w,h,layout).height;
    if(id==='xiaohongshu'&&layout==='half')return Math.round(h*ratio/100);
    return h;
  }
  const toyBarHeight=44;
  function toyFrame(device,w,h,layout) {
    const sys=insets(device,w,h);
    const mobile=type(device)==='phone'&&w<=h;
    const sheet=mobile&&layout==='video';
    const normal=device!=='desktop'&&layout==='normal'&&(mobile||type(device)==='tablet');
    const bar=mobile&&layout!=='immersive'?toyBarHeight+sys.bottom:normal?sys.bottom:0;
    const header=Math.max(100,sys.top+49);
    const video=sheet?Math.min(Math.round(w*210/375),Math.max(0,h-sys.top-bar-49-100)):0;
    const top=sheet?Math.min(sys.top+video+49,Math.max(0,h-bar-1)):normal?Math.min(header,Math.max(0,h-bar-1)):0;
    const toolsTop=(mobile?header-45:sys.top+6)-top;
    return {mobile,sheet,bar,toolsTop,video,top,height:Math.max(1,h-top-bar)};
  }
  function bilibili(device,w,h,layout,screenH=h) {
    const deviceType=type(device), orientation=w>screenH?'landscape':'portrait';
    const immersive=deviceType!=='desktop' && (layout==='immersive' || (deviceType==='phone' && w>screenH));
    const {top,bottom,side}=insets(device,w,screenH);
    const detail=deviceType==='phone'&&w<=screenH;
    const safeArea=immersive?{top:Math.min(h-1,detail?Math.max(100,top+49):top+44),bottom,left:side,right:side}:{top:0,bottom:0,left:0,right:0};
    return {deviceType,orientation,viewport:{width:w,height:h},immersive,safeArea,changedFields:[]};
  }
  function xhs(device,w,h,layout,screenHeight,pixelRatio) {
    const legacy=layout==='legacy',half=layout==='half',creator=layout==='creator';
    const screenH=half?Math.max(h,screenHeight||Math.round(h/.75)):h;
    const {top,bottom,side}=insets(device,w,screenH);
    const safeTop=half?0:top, y=creator?50:safeTop+6;
    const menuButtons=half?{back:null,me:null,share:null,capsule:null}
      :creator?{back:rect(8,y,32,32),share:rect(w-80,y,32,32),me:null}
      :legacy?{back:rect(side+12,y,32,32),me:rect(w-side-86,y,32,32),share:rect(w-side-44,y,32,32)}
      :{back:null,me:null,share:null,capsule:rect(w-side-102,y,90,34)};
    return {windowWidth:w,windowHeight:h,screenWidth:w,screenHeight:screenH,screenTop:screenH-h,
      statusBarHeight:top,pixelRatio,safeArea:rect(side,safeTop,Math.max(0,w-2*side),Math.max(0,h-safeTop-bottom)),
      gestureArea:legacy?rect(0,0,20,h):rect(0,0,0,0),menuButtons};
  }
  function douyin(device,w,h,layout,screenHeight=h) {
    const scene=layout==='detail'?'detail':'feed';
    const {top:sysTop,bottom:sysBottom,side}=insets(device,w,screenHeight);
    const desktop=device==='desktop';
    const top=desktop?0:scene==='detail'?Math.min(h-1,Math.max(sysTop+44,Math.round(h*0.11))):Math.min(h-1,Math.max(sysTop+48,Math.round(h*0.14)));
    const bottom=desktop?0:scene==='detail'?Math.min(h-top-1,Math.max(sysBottom+24,Math.round(h*0.08))):Math.min(h-top-1,Math.max(sysBottom+140,Math.round(h*0.24)));
    const left=desktop?0:Math.max(side,Math.min(Math.round(w*0.05),16));
    const right=desktop?0:scene==='detail'?Math.max(side,44,Math.round(w*0.11)):Math.max(side,64,Math.round(w*0.18));
    const safeArea=rect(left,top,Math.max(0,w-left-right),Math.max(0,h-top-bottom));
    const avoidAreas=desktop?[]:scene==='detail'
      ?[rect(w-44,top,44,Math.max(0,h-top-bottom))]
      :[rect(w-right,Math.round(h*0.42),right,Math.max(0,h-Math.round(h*0.42)-bottom)),rect(0,h-bottom,w,bottom)];
    return {scene,windowWidth:w,windowHeight:h,safeArea,avoidAreas,hasAvoidAreas:avoidAreas.length>0};
  }
  function edges(kind,g) {
    const s=g.safeArea;
    if (kind===true||kind==='xiaohongshu'||kind==='douyin') return {top:s.top,bottom:Math.max(0,g.windowHeight-s.bottom),left:s.left,right:Math.max(0,g.windowWidth-s.right)};
    return s;
  }
  function buttons(kind,g) {
    if (kind!==true&&kind!=='xiaohongshu')return {};
    const {capsule,back,me,share}=g.menuButtons;
    return capsule?.width>0 && capsule?.height>0?{capsule}:{back,me,share};
  }
  function readProfile(kind,input) {
    const red=kind===true||kind==='xiaohongshu', dy=kind==='douyin';
    const fail=()=>{throw new Error('请粘贴当前平台完整的窗口返回值，并检查视口和矩形坐标。');};
    if (typeof input!=='string'||input.length>12000)fail();
    let g;
    try {g=JSON.parse(input);} catch {fail();}
    const num=(v,min=0,max=8192)=>Number.isFinite(v)&&v>=min&&v<=max?v:fail();
    const w=num(red||dy?g?.windowWidth:g?.viewport?.width,100),h=num(red||dy?g.windowHeight:g.viewport?.height,100);
    if(w*h>17000000)fail();
    const s=g.safeArea;
    if (!s)fail();
    function box(v) {
      if (!v)fail();
      const result=rect(num(v.left),num(v.top),num(v.width),num(v.height));
      if (Math.abs(num(v.right)-result.right)>.1||Math.abs(num(v.bottom)-result.bottom)>.1||result.right>w+.1||result.bottom>h+.1)fail();
      return result;
    }
    if (dy) {
      const scene=g.scene==='detail'?'detail':'feed';
      const avoidAreas=Array.isArray(g.avoidAreas)?g.avoidAreas.slice(0,12).map(box):[];
      return {scene,windowWidth:w,windowHeight:h,safeArea:box(s),avoidAreas,hasAvoidAreas:avoidAreas.length>0};
    }
    if (!red) {
      if (!['phone','tablet','desktop','unknown'].includes(g.deviceType)||typeof g.immersive!=='boolean'||!['portrait','landscape'].includes(g.orientation))fail();
      const safeArea={top:num(s.top),bottom:num(s.bottom),left:num(s.left),right:num(s.right)};
      if(s.left+s.right>=w||s.top+s.bottom>=h||(!g.immersive&&g.deviceType==='phone'&&g.orientation==='landscape'))fail();
      return {deviceType:g.deviceType,orientation:g.orientation,viewport:{width:w,height:h},immersive:g.immersive,safeArea,changedFields:[]};
    }
    if (!g.menuButtons || typeof g.menuButtons!=='object'||Array.isArray(g.menuButtons))fail();
    const menuButtons={};
    for(const k of ['back','me','share','capsule']) {
      if (k==='capsule' && !Object.hasOwn(g.menuButtons,k))continue;
      menuButtons[k]=g.menuButtons[k]===null?null:box(g.menuButtons[k]);
    }
    const screenHeight=num(g.screenHeight,h-.1), screenTop=num(g.screenTop);
    if(screenTop+h>screenHeight+1)fail();
    return {windowWidth:w,windowHeight:h,screenWidth:num(g.screenWidth,w-.1),screenHeight,screenTop,
      statusBarHeight:num(g.statusBarHeight),pixelRatio:num(g.pixelRatio,.1,16),safeArea:box(s),gestureArea:box(g.gestureArea),menuButtons};
  }
  function overlaps(id,g,controls){
    if(!g||!Array.isArray(controls))return [];
    const red=id==='xiaohongshu', dy=id==='douyin';
    if(red?!g.menuButtons||!g.gestureArea:dy?!g.safeArea||!g.windowWidth:!g.viewport)return [];
    const w=red||dy?g.windowWidth:g.viewport.width,h=red||dy?g.windowHeight:g.viewport.height;
    const safe=edges(dy?'douyin':red,g);
    const regions=[
      ['顶部安全区',rect(0,0,w,safe.top)],['底部手势区',rect(0,h-safe.bottom,w,safe.bottom)],
      ['左侧安全区',rect(0,0,safe.left,h)],['右侧安全区',rect(w-safe.right,0,safe.right,h)]
    ];
    if(red){
      regions.push(['滑动手势区',g.gestureArea]);
      for(const [k,v] of Object.entries(buttons(true,g)))regions.push([({capsule:'胶囊',back:'返回',me:'个人页',share:'分享'})[k],v]);
    }
    if(dy&&Array.isArray(g.avoidAreas)){
      for(const box of g.avoidAreas)regions.push([g.scene==='detail'?'右侧左滑避让区':'Feed 互动避让区',box]);
    }
    return regions.filter(([,box])=>box?.width>0&&box.height>0&&controls.some(c=>c&&
      Math.min(box.right,c.right)-Math.max(box.left,c.left)>2&&Math.min(box.bottom,c.bottom)-Math.max(box.top,c.top)>2)).map(([label])=>label);
  }
  return {overlaps,type,insets,playSafe,playStart,resolveLayout,windowHeight,toyBarHeight,toyFrame,bilibili,xhs,douyin,edges,buttons,readProfile};
})();
