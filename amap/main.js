'use strict';

cindy.onHostMessage(async msg => {
  if (msg.type !== 'tool-call') return;
  const reply = data => cindy.send({type:'tool-result', callId:msg.callId, ...data});
  try {
    const args = msg.args || {};
    const points = [args.center, args.origin, args.destination, args.location,
      ...[args.origins, args.candidates].filter(Array.isArray).flat()];
    const saved = {};
    const aliases = ['home','work'].filter(k => points.includes('@' + k));
    if (aliases.length) {
      const response = await fetch('/kv');
      if (!response.ok) throw new Error();
      const kv = await response.json();
      for (const k of aliases) saved[k] = kv[k];
    }
    const response = await cindy.node.request({
      method:'amap/query', params:{tool:msg.tool, args, saved}, timeoutMs:45000
    });
    if (!response.ok || !response.result) throw new Error();
    const result = response.result;
    if (result.error && !result.choices && !result.incomplete && !result.unavailable) {
      return reply({ok:false, errorCode:result.error, message:result.message});
    }
    return reply({ok:true, result});
  } catch {
    return reply({ok:false,errorCode:'AMAP_UNAVAILABLE',message:'Check the Amap Web Service key in settings and retry.'});
  }
});
