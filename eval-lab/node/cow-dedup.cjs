'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto'),cp=require('node:child_process');
const {createReadStream}=require('node:fs');
const readMetadata=require('./read-metadata.cjs');

const COW_MIN_FILE_BYTES=4096;
const COW_MIN_BATCH_BYTES=65536;
const COW_SCRIPT=path.join(__dirname,'cow_copy.py');
const SUPPORTS_COW_PLATFORM=process.platform==='darwin'||process.platform==='linux';

function safeJoin(root,rel){
 if(typeof rel!=='string'||!rel||rel.includes('\\')||rel.includes('\0')||path.isAbsolute(rel))return null;
 if(rel.split('/').some(s=>!s||s==='.'||s==='..'))return null;
 const base=path.resolve(root),resolved=path.resolve(base,rel);
 return resolved.startsWith(base+path.sep)?resolved:null;
}

async function streamSha256(file,signal){
 signal?.throwIfAborted();
 const hash=crypto.createHash('sha256');
 for await(const chunk of createReadStream(file,{signal}))hash.update(chunk);
 return hash.digest('hex');
}

function runCowBatch(mode,pairs,signal){
 if(!SUPPORTS_COW_PLATFORM||!Array.isArray(pairs)||!pairs.length)return Promise.resolve({supported:false,cloned:[],deduped:0,savedBytes:0});
 if(signal?.aborted)return Promise.resolve({supported:false,cloned:[],deduped:0,savedBytes:0});
 return new Promise(resolve=>{
  const child=cp.spawn('python3',['-I',COW_SCRIPT],{stdio:['pipe','pipe','ignore']});
  let out='',done=false;
  const finish=value=>{if(done)return;done=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);resolve(value);};
  const abort=()=>{try{child.kill('SIGKILL');}catch{}finish({supported:false,cloned:[],deduped:0,savedBytes:0});};
  const timer=setTimeout(abort,120000);
  signal?.addEventListener('abort',abort,{once:true});
  child.stdout.on('data',d=>{out+=d;});
  child.stdin.on('error',()=>{});
  child.on('error',()=>finish({supported:false,cloned:[],deduped:0,savedBytes:0}));
  child.on('close',code=>{
   if(code!==0)return finish({supported:false,cloned:[],deduped:0,savedBytes:0});
   try{finish(JSON.parse(out));}catch{finish({supported:false,cloned:[],deduped:0,savedBytes:0});}
  });
  try{child.stdin.end(JSON.stringify({mode,pairs}));}catch{abort();}
 });
}

async function indexExistingBankDonors(banksDir,{excludeDir,signal}={}){
 const donors=new Map();
 let entries;
 try{entries=await fs.readdir(banksDir,{withFileTypes:true});}catch(e){if(e.code==='ENOENT')return donors;throw e;}
 for(const entry of entries.sort((a,b)=>a.name.localeCompare(b.name))){
  if(signal?.aborted)break;
  if(!entry.isDirectory()||!/^[a-f0-9]{64}$/.test(entry.name))continue;
  const bankDir=path.join(banksDir,entry.name);
  if(excludeDir&&path.resolve(bankDir)===path.resolve(excludeDir))continue;
  let manifest;
  try{manifest=await readMetadata(path.join(bankDir,'distribution.json'));}catch{continue;}
  if(manifest?.format!=='eval-lab-bank-v1'||!Array.isArray(manifest.questions))continue;
  for(const q of manifest.questions){
   if(!q?.path||!q.files||typeof q.files!=='object')continue;
   const qRoot=safeJoin(bankDir,q.path);
   if(!qRoot)continue;
   for(const [rel,hex]of Object.entries(q.files)){
    if(typeof hex!=='string'||!/^[a-f0-9]{64}$/.test(hex)||donors.has(hex))continue;
    const fp=safeJoin(qRoot,rel);
    if(fp)donors.set(hex,fp);
   }
  }
 }
 return donors;
}

