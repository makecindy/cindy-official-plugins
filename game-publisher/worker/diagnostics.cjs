'use strict';
const {MB,issue,htmlRefs}=require('./checks.cjs');
const path=require('node:path');
function capabilities(files){
    const rules=[
      ['头像与昵称',/\b(?:getUserProfile|getUserInfo)\b/],
      ['相机',/\b(?:getUserMedia|chooseMedia|chooseImage|createCameraContext)\b/],
      ['麦克风',/\b(?:getUserMedia|chooseMedia|startRecord|getRecorderManager)\b/],
      ['系统相册',/\b(?:saveImageToPhotosAlbum|saveMediaToPhotosAlbum|chooseImage)\b/],
      ['定位',/\b(?:getLocation|geolocation)\b/],
      ['陀螺仪',/\b(?:startGyroscope|onGyroscopeChange)\b/],
      ['公开排行榜',/\b(?:submitScore|getRankList|getMyRank)\b/],
      ['好友榜',/\b(?:setImRankData|getImRankList)\b/],
      ['云存储',/\b(?:addCloudStorage|queryCloudStorage|updateCloudStorage|removeCloudStorage)\b/],
      ['AI 对话',/\b(?:createModel|generateText)\b/],
      ['发布与分享',/\b(?:postNote|interactionOpenApi|share)\s*\(/]
    ];
    const hits=new Map();
    for(const [file,bytes] of files){
      if(!/\.(?:html?|m?js)$/i.test(file))continue;
      const source=bytes.toString('utf8');
      for(const [title,pattern] of rules){
        if(hits.has(title))continue;
        const match=pattern.exec(source);
        if(match)hits.set(title,{title,file,method:match[0].replace(/\s*\($/,'')});
      }
    }
  return [...hits.values()];
}

function measure(files,id,issues){
  const red=id==='xiaohongshu',toy=id==='bilibili',dy=id==='douyin';
  const entry=files.get('index.html');
  const initial=new Set(['index.html']);
  if(entry)for(const {url} of htmlRefs(entry.toString('utf8')))initial.add(path.posix.normalize(url.split(/[?#]/)[0]));
  const hosts=new Set();
  const result={entry:entry?.length||0,first:0,text:0,base64:0,largest:[],webgl:false};
  if(id==='itch')result.pathLength=Math.max(0,...[...files.keys()].map(k=>[...k].length));
  let maxText=0,textFile,encodedFile;
  for(const [file,data] of files){
    if(initial.has(file))result.first+=data.length;
    result.largest.push({file,bytes:data.length});
    if(!/\.(?:html?|css|m?js|json)$/i.test(file))continue;
    if(toy&&/\.html?$/i.test(file)&&file!=='index.html'&&data.length>=12*MB)issues.push(issue('warn','toy-page','页面加载成本较高','建议拆出内嵌资源，缩短页面首次打开时间。',file));
    if(!toy&&!red&&!dy)continue;
    const source=data.toString('utf8');
    if(toy||dy){
      for(const match of source.matchAll(/\b(?:https?|wss?):\/\/[^\s"'`\\<>?#),;{}[\]]+/gi)){
        try{
          const host=new URL(match[0]).host.toLowerCase();
          if(host&&/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}(?::\d{1,5})?$|^localhost(?::\d{1,5})?$|^\d{1,3}(?:\.\d{1,3}){3}(?::\d{1,5})?$/i.test(host)&&!['www.w3.org','schemas.microsoft.com'].includes(host))hosts.add(host);
        }catch{}
        if(hosts.size>=24)break;
      }
      continue;
    }
    result.text+=data.length;
    if(data.length>maxText){maxText=data.length;textFile=file;}
    result.webgl ||= /\b(?:webgl2?|WebGLRenderer|WebGLRenderingContext)\b/i.test(source);
    for(const match of source.matchAll(/[a-zA-Z0-9+/]{1024,}={0,2}/g)){
      const bytes=Buffer.byteLength(match[0],'base64');
      if(bytes>result.base64){result.base64=bytes;encodedFile=file;}
    }
  }
  result.largest.sort((a,b)=>b.bytes-a.bytes);
  result.largest.length=Math.min(3,result.largest.length);
  if(toy||dy)result.hosts=[...hosts];
  if(red){
    result.hits=capabilities(files);
    if(maxText>2*MB)issues.push(issue('warn','parse-file','单个文本文件超过 2 MiB','建议拆分脚本或数据，降低解析成本。',textFile));
    if(result.text>5*MB)issues.push(issue('warn','parse-total','解压文本合计超过 5 MiB','检查 HTML、CSS、JS 和 JSON 的内存占用。'));
    if(result.base64>100*1024)issues.push(issue('warn','embedded',result.base64>MB?'单条 Base64 超过 1 MiB，需拆分':'建议将 Base64 改为独立资源','按连续编码片段估算，请检查源文件并将资源放入离线包。',encodedFile));
  }
  return result;
}
module.exports={measure,capabilities};
