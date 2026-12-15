'use strict';

const { isIPv4 } = require('node:net');
const { createInterface } = require('node:readline');
const modes = {
  driving: ['/v3/direction/driving','car'],
  transit: ['/v3/direction/transit/integrated','bus'],
  walking: ['/v3/direction/walking','walk'],
  cycling: ['/v4/direction/bicycling','ride']
};

function fail(error, message, extra) {
  throw Object.assign(new Error(message), {publicResult:{error, message, ...extra}});
}
function check(valid, field) {
  if (!valid) fail('INVALID_INPUT','Check ' + field + ' against the tool description.');
}
function text(value, field, limit = 120) {
  check(typeof value === 'string' && value.trim() && value.length <= limit && !/[\u0000-\u001f]/.test(value), field);
  return value.trim();
}
function number(value) {
  return (typeof value === 'number' || (typeof value === 'string' && value.trim())) &&
    Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : null;
}
function coord(value) {
  if (typeof value !== 'string' || !/^-?\d{1,3}(?:\.\d{1,6})?,-?\d{1,2}(?:\.\d{1,6})?$/.test(value)) return false;
  const [x,y] = value.split(',').map(Number);
  return Math.abs(x) <= 180 && Math.abs(y) <= 90;
}
const list = value => Array.isArray(value) ? value : [];
const str = value => typeof value === 'string' ? value : '';
function place(poi) {
  return {id:poi.id, name:poi.name, address:str(poi.address), city:str(poi.cityname),
    location:coord(poi.location) ? poi.location : null, district:str(poi.adname),
    type:str(poi.type), distance_m:number(poi.distance)};
}

function routeSummary(path, mode) {
  const route = {mode, seconds:number(path.duration), distance_m:number(path.distance)};
  if (mode === 'transit') {
    const lines = [];
    for (const segment of list(path.segments)) {
      const bus = list(segment.bus?.buslines)[0];
      const train = segment.railway;
      if (bus) lines.push(str(bus.name) || str(bus.id));
      const railName = str(train?.name) || str(train?.trip) || str(train?.id);
      if (railName) lines.push(railName);
    }
    route.lines = lines;
    route.transfers = lines.length ? lines.length - 1 : null;
    route.walking_m = number(path.walking_distance);
    route.fare_yuan = number(path.cost);
  } else {
    route.steps = list(path.steps).slice(0,12).map(step => str(step.instruction)).filter(Boolean);
    route.more_steps = list(path.steps).length > 12;
    if (mode === 'walking') route.walking_m = route.distance_m;
  }
  return route;
}

