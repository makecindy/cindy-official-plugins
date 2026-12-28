import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import worker from '../x-manager/node/application.cjs';
import { createHash, webcrypto } from 'node:crypto';

const src = fs.readFileSync(new URL('../x-manager/main.js', import.meta.url), 'utf8');
const catalog = JSON.parse(fs.readFileSync(new URL('../x-manager/assets/operations.json', import.meta.url)));
const video = process.env.TEST_MP4 ? fs.readFileSync(process.env.TEST_MP4) :
  Buffer.concat([Buffer.from('0000ftypisom'), Buffer.alloc(3361001, 137)]);
const hash = createHash('sha256').update(video).digest('hex');
const draft = { account: '@Studio', text: 'Watch this.\n\nhttps://example.test/game', attachments: [hash] };
function sandbox(options = {}) {
  let handler, kv = {}, seq = 0;
  const replies = new Map(), calls = [], parts = [];
  const accounts = [{ id: 'a', label: '@Personal', status: 'connected', isDefault: true },
    { id: 'b', label: '@Studio', status: 'connected', ...options.account }];
  const send = (data, status = 200) => ({ ok: true, status, body: JSON.stringify({ data }) });
  const media = new Map([['cindy-media://blobs/' + hash + '.mp4', video], ...options.media || []]);
  const uploads = [];
  const cindy = {
    node: {request: options.rpc},
    onHostMessage(fn) { handler = fn; },
    send(event) { if (event.type === 'tool-result') replies.set(event.callId, event); },
    request: async () => ({ ok: true, context: { locale: 'en' } }),
    host: { async call(service, name, args) {
      assert.equal(service, 'cindy_helper');
      assert.equal(name, 'storage_request');
      const { offset, ref } = args.request;
      const bytes = media.get(ref);
      if (!bytes) return { isError: true, content: [{ type: 'text',
        text: JSON.stringify({ ok: false, errorCode: 'MEDIA_UNAVAILABLE' }) }] };
      const end = offset + 65536;
      const chunk = bytes.subarray(offset, end);
      return { content: [{ type: 'text', text: JSON.stringify({ ok: true, size: bytes.length,
        base64: chunk.toString('base64'), nextOffset: end < bytes.length ? end : null }) }] };
    } },
    async fetch(req) {
      calls.push(req);
      if (options.request) return options.request(req);
      const path = req.url.split('/2/')[1];
      if (path === 'usage/credits') return send({ total_balance: 9.5 });
      if (path === 'users/me') return send({ username: options.user || 'Studio', id: '123' });
      if (path === 'media/upload/initialize') {
        if (options.denied) return send({},403);
        uploads.push([]);
        return send({ id: String(221 + uploads.length) });
      }
      const id = String(221 + uploads.length);
      if (path === 'media/upload/' + id + '/append') {
        if (options.fail || options.failAt === uploads.length) return send({}, 403);
        const body = JSON.parse(req.body);
        assert.equal(body.segment_index, uploads.at(-1).length);
        assert.ok(req.body.length <= 5 * 1024 * 1024);
        parts.push(Buffer.from(body.media, 'base64'));
        uploads.at(-1).push(parts.at(-1));
        return { ok: true, status: 204 };
      }
      if (path === 'media/upload/' + id + '/finalize') return options.immediate ? send({ id }) : send({ id, processing_info: { state: 'pending', check_after_secs: 1 } });
      if (path === 'media/upload?command=STATUS&media_id=222') return send({ id: '222', processing_info: { state: options.processing || 'succeeded' } });
      if (path === 'tweets') return send({ id: '999' }, options.status || 201);
      assert.fail(path);
    },
  };
  const fetch = async (path, init) => {
    if (path === '/assets/operations.json') return {ok:true,json:async()=>catalog};
    if (path === '/secrets' && options.app) return {ok:true,json:async()=>[{key:'x_app_bearer',saved:true,tail:'test'}]};
    if (path === '/kv' && init?.method === 'PUT') kv = JSON.parse(init.body);
    return { ok: true, json: async () => structuredClone(path === '/kv' ? kv : path === '/oauth'
      ? [{ key: 'x_api_oauth', accounts, clientConfigured: true }] : []) };
  };
  const context = {BroadcastChannel:options.channel, clearTimeout, fetch, cindy, atob, btoa, TextEncoder, crypto: webcrypto, URL,
    setTimeout: options.channel ? setTimeout : fn => queueMicrotask(fn), setInterval, clearInterval };
  vm.runInNewContext(src+'\nglobalThis.endpointForTest = endpoint;',context);
  async function run(args, tool = 'x_post') {
    const callId = String(++seq);
    await handler({ type: 'tool-call', callId, args, tool });
    const event = replies.get(callId);
    assert.ok(event);
    return event.ok ? event.result : event;
  }
  const confirm = async (args = draft) => ({ ...args, publish: true, preview_id: (await run(args)).preview_id });
  return { run, calls, parts, confirm, uploads, endpoint:context.endpointForTest };
}
test('status is local by default and optional credits use the requested account', async () => {
  const { calls, run } = sandbox();
  assert.equal((await run({}, 'x_status')).posting_accounts[1].account, '@Studio');
  assert.equal(calls.length, 0);
  assert.equal((await run({ credits_for: 'studio' }, 'x_status')).x_credits.total_usd, 9.5);
  assert.equal(calls[0].authAccount, 'b');
});
test('preview and changed drafts cannot post, including a missing video or changed author', async () => {
  const { calls, run, confirm } = sandbox();
  const args = await confirm();
  assert.ok(args.preview_id);
  for (const edit of [{ attachments: [] }, { text: 'changed' }, { account: 'Personal' }, { reply_to_id: '45' }])
    assert.equal((await run({ ...args, ...edit })).errorCode, 'PREVIEW_MISMATCH');
  assert.equal((await run({ ...args, account: 'Other' })).errorCode, 'ACCOUNT_NOT_CONNECTED');
  assert.equal((await run({ ...args, attachments: [hash, hash] })).errorCode, 'POST_NOT_DISPATCHED');
  assert.equal(calls.length, 0);
});
test('exact MP4 and copy, every request pinned to secondary account, concurrent duplicate blocked', async () => {
  const { calls, parts, run, confirm } = sandbox();
  const args = await confirm();
  const results = await Promise.all([run(args), run(args)]);
  assert.ok(results.some(r => r.posted && r.tweet_id === '999'), JSON.stringify(results));
  assert.ok(results.some(r => r.errorCode === 'DUPLICATE_POST'));
  assert.ok(calls.every(r => r.authAccount === 'b'));
  assert.deepEqual(JSON.parse(calls.at(-1).body), { text: draft.text, media: { media_ids: ['222'] } });
  assert.deepEqual(Buffer.concat(parts), video);
  assert.equal((await run(args)).errorCode, 'DUPLICATE_POST');
  assert.equal(calls.filter(r => r.url.endsWith('/tweets')).length, 1);
  console.log('MP4 round trip bytes', video.length, 'segments', parts.length);
});
test('stale video grant, live identity mismatch, rejected chunk and failed processing stop before post', async () => {
  for (const config of [{ account: { scopeStale: true }, denied:true }, { user: 'Personal' }, { fail: true }, { processing: 'failed' }]) {
    const { calls, run, confirm } = sandbox(config);
    const result = await run(await confirm());
    assert.equal(result.errorCode, config.processing || config.user ? 'POST_NOT_DISPATCHED' : 'RECONNECT_FOR_MEDIA');
    assert.ok(!calls.some(r => r.url.endsWith('/tweets')));
    if (config.user) assert.equal(calls.length, 1);
  }
});
test('unknown reply outcome is not retried', async () => {
  const { calls, run, confirm } = sandbox({ status: 503 });
  const args = await confirm({ text: 'ok', account: 'studio', reply_to_id: '55' });
  assert.equal((await run(args)).errorCode, 'POST_DELIVERY_UNKNOWN');
  assert.equal((await run(args)).errorCode, 'DUPLICATE_POST');
  assert.deepEqual(JSON.parse(calls.at(-1).body).reply, { in_reply_to_tweet_id: '55' });
});

