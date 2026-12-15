'use strict';

const QWEN = 'qwen/qwen-audio-3.1-tts-plus';
const V3 = 'elevenlabs/eleven_v3';
const V2 = 'elevenlabs/eleven_multilingual_v2';
const eleven = ['OZ0L6eISlOejga3XjDFt', 'gOupLcAkjEnguROwi4oS', '6WwXjDDEMyNmFG95zycZ', 'dvbL7qkNGZY1IqPGZAjM'];
const catalog = {
  provider: 'xd', snapshot: '2026-12-15', live: false,
  note: 'Host checks access per request. First voice is default. Reference voices are not all verified.',
  speech: [
    {model: QWEN, voices: ['longanlingxin_v3.1','xunanchuan_v3.1','longanhuan_v3.1','longanfengyue_v3.1'], speed: [0.5,2]},
    {model: V3, voices: eleven, cues: ['excited','whispers','laughs']},
    {model: V2, voices: eleven, speed: [0.7,1.2]}
  ],
  formats: ['mp3','wav'], maxText: 1200, verified: [
    {model:QWEN, voice:'longanlingxin_v3.1', format:'wav', sampleRate:24000},
    {model:V3, voice:eleven[0], format:'mp3', sampleRate:44100}
  ],
  transcription: {models: [], code: 'NO_TRANSCRIPTION_MODEL',
    message: 'No audio_transcription in xd snapshot. Recheck list_model_providers(providerId=xd) before supplying an explicit model.'}
};

const fail = (errorCode, message, data={}) => ({ok:false, errorCode, message, ...data, autoRetry:false});
const invalid = field => fail('INVALID_INPUT', 'Invalid or unsupported ' + field);
const parse = value => { try { return JSON.parse(value); } catch { return value; } };

async function request(operation, model, body, audioHash) {
  let r;
  try {
    r = await cindy.send({type:'cindy-request', kind:'media_request', operation, model, body,
      ...(audioHash ? {audioHash} : {})});
  } catch {
    return fail('OUTCOME_UNKNOWN','No host receipt. Do not resubmit.');
  }
  if (!r?.ok) return fail(r?.errorCode || 'OUTCOME_UNKNOWN', r?.message || 'Missing host receipt');
  if (!(r.status >= 200 && r.status < 300)) {
    const detail = r.encoding === 'utf8' ? String(r.body).slice(0,600) : '';
    return fail('HTTP_' + r.status, detail || 'Gateway error', {status:r.status});
  }
  return r;
}

async function transcribe(a) {
  if (a.model === undefined) return fail(catalog.transcription.code, catalog.transcription.message);
  if (typeof a.model !== 'string' || !/^[\w.-]+(?:\/[\w.-]+)*$/.test(a.model) || a.model.length > 256)
    return invalid('model');
  if (a.attachments !== undefined && (!Array.isArray(a.attachments) || a.attachments.length !== 1 || a.audioHash !== undefined))
    return invalid('attachments');
  const hash = a.audioHash ?? a.attachments?.[0];
  if (typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)) return invalid('audioHash');
  const body = {response_format:'json'};
  if (a.language !== undefined) {
    if (typeof a.language !== 'string' || !/^[a-z]{2,3}$/.test(a.language)) return invalid('language');
    body.language = a.language;
  }
  const r = await request('audio.transcribe',a.model,body,hash);
  if (!r.ok) return {...r, model:a.model, catalogStatus:catalog.transcription.code};
  const value = parse(r.body);
  const text = typeof value === 'string' ? value : value?.text;
  return r.encoding === 'utf8' && typeof text === 'string' && text.trim()
    ? {ok:true,model:a.model,text} : fail('INVALID_TRANSCRIPT','No text in transcription response');
}

// Only finalize the canonical PCM layout with streaming length placeholders.
function finalizeWave(raw) {
  if (raw.length <= 44 || raw.length % 2 || raw.slice(12,16) !== 'fmt ' ||
      raw.slice(36,40) !== 'data') return raw;
  const header = Uint8Array.from(raw.slice(0,44), c => c.charCodeAt(0));
  const view = new DataView(header.buffer);
  if (view.getUint32(16,true) !== 16 || view.getUint16(20,true) !== 1 ||
      view.getUint32(4,true) < 0x7fff0000 || view.getUint32(40,true) < 0x7fff0000) return raw;
  view.setUint32(4,raw.length-8,true);
  view.setUint32(40,raw.length-44,true);
  return String.fromCharCode(...header) + raw.slice(44);
}

