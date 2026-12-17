'use strict';

const { isIPv4 } = require('node:net');

const MODES = {
  driving: ['/v3/direction/driving', 'car'],
  transit: ['/v3/direction/transit/integrated', 'bus'],
  walking: ['/v3/direction/walking', 'walk'],
  cycling: ['/v4/direction/bicycling', 'ride'],
};

const BROAD_GEOCODE_LEVELS = new Set(['国家', '省', '市', '区县', '乡镇', '街道']);

function fail(error, message, extra) {
  throw Object.assign(new Error(message), { publicResult: { error, message, ...extra } });
}

function check(valid, field) {
  if (!valid) fail('INVALID_INPUT', 'Check ' + field + ' against the tool description.');
}

function text(value, field, limit = 120) {
  check(
    typeof value === 'string' &&
      value.trim().length > 0 &&
      value.length <= limit &&
      !/[\u0000-\u001f]/.test(value),
    field
  );
  return value.trim();
}

function number(value) {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? value : null;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
  }
  return null;
}

function coord(value) {
  if (typeof value !== 'string' || !/^-?\d{1,3}(?:\.\d{1,6})?,-?\d{1,2}(?:\.\d{1,6})?$/.test(value)) {
    return false;
  }
  const [lng, lat] = value.split(',').map(Number);
  return Math.abs(lng) <= 180 && Math.abs(lat) <= 90;
}

const list = value => (Array.isArray(value) ? value : []);
const str = value => (typeof value === 'string' ? value.trim() : '');

function markerUrl(location, name) {
  if (!coord(location)) return null;
  const link = new URL('https://uri.amap.com/marker');
  link.search = new URLSearchParams({
    position: location,
    ...(name ? { name } : {}),
    coordinate: 'gaode',
    src: 'Cindy',
    callnative: '1',
  });
  return link.href;
}

function navUrl(origin, destination, mode, sort) {
  const link = new URL('https://uri.amap.com/navigation');
  link.search = new URLSearchParams({
    from: origin,
    to: destination,
    mode: MODES[mode][1],
    coordinate: 'gaode',
    src: 'Cindy',
    callnative: '1',
  });
  if (mode === 'transit') {
    link.searchParams.set('policy', sort === 'least_walking' ? '2' : sort === 'fewest_transfers' ? '1' : '0');
  }
  return link.href;
}

function place(poi) {
  const location = coord(poi.location) ? poi.location : null;
  const name = str(poi.name);
  return {
    id: str(poi.id),
    name,
    address: str(poi.address),
    city: str(poi.cityname),
    district: str(poi.adname),
    adcode: str(poi.adcode),
    location,
    type: str(poi.type),
    distance_m: number(poi.distance),
    map_url: location ? markerUrl(location, name) : null,
  };
}

function routeSummary(path, mode) {
  const route = {
    mode,
    seconds: number(path.duration),
    distance_m: number(path.distance),
  };
  if (mode === 'transit') {
    const lines = [];
    for (const segment of list(path.segments)) {
      const bus = list(segment?.bus?.buslines)[0];
      if (bus) {
        const busName = str(bus.name) || str(bus.id);
        if (busName) lines.push(busName);
      }
      const train = segment?.railway;
      if (train && typeof train === 'object' && !Array.isArray(train)) {
        const railName = str(train.name) || str(train.trip) || str(train.id);
        if (railName) lines.push(railName);
      }
    }
    route.lines = lines;
    route.transfers = lines.length ? lines.length - 1 : null;
    route.walking_m = number(path.walking_distance);
    route.fare_yuan = number(path.cost);
  } else {
    route.steps = list(path.steps).slice(0, 12).map(step => str(step?.instruction)).filter(Boolean);
    route.more_steps = list(path.steps).length > 12;
    route.transfers = 0;
    if (mode === 'walking') {
      route.walking_m = route.distance_m;
    } else {
      route.walking_m = 0;
      if (mode === 'driving') {
        const tolls = number(path.tolls);
        if (tolls !== null) route.tolls_yuan = tolls;
      }
    }
  }
  return route;
}

function compareRoutes(sort) {
  const metric =
    sort === 'least_walking'
      ? 'walking_m'
      : sort === 'fewest_transfers'
        ? 'transfers'
        : 'seconds';
  return (a, b) =>
    (a[metric] ?? Infinity) - (b[metric] ?? Infinity) ||
    (a.seconds ?? Infinity) - (b.seconds ?? Infinity) ||
    (a.distance_m ?? Infinity) - (b.distance_m ?? Infinity) ||
    String(a.mode || '').localeCompare(String(b.mode || ''));
}

async function mapWithConcurrency(items, concurrency, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  async function run() {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await worker(items[index], index);
    }
  }
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => run());
  await Promise.all(workers);
  return results;
}

