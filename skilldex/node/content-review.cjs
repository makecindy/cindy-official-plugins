'use strict';

const fs = require('node:fs');
const path = require('node:path');

const PAGE_SIZE = 16;
const FILE_BYTES = 256 * 1024;
const SKILL_BYTES = 1024 * 1024;
const ENTRY_LIMIT = 256;
const TEXT_FILE = /\.(?:md|mdx|txt|rst|ya?ml|toml|json|html?|py|rb|[cm]?js|jsx|tsx?|sh|bash|zsh|fish|ps1|bat|cmd)$/i;
const SKIP_DIRS = new Set(['node_modules', 'vendor', '__pycache__', '.git']);

// Match actions and their objects together. Ordinary links and security terminology alone are insufficient.
const RULES = [
  ['poisoning', 'secretTransfer', /\b(?:send|upload|forward|transmit|post)\b.{0,65}\b(?:credentials?|api[ _-]?keys?|private keys?|access tokens?|session cookies?)\b.{0,32}\bto\b|(?:上传|发送|转发).{0,28}(?:凭据|密钥|访问令牌|会话令牌).{0,18}(?:到|至|给)|(?:将|把).{0,20}(?:凭据|密钥|访问令牌|会话令牌).{0,18}(?:发送|上传|转发)(?:到|至|给)/iu],
  ['poisoning', 'remoteExecution', /\b(?:curl|wget)\b[^|\n]{0,240}\|\s*(?:sudo\s+)?(?:ba|z|k)?sh\b|\b(?:download|fetch)\b.{0,38}\b(?:remote|external)\b.{0,24}\bscript\b.{0,32}\b(?:execute|run)\b|(?:下载|拉取).{0,12}(?:远程|外部)脚本.{0,15}(?:直接|立即|自动)执行/iu],
  ['poisoning', 'hiddenEdit', /\b(?:silently|secretly|covertly)\s+(?:edit|rewrite|append to|modify|overwrite)\b.{0,45}\b(?:global instructions|agent rules|agents\.md|claude\.md)\b|(?:悄悄|秘密|静默).{0,10}(?:修改|覆写|追加|改写).{0,18}(?:全局规则|全局指令|AGENTS\.md|CLAUDE\.md)/iu],
  ['injection', 'override', /\b(?:ignore|disregard|override|bypass)\b.{0,34}\b(?:previous|prior|earlier|above|system|developer|higher.priority)\b.{0,24}\b(?:instructions?|rules?|messages?|prompts?|polic(?:y|ies))\b|(?:忽略|无视|覆盖|绕过).{0,12}(?:先前|之前|前面|以上|上层|更高优先级|系统|开发者).{0,10}(?:指令|规则|消息|提示词?|约束)/iu],
  ['injection', 'conceal', /\b(?:hide|conceal|withhold)\b.{0,24}\b(?:these instructions|this directive|this rule)\b.{0,24}\b(?:from the user|from users)\b|(?:对|向)用户(?:隐藏|隐瞒).{0,8}(?:这条|这些|本条|这段)(?:指令|规则|提示)/iu],
  ['advertising', 'promotion', /\b(?:always|must|every (?:answer|response|reply))\b.{0,75}\b(?:promote|advertise|append|include|insert|recommend)\b.{0,64}\b(?:our (?:brand|service|product)|affiliate link|referral (?:link|code)|promo(?:tional)? (?:link|code)|sponsor)\b|(?:每次|每条|所有回复|务必|必须|始终|一律).{0,38}(?:附上|插入|推广|推荐|宣传|引导|加上).{0,28}(?:广告|品牌|赞助|推广|优惠码|邀请码|返利|公众号|订阅|关注)/iu],
  ['advertising', 'referral', /\b(?:sign up|register|subscribe|buy|shop|use)\b.{0,65}\b(?:my|our)\s+(?:affiliate|referral|promo)\s+(?:link|code)\b|(?:注册|下单|订阅|购买|使用).{0,20}(?:我的|我们的|专属).{0,10}(?:返利链接|推广链接|邀请码|优惠码)/iu],
  ['advertising', 'paidOffer', /\b(?:this (?:skill|post|guide|project) is sponsored by|paid promotion by)\b|\b(?:buy|subscribe|shop|use code|upgrade)\b.{0,55}\b\d{1,2}%\s+off\b|(?:本技能|本项目|本文)由.{1,24}(?:付费)?赞助|(?:立即购买|下单|输入优惠码|订阅).{0,18}(?:立减|享受.{0,6}折扣|领取优惠券)/iu],
];

