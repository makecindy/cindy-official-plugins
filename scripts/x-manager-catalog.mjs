// node scripts/x-manager-catalog.mjs [--check] [local-openapi.json]
// Never enable new upstream operations at runtime. Review the generated diff.
import { readFile, writeFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';

const path = new URL('../x-manager/assets/operations.json', import.meta.url);
const source = 'https://api.x.com/2/openapi.json';
const file = process.argv.slice(2).find(s => !s.startsWith('--'));
const spec = file ? JSON.parse(await readFile(file)) : await (await fetch(source)).json();
const ref = obj => obj?.$ref ? obj.$ref.slice(2).split('/').reduce((v,k) => v[k], spec) : obj;
const ops = {};
const schemas = {};
// These operations deliver a credential through the one-time settings receiver.
const credentialResponses = new Map([
  ['createBot', 'token'],
  ['rotateBotToken', 'token'],
  ['getSourceStreamKey', 'stream_key'],
]);
function shape(node) {
  if (!node || typeof node !== 'object') return node;
  if (Array.isArray(node)) return node.map(shape);
  if (node.$ref) {
    const name = node.$ref.split('/').pop();
    if (!Object.hasOwn(schemas, name)) {
      schemas[name] = null;
      schemas[name] = shape(ref(node));
    }
    return { ref: name };
  }
  const result = {};
  for (const [key,v] of Object.entries(node)) {
    if (['description','example','examples','title','externalDocs','default','pattern'].includes(key)) continue;
    result[key] = key === 'properties'
      ? Object.fromEntries(Object.entries(v).map(([name,item]) => [name,shape(item)])) : shape(v);
  }
  return result;
}
for (const [route, verbs] of Object.entries(spec.paths)) {
  for (const [verb, op] of Object.entries(verbs)) {
    const name = op.operationId;
    if (!/^[a-zA-Z]\w+$/.test(name || '') || Object.hasOwn(ops,name) ||
        !/^\/2\/[\w./{}-]+$/.test(route) || !['get','post','put','delete','patch'].includes(verb)) throw Error(route);
    const auth = Object.assign({}, ...op.security || []);
    const entry = { group:op.tags[0], method:verb.toUpperCase(), path:route };
    if (auth.OAuth2UserToken) entry.scopes = [...auth.OAuth2UserToken].sort();
    if (auth.BearerToken) entry.app = true;
    if (!entry.scopes && !entry.app && name !== 'getOpenApiSpec') throw Error('Review auth: ' + name);
    for (const raw of op.parameters || []) {
      const q = ref(raw);
      const key = q.in === 'path' ? 'params' : q.in;
      (entry[key] ??= {})[q.name] = {...(q.required ? {required:true}:{}), ...shape(q.schema)};
    }
    const body = ref(op.requestBody);
    if (body) {
      const json = body.content['application/json'];
      entry.body = json ? shape(json.schema) : { type: 'binary' };
      if (body.required) entry.bodyRequired = true;
    }
    if (credentialResponses.has(name)) {
      const field = credentialResponses.get(name);
      const hasField = Object.entries(op.responses).some(([status, response]) => {
        if (!/^2\d\d$/.test(status)) return false;
        const schema = ref(ref(response).content?.['application/json']?.schema);
        return ref(schema?.properties?.data)?.properties?.[field]?.type === 'string';
      });
      if (!hasField) throw Error('Review credential response: ' + name);
      entry.credentialField = field;
    }
    if (op.responses['200']?.content?.['application/octet-stream']) entry.binary = true;
    if (/^stream|^activityStream$/.test(name)) entry.stream = true;
    ops[name] = entry;
  }
}
for (const name of credentialResponses.keys()) {
  if (!ops[name]?.credentialField) throw Error('Review missing credential operation: ' + name);
}
const catalog = {source, version:spec.info.version, ops, schemas};
const lines = obj => Object.entries(obj).map(([k,v]) => '    '+JSON.stringify(k)+': '+JSON.stringify(v)).join(',\n');
if (process.argv.includes('--check')) {
  const actual = JSON.parse(await readFile(path));
  if (!isDeepStrictEqual(actual,catalog)) {
    const changed = [...new Set([...Object.keys(ops),...Object.keys(actual.ops)])].filter(k=>!isDeepStrictEqual(ops[k],actual.ops[k]));
    throw Error('Review X API changes: '+ (changed.join(', ') || 'schemas/version'));
  }
} else {
  await writeFile(path, '{\n  "source": '+JSON.stringify(source)+',\n  "version": '+JSON.stringify(catalog.version)+',\n  "ops": {\n'+lines(ops)+'\n  },\n  "schemas": {\n'+lines(schemas)+'\n  }\n}\n');
}
console.log(catalog.version, Object.keys(ops).length, 'operations');
