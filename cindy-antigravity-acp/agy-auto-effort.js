'use strict';

/** Conservative, deterministic first-turn workload hints. No model calls or prompt persistence. */
const EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const MAX_PROMPT_CHARS = 100_000;
const COMPLEX = /\b(refactor|migrat(?:e|ion)|architect(?:ure)?|debug|investigate|optimize|security|concurr(?:ent|ency)|race condition|across|multi[- ]file|end[- ]to[- ]end)\b|重构|迁移|架构|调试|排查|优化|安全|并发|竞态|跨文件|多文件|端到端/giu;
const SIMPLE = /^(?:hi|hello|thanks|thank you|what is|define|explain|translate|summari[sz]e|fix (?:a )?typo)\b|^(?:你好|谢谢|什么是|解释|翻译|总结|错别字)/iu;

function promptText(prompt) {
  if (typeof prompt === 'string') return prompt;
  if (Array.isArray(prompt)) return prompt.map((item) => item && typeof item === 'object' && typeof item.text === 'string' ? item.text : '').join('\n');
  return '';
}

function estimateWorkload(prompt) {
  prompt = promptText(prompt);
  if (typeof prompt !== 'string' || !prompt.trim()) return { size: 'small', chars: 0, reason: 'empty' };
  const chars = Math.min(prompt.length, MAX_PROMPT_CHARS);
  const semantic = COMPLEX.test(prompt) ? 2 : SIMPLE.test(prompt.trim()) ? -1 : 0;
  const score = (chars >= 12_000 ? 3 : chars >= 3_000 ? 2 : chars >= 800 ? 1 : 0) + semantic;
  const size = score >= 3 ? 'large' : score >= 1 ? 'medium' : 'small';
  return { size, chars, reason: chars >= 12_000 ? 'long-prompt' : chars >= 3_000 ? 'substantial-prompt'
    : chars >= 800 ? 'prompt-size' : semantic > 0 ? 'complex-task' : 'short-prompt' };
}

function supportedEfforts(configOptions) {
  if (!Array.isArray(configOptions)) return [];
  const option = configOptions.find((entry) => entry && typeof entry === 'object' && entry.type === 'select'
    && (entry.category === 'thought_level' || entry.id === 'reasoning_effort' || entry.id === 'thought_level'));
  if (!option || !Array.isArray(option.options)) return [];
  const values = option.options.filter((item) => item && typeof item.value === 'string').map((item) => item.value.toLowerCase());
  return EFFORTS.filter((level) => values.includes(level));
}

/** Maps size to the nearest available level, biased downward on a tie. Never invents a level. */
function suggestEffort(size, configOptions) {
  const available = supportedEfforts(configOptions);
  if (!available.length) return undefined;
  const target = size === 'large' ? 'high' : size === 'medium' ? 'medium' : 'low';
  const targetIndex = EFFORTS.indexOf(target);
  let best = available[0];
  for (const level of available) {
    const distance = EFFORTS.indexOf(level) - targetIndex;
    const bestDistance = EFFORTS.indexOf(best) - targetIndex;
    if (Math.abs(distance) < Math.abs(bestDistance) || (Math.abs(distance) === Math.abs(bestDistance) && distance < bestDistance)) best = level;
  }
  return best;
}

function effortOption(configOptions) {
  if (!Array.isArray(configOptions)) return undefined;
  return configOptions.find((entry) => entry && typeof entry === 'object' && entry.type === 'select'
    && (entry.category === 'thought_level' || entry.id === 'reasoning_effort' || entry.id === 'thought_level'));
}

const fs = require('node:fs');
const path = require('node:path');

/** Separate from custom-path config so either setting can be used independently. */
function preferenceFile(options) {
  const base = options && options.baseDir;
  if (typeof base !== 'string' || !base) return null;
  return path.join(base, 'auto-effort.json');
}

function readAutoEffort(options) {
  const file = preferenceFile(options);
  if (!file) return false;
  try {
    if (fs.statSync(file).size > 1024) return false;
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return data && data.autoEffort === true;
  } catch { return false; }
}

function writeAutoEffort(enabled, options) {
  const file = preferenceFile(options);
  if (!file) return { ok: false };
  try {
    if (enabled) {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      fs.writeFileSync(file, JSON.stringify({ autoEffort: true }) + '\n', { mode: 0o600 });
    } else {
      fs.rmSync(file, { force: true });
    }
    return { ok: true, enabled: enabled === true };
  } catch { return { ok: false }; }
}

module.exports = { estimateWorkload, suggestEffort, supportedEfforts, effortOption, EFFORTS, readAutoEffort, writeAutoEffort };