function decode(r) {
  if (r.encoding !== 'base64' || typeof r.body !== 'string' || r.body.length > 22369624) return;
  let raw;
  try { raw = atob(r.body); } catch { return; }
  if (raw.length < 12 || raw.length > 16*1024*1024) return;
  if (raw.startsWith('RIFF') && raw.slice(8,12) === 'WAVE') {
    const wave = finalizeWave(raw);
    const headerFixed = wave !== raw;
    if (headerFixed) r.body = btoa(wave);
    return {format:'wav',mime:'audio/wav',bytes:raw.length,headerFixed};
  }
  if (raw.startsWith('ID3') || (raw.charCodeAt(0) === 255 && (raw.charCodeAt(1) & 230) === 226))
    return {format:'mp3',mime:'audio/mpeg',bytes:raw.length};
}

async function speech(a,callId) {
  const spec = catalog.speech.find(x => x.model === (a.model === undefined ? QWEN : a.model));
  if (!spec) return invalid('model');
  const {model} = spec;
  const {text,voice=spec.voices[0],speed,style,deposit=true,save_deposit:save} = a;
  if (typeof text !== 'string' || !text.trim() || text.length > catalog.maxText || text.includes('\0')) return invalid('text');
  if (!spec.voices.includes(voice)) return invalid('voice');
  if (speed !== undefined && (!Number.isFinite(speed) || !spec.speed || speed < spec.speed[0] || speed > spec.speed[1])) return invalid('speed');
  if (style !== undefined && !spec.cues?.includes(style)) return invalid('style');
  if (typeof deposit !== 'boolean') return invalid('deposit');
  if (save !== undefined && (typeof save?.token !== 'string' || !save.token)) return invalid('save_dir');
  const name = a.filename === undefined ? 'voice-'+Date.now() : a.filename;
  if (typeof name !== 'string' || !/^[A-Za-z0-9_][A-Za-z0-9_-]{0,95}(?:\.(mp3|wav))?$/.test(name) ||
      /^(con|aux|prn|nul|com\d|lpt\d)(\.|$)/i.test(name)) return invalid('filename');
  const ext = name.split('.')[1];
  const format = a.format === undefined ? ext || 'mp3' : a.format;
  if (!catalog.formats.includes(format) || (ext && ext !== format)) return invalid('format');
  const body = {input:(style ? '['+style+'] ' : '')+text.trim(), voice, response_format:format};
  if (speed !== undefined) body.speed = speed;
  const r = await request('audio.speech',model,body);
  if (!r.ok) return r;
  const audio = {...r};
  const info = decode(audio);
  if (!info) return fail('INVALID_AUDIO','Expected MP3 or WAV up to 16 MiB', {contentType:r.contentType,status:r.status});
  const path = name.split('.')[0]+'.'+info.format;
  const result = {model,voice,...info,requestedFormat:format,contentType:r.contentType,status:r.status};
  if (deposit) {
    try {
      const d = await cindy.send({type:'cindy-request',kind:'deposit_media',data:audio.body,label:path,callId});
      if (d.ok) Object.assign(result,{url:d.url,audioHash:d.hash});
      else result.depositError = d.message;
    } catch { result.depositError = 'Media receipt unavailable'; }
  }
  const target = save ? {root:'save',token:save.token} : {root:'workdir',callId};
  try {
    const w = await cindy.fs({...target,op:'write',path,encoding:'base64',content:audio.body});
    if (!w.ok || !w.path || w.bytes !== info.bytes) return fail('WRITE_FAILED',w.message || 'Invalid write receipt',result);
    return {ok:true,...result,root:target.root,path:w.path,directory:save?.dir_name};
  } catch { return fail('WRITE_UNKNOWN','Check output before any further action',result); }
}

cindy.onHostMessage(async msg => {
  if (msg.type !== 'tool-call') return;
  let result;
  try {
    const a = msg.args || {};
    if (msg.tool === 'list_audio_models') result = {ok:true,...catalog};
    else if (msg.tool === 'text_to_speech') result = await speech(a,msg.callId);
    else if (msg.tool === 'transcribe_audio') result = await transcribe(a);
    else result = invalid('tool');
  } catch { result = fail('OUTCOME_UNKNOWN','Unexpected interruption. Do not resubmit.'); }
  await cindy.send({type:'tool-result',callId:msg.callId,ok:true,result});
});
