'use strict';
const path=require('node:path');
const fs=require('node:fs');
const {UserError}=require('./files.cjs');
const asset=name=>fs.readFileSync(path.join(__dirname,'../ui',name),'utf8');

// The transcript keeps only a bootstrap page. Credentials, login challenges,
// creator details, drafts and receipts are fetched by the mounted app.
function page({key,title,thumb},flow,status){
  const config=JSON.stringify({game:{key,title,thumb},flow,status}).replace(/</g,'\\u003c');
  return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark">'+
    '<style>'+asset('red-publish.css')+'\n'+asset('red-session.css')+'</style><body>'+
    '<div id="opening" role="status">正在连接小红书发布服务…</div>'+
    '<script type="module">import {App} from "@modelcontextprotocol/ext-apps";\nconst state='+config+';\n'+
    asset('materials.js').split('function inspectArtwork(')[0]+'\n'+asset('red-publish.js')+'\n'+asset('red-session.js')+
    '\n</script></body></html>';
}
async function open(s,p){
  const g=s.requireGame(p.session,p.gameKey);
  const html=page({key:g.key,title:s.title(g),thumb:s.thumbUrl(g)},p.flow,p.status);
  // The model tool is explicitly authorized. Restoring a card only reads.
  if(!p.status){
    try{await s.red.connect({...p,sessionCard:true});}
    catch(e){if(!['NO_TOOL','BUSY'].includes(e.code))throw e;}
  }
  return {html};
}
function artwork(s,p){
  const g=s.requireGame(p.session,p.gameKey);
  const id=s.thumbUrl(g);
  if(!id)throw new UserError('请手动选择素材。');
  return s.thumbImage(p.session,id);
}
function save(s,p){
  const g=s.requireGame(p.session,p.gameKey);
  s.red.lookup(p);
  for(const kind of ['icon','cover']){
    const image=p.art?.[kind];
    if(image!==undefined)s.materials(p.session,{gameKey:g.key,platform:'xiaohongshu',kind,image});
  }
  return s.red.saveDraft(p);
}
module.exports={page,open,artwork,save};
