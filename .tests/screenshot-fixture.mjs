// The VM has no renderer. Model the page layer and captured RGBA bytes,
// leaving all probe recognition, frame comparisons and retry logic in the worker.
export function installScreenshotFixture(context) {
  const {chrome} = context;
  const state = {width:256,height:64,phase:null};
  chrome.scripting = {executeScript:async({args:[phase,bits,,remove]})=>{
    const {width,height} = state;
    const x = phase===1 ? width-32 : 0;
    Object.assign(state,{phase:remove ? null : phase,bits,x});
    return [{result:{view:[width,height,1,0,0,width,height,1,0,0],rect:[x,0,32,16],removed:remove}}];
  }};
  const original = chrome.tabs.captureVisibleTab;
  chrome.tabs.captureVisibleTab = async(...args)=>{
    const url = await original(...args);
    return state.phase===2 ? url : url.replace('AAAA',btoa(state.bits));
  };
  Object.assign(context,{Blob,atob,async createImageBitmap(blob){
    const {width,height,x} = state;
    const bits = await blob.text();
    const data = new Uint8ClampedArray(width*height*4);
    if (bits.length===32) {
      for(let i=0;i<32;i++) {
        const offset = ((Math.floor(i/8)*4+2)*width+x+i%8*4+2)*4;
        data.fill(bits[i]==='1'?153:102,offset,offset+3);
      }
    }
    state.edit?.(data,bits);
    return {data,width,height,close(){}};
  },OffscreenCanvas:class {
    getContext(){return this;}
    drawImage(image){this.image=image;}
    getImageData(){return this.image;}
  }});
  context.frame = state;
}