async function query(tool, a, saved, key, request, availablePlaces = []) {
  const deadline = Date.now() + 40000;

  async function get(path, params) {
    const url = new URL(path, 'https://restapi.amap.com');
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined) url.searchParams.set(k, String(v));
    }
    url.searchParams.set('key', key);

    for (let attempt = 0; attempt < 3; attempt++) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) fail('TIMEOUT', 'Query timed out. Try fewer points or modes.');
      const res = await request(url, {
        redirect: 'error',
        signal: AbortSignal.timeout(Math.min(8000, remaining)),
      });
      if (!res.ok) fail('HTTP_ERROR', 'Amap HTTP request failed.');
      const body = await res.json();
      const ok = path.startsWith('/v4/') ? String(body.errcode) === '0' : String(body.status) === '1';
      if (ok) return body;
      const rawCode = String(body.infocode ?? body.errcode ?? '');
      const safeCode = /^\d{1,8}$/.test(rawCode) ? rawCode : 'unknown';
      // 10021 = CUQPS_HAS_EXCEEDED_THE_LIMIT (personal free-tier keys allow ~3 QPS).
      if (safeCode === '10021' && attempt < 2 && deadline - Date.now() > 2000) {
        await new Promise(resolve => setTimeout(resolve, 450 * (attempt + 1)));
        continue;
      }
      fail('AMAP_ERROR', 'Check key, API access and quota. Amap code: ' + safeCode);
    }
  }

  const city = a.city == null ? undefined : text(a.city, 'city', 40);

  const geocode = async (address, cityName) => {
    const data = await get('/v3/geocode/geo', { address, city: cityName });
    return list(data.geocodes)
      .filter(p => coord(p.location))
      .slice(0, 8)
      .map(p => ({
        address: str(p.formatted_address),
        location: p.location,
        level: str(p.level),
        adcode: str(p.adcode),
        city: str(p.city),
      }));
  };

  async function resolve(input, field, cityName) {
    let point = text(input, field);
    if (point.startsWith('@')) {
      const alias = point.slice(1).trim();
      check(alias.length > 0 && alias.length <= 32, field);
      const savedKey = Object.keys(saved).find(k => k.toLowerCase() === alias.toLowerCase());
      const value = savedKey ? saved[savedKey] : null;
      if (!value) {
        const extra = Array.isArray(availablePlaces) && availablePlaces.length
          ? { available_places: availablePlaces }
          : undefined;
        fail('PLACE_NOT_SET', 'Set ' + point + ' in Amap settings or provide coordinates.', extra);
      }
      point = text(value, field);
      if (!coord(point)) {
        const choices = await geocode(point, cityName);
        if (choices.length !== 1 || BROAD_GEOCODE_LEVELS.has(choices[0].level)) {
          fail(
            'CHOOSE_LOCATION',
            'Confirm a precise location for ' + field + ' or provide coordinates.',
            { choices }
          );
        }
        return choices[0].location;
      }
    }
    check(coord(point), field + ' (longitude,latitude)');
    return point;
  }

  if (tool === 'geocode') {
    return { choices: await geocode(text(a.address, 'address'), city) };
  }

  if (tool === 'reverse_geocode') {
    const location = await resolve(a.location, 'location', city);
    const data = (await get('/v3/geocode/regeo', { location })).regeocode;
    const c = data?.addressComponent;
    return {
      address: str(data?.formatted_address),
      province: str(c?.province),
      city: str(c?.city) || str(c?.province),
      district: str(c?.district),
      adcode: str(c?.adcode),
      location,
    };
  }

  if (tool === 'ip_city') {
    check(typeof a.ip === 'string' && isIPv4(a.ip), 'ip');
    const [first, second] = a.ip.split('.').map(Number);
    check(
      first > 0 &&
        first < 224 &&
        first !== 10 &&
        first !== 127 &&
        !(first === 172 && second >= 16 && second <= 31) &&
        !(first === 192 && second === 168) &&
        !(first === 169 && second === 254) &&
        !(first === 100 && second >= 64 && second <= 127),
      'public ip'
    );
    const data = await get('/v3/ip', { ip: a.ip });
    return {
      precision: 'city',
      province: str(data.province),
      city: str(data.city),
      adcode: str(data.adcode),
    };
  }

  if (tool === 'weather') {
    check(city, 'city');
    const weatherType = a.type ?? 'both';
    check(['both', 'live', 'forecast'].includes(weatherType), 'type');

    const mapLive = raw =>
      raw
        ? {
            province: str(raw.province),
            city: str(raw.city),
            adcode: str(raw.adcode),
            weather: str(raw.weather),
            temperature_c: str(raw.temperature),
            wind_direction: str(raw.winddirection),
            wind_power: str(raw.windpower),
            humidity_pct: str(raw.humidity),
            report_time: str(raw.reporttime),
          }
        : null;

    if (weatherType === 'live') {
      const data = await get('/v3/weather/weatherInfo', { city, extensions: 'base' });
      return { live: mapLive(list(data.lives)[0]) };
    }
    if (weatherType === 'forecast') {
      const data = await get('/v3/weather/weatherInfo', { city, extensions: 'all' });
      return { forecast: list(data.forecasts)[0] || null };
    }

    const [liveRes, forecastRes] = await Promise.allSettled([
      get('/v3/weather/weatherInfo', { city, extensions: 'base' }),
      get('/v3/weather/weatherInfo', { city, extensions: 'all' }),
    ]);

    const live = liveRes.status === 'fulfilled' ? mapLive(list(liveRes.value.lives)[0]) : null;
    const forecast = forecastRes.status === 'fulfilled' ? list(forecastRes.value.forecasts)[0] || null : null;

    if (liveRes.status === 'rejected' && forecastRes.status === 'rejected') {
      throw liveRes.reason;
    }

    const out = { live, forecast };
    const partialErrors = [];
    if (liveRes.status === 'rejected') {
      partialErrors.push({ part: 'live', ...(liveRes.reason?.publicResult || { error: 'NETWORK_ERROR' }) });
    }
    if (forecastRes.status === 'rejected') {
      partialErrors.push({ part: 'forecast', ...(forecastRes.reason?.publicResult || { error: 'NETWORK_ERROR' }) });
    }
    if (partialErrors.length) out.partial_errors = partialErrors;
    return out;
  }

  if (tool === 'place_detail') {
    const id = text(a.id, 'id', 48);
    check(/^[a-z0-9]+$/i.test(id), 'id');
    const poi = list((await get('/v3/place/detail', { id })).pois)[0];
    if (!poi) return { place: null };
    return {
      place: {
        ...place(poi),
        phone: str(poi.tel),
        hours: str(poi.biz_ext?.open_time) || str(poi.business?.opentime_today),
        rating: number(poi.biz_ext?.rating ?? poi.business?.rating),
        cost_yuan: number(poi.biz_ext?.cost ?? poi.business?.cost),
        website: str(poi.website),
      },
    };
  }

  if (tool === 'places') {
    const keywords = text(a.keywords, 'keywords', 60);
    const limit = a.limit ?? 6;
    check(Number.isInteger(limit) && limit >= 1 && limit <= 10, 'limit');
    let path = '/v3/place/text';
    const params = { keywords, city, offset: limit };
    if (a.center !== undefined) {
      path = '/v3/place/around';
      params.radius = a.radius ?? 1000;
      check(Number.isInteger(params.radius) && params.radius >= 1 && params.radius <= 50000, 'radius');
      params.location = await resolve(a.center, 'center', city);
    } else {
      check(a.radius === undefined, 'center');
    }
    const places = list((await get(path, params)).pois).slice(0, limit).map(place);
    if (params.location) {
      places.sort((x, y) => (x.distance_m ?? Infinity) - (y.distance_m ?? Infinity));
    }
    return { places };
  }

  if (tool === 'distance') {
    check(Array.isArray(a.origins) && a.origins.length >= 1 && a.origins.length <= 5, 'origins');
    const origins = [];
    for (const value of a.origins) origins.push(await resolve(value, 'origins', city));
    const destination = await resolve(a.destination, 'destination', city);
    const type = { straight: 0, driving: 1, walking: 3 }[a.mode ?? 'driving'];
    check(Number.isInteger(type), 'mode');
    const data = await get('/v3/distance', { origins: origins.join('|'), destination, type });
    return {
      results: list(data.results).map(r => ({
        origin_id: r.origin_id,
        distance_m: number(r.distance),
        seconds: number(r.duration),
        status: r.info,
      })),
    };
  }

  async function plan(mode, origin, destination, cityd, sort = 'fastest') {
    try {
      const params = { origin, destination };
      if (mode === 'transit') {
        // Web Service strategy values differ from Amap navigation URI policy values.
        const strategy = { fastest: 0, fewest_transfers: 2, least_walking: 3 }[sort];
        Object.assign(params, { city, cityd: cityd || city, strategy });
      }
      const data = await get(MODES[mode][0], params);
      const paths = list(mode === 'transit' ? data.route?.transits : (data.route ?? data.data)?.paths);
      const routes = paths.map(p => routeSummary(p, mode)).filter(r => r.seconds !== null);
      return routes.length ? { routes } : { error: 'NO_ROUTE', message: 'No route returned for this mode.' };
    } catch (err) {
      return err.publicResult || { error: 'NETWORK_ERROR', message: 'Amap request failed.' };
    }
  }

  if (tool === 'routes') {
    const selected = a.modes ?? (city ? ['driving', 'transit', 'walking', 'cycling'] : ['driving', 'walking', 'cycling']);
    check(
      Array.isArray(selected) &&
        selected.length >= 1 &&
        selected.length <= 4 &&
        new Set(selected).size === selected.length &&
        selected.every(m => typeof m === 'string' && Object.hasOwn(MODES, m)),
      'modes'
    );
    check(!selected.includes('transit') || city, 'city for transit');
    const cityd = a.cityd == null ? city : text(a.cityd, 'cityd', 40);
    const sort = a.sort ?? 'fastest';
    check(['fastest', 'least_walking', 'fewest_transfers'].includes(sort), 'sort');
    if (a.baseline_min !== undefined || a.delay_min !== undefined) {
      check(
        [a.baseline_min, a.delay_min].every(v => typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 1440),
        'baseline_min and delay_min'
      );
    }

    const origin = await resolve(a.origin, 'origin', city);
    const destination = await resolve(a.destination, 'destination', cityd);
    const compare = compareRoutes(sort);

    const settled = await mapWithConcurrency(selected, 2, async mode => ({
      mode,
      result: await plan(mode, origin, destination, cityd, sort),
    }));

    const routes = [];
    const unavailable = [];
    for (const { mode, result } of settled) {
      if (!result.routes) {
        unavailable.push({ mode, ...result });
        continue;
      }
      const best = result.routes.sort(compare)[0];
      if (a.baseline_min !== undefined) {
        best.delayed = best.seconds >= (a.baseline_min + a.delay_min) * 60;
      }
      best.map_url = navUrl(origin, destination, mode, sort);
      routes.push(best);
    }

    routes.sort(compare);
    return {
      sort,
      origin,
      destination,
      routes,
      unavailable,
      ...(!routes.length ? { error: 'NO_AVAILABLE_ROUTE' } : {}),
    };
  }

  if (tool === 'meetup') {
    const mode = a.mode;
    check(typeof mode === 'string' && Object.hasOwn(MODES, mode), 'mode');
    check(mode !== 'transit' || city, 'city for transit');
    for (const items of [a.origins, a.candidates]) {
      check(
        Array.isArray(items) &&
          items.length >= 2 &&
          items.length <= 4 &&
          new Set(items).size === items.length,
        '2–4 distinct points'
      );
    }
    check(a.candidates.every(coord), 'candidates');

    const origins = [];
    for (const value of a.origins) origins.push(await resolve(value, 'origins', city));

    const tasks = [];
    for (let cIndex = 0; cIndex < a.candidates.length; cIndex++) {
      for (let oIndex = 0; oIndex < origins.length; oIndex++) {
        tasks.push({ cIndex, oIndex, start: origins[oIndex], location: a.candidates[cIndex] });
      }
    }

    const legResults = await mapWithConcurrency(tasks, 2, async task => {
      if (task.location === task.start) return { seconds: 0 };
      const result = await plan(mode, task.start, task.location, city, 'fastest');
      if (!result.routes) return { error: result.error, message: result.message };
      return { seconds: Math.min(...result.routes.map(r => r.seconds)) };
    });

    const ranked = [];
    const incomplete = [];
    for (let cIndex = 0; cIndex < a.candidates.length; cIndex++) {
      const location = a.candidates[cIndex];
      const times = [];
      let failed = null;
      for (let oIndex = 0; oIndex < origins.length; oIndex++) {
        const leg = legResults[cIndex * origins.length + oIndex];
        if (leg.error) {
          failed = { location, origin_index: oIndex, error: leg.error, message: leg.message };
          break;
        }
        times.push(leg.seconds);
      }
      if (failed) {
        incomplete.push(failed);
      } else {
        ranked.push({
          location,
          seconds: times,
          max_seconds: Math.max(...times),
          total_seconds: times.reduce((sum, n) => sum + n, 0),
          map_url: markerUrl(location),
        });
      }
    }

    ranked.sort((x, y) => x.max_seconds - y.max_seconds || x.total_seconds - y.total_seconds);
    return {
      mode,
      origins,
      ranked,
      incomplete,
      ...(!ranked.length ? { error: 'NO_COMPLETE_MEETUP' } : {}),
    };
  }

  fail('INVALID_INPUT', 'Unknown tool.');
}

async function dispatch(req, request = fetch) {
  const key = req?.cindy?.secrets?.amap_key;
  if (!key) {
    return {
      error: 'KEY_REQUIRED',
      message: 'Configure the Amap Web Service key in plugin settings.',
    };
  }
  try {
    const { tool, args, saved, availablePlaces } = req.params || {};
    return await query(tool, args || {}, saved || {}, key, request, availablePlaces);
  } catch (err) {
    return (
      err.publicResult || {
        error: 'NETWORK_ERROR',
        message: 'Amap request failed. Check connectivity and retry.',
      }
    );
  }
}

module.exports = { dispatch, routeSummary, compareRoutes };
