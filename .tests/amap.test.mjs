import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
const { dispatch } = createRequire(import.meta.url)('../amap/node/worker.cjs');
const key = randomUUID();
const origin = '121.42,31.22', destination = '121.49,31.24';
const call = (tool, args, respond, saved = {}) => dispatch({
  method: 'amap/query', params: {tool, args, saved}, cindy: {secrets: {amap_key:key}}
}, async (url, opt) => {
  assert.equal(url.origin, 'https://restapi.amap.com');
  assert.equal(opt.redirect, 'error');
  assert.equal(url.searchParams.get('key'),key);
  const body = respond(url.pathname, Object.fromEntries(url.searchParams));
  return {ok:true,json:async()=>body};
});
const route = seconds => ({status:'1',route:{paths:[{distance:'660',duration:String(seconds),steps:[{instruction:'Walk north'}]}]}});
test('validates coordinates and credentials before sending anything', async () => {
  assert.equal((await dispatch({method:'amap/query',params:{}})).error,'KEY_REQUIRED');
  for (const center of ['181,31','0,91','https://example.test','1,','1,2,3']) {
    assert.equal((await call('places',{center,keywords:'tea'},null)).error,'INVALID_INPUT');
  }
  assert.equal((await call('places',{center:'@home',keywords:'tea'},null)).error,'PLACE_NOT_SET');
});
test('preserves distance and coordinates and encodes keyword as data',async()=>{
  const out = await call('places',{keywords:'tea&key=x',center:origin,radius:500},(path,p)=>{
    assert.equal(path,'/v3/place/around');
    assert.equal(p.keywords,'tea&key=x');
    assert.equal(p.radius,'500');
    return {status:'1',pois:[{id:'a',location:destination,distance:'0',name:'tea'},{name:'unknown',distance:[]}]};
  });
  assert.equal(out.places[0].distance_m,0);
  assert.equal(out.places[0].location,destination);
  assert.equal(out.places[1].distance_m,null);
});
test('saved places require a unique match before routing',async()=>{
  const out = await call('routes',{origin:'@home',destination},path=>{
    assert.equal(path,'/v3/geocode/geo');
    return {status:'1',geocodes:[{location:origin},{location:destination}]};
  },{home:'example street'});
  assert.equal(out.error,'CHOOSE_LOCATION');
  assert.equal(out.choices.length,2);
});
test('compares transit, cycling and driving, reports partial failure and threshold',async()=>{
  const out = await call('routes',{origin,destination,city:'010',modes:['driving','transit','walking','cycling'],baseline_min:10,delay_min:5},path=>{
    if(path.endsWith('walking')) return {status:'0',infocode:'10003'};
    if(path.endsWith('integrated')) return {status:'1',route:{transits:[{duration:'720',walking_distance:'300',segments:[{bus:{buslines:[{name:'A'}]}},{bus:{buslines:[{name:'B'}]}}]}]}};
    if(path.endsWith('bicycling')) return {errcode:0,data:{paths:[{duration:'800',distance:'3300'}]}};
    return route(900);
  });
  assert.deepEqual(out.routes.map(r=>r.mode),['transit','cycling','driving']);
  assert.equal(out.routes[0].transfers,1);
  assert.equal(out.routes[2].delayed,true);
  assert.equal(out.routes[0].delayed,false);
  assert.equal(out.unavailable[0].mode,'walking');
  assert.ok(!JSON.stringify(out).includes(key));
});
test('meeting ranking minimizes the longest trip and excludes incomplete candidates',async()=>{
  const out = await call('meetup',{origins:[origin,destination],candidates:['1,1','2,2','3,3'],mode:'walking'},(_,p)=>{
    const values = {'1,1':[100,700],'2,2':[450,450],'3,3':[20,null]};
    const seconds=values[p.destination][Number(p.origin===destination)];
    return seconds ? route(seconds) : {status:'1',route:{paths:[]}};
  });
  assert.deepEqual(out.ranked.map(x=>x.location),['2,2','1,1']);
  assert.equal(out.incomplete.length,1);
});
test('does not disclose service errors or URL credentials',async()=>{
  const result=await call('weather',{city:'010'},()=>{throw new Error(key)});
  assert.equal(result.error,'NETWORK_ERROR');
  assert.ok(!JSON.stringify(result).includes(key));
});
test('sandbox forwards only requested aliases and does not accept forged worker context',async()=>{
  let callback, message, request;
  const cindy={onHostMessage:f=>callback=f,send:x=>message=x,node:{request:async x=>{request=x;return {ok:true,result:{places:[]}}}}};
  vm.runInNewContext(readFileSync(new URL('../amap/main.js',import.meta.url),'utf8'),{cindy,fetch:async()=>({ok:true,json:async()=>({home:origin,work:destination})})});
  await callback({type:'tool-call',callId:'sample',tool:'places',args:{center:'@work',keywords:'tea',saved:{work:origin},cindy:{secrets:{}}}});
  assert.equal(request.params.saved.work,destination);
  assert.equal(request.params.saved.home,undefined);
  assert.equal(request.cindy,undefined);
  assert.equal(message.ok,true);
});
test('settings use same-window console link and only the query method receives a key',()=>{
  const html=readFileSync(new URL('../amap/settings.html',import.meta.url),'utf8');
  assert.doesNotMatch(html,/target="_blank"/);
  const manifest=JSON.parse(readFileSync(new URL('../amap/ghost.json',import.meta.url),'utf8'));
  assert.ok(html.includes('href="'+manifest.node.secretBindings[0].url+'"'));
  assert.deepEqual(manifest.node.secretBindings[0].methods,['amap/query']);
});
test('rejects missing transit city, private IPs and invalid distance mode', async()=>{
  assert.equal((await call('routes',{origin,destination,modes:['transit']},null)).error,'INVALID_INPUT');
  assert.equal((await call('ip_city',{ip:'192.168.1.1'},null)).error,'INVALID_INPUT');
  assert.equal((await call('distance',{origins:[origin],destination,mode:'train'},null)).error,'INVALID_INPUT');
});
test('addresses, reverse lookup, IP, detail, weather and distance',async()=>{
  const respond = path=>({
    '/v3/geocode/geo':{status:'1',geocodes:[{location:origin,formatted_address:'example'}]},
    '/v3/geocode/regeo':{status:'1',regeocode:{addressComponent:{adcode:'310000'}}},
    '/v3/ip':{status:'1',city:'example',rectangle:'ignored'},
    '/v3/place/detail':{status:'1',pois:[{id:'A1',name:'example',location:origin}]},
    '/v3/weather/weatherInfo':{status:'1',forecasts:[{adcode:'310000'}]},
    '/v3/distance':{status:'1',results:[{origin_id:'1',distance:'25',duration:'40'}]}
  })[path];
  assert.equal((await call('geocode',{address:'example'},respond)).choices[0].location,origin);
  assert.equal((await call('reverse_geocode',{location:origin},respond)).adcode,'310000');
  assert.equal((await call('ip_city',{ip:'8.8.8.8'},respond)).precision,'city');
  assert.equal((await call('place_detail',{id:'A1'},respond)).place.name,'example');
  assert.equal((await call('weather',{city:'310000'},respond)).forecast.adcode,'310000');
  assert.equal((await call('distance',{origins:[origin],destination},respond)).results[0].distance_m,25);
});
test('sorting by walk distance or transfers changes transit choice and map policy',async()=>{
  const response=()=>({status:'1',route:{transits:[
    {duration:'300',walking_distance:'70',segments:[{bus:{buslines:[{name:'a'}]}},{bus:{buslines:[{name:'b'}]}}]},
    {duration:'600',walking_distance:'170',segments:[{bus:{buslines:[{name:'c'}]}}]}
  ]}});
  for (const [sort,seconds,policy] of [['least_walking',300,'2'],['fewest_transfers',600,'1']]) {
    const out = await call('routes',{origin,destination,modes:['transit'],city:'010',sort},response);
    const best = out.routes[0];
    assert.equal(best.seconds,seconds);
    assert.equal(new URL(best.map_url).searchParams.get('policy'),policy);
  }
});
test('Amap transit requests use Web Service preferences independently of URI policy',async()=>{
  for(const [sort,expected] of [['fastest','0'],['least_walking','3'],['fewest_transfers','2']]){
    let actual;
    await call('routes',{origin,destination,city:'010',modes:['transit'],sort},(_,p)=>{
      actual=p.strategy;
      return {status:'1',route:{transits:[]}};
    });
    assert.equal(actual,expected);
  }
});
test('intercity rail is included alongside buses when counting transfers',async()=>{
  const {routes}=await call('routes',{origin,destination,city:'021',cityd:'010',modes:['transit']},()=>({
    status:'1',route:{transits:[{duration:'10000',segments:[
      {bus:{buslines:[{name:'A'}]},railway:[]},{railway:{name:'Train B'}},{bus:{buslines:[{name:'C'}]}}
    ]}]}
  }));
  assert.deepEqual(routes[0].lines,['A','Train B','C']);
  assert.equal(routes[0].transfers,2);
});