async function dedupStagedQuestion({targetDir,expectedFiles,banksDir,excludeDir,signal}){
 if(!SUPPORTS_COW_PLATFORM||signal?.aborted)return {supported:false,deduped:0,savedBytes:0};
 const items=[];
 for(const [rel,hex]of Object.entries(expectedFiles||{})){
  if(signal?.aborted)return {supported:false,deduped:0,savedBytes:0};
  const filePath=safeJoin(targetDir,rel);
  if(!filePath)continue;
  let st;
  try{st=await fs.lstat(filePath);}catch{continue;}
  if(st.isSymbolicLink()||!st.isFile()||st.size<COW_MIN_FILE_BYTES)continue;
  items.push({rel,hex,filePath,size:st.size,mode:st.mode&0o777});
 }
 if(!items.length)return {supported:false,deduped:0,savedBytes:0};
 const externalDonors=banksDir?await indexExistingBankDonors(banksDir,{excludeDir,signal}):new Map();
 const verifiedDonor=new Map();
 const pairs=[];
 for(const item of items){
  if(signal?.aborted)return {supported:false,deduped:0,savedBytes:0};
  if(verifiedDonor.has(item.hex)){
   const donor=verifiedDonor.get(item.hex);
   if(donor&&donor!==item.filePath)pairs.push({src:donor,dst:item.filePath,chmod:item.mode});
   continue;
  }
  const candidateDonor=externalDonors.get(item.hex);
  if(candidateDonor&&candidateDonor!==item.filePath){
   let ok=false;
   try{
    const st=await fs.lstat(candidateDonor);
    if(!st.isSymbolicLink()&&st.isFile()&&st.size===item.size){
     ok=(await streamSha256(candidateDonor,signal))===item.hex;
    }
   }catch{}
   if(ok){
    verifiedDonor.set(item.hex,candidateDonor);
    pairs.push({src:candidateDonor,dst:item.filePath,chmod:item.mode});
    continue;
   }
  }
  verifiedDonor.set(item.hex,item.filePath);
 }
 if(!pairs.length)return {supported:true,deduped:0,savedBytes:0};
 return runCowBatch('replace_existing',pairs,signal);
}

async function dedupOnlineBanks(banksDir,signal){
 if(!SUPPORTS_COW_PLATFORM||signal?.aborted)return {supported:false,deduped:0,savedBytes:0};
 let entries;
 try{entries=await fs.readdir(banksDir,{withFileTypes:true});}catch(e){if(e.code==='ENOENT')return {supported:true,deduped:0,savedBytes:0};throw e;}
 const verifiedCanonical=new Map();
 const pairs=[];
 for(const entry of entries.sort((a,b)=>a.name.localeCompare(b.name))){
  if(signal?.aborted)break;
  if(!entry.isDirectory()||!/^[a-f0-9]{64}$/.test(entry.name))continue;
  const bankDir=path.join(banksDir,entry.name);
  let manifest;
  try{manifest=await readMetadata(path.join(bankDir,'distribution.json'));}catch{continue;}
  if(manifest?.format!=='eval-lab-bank-v1'||!Array.isArray(manifest.questions))continue;
  for(const q of manifest.questions){
   if(!q?.path||!q.files||typeof q.files!=='object')continue;
   const qRoot=safeJoin(bankDir,q.path);
   if(!qRoot)continue;
   for(const [rel,hex]of Object.entries(q.files)){
    if(signal?.aborted)break;
    if(typeof hex!=='string'||!/^[a-f0-9]{64}$/.test(hex))continue;
    const fp=safeJoin(qRoot,rel);
    if(!fp)continue;
    let st;
    try{st=await fs.lstat(fp);}catch{continue;}
    if(st.isSymbolicLink()||!st.isFile()||st.size<COW_MIN_FILE_BYTES)continue;
    const existing=verifiedCanonical.get(hex);
    if(!existing){
     try{
      if((await streamSha256(fp,signal))===hex)verifiedCanonical.set(hex,{path:fp,size:st.size});
     }catch{}
    }else if(existing.path!==fp&&existing.size===st.size){
     try{
      if((await streamSha256(fp,signal))===hex)pairs.push({src:existing.path,dst:fp,chmod:st.mode&0o777});
     }catch{}
    }
   }
  }
 }
 if(!pairs.length)return {supported:true,deduped:0,savedBytes:0};
 return runCowBatch('replace_existing',pairs,signal);
}

module.exports={COW_MIN_FILE_BYTES,COW_MIN_BATCH_BYTES,SUPPORTS_COW_PLATFORM,runCowBatch,dedupStagedQuestion,dedupOnlineBanks};