const png = process.env.TEST_PNG ? fs.readFileSync(process.env.TEST_PNG) :
  Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
function blob(bytes, extension) {
  const digest = createHash('sha256').update(bytes).digest('hex');
  return { digest, entry: ['cindy-media://blobs/' + digest + '.' + extension, bytes] };
}
const photos = [blob(png, 'png'), blob(Buffer.from('ffd8ffe000104a464946', 'hex'), 'jpg'),
  blob(Buffer.from('RIFF0000WEBPVP8 '), 'webp'), blob(Buffer.concat([png, Buffer.alloc(66000)]), 'png')];
const gallery = { ...draft, attachments: photos.map(p => p.digest), reply_to_id: '55' };
const media = photos.map(p => p.entry);

test('preview and post a PNG through media or handoff with the identical content', async () => {
  const { run, calls, parts } = sandbox({ media: [...media, ['handoff:test', png]] });
  const input = { ...draft, attachments: [photos[0].digest] };
  const preview = await run(input);
  assert.ok(preview.preview_id);
  assert.equal(preview.video, null);
  assert.equal(preview.images[0].bytes, png.length);
  assert.equal(preview.images[0].sha256, photos[0].digest);
  assert.equal(calls.length, 0);
  const result = await run({ ...draft, attachments: [], publish: true, preview_id: preview.preview_id,
    cindy_handoff_files: [{ ref: 'handoff:test', sha256: photos[0].digest }] });
  assert.equal(result.posted, true);
  assert.equal(result.image_count, 1);
  assert.equal(result.video, false);
  assert.deepEqual(Buffer.concat(parts), png);
  assert.equal((await run({ ...input, preview_id: preview.preview_id, publish: true })).errorCode, 'DUPLICATE_POST');
});

