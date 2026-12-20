'use strict';
// App-only requests cannot use the user OAuth Authorization header. The host
// binds one app bearer to this method only. Never send it to the renderer.
const {ops} = require('../assets/operations.json');
const {webcrypto:crypto} = require('node:crypto');
const {createInterface} = require('node:readline');

async function sealValue(jwk, value) {
  if (typeof value !== 'string' || !value) throw Error('NO_CREDENTIAL');
  const rsa = await crypto.subtle.importKey('jwk',jwk,{name:'RSA-OAEP',hash:'SHA-256'},false,['encrypt']);
  const raw = crypto.getRandomValues(new Uint8Array(32));
  const aes = await crypto.subtle.importKey('raw',raw,'AES-GCM',false,['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await crypto.subtle.encrypt({name:'RSA-OAEP'},rsa,raw);
  const data = await crypto.subtle.encrypt({name:'AES-GCM',iv},aes,new TextEncoder().encode(value));
  return {iv:[...iv],key:[...new Uint8Array(key)],data:[...new Uint8Array(data)]};
}

const sampleLimit = 20;

async function readBounded(res, stream) {
  if (!res.body) return '';
  const decoder = new TextDecoder();
  let text = '', bytes = 0;
  try {
    for await (const chunk of res.body) {
      bytes += chunk.length;
      if (bytes > 512 * 1024) throw Error();
      text += decoder.decode(chunk, {stream:true});
      if (stream && text.slice(0, text.lastIndexOf('\n') + 1).split('\n').filter(line => line.trim()).length >= sampleLimit) break;
    }
  } catch (e) {
    if (!stream || e.name !== 'TimeoutError' && e.name !== 'AbortError') throw e;
    // The same parser handles an interrupted tail and a tail at clean EOF.
  }
  return text + decoder.decode();
}

function decodeRows(text, stream) {
  const lines = text.split(/\r?\n/);
  const data = [];
  const limit = stream ? sampleLimit : Infinity;
  for (let index = 0; index < lines.length && data.length < limit; index++) {
    const line = lines[index];
    if (!line.trim()) continue;
    try {
      data.push(JSON.parse(line));
    } catch (error) {
      // Only an unterminated stream tail may end mid-record.
      if (!stream || index !== lines.length - 1) throw error;
    }
  }
  return {data, partial:!!stream};
}

async function application(request) {
  if (request.method !== 'x/application') throw Error();
  const a = request.params, op = ops[a.operation];
  if (!op?.app) throw Error();
  const secure = !!op.credentialField;
  if (secure) await crypto.subtle.importKey('jwk',a.recipient,{name:'RSA-OAEP',hash:'SHA-256'},false,['encrypt']);
  const credential = request.cindy?.secrets?.x_app_bearer;
  if (!credential) throw Error();
  const headers = {Authorization:'Bearer '+credential, Accept:'application/json'};
  const signal = AbortSignal.timeout(op.stream ? 15000 : 35000);
  const path = op.path.replace(/\{(\w+)\}/g, (_,k) => {
    if (!Object.hasOwn(a.params,k)) throw Error();
    const v = String(a.params[k]);
    if (!/^[\w.:-]+$/.test(v) || v==='.' || v==='..') throw Error();
    return encodeURIComponent(v);
  });
  const url = new URL('https://api.x.com'+path);
  for (const [k,v] of Object.entries(a.query || {})) {
    if (!Object.hasOwn(op.query || {}, k) || k==='token') throw Error();
    url.searchParams.set(k, String(v));
  }
  let body;
  if (op.binary || op.body?.type==='binary') {
    // Resolve the transfer in this request. Never hand a signed URL to the model.
    const key = op.binary ? 'download_url' : 'upload_url';
    const job = await fetch('https://api.x.com/2/compliance/jobs/'+encodeURIComponent(a.params.id)+
      '?compliance_job.fields='+key, {headers, signal,redirect:'error'});
    if (!job.ok) return {status:job.status,ok:false};
    const link = new URL(JSON.parse(await readBounded(job)).data[key]);
    if (link.origin!==url.origin || link.pathname!==url.pathname || !link.searchParams.get('token')) throw Error();
    url.searchParams.set('token',link.searchParams.get('token'));
    if (!op.binary) {
      headers['Content-Type']='application/octet-stream';
      body = a.body.ids.join('\n')+'\n';
    }
  } else if (a.body !== undefined) {
    if (!op.body) throw Error();
    headers['Content-Type']='application/json';
    body=JSON.stringify(a.body);
  }
  if (a.idempotency_key && op.header) headers['Idempotency-Key']=a.idempotency_key;
  const res = await fetch(url,{method:op.method,headers,body,signal,redirect:'error'});
  const status = res.status;
  if (!res.ok) return {ok:false,status};
  try {
    let raw = await readBounded(res,op.stream);
    if (raw.includes(credential)) throw Error();
    if (secure) return {ok:true,status,packet:await sealValue(a.recipient,JSON.parse(raw).data?.[op.credentialField])};
    if (op.stream || op.binary) raw = JSON.stringify(decodeRows(raw,op.stream));
    const body = raw && JSON.stringify(JSON.parse(raw), (key,value)=>
      /^(?:(?!next_|previous_|pagination_).*token|.*secret|stream_key|private_key|access_key|upload_url|download_url|invite_url|media_url_private)$/i.test(key) ? undefined : value);
    if (body.includes(credential)) throw Error();
    return {ok:true,status,body};
  } catch { return {ok:true,status,truncated:true}; }
}

if (require.main === module) {
  createInterface({input:process.stdin}).on('line',async line=>{
    let id = null;
    try {
      const req = JSON.parse(line);
      id = req.id;
      const result = await application(req);
      process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,result})+'\n');
    } catch {
      process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,error:{code:-32000,message:'X application request failed'}})+'\n');
    }
  });
}
module.exports = {application};
