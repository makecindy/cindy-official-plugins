'use strict';

/**
 * Images Antigravity generates in a task, shown in Cindy's chat.
 *
 * agy runs `generate_image` inside its `image-generator` subagent, and it does not report a
 * subagent's own tool calls over ACP: Cindy would only see the subagent start and, at the end, a
 * path on this computer. agy saves each generated image directly in the directory of the
 * conversation that started the subagent (`<appDataDir>/brain/<sessionId>/<ImageName>_<ms>.<ext>`,
 * checked with agy 1.5.18 and 1.5.27). So while a prompt runs, the relay looks for new image
 * files there and hands each one to Cindy as a finished `generate_image` tool call carrying the
 * image (base64). Cindy stores it with the task and shows it under the tool row, also when the
 * task's files are on another computer. An image is passed on once it has kept its size for one
 * poll, and every new image is passed on before the prompt's answer reaches Cindy.
 *
 * The relay also remembers which file became which Cindy media (`cindy-media://blobs/<sha256><ext>`,
 * the address Cindy gives the same bytes), so a remote task can ask Cindy to write a generated
 * image into the project by that address (remote-workspace.js).
 *
 * In a task whose files are on another computer, `generate_image` passes the hooks only through
 * `evaluateGenerateImageHookPayload`: the image name stays a plain file name, and the images it
 * edits are images of this conversation (attached by the user, read through Cindy's tools, or
 * generated before), never other files of this computer.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { OFFLOAD_FILE_RE, SESSION_ID_RE, STEP_INDEX_RE, normalizeReadFilePath } = require('./remote-read-gate.js');

const GENERATE_IMAGE_TOOL = 'generate_image';
const POLL_INTERVAL_MS = 1_000;
/** Larger images are not passed on: the ACP line that carries one stays far below Cindy's limits. */
const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
const MAX_IMAGES_PER_SCAN = 16;
const MAX_REMEMBERED = 2_000;
/** Image files agy leaves directly in a conversation directory (dot files are agy's own). */
const IMAGE_FILE_RE = /^[^.\\/][^\\/]{0,250}\.(?:png|jpe?g|webp|gif)$/i;
const GENERATED_STEM_RE = /^(.+)_\d{10,16}$/;
const IMAGE_EXT_RE = /\.(?:png|jpe?g|webp|gif)$/i;
/** A name agy turns into `<name>_<ms>.<ext>` in the conversation directory: no separators, no `..`. */
const IMAGE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 _-]{0,99}$/;
const MAX_EDITED_IMAGES = 16;
/** `generate_image` arguments as of agy 1.5.27, and the summary agy adds to tool calls. */
const KNOWN_GENERATE_IMAGE_ARGS = new Set(['Prompt', 'ImageName', 'AspectRatio', 'ImagePaths', 'toolSummary']);
/** An unknown argument with such a name might name a place on this computer: refused. */
const PATH_LIKE_ARG_RE = /path|dir|file|folder|output|save|dest|uri|url|location/i;
/** Cindy's extension for each type (`cindy-media/blobStore.ts`). */
const EXT_BY_MIME = Object.freeze({ 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif' });

function sniffImageMime(buffer) {
  if (!Buffer.isBuffer(buffer)) return null;
  if (buffer.length >= 8 && buffer.readUInt32BE(0) === 0x89504e47 && buffer.readUInt32BE(4) === 0x0d0a1a0a) return 'image/png';
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  if (buffer.length >= 12 && buffer.toString('latin1', 0, 4) === 'RIFF' && buffer.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (buffer.length >= 6 && /^GIF8[79]a$/.test(buffer.toString('latin1', 0, 6))) return 'image/gif';
  return null;
}

const PNG_END = Buffer.from('0000000049454e44ae426082', 'hex');

/** Whether the bytes end the way a whole image of this type ends; a file agy is still writing does not. */
function imageComplete(buffer, mimeType) {
  switch (mimeType) {
    case 'image/png':
      return buffer.length >= 8 + PNG_END.length && buffer.subarray(buffer.length - PNG_END.length).equals(PNG_END);
    case 'image/jpeg': {
      let end = buffer.length;
      while (end > 3 && buffer[end - 1] === 0) end -= 1;
      return end >= 5 && buffer[end - 2] === 0xff && buffer[end - 1] === 0xd9;
    }
    case 'image/gif':
      return buffer.length > 6 && buffer[buffer.length - 1] === 0x3b;
    case 'image/webp':
      return buffer.length >= 12 && buffer.readUInt32LE(4) + 8 <= buffer.length;
    default:
      return false;
  }
}

/** The address Cindy gives these bytes once it has stored them. */
function cindyMediaUrl(buffer, mimeType) {
  const ext = EXT_BY_MIME[mimeType];
  if (!ext) return null;
  return `cindy-media://blobs/${crypto.createHash('sha256').update(buffer).digest('hex')}${ext}`;
}

function imageName(fileName) {
  const stem = path.parse(fileName).name;
  const match = GENERATED_STEM_RE.exec(stem);
  return match ? match[1] : stem;
}

/** A finished `generate_image` tool call carrying the image, as Cindy reads tool calls. */
function generatedImageUpdate(sessionId, fileName, buffer, mimeType) {
  const id = crypto.createHash('sha256').update(`${sessionId}\0${fileName}`).digest('hex').slice(0, 32);
  return {
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId,
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: `agy-generated-image-${id}`,
        title: GENERATE_IMAGE_TOOL,
        kind: 'other',
        status: 'completed',
        rawInput: { ImageName: imageName(fileName) },
        content: [
          { type: 'content', content: { type: 'text', text: `Generated image: ${fileName}` } },
          { type: 'content', content: { type: 'image', mimeType, data: buffer.toString('base64') } },
        ],
      },
    },
  };
}

/** agy hands hook arguments as values or as their JSON text (checked with agy 1.5.27). */
function hookArgument(value) {
  if (typeof value !== 'string') return value;
  const text = value.trim();
  if (!/^["[]/.test(text)) return value;
  try {
    return JSON.parse(text);
  } catch {
    return value;
  }
}

function hookConversations(payload, activeSessionId) {
  if (typeof activeSessionId !== 'string' || !SESSION_ID_RE.test(activeSessionId)) return null;
  const conversationId = payload.conversationId;
  if (typeof conversationId !== 'string' || !SESSION_ID_RE.test(conversationId)) return null;
  const root = payload.rootConversationId;
  if (typeof root === 'string' && root.length > 0) {
    if (root !== activeSessionId) return null;
  } else if (conversationId !== activeSessionId) {
    return null;
  }
  return new Set([activeSessionId, conversationId]);
}

/**
 * Whether `filePath` is an image of one of `conversations` that `generate_image` may edit:
 *   `<brain>/<conversation>/<image>`                              (generated earlier)
 *   `<brain>/<conversation>/.user_uploaded/<image>`               (attached by the user)
 *   `<brain>/<conversation>/.system_generated/steps/<n>/media_*`  (read through Cindy's tools)
 * No symbolic links on the way, a regular file whose bytes are an image.
 */
function isEditableImagePath({ filePath, appDataDir, conversations, platform = process.platform, fsImpl = fs }) {
  const candidate = normalizeReadFilePath(filePath, platform);
  if (!candidate || typeof appDataDir !== 'string' || !appDataDir) return false;
  let realAppDataDir;
  let realCandidate;
  try {
    realAppDataDir = fsImpl.realpathSync(appDataDir);
    const leaf = fsImpl.lstatSync(candidate);
    if (leaf.isSymbolicLink() || !leaf.isFile() || leaf.size > MAX_IMAGE_BYTES) return false;
    realCandidate = fsImpl.realpathSync(candidate);
  } catch {
    return false;
  }
  const brain = path.join(realAppDataDir, 'brain');
  const rel = path.relative(brain, realCandidate);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false;
  const segments = rel.split(path.sep);
  const fold = (value) => (platform === 'win32' ? value.toLowerCase() : value);
  if (![...conversations].some((id) => fold(id) === fold(segments[0]))) return false;
  const fileName = segments[segments.length - 1];
  if (!IMAGE_EXT_RE.test(fileName) || fileName.startsWith('.')) return false;
  const inside = segments.slice(1, -1).map(fold);
  const shapeAllowed = (inside.length === 0)
    || (inside.length === 1 && inside[0] === '.user_uploaded')
    || (inside.length === 3 && inside[0] === '.system_generated' && inside[1] === 'steps'
      && STEP_INDEX_RE.test(segments[3]) && OFFLOAD_FILE_RE.test(fileName) && fileName.startsWith('media_'));
  if (!shapeAllowed) return false;
  let walk = brain;
  for (const segment of segments.slice(0, -1)) {
    walk = path.join(walk, segment);
    try {
      const stat = fsImpl.lstatSync(walk);
      if (stat.isSymbolicLink() || !stat.isDirectory()) return false;
    } catch {
      return false;
    }
  }
  try {
    const head = Buffer.alloc(16);
    const fd = fsImpl.openSync(realCandidate, 'r');
    let read = 0;
    try {
      read = fsImpl.readSync(fd, head, 0, head.length, 0);
    } finally {
      fsImpl.closeSync(fd);
    }
    return sniffImageMime(head.subarray(0, read)) !== null;
  } catch {
    return false;
  }
}

/**
 * The hook answer for `generate_image` in a task whose files are on another computer: `''` lets
 * it run as usual, anything else is the `deny` agy shows the model.
 */
function evaluateGenerateImageHookPayload(payload, { appDataDir, activeSessionId, platform = process.platform, fsImpl = fs }) {
  const deny = (reason) => `${JSON.stringify({ decision: 'deny', reason })}\n`;
  const toolCall = payload && typeof payload === 'object' ? payload.toolCall : null;
  if (!payload || payload.hookEventName !== 'PreToolUse' || !toolCall || toolCall.name !== GENERATE_IMAGE_TOOL) {
    return deny('Antigravity could not check this image request.');
  }
  const conversations = hookConversations(payload, activeSessionId);
  if (!conversations) return deny('This image request does not belong to this task.');
  const args = toolCall.args && typeof toolCall.args === 'object' && !Array.isArray(toolCall.args) ? toolCall.args : {};
  for (const key of Object.keys(args)) {
    if (!KNOWN_GENERATE_IMAGE_ARGS.has(key) && PATH_LIKE_ARG_RE.test(key)) {
      return deny(`generate_image cannot use the argument ${key} in this task.`);
    }
  }
  const name = hookArgument(args.ImageName);
  if (name !== undefined && name !== null && (typeof name !== 'string' || !IMAGE_NAME_RE.test(name))) {
    return deny('ImageName must be a short plain name made of letters, digits, spaces, "_" or "-".');
  }
  const paths = hookArgument(args.ImagePaths);
  if (paths === undefined || paths === null || (Array.isArray(paths) && paths.length === 0)) return '';
  if (!Array.isArray(paths) || paths.length > MAX_EDITED_IMAGES || paths.some((item) => typeof item !== 'string')) {
    return deny('ImagePaths must be a list of image paths.');
  }
  for (const filePath of paths) {
    if (!isEditableImagePath({ filePath, appDataDir, conversations, platform, fsImpl })) {
      return deny(
        'In this task generate_image can only edit images of this conversation: images the user attached, '
        + 'images read with cindy_exec Read, and images generated earlier. '
        + `${filePath} is not one of them.`,
      );
    }
  }
  return '';
}

/**
 * `conversationDir(sessionId)` names a conversation's directory (null when unknown); `push`
 * sends a message to Cindy, in order with the relayed ones.
 */
function createGeneratedImageRelay({
  conversationDir,
  push,
  intervalMs = POLL_INTERVAL_MS,
  maxImageBytes = MAX_IMAGE_BYTES,
  platform = process.platform,
  fsImpl = fs,
  log = () => {},
}) {
  /** Per session: image files already there or already passed on, and the prompts still running. */
  const sessions = new Map();
  /** Size and time of a new file at the previous poll; it is passed on once they stay the same. */
  const observed = new Map();
  /** Real path of each image passed on → its Cindy media. */
  const delivered = new Map();
  let timer = null;
  let closed = false;

  const fold = (value) => (platform === 'win32' ? value.toLowerCase() : value);

  const imageFiles = (sessionId) => {
    const dir = conversationDir(sessionId);
    if (!dir) return null;
    try {
      return { dir, entries: fsImpl.readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isFile() && IMAGE_FILE_RE.test(entry.name)) };
    } catch {
      return null;
    }
  };

  const remember = (file, media) => {
    let real = file;
    try {
      real = fsImpl.realpathSync(file);
    } catch {
      // keep the path as found
    }
    if (delivered.size >= MAX_REMEMBERED) delivered.delete(delivered.keys().next().value);
    delivered.set(fold(real), media);
  };

  const scan = (sessionId, final) => {
    const session = sessions.get(sessionId);
    const found = session ? imageFiles(sessionId) : null;
    if (!found) return;
    let passed = 0;
    for (const entry of found.entries) {
      // The last scan before the prompt's answer hands on every image; polling stops after it.
      if (!final && passed >= MAX_IMAGES_PER_SCAN) break;
      if (session.known.has(entry.name)) continue;
      const file = path.join(found.dir, entry.name);
      let stat;
      try {
        stat = fsImpl.statSync(file);
      } catch {
        continue;
      }
      if (!stat.isFile() || stat.size <= 0) continue;
      if (stat.size > maxImageBytes) {
        session.known.add(entry.name);
        log(`Generated image ${entry.name} is larger than ${maxImageBytes} bytes and was not shown in Cindy.`);
        continue;
      }
      const key = `${sessionId}\0${entry.name}`;
      const previous = observed.get(key);
      const unchanged = Boolean(previous) && previous.size === stat.size && previous.mtimeMs === stat.mtimeMs;
      if (unchanged && previous.incomplete) continue;
      if (!final && !unchanged) {
        observed.set(key, { size: stat.size, mtimeMs: stat.mtimeMs });
        continue;
      }
      let buffer;
      try {
        buffer = fsImpl.readFileSync(file);
      } catch {
        continue;
      }
      const mimeType = sniffImageMime(buffer);
      if (mimeType && !imageComplete(buffer, mimeType)) {
        // Still being written (or cut off): read again once it changes, at the latest in the next prompt.
        observed.set(key, { size: stat.size, mtimeMs: stat.mtimeMs, incomplete: true });
        continue;
      }
      observed.delete(key);
      session.known.add(entry.name);
      const url = mimeType ? cindyMediaUrl(buffer, mimeType) : null;
      if (!url) continue;
      remember(file, { url, mimeType, fileName: entry.name });
      push(generatedImageUpdate(sessionId, entry.name, buffer, mimeType));
      passed += 1;
    }
  };

  const running = () => [...sessions.values()].some((session) => session.prompts.size > 0);

  const tick = () => {
    for (const [sessionId, session] of sessions) {
      if (session.prompts.size > 0) scan(sessionId, false);
    }
  };

  const updateTimer = () => {
    if (!closed && running()) {
      if (!timer) {
        timer = setInterval(tick, intervalMs);
        if (typeof timer.unref === 'function') timer.unref();
      }
    } else if (timer) {
      clearInterval(timer);
      timer = null;
    }
  };

  return {
    /** A message from Cindy to agy: a `session/prompt` starts watching its conversation. */
    request(message) {
      if (closed || !message || message.method !== 'session/prompt' || message.id === undefined) return;
      const sessionId = message.params && message.params.sessionId;
      if (typeof sessionId !== 'string' || !SESSION_ID_RE.test(sessionId)) return;
      let session = sessions.get(sessionId);
      if (!session) {
        session = { known: new Set(), prompts: new Set() };
        for (const entry of imageFiles(sessionId)?.entries ?? []) session.known.add(entry.name);
        sessions.set(sessionId, session);
      }
      session.prompts.add(message.id);
      updateTimer();
    },

    /** A response on its way to Cindy: the answer to a watched prompt first passes on every new image. */
    response(message) {
      if (closed || !message || message.method !== undefined || message.id === undefined) return;
      for (const [sessionId, session] of sessions) {
        if (session.prompts.delete(message.id)) scan(sessionId, true);
      }
      updateTimer();
    },

    /**
     * The Cindy media of a generated image of this task, by its path on this computer. An image
     * saved since the last poll is passed on first: the model may name it as soon as it is told.
     */
    deliveredImage(rawPath) {
      const candidate = normalizeReadFilePath(rawPath, platform);
      if (!candidate) return null;
      let real;
      try {
        const stat = fsImpl.lstatSync(candidate);
        if (stat.isSymbolicLink() || !stat.isFile()) return null;
        real = fsImpl.realpathSync(candidate);
      } catch {
        return null;
      }
      const known = delivered.get(fold(real));
      if (known || closed) return known || null;
      for (const sessionId of sessions.keys()) {
        let dir = null;
        try {
          dir = fsImpl.realpathSync(conversationDir(sessionId));
        } catch {
          continue;
        }
        if (fold(path.dirname(real)) === fold(dir)) scan(sessionId, true);
      }
      return delivered.get(fold(real)) || null;
    },

    close() {
      closed = true;
      updateTimer();
      sessions.clear();
      observed.clear();
    },
  };
}

module.exports = {
  EXT_BY_MIME,
  GENERATE_IMAGE_TOOL,
  IMAGE_FILE_RE,
  MAX_IMAGE_BYTES,
  cindyMediaUrl,
  createGeneratedImageRelay,
  evaluateGenerateImageHookPayload,
  generatedImageUpdate,
  imageComplete,
  isEditableImagePath,
  sniffImageMime,
};