test('four-image reply pins order, account and preview, including immediate finalize', async () => {
  const { run, calls, uploads, confirm } = sandbox({ media, immediate: true });
  const args = await confirm(gallery);
  assert.ok(args.preview_id);
  for (const attachments of [gallery.attachments.slice().reverse(), [], [hash], gallery.attachments.slice(1)]) {
    assert.equal((await run({ ...args, attachments })).errorCode, 'PREVIEW_MISMATCH');
  }
  assert.equal(calls.length, 0);
  assert.equal((await run(args)).image_count, 4);
  assert.ok(calls.every(c => c.authAccount === 'b'));
  const inits = calls.filter(c => c.url.endsWith('/initialize')).map(c => JSON.parse(c.body));
  assert.deepEqual(inits.map(c => c.media_type), ['image/png', 'image/jpeg', 'image/webp', 'image/png']);
  assert.ok(inits.every(c => c.media_category === 'tweet_image'));
  assert.deepEqual(uploads.map(chunks => Buffer.concat(chunks)), media.map(([, bytes]) => bytes));
  assert.deepEqual(JSON.parse(calls.at(-1).body), { text: draft.text, reply: { in_reply_to_tweet_id: '55' },
    media: { media_ids: ['222', '223', '224', '225'] } });
});

test('reject mixed, unsupported, unavailable, excessive and oversized media before network', async () => {
  const large = blob(Buffer.concat([png, Buffer.alloc(5000000)]), 'png');
  const wrong = blob(Buffer.from('not a PNG'), 'png');
  const { run, calls } = sandbox({ media: [...media, large.entry, wrong.entry] });
  for (const attachments of [[hash, photos[0].digest], [...gallery.attachments, hash],
    [large.digest], [wrong.digest], ['0'.repeat(64)]]) {
    assert.equal((await run({ ...draft, attachments })).errorCode, 'POST_NOT_DISPATCHED');
  }
  assert.equal(calls.length, 0);
});
test('no partial post after second photo fails or media grant is stale', async () => {
  for (const config of [{ immediate: true, failAt: 2 }, { account: { scopeStale: true }, denied:true }]) {
    const { run, calls, confirm } = sandbox({ media, ...config });
    const r = await run(await confirm(gallery));
    assert.equal(r.errorCode, config.processing || config.user ? 'POST_NOT_DISPATCHED' : 'RECONNECT_FOR_MEDIA');
    assert.equal(calls.filter(c => c.url.endsWith('/initialize')).length, config.account ? 1 : 2);
    assert.ok(!calls.some(c => c.url.endsWith('/tweets')));
  }
});