async function query(tool, a, saved, key, request) {
  const deadline = Date.now() + 40000;
  async function get(path, params) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) fail('TIMEOUT','Try fewer points.');
    const url = new URL(path, 'https://restapi.amap.com');
    for (const [k,v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k,v);
    url.searchParams.set('key',key);
    const res = await request(url,{redirect:'error',signal:AbortSignal.timeout(Math.min(6000,remaining))});
    if (!res.ok) fail('HTTP_ERROR','Amap HTTP request failed.');
    const body = await res.json();
    if (path.startsWith('/v4/') ? String(body.errcode) !== '0' : String(body.status) !== '1') {
      const code = String(body.infocode ?? body.errcode);
      fail('AMAP_ERROR','Check key, API access and quota. Amap code: ' + (/^\d{1,8}$/.test(code) ? code : 'unknown'));
    }
    return body;
  }

  const city = a.city == null ? undefined : text(a.city,'city',40);
  const geocode = async (address, cityName) => {
    const data = await get('/v3/geocode/geo',{address,city:cityName});
    return list(data.geocodes).filter(p=>coord(p.location)).slice(0,8).map(p=>({
      address:p.formatted_address,location:p.location,level:p.level,adcode:p.adcode,city:str(p.city)
    }));
  };
  async function resolve(input, field, cityName) {
    let point = text(input,field);
    if (point === '@home' || point === '@work') {
      const value = saved[point.slice(1)];
      if (!value) fail('PLACE_NOT_SET','Set ' + point + ' in Amap settings or provide coordinates.');
      point = text(value,field);
      if (!coord(point)) {
        const choices = await geocode(point,cityName);
        if (choices.length !== 1 || ['国家','省','市','区县','乡镇','街道'].includes(choices[0].level)) {
          fail('CHOOSE_LOCATION','Confirm a precise location for ' + field + ' or provide coordinates.',{choices});
        }
        return choices[0].location;
      }
    }
    check(coord(point),field + ' (longitude,latitude)');
    return point;
  }

  if (tool === 'geocode') return {choices:await geocode(text(a.address,'address'),city)};
  if (tool === 'reverse_geocode') {
    const location = await resolve(a.location,'location',city);
    const data = (await get('/v3/geocode/regeo',{location})).regeocode;
    const c = data?.addressComponent;
    return {address:data?.formatted_address,province:c?.province,city:str(c?.city)||c?.province,adcode:c?.adcode,district:c?.district};
  }
  if (tool === 'ip_city') {
    check(isIPv4(a.ip),'ip');
    const [first,second] = a.ip.split('.').map(Number);
    check(first > 0 && first < 224 && first !== 10 && first !== 127 &&
      !(first === 172 && second >= 16 && second <= 31) && !(first === 192 && second === 168) &&
      !(first === 169 && second === 254) && !(first === 100 && second >= 64 && second <= 127),'public ip');
    const data = await get('/v3/ip',{ip:a.ip});
    return {precision:'city',province:str(data.province),city:str(data.city),adcode:str(data.adcode)};
  }
  if (tool === 'weather') {
    check(city,'city');
    const data = await get('/v3/weather/weatherInfo',{city,extensions:'all'});
    return {forecast:list(data.forecasts)[0] || null};
  }
  if (tool === 'place_detail') {
    const id = text(a.id,'id',48);
    check(/^[a-z0-9]+$/i.test(id),'id');
    const poi = list((await get('/v3/place/detail',{id})).pois)[0];
    return {place:poi ? {...place(poi), phone:str(poi.tel), hours:str(poi.business?.opentime_today)} : null};
  }
  if (tool === 'places') {
    const keywords = text(a.keywords,'keywords',60);
    const limit = a.limit ?? 6;
    check(Number.isInteger(limit) && limit >= 1 && limit <= 10,'limit');
    let path = '/v3/place/text';
    const params = {keywords,city,offset:limit};
    if (a.center !== undefined) {
      path = '/v3/place/around';
      params.radius = a.radius ?? 1000;
      check(Number.isInteger(params.radius) && params.radius >= 1 && params.radius <= 50000,'radius');
      params.location = await resolve(a.center,'center',city);
    } else check(a.radius === undefined,'center');
    const places = list((await get(path,params)).pois).slice(0,limit).map(place);
    if (params.location) places.sort((x,y)=>(x.distance_m??Infinity)-(y.distance_m??Infinity));
    return {places};
  }
  if (tool === 'distance') {
    check(Array.isArray(a.origins) && a.origins.length >= 1 && a.origins.length <= 5,'origins');
    const origins = [];
    for (const value of a.origins) origins.push(await resolve(value,'origins',city));
    const destination = await resolve(a.destination,'destination',city);
    const type = {straight:0,driving:1,walking:3}[a.mode ?? 'driving'];
    check(Number.isInteger(type),'mode');
    const data = await get('/v3/distance',{origins:origins.join('|'),destination,type});
    return {results:list(data.results).map(r=>({origin_id:r.origin_id,distance_m:number(r.distance),seconds:number(r.duration),status:r.info}))};
  }

  async function plan(mode, origin, destination, cityd, sort = 'fastest') {
    try {
      const params = {origin,destination};
      if (mode === 'transit') {
        // The Web Service strategy and the navigation URI policy have different values.
        const strategy = {fastest:0, fewest_transfers:2, least_walking:3}[sort];
        Object.assign(params,{city,cityd:cityd || city,strategy});
      }
      const data = await get(modes[mode][0],params);
      const paths = list(mode === 'transit' ? data.route?.transits : (data.route ?? data.data)?.paths);
      const routes = paths.map(p=>routeSummary(p,mode)).filter(r=>r.seconds !== null);
      return routes.length ? {routes} : {error:'NO_ROUTE'};
    } catch (err) {
      return err.publicResult || {error:'NETWORK_ERROR'};
    }
  }
  if (tool === 'routes') {
    const selected = a.modes ?? (city ? ['driving','transit','walking','cycling'] : ['driving','walking','cycling']);
    check(Array.isArray(selected) && selected.length >= 1 && selected.length <= 4 &&
      new Set(selected).size === selected.length && selected.every(m=>typeof m === 'string' && Object.hasOwn(modes,m)),'modes');
    check(!selected.includes('transit') || city,'city for transit');
    const cityd = a.cityd == null ? city : text(a.cityd,'cityd',40);
    const sort = a.sort ?? 'fastest';
    check(['fastest','least_walking','fewest_transfers'].includes(sort),'sort');
    if (a.baseline_min !== undefined || a.delay_min !== undefined) {
      check([a.baseline_min,a.delay_min].every(v=>Number.isFinite(v) && v>0 && v<=1440),'baseline_min and delay_min');
    }
    const origin = await resolve(a.origin,'origin',city);
    const destination = await resolve(a.destination,'destination',cityd);
    const routes = [], unavailable = [];
    const metric = sort === 'least_walking' ? 'walking_m' : sort === 'fewest_transfers' ? 'transfers' : 'seconds';
    function compare(a,b) { return (a[metric]??Infinity)-(b[metric]??Infinity) || a.seconds-b.seconds; }
    for (const mode of selected) {
      const result = await plan(mode,origin,destination,cityd,sort);
      if (!result.routes) { unavailable.push({mode,...result}); continue; }
      const best = result.routes.sort(compare)[0];
      if (a.baseline_min !== undefined) {
        best.delayed = best.seconds >= (a.baseline_min + a.delay_min) * 60;
      }
      const link = new URL('https://uri.amap.com/navigation');
      link.search = new URLSearchParams({from:origin,to:destination,mode:modes[mode][1],coordinate:'gaode',src:'Cindy',callnative:'1'});
      if (mode === 'transit') link.searchParams.set('policy',sort === 'least_walking' ? '2' : sort === 'fewest_transfers' ? '1' : '0');
      best.map_url = link.href;
      routes.push(best);
    }
    return {routes:routes.sort(compare),unavailable,...(!routes.length ? {error:'NO_AVAILABLE_ROUTE'} : {})};
  }
  if (tool === 'meetup') {
    const mode = a.mode;
    check(typeof mode === 'string' && Object.hasOwn(modes,mode),'mode');
    check(mode !== 'transit' || city,'city for transit');
    for (const items of [a.origins,a.candidates]) {
      check(Array.isArray(items) && items.length>=2 && items.length<=4 && new Set(items).size===items.length,'2–4 distinct points');
    }
    check(a.candidates.every(coord),'candidates');
    const origins = [];
    for (const value of a.origins) origins.push(await resolve(value,'origins',city));
    const ranked = [], incomplete = [];
    for (const location of a.candidates) {
      const times = [];
      for (const start of origins) {
        if (location === start) { times.push(0); continue; }
        const result = await plan(mode,start,location);
        if (!result.routes) { incomplete.push({location,origin_index:times.length,error:result.error}); break; }
        times.push(Math.min(...result.routes.map(r=>r.seconds)));
      }
      if (times.length===origins.length) ranked.push({location,seconds:times,max_seconds:Math.max(...times),total_seconds:times.reduce((s,n)=>s+n,0)});
    }
    ranked.sort((x,y)=>x.max_seconds-y.max_seconds || x.total_seconds-y.total_seconds);
    return {ranked,incomplete,...(!ranked.length ? {error:'NO_COMPLETE_MEETUP'} : {})};
  }
  fail('INVALID_INPUT','Unknown tool.');
}

async function dispatch(req, request=fetch) {
  const key = req?.cindy?.secrets?.amap_key;
  if (!key) return {error:'KEY_REQUIRED',message:'Configure the Amap Web Service key in plugin settings.'};
  try {
    const {tool,args,saved} = req.params;
    return await query(tool,args || {},saved || {},key,request);
  } catch (err) {
    return err.publicResult || {error:'NETWORK_ERROR',message:'Amap request failed. Check connectivity and retry.'};
  }
}
module.exports = {dispatch};
if (require.main === module) {
  createInterface({input:process.stdin}).on('line',async line=>{
    let req;
    try { req=JSON.parse(line); } catch { return; }
    const result = req?.method === 'amap/query' ? {result:await dispatch(req)} : {error:{code:-32601,message:'Unknown method'}};
    process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:req?.id,...result})+'\n');
  });
}
