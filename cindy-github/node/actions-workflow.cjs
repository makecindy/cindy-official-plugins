const { parseDocument } = require('./vendor/yaml');

const jobKey = /^[\w-]{1,100}$/;
const expression = /^\$\{\{\s*([\s\S]*?)\s*\}\}$/;
const validValues = values => Array.isArray(values) && values.length > 0 && values.length <= 64 &&
  values.every(value => typeof value === 'string' && /^[\w.-]{1,64}$/.test(value));

function matrixValues(value) {
  if (validValues(value)) return value;
  const expr = typeof value === 'string' && expression.exec(value)?.[1];
  const branches = expr && /^fromJSON\((.+?)\s+&&\s+'(\[[^']*\])'\s+\|\|\s+'(\[[^']*\])'\)$/.exec(expr);
  // Enumerate possible names only for boolean comparisons and literal JSON
  // alternatives. GitHub's selected branch comes from the observed jobs.
  if (!branches || !branches[1].split(/\s+&&\s+/).every(part =>
    /^[\w.]+\s*(?:==|!=)\s*'[\w./-]+'$/.test(part))) return null;
  const values = JSON.parse(branches[2]).concat(JSON.parse(branches[3]));
  return validValues(values) ? values : null;
}

function matrixNames(job, id, matrix) {
  if (!matrix || typeof matrix !== 'object' || Array.isArray(matrix) || Object.keys(matrix).length !== 1) return [];
  const [axis, raw] = Object.entries(matrix)[0];
  if (!jobKey.test(axis) || axis === 'include' || axis === 'exclude') return [];
  const values = matrixValues(raw);
  if (!values) return [];
  const expr = typeof job.name === 'string' && expression.exec(job.name)?.[1];
  if (expr === 'matrix.' + axis) return values;
  const choice = expr && /^matrix\.([\w-]+)\s*==\s*'([\w.-]+)'\s*&&\s*'([\w.-]+)'\s*\|\|\s*matrix\.([\w-]+)$/.exec(expr);
  if (choice && choice[1] === axis && choice[4] === axis) {
    return values.map(value => value === choice[2] ? choice[3] : value);
  }
  if (job.name === undefined) return values.map(value => id + ' (' + value + ')');
  if (!expr && typeof job.name === 'string' && !job.name.includes('${{')) return [job.name];
  return [];
}

function parseWorkflow(content) {
  if (typeof content !== 'string' || content.length > 180_000) throw new Error('Workflow is too large');
  const source = Buffer.from(content, 'base64').toString('utf8');
  const doc = parseDocument(source, { version: '1.2', merge: false });
  if (doc.errors.length || doc.warnings.length) throw new Error('Invalid workflow YAML');
  const root = doc.toJS({ maxAliasCount: 0, mapAsMap: false });
  if (!root?.jobs || typeof root.jobs !== 'object' || Array.isArray(root.jobs)) throw new Error('Missing workflow jobs');
  const jobs = Object.entries(root.jobs);
  if (jobs.length > 100) throw new Error('Too many workflow jobs');
  return jobs.map(([id, job]) => {
    if (!jobKey.test(id) || !job || typeof job !== 'object' || Array.isArray(job)) throw new Error('Invalid workflow job');
    const needs = job.needs === undefined ? [] : [].concat(job.needs);
    if (needs.length > 100 || needs.some(key => typeof key !== 'string' || !jobKey.test(key))) throw new Error('Invalid job dependency');
    const name = typeof job.name === 'string' ? job.name : id;
    const matrix = job.strategy && Object.hasOwn(job.strategy, 'matrix');
    // Accept a single declared substitution in an otherwise literal display
    // name, backed by an explicitly required job output. Never evaluate it.
    const source = matrix && typeof job.strategy.matrix === 'string' && expression.exec(job.strategy.matrix)?.[1];
    const output = source && /^fromJSON\(needs\.([\w-]+)\.outputs\.([\w-]+)\)$/.exec(source);
    const slot = output && needs.includes(output[1]) && Object.hasOwn(root.jobs[output[1]]?.outputs || {}, output[2]) &&
      /^([^${}]*)\$\{\{\s*matrix\.[\w-]+\s*\}\}([^${}]*)$/.exec(name);
    const template = slot && (slot[1] || slot[2]) ? [slot[1], slot[2]] : null;
    return {
      id, name, needs, matrix: Boolean(matrix), template,
      uses: typeof job.uses === 'string' ? job.uses.slice(0, 512) : null,
      names: matrix ? [...new Set(matrixNames(job, id, job.strategy.matrix))] :
        name.includes('${{') ? [] : [name],
    };
  });
}

module.exports = { parseWorkflow };