const account = '@Studio';
const send = (json, status=200) => ({ok:true,status,body:JSON.stringify(json)});
const identity = send({data:{id:'123',username:'Studio'}});
const api = (box,args) => box.run({account,...args},'x_api');
async function confirmed(box,args) {
  const preview = await api(box,args);
  assert.ok(preview.preview_only && preview.preview_id,JSON.stringify(preview));
  return {...args,preview_id:preview.preview_id,execute:true};
}

test('all pinned X API operations resolve their parameters and schemas on the fixed HTTPS origin', async () => {
  const box = sandbox();
  const index = await box.run({},'x_catalog');
  const ids = Object.values(index.groups).flat();
  assert.equal(new Set(ids).size,282);
  assert.equal(Object.keys(index.groups).length,24);
  const manifest = JSON.parse(fs.readFileSync(new URL('../x-manager/ghost.json',import.meta.url)));
  const scopes = manifest.network.secrets.find(s=>s.key==='x_api_oauth').oauth.scopes;
  function fixture(rule) {
    if (rule.ref) return fixture(catalog.schemas[rule.ref]);
    if (rule.enum) return rule.enum[0];
    switch (rule.type) {
      case 'integer': case 'number': return rule.minimum ?? 1;
      case 'boolean': return true;
      case 'array': return Array.from({length:rule.minItems ?? 1},()=>fixture(rule.items));
      case 'object': return Object.fromEntries([...(rule.required || []),...(rule.anyOf?.[0].required || [])].map(k=>[k,fixture(rule.properties[k])]));
      case 'binary': return {ids:['123']};
      default: return '1'.repeat(rule.minLength || 1);
    }
  }
  function values(obj) {
    return Object.fromEntries(Object.entries(obj||{}).filter(([,v])=>v.required).map(([k,v])=>[k,fixture(v)]));
  }
  const dispatch = sandbox({app:true,request:r=>r.url.endsWith('/openapi.json')
    ? send({paths:{},info:{version:'fixture'}}) : send({data:[]}),
    rpc:async()=>({ok:true,result:send({data:[]})})});
  for (const operation of ids) {
    const op = await box.run({operation},'x_catalog');
    assert.equal(op.operation,operation);
    for (const scope of op.scopes || []) assert.ok(scopes.includes(scope),scope);
    assert.ok(op.app || op.scopes || operation==='getOpenApiSpec');
    const args = {params:values(op.params),query:values(op.query),body:op.bodyRequired ? fixture(op.body) : undefined};
    const url = new URL(box.endpoint(catalog,op,args));
    assert.equal(url.origin,'https://api.x.com');
    if (op.query?.token) delete args.query.token;
    if (operation==='createPosts') args.body.text='preview';
    const result = await api(dispatch,{...args,account:op.app&&!op.scopes?'app':account,operation});
    assert.ok(!result.errorCode,operation+' '+JSON.stringify(result));
    if (op.preview_required) assert.ok(result.preview_id,operation);
    else if (operation!=='getOpenApiSpec') assert.equal(result.status,200,operation);
    assert.equal(url.pathname,op.path.replace(/\{(\w+)\}/g,(_,k)=>args.params[k]),operation);
  }
  assert.equal(box.calls.length,0);
});