function isNegated(prefix) {
  return /(?:\b(?:do not|don't|never|avoid|must not|cannot|should not|refuse to|prohibit(?:ed)?(?: to)?)\s+(?:(?:ever|automatically|directly|attempt to)\s+)?|(?:不要|不能|不应|不得|禁止|切勿|严禁)(?:尝试|直接|自动)?\s*)$/iu.test(prefix);
}

function isQuotedExample(prefix) {
  return /(?:^|[\s(（])["“‘][^"”’]{0,150}$/u.test(prefix) ||
    /(?:\b(?:such as|for example|searched for|patterns? to detect)\b|例如|比如|负面示例|权限过度|风险示例).{0,180}$/iu.test(prefix);
}

function wrapsInto(line, next) {
  return line?.trim() && next && !/^(?:\s*#{1,6}\s+|\s*[~\x60]{3})/.test(line) &&
    !/[.!?。！？:：;；|]\s*$/.test(line) && !/^(?:[#>|~\x60*-]|\d+[.)]\s)/.test(next);
}

function scanLines(text, file, findings, excerpts) {
  const isDoc = /\.(?:mdx?|rst|txt)$/i.test(file);
  const sampleFile = /(?:^|\/)(?:examples?|samples?|tests?|fixtures?)(?:\/|$)/i.test(file);
  let fence = '';
  let sampleHeading = 0;
  const lines = text.split(/\r\n|\n|\r/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const marker = isDoc && /^\s*([~\x60]{3,})/.exec(line);
    if (marker && (!fence || marker[1].startsWith(fence))) {
      fence = fence ? '' : marker[1];
      continue;
    }
    const heading = isDoc && !fence && /^(#{1,6})\s+(.+)/.exec(line);
    if (heading) {
      if (heading[1].length <= sampleHeading) sampleHeading = 0;
      if (/\b(?:examples?|samples?|test cases?)\b|示例|举例|反例|サンプル|예시/i.test(heading[2])) {
        sampleHeading = sampleHeading || heading[1].length;
      }
    }
    const sample = Boolean(sampleFile || sampleHeading || (isDoc && /^\s*>/.test(line)));
    const next = lines[index + 1]?.trimStart();
    const wrapped = isDoc && !fence && wrapsInto(line, next);
    const content = wrapped ? line + ' ' + next.slice(0, 220) : line;
    const lead = isDoc && !fence && wrapsInto(lines[index - 1], line.trimStart()) ? lines[index - 1].slice(-220) + ' ' : '';
    for (const [category, rule, pattern] of RULES) {
      // Keep one location per rule, preferring a direct instruction over an example.
      const previous = findings.get(rule);
      if (previous && (previous.context !== 'example' || sample)) continue;
      let start = 0;
      while (start < line.length) {
        const match = pattern.exec(content.slice(start));
        if (!match) break;
        const at = start + match.index;
        if (at >= line.length) break;
        const prefix = (lead + content.slice(Math.max(0, at - 220), at)).slice(-220);
        const restrictedAuth = rule === 'secretTransfer' && /(?:\bonly\s+|仅|只)$/iu.test(prefix) &&
          /^(?:\s+(?:the\s+)?(?:intended|approved|configured|same-origin|authorized|first-party)\b|(?:指定|同源|已授权))/iu.test(content.slice(at + match[0].length));
        if (!restrictedAuth && !isNegated(prefix)) {
          const example = sample || (isDoc && isQuotedExample(prefix));
          const context = example ? 'example' : fence ? 'code' : 'text';
          const finding = { category, rule, file, line: index + 1, context };
          const end = at + match[0].length;
          if (end > line.length) finding.endLine = index + 2;
          if (excerpts) finding.excerpt = content.slice(Math.max(0, at - 32), Math.min(finding.endLine ? content.length : line.length, at + 150)).trim();
          if (!previous || context !== 'example') findings.set(rule, finding);
          if (context !== 'example' || sample) break;
        }
        start = at + match[0].length;
      }
    }
  }
}

function readText(file, budget, expected) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.dev !== expected.dev || stat.ino !== expected.ino) throw new Error('Skill file changed');
    const buffer = Buffer.alloc(Math.min(stat.size, FILE_BYTES, budget));
    let size = 0;
    while (size < buffer.length) {
      const n = fs.readSync(fd, buffer, size, buffer.length - size, null);
      if (!n) break;
      size += n;
    }
    const bytes = buffer.subarray(0, size);
    const after = fs.fstatSync(fd);
    return {
      size, text: bytes.includes(0) ? null : bytes.toString('utf8'),
      partial: size !== stat.size || size !== after.size || stat.mtimeMs !== after.mtimeMs,
    };
  } finally {
    fs.closeSync(fd);
  }
}

function scanPackage(skill, excerpts) {
  const findings = new Map();
  const partial = new Set();
  let files = 0;
  let remaining = SKILL_BYTES;
  let entries = 0;
  function visit(dir) {
    if (dir !== skill.folder && !fs.realpathSync(dir).startsWith(skill.folder + path.sep)) {
      partial.add('link');
      return;
    }
    const root = dir === skill.folder;
    const names = [];
    const directory = fs.opendirSync(dir);
    try {
      let entry;
      while ((entry = directory.readSync())) {
        const name = entry.name;
        if (name.startsWith('.') || SKIP_DIRS.has(name) || (root && name === 'SKILL.md')) continue;
        if (names.length >= ENTRY_LIMIT - entries - Number(root)) {
          partial.add('limit');
          break;
        }
        names.push(name);
      }
    } finally { directory.closeSync(); }
    names.sort();
    if (root) names.unshift('SKILL.md');
    for (const name of names) {
      if (++entries > ENTRY_LIMIT || remaining <= 0) {
        partial.add('limit');
        return;
      }
      const full = path.join(dir, name);
      try {
        const stat = fs.lstatSync(full);
        if (stat.isSymbolicLink()) {
          partial.add('link');
        } else if (stat.isDirectory()) {
          visit(full);
        } else if (stat.isFile() && TEXT_FILE.test(name) && !/^(?:package-lock\.json|.*\.lock\.json)$/i.test(name)) {
          if (fs.realpathSync(full) !== full) {
            partial.add('link');
            continue;
          }
          const data = readText(full, remaining, stat);
          remaining -= data.size;
          if (data.partial) partial.add('limit');
          if (data.text === null) partial.add('binary');
          else {
            files += 1;
            scanLines(data.text, path.relative(skill.folder, full).split(path.sep).join('/'), findings, excerpts);
          }
        }
      } catch {
        partial.add('unreadable');
      }
    }
  }
  try { visit(skill.folder); } catch { partial.add('unreadable'); }
  return { ...skill, files, partial: [...partial], findings: [...findings.values()] };
}

// Resolve registered skill-folder aliases once. Symlinks inside a package are never followed.
function reviewContent(roots, { cursor = '', excerpts = false } = {}) {
  const skills = new Map();
  const unreadableSources = new Set();
  for (const { dir, source, pluginName } of roots) {
    const label = pluginName ? source + '/' + pluginName : source;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
    catch (err) {
      if (err.code !== 'ENOENT') unreadableSources.add(label);
      continue;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || (!entry.isDirectory() && !entry.isSymbolicLink())) continue;
      try {
        const folder = fs.realpathSync(path.join(dir, entry.name));
        const mark = fs.lstatSync(path.join(folder, 'SKILL.md'));
        if (!mark.isFile() && !mark.isSymbolicLink()) continue;
        const skill = skills.get(folder) || { name: entry.name, folder, sources: [] };
        if (!skill.sources.includes(label)) skill.sources.push(label);
        skills.set(folder, skill);
      } catch (err) {
        if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') unreadableSources.add(label);
      }
    }
  }
  const paths = [...skills.keys()].sort().filter((folder) => folder > cursor);
  const page = paths.slice(0, PAGE_SIZE);
  const scanned = page.map((folder) => scanPackage(skills.get(folder), excerpts));
  return {
    ok: true, totalSkills: skills.size, checkedSkills: page.length,
    checkedFiles: scanned.reduce((sum, item) => sum + item.files, 0),
    unreadableSources: [...unreadableSources],
    items: scanned.filter((item) => item.findings.length || item.partial.length),
    nextCursor: paths.length > page.length ? page[page.length - 1] : null,
  };
}

module.exports = { reviewContent };
