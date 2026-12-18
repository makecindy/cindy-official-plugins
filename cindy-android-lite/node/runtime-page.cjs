'use strict';

const { createHash } = require('node:crypto');

const PAGE_SCRIPT = 'android-DA4Iv_QD.js';
const PAGE_DIGEST = 'c483fd801ec1dd1f01a6b440d6d100d77c58f89984ea662b54195a81780ec2df';

function adaptPage(source, available = []) {
  if (createHash('sha256').update(source).digest('hex') !== PAGE_DIGEST) {
    throw new Error('Unexpected wasmdroid script. Verify the runtime cache before starting.');
  }
  const replace = (from, to) => {
    if (!source.includes(from) || source.indexOf(from) !== source.lastIndexOf(from)) throw new Error('Incompatible wasmdroid runtime');
    source = source.replace(from, () => to);
  };
  replace('function ww(){Sw?bw={ref:dx.getContext(`2d`).getImageData(0,0,tx,nx).data,t:performance.now(),n:0}:xw&&(bw={ref:new Uint8ClampedArray(xw.data),t:performance.now(),n:0})}', 'function ww(){}');
  replace('dx.setPointerCapture(e.pointerId)', 'e.isTrusted&&dx.setPointerCapture(e.pointerId)');
  replace('function kw(e){Ew=e;', 'function kw(e){Ew=e;globalThis.cindyAndroidReady?.((cmd,ms)=>Os(e,ms,"sh",["-c",cmd]));');
  replace('let i=await Tv(e,`settings`,[`put`,`global`,n,`0.5`])', 'let i=await Tv(e,`settings`,[`put`,`global`,n,`0`])');
  replace('${n} set to 0.5', '${n} set to 0');
  replace('wv=e=>[`null`,`1.0`,`1`].includes(e.trim())', 'wv=e=>[`null`,`1.0`,`1`,`0.5`].includes(e.trim())');
  if (available.length === 1 && [4, 8].includes(available[0])) {
    replace('function No(e,t){let n=Mo(t);return Do.filter(t=>t===4||e.includes(t)&&n!==void 0&&t<=n)}',
      'function No(){return [' + available[0] + ']}');
  }
  return source;
}

module.exports = { PAGE_SCRIPT, adaptPage };