test('comments preserve direct vs nested replies, authors, long text, times and pagination',async()=>{
  const box = sandbox({request:r=>r.url.endsWith('users/me') ? identity : send({
    includes:{users:[{id:'5',username:'Reader'}]},meta:{next_token:'page2'},
    data:[{id:'7',author_id:'5',conversation_id:'1',text:'short',note_post:{text:'full text'},
      referenced_posts:[{type:'replied_to',id:'6'}],public_metrics:{like_count:2}}]})});
  for (const args of [{},{post_id:'1'},{mode:'mentions'}]) {
    const r = await box.run({account,...args,cursor:'page1',since_id:'3'},'x_comments');
    assert.equal(r.comments[0].username,'Reader');
    assert.equal(r.comments[0].text,'full text');
    assert.equal(r.comments[0].parent_id,'6');
    assert.equal(r.comments[0].metrics.like_count,2);
    assert.equal(r.next_cursor,'page2');
    const url = new URL(box.calls.at(-1).url);
    assert.equal(url.searchParams.get('since_id'),'3');
    assert.match(url.searchParams.get('post.fields'),/conversation_id/);
    const contract = catalog.ops[args.mode ? 'getUsersMentions' : 'searchPostsRecent'].query;
    for (const field of url.searchParams.get('post.fields').split(',')) {
      assert.ok(contract['post.fields'].items.enum.includes(field), field);
    }
    assert.deepEqual(url.searchParams.get('expansions').split(','), ['author_id','in_reply_to_user_id','referenced_posts']);
    if (args.mode) {
      assert.equal(url.pathname,'/2/users/123/mentions');
      assert.equal(url.searchParams.get('pagination_token'),'page1');
    } else {
      assert.equal(url.searchParams.get('query'),args.post_id?'conversation_id:1 is:reply':'to:studio is:reply');
      assert.equal(url.searchParams.get('next_token'),'page1');
    }
  }
  assert.ok(box.calls.every(r=>r.authAccount==='b' && r.method==='GET'));
});
test('missing accounts, errors and limits never turn into zero comments',async()=>{
  for(const status of [200,403,429]) {
    const box = sandbox({request:()=>send({errors:[{detail:'fixture'}]},status)});
    assert.equal((await box.run({},'x_comments')).errorCode,'ACCOUNT_NOT_CONNECTED');
    assert.equal((await box.run({account,post_id:'12../'},'x_comments')).errorCode,'INVALID_ARGS');
    assert.equal(box.calls.length,0);
    assert.equal((await box.run({account},'x_comments')).errorCode,status===200?'X_READ_INCOMPLETE':'X_HTTP_'+status);
  }
});
test('reject unlisted routes, traversal, invalid inputs, app confusion and raw credentials locally',async()=>{
  const box = sandbox();
  for (const args of [
    {operation:'constructor'}, {operation:'https://x.com'}, {operation:'getUsersMe',query:{token:'abc'}},
    {operation:'deletePosts',params:{id:'me'}},{operation:'getSourceStreamKey',params:{id:'..'}},
    {operation:'likePost',params:{id:'123'},body:{}},{operation:'getDirectMessagesEvents',account:'app'},
    {operation:'streamPosts'},{operation:'getUsersMe',account:'Other'},
    {operation:'getUsersMe',execute:true},{operation:'searchPostsRecent',query:{query:'test',max_results:1001}},
    {operation:'downloadComplianceJobResults',account:'app',params:{id:'12'},query:{token:'abc'}},
    {operation:'createPosts',body:{password:'test'}},
  ]) assert.ok((await api(box,args)).errorCode,args.operation);
  assert.equal(box.calls.length,0);
});
test('delete preview binds account and target, blocks duplicates after uncertain outcome',async()=>{
  const box = sandbox({request:r=>r.method==='GET'?identity:send({},503)});
  const args = await confirmed(box,{operation:'deletePosts',params:{id:'789'}});
  assert.equal((await api(box,{...args,params:{id:'788'}})).errorCode,'PREVIEW_MISMATCH');
  assert.equal((await api(box,{...args,account:'Personal'})).errorCode,'PREVIEW_MISMATCH');
  assert.equal(box.calls.length,0);
  assert.equal((await api(box,args)).errorCode,'X_HTTP_503');
  assert.equal((await api(box,args)).errorCode,'DUPLICATE_OR_UNCONFIRMED');
  const newPreview = await confirmed(box,{operation:'deletePosts',params:{id:'789'}});
  assert.notEqual(newPreview.preview_id,args.preview_id);
  assert.equal((await api(box,newPreview)).errorCode,'DUPLICATE_OR_UNCONFIRMED');
  assert.equal(box.calls.length,2);
  assert.equal(box.calls[1].method,'DELETE');
  assert.equal(box.calls[1].url,'https://api.x.com/2/tweets/789');
});
test('actor mismatch blocks follows, likes carry idempotency, DM reads omit credentials',async()=>{
  const box = sandbox({request:r=>r.url.endsWith('/users/me')?identity:send({data:{id:'2',token:'fixture',stream_key:'fixture'},meta:{next_token:'more'}})});
  const follow = await confirmed(box,{operation:'followUser',params:{id:'999'},body:{target_user_id:'42'}});
  assert.equal((await api(box,follow)).errorCode,'ACTOR_ID_MISMATCH');
  const like = await confirmed(box,{operation:'likePost',params:{id:'123'},body:{tweet_id:'43'},idempotency_key:'like1'});
  assert.equal((await api(box,like)).status,200);
  assert.equal(box.calls.at(-1).headers['Idempotency-Key'],'like1');
  const dm = await api(box,{operation:'getDirectMessagesEvents'});
  assert.equal(dm.next_cursor,'more');
  assert.ok(!JSON.stringify(dm).includes('fixture'));
  assert.ok(box.calls.every(r=>r.authAccount==='b'));
  assert.equal(box.calls.filter(r=>r.method!=='GET').length,1);
});
test('poll options bind post confirmation, optional scope changes do not invalidate media',async()=>{
  const box=sandbox({account:{scopeStale:true}});
  const args=await confirmed(box,{operation:'createPosts',body:{text:'Pick',poll:{options:['a','b'],duration_minutes:60}}});
  assert.equal((await api(box,{...args,body:{text:'Pick'}})).errorCode,'PREVIEW_MISMATCH');
  assert.equal((await api(box,args)).posted,true);
  assert.equal(JSON.parse(box.calls.at(-1).body).poll.duration_minutes,60);
  assert.ok((await box.run(draft)).preview_id);
});

test('application-only requests require explicit routing, a saved binding and exact write preview',async()=>{
  const seen=[];
  const rpc=async r=>{
    seen.push(r);
    return {ok:true,result:send({data:[{id:'10'}],partial:true})};
  };
  const box=sandbox({app:true,rpc});
  const stream={account:'app',operation:'streamPostsSample'};
  assert.equal((await api(sandbox({rpc}),stream)).errorCode,'APP_BEARER_REQUIRED');
  assert.equal((await api(box,stream)).partial,true);
  const args=await confirmed(box,{account:'app',operation:'updateRules',body:{add:[{value:'cats'}]}});
  assert.equal((await api(box,{...args,query:{delete_all:true}})).errorCode,'PREVIEW_MISMATCH');
  assert.equal((await api(box,args)).execution,'executed');
  assert.equal(seen.length,2);
  assert.ok(seen.every(r=>r.method==='x/application' && r.callId && r.cancelWithCall && !r.params.secrets));
  assert.equal(box.calls.length,0);
});
test('worker only uses fixed X routes, bounds streams and strips signed URLs',async t=>{
  const req={method:'x/application',params:{operation:'streamPostsSample'},cindy:{secrets:{x_app_bearer:'app-fixture'}}};
  let n=0;
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    n++;
    assert.equal(url.href,'https://api.x.com/2/tweets/sample/stream');
    assert.equal(init.redirect,'error');
    assert.equal(init.headers.Authorization,'Bearer app-fixture');
    return new Response('{"data":{"id":"7","upload_url":"hidden"}}\n'.repeat(25));
  });
  for (const params of [{operation:'getSourceStreamKey'},{operation:'rotateBotToken'},{operation:'streamPostsSample',query:{url:'x'}},{operation:'getUsersById',params:{id:'..'}}])
    await assert.rejects(worker.application({...req,params}));
  assert.equal(n,0);
  const result=await worker.application(req);
  assert.equal(JSON.parse(result.body).data.length,20);
  assert.doesNotMatch(result.body,/hidden|app-fixture/);
});
test('three credential endpoints require a receiver before sending a mutation or fetching a key',async()=>{
  for(const args of [{operation:'rotateBotToken',params:{id:'9'},body:{}},
    {operation:'createBot',body:{handle:'StudioBot'}},{operation:'getSourceStreamKey',params:{id:'3'}}]) {
    const box=sandbox({request:()=>identity});
    assert.equal((await api(box,await confirmed(box,args))).errorCode,'OPEN_SECURE_RECEIVER');
    assert.ok(box.calls.every(r=>r.url.endsWith('/users/me')));
  }
});
test('all supported credential operations deliver the right field via each authorization path',async t=>{
  const keys=await webcrypto.subtle.generateKey({name:'RSA-OAEP',modulusLength:2048,
    publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},false,['encrypt','decrypt']);
  const publicKey=await webcrypto.subtle.exportKey('jwk',keys.publicKey);
  const packets=[];
  class LocalChannel {
    postMessage(msg) {
      if(msg.kind==='result') packets.push(msg.packet);
      this.onmessage({data:{id:msg.id,kind:msg.kind==='request'?'ready':'received',publicKey}});
    }
    close(){}
  }
  const fixtureData = {token:'fixture-bot-token',stream_key:'fixture-live-key'};
  t.mock.method(globalThis,'fetch',async()=>new Response(JSON.stringify({data:fixtureData})));
  const box = sandbox({app:true,channel:LocalChannel,rpc:async req=>{
    const result=await worker.application({...req,cindy:{secrets:{x_app_bearer:'app-fixture'}}});
    assert.doesNotMatch(JSON.stringify(result),/fixture/);
    return {ok:true,result};
  },request:r=>r.url.endsWith('users/me')?identity:send({data:fixtureData})});
  const create = {operation:'createBot',body:{handle:'StudioBot'}};
  const rotate = {operation:'rotateBotToken',params:{id:'9'},body:{}};
  const read = {operation:'getSourceStreamKey',params:{id:'3'}};
  for (const [args, expected] of [
    [{...create,account:'app'},fixtureData.token],
    [{...rotate,account:'app'},fixtureData.token],
    [create,fixtureData.token],
    [rotate,fixtureData.token],
    [read,fixtureData.stream_key],
  ]) {
    const result=await api(box,await confirmed(box,args));
    assert.equal(result.delivered_to,'settings');
    assert.doesNotMatch(JSON.stringify(result),/fixture/);
    const p=packets.pop();
    const raw=await webcrypto.subtle.decrypt({name:'RSA-OAEP'},keys.privateKey,new Uint8Array(p.key));
    const key=await webcrypto.subtle.importKey('raw',raw,'AES-GCM',false,['decrypt']);
    const plain=await webcrypto.subtle.decrypt({name:'AES-GCM',iv:new Uint8Array(p.iv)},key,new Uint8Array(p.data));
    assert.equal(new TextDecoder().decode(plain),expected,args.operation);
  }
});

test('DM block and unblock use target IDs while account-owned routes verify their actor ID', async () => {
  const box = sandbox({request:r=>r.url.endsWith('/users/me') ? identity : send({data:{id:'44'}})});
  for (const operation of ['blockUsersDms','unblockUsersDms']) {
    const args = await confirmed(box,{operation,params:{id:'44'}});
    assert.equal((await api(box,args)).execution,'executed');
    assert.equal(box.calls.at(-1).url,'https://api.x.com'+catalog.ops[operation].path.replace('{id}','44'));
    assert.equal(box.calls.at(-1).authAccount,'b');
  }
  for (const args of [
    {operation:'usersIdBlock',params:{id:'44'},body:{target_user_id:'77'}},
    {operation:'usersIdUnblock',params:{source_user_id:'44',target_user_id:'77'}},
  ]) {
    const preview = await confirmed(box,args);
    assert.equal((await api(box,preview)).errorCode,'ACTOR_ID_MISMATCH');
  }
  assert.equal(box.calls.filter(r=>r.method!=='GET').length,2);
});

test('newly confirmed re-mute is allowed after unmute, but repeating a used confirmation is blocked', async () => {
  let sent, finish;
  const dispatched = new Promise(resolve=>{ sent = resolve; });
  const response = new Promise(resolve=>{ finish = resolve; });
  const box = sandbox({request:r=>{
    if (r.url.endsWith('/users/me')) return identity;
    sent();
    return response;
  }});
  const mute = {operation:'muteUser',params:{id:'123'},body:{target_user_id:'44'}};
  const first = await confirmed(box,mute);
  const duplicate = await confirmed(box,mute);
  const pending = api(box,first);
  await dispatched;
  assert.equal((await api(box,duplicate)).errorCode,'DUPLICATE_OR_UNCONFIRMED');
  finish(send({data:{muting:true}}));
  assert.equal((await pending).execution,'executed');
  const unmute = {operation:'unmuteUser',params:{source_user_id:'123',target_user_id:'44'}};
  assert.equal((await api(box,await confirmed(box,unmute))).execution,'executed');
  assert.equal((await api(box,await confirmed(box,mute))).execution,'executed');
  assert.equal((await api(box,first)).errorCode,'DUPLICATE_OR_UNCONFIRMED');
  assert.deepEqual(box.calls.filter(r=>r.method!=='GET').map(r=>r.method),['POST','DELETE','POST']);
});

test('stream keeps complete events across clean EOF and timeout', async t => {
  const req = {method:'x/application',params:{operation:'streamPostsSample'},cindy:{secrets:{x_app_bearer:'app-fixture'}}};
  const first = '{"data":{"id":"5"}}';
  let response;
  t.mock.method(globalThis,'fetch',async()=>response);
  for (const tail of ['', '\n', '\n\n{"data":']) {
    response = new Response(first+tail);
    const result = JSON.parse((await worker.application(req)).body);
    assert.deepEqual(result,{data:[JSON.parse(first)],partial:true},'clean EOF: '+tail);
  }
  for (const tail of ['', '\n', '\n\n{"data":']) {
    response = {ok:true,status:200,body:{async *[Symbol.asyncIterator]() {
      yield new TextEncoder().encode(first+tail);
      throw new DOMException('test timeout','TimeoutError');
    }}};
    assert.deepEqual(JSON.parse((await worker.application(req)).body),{data:[JSON.parse(first)],partial:true},'timeout: '+tail);
  }
  response = new Response(first+'\n{"data":\n');
  assert.equal((await worker.application(req)).truncated,true);
});

test('missing delivery acknowledgment allows a new key read but never a second unconfirmed rotation', async () => {
  const keys = await webcrypto.subtle.generateKey({name:'RSA-OAEP',modulusLength:2048,
    publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},false,['encrypt','decrypt']);
  const publicKey = await webcrypto.subtle.exportKey('jwk',keys.publicKey);
  let deliver = false, appCalls = 0;
  class LocalChannel {
    postMessage(msg) {
      if (msg.kind==='request') this.onmessage({data:{id:msg.id,kind:'ready',publicKey}});
      else if (deliver) this.onmessage({data:{id:msg.id,kind:'received'}});
      else throw Error('receiver closed');
    }
    close() {}
  }
  const box = sandbox({app:true,channel:LocalChannel,
    rpc:async()=>{ appCalls++; return {ok:true,result:{ok:true,status:200,packet:{fixture:true}}}; },
    request:r=>r.url.endsWith('/users/me')?identity:send({data:{stream_key:'fixture-key'}})});
  const rotate = {operation:'rotateBotToken',account:'app',params:{id:'9'},body:{}};
  assert.equal((await api(box,await confirmed(box,rotate))).errorCode,'DELIVERY_UNCONFIRMED');
  assert.equal((await api(box,await confirmed(box,rotate))).errorCode,'DUPLICATE_OR_UNCONFIRMED');
  assert.equal(appCalls,1);
  const read = {operation:'getSourceStreamKey',params:{id:'3'}};
  const bad = await api(box,await confirmed(box,read));
  assert.equal(bad.errorCode,'DELIVERY_UNCONFIRMED');
  assert.match(bad.message,/try the read again/);
  deliver = true;
  assert.equal((await api(box,await confirmed(box,read))).delivered_to,'settings');
});
