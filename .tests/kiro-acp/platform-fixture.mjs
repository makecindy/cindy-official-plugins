import fs from 'node:fs';
import path from 'node:path';

export const IS_WINDOWS = process.platform === 'win32';

/** Build a child environment with case-insensitive overrides on Windows. */
export function testEnv(overrides = {}) {
  const out = { ...process.env };
  for (const [key, value] of Object.entries(overrides)) {
    const upper = key.toUpperCase();
    for (const existing of Object.keys(out)) {
      if (existing.toUpperCase() === upper) delete out[existing];
    }
    if (value !== undefined) out[key] = String(value);
  }
  return out;
}

/** Keep fake home/config/temp directories self-contained on all platforms. */
export function homeEnv(home, extra = {}) {
  return {
    HOME: home,
    USERPROFILE: home,
    LOCALAPPDATA: path.join(home, '.local', 'share'),
    APPDATA: path.join(home, '.config'),
    XDG_DATA_HOME: path.join(home, 'xdg-data'),
    XDG_CONFIG_HOME: path.join(home, 'xdg-config'),
    ...extra,
  };
}

export function tempEnv(dir, extra = {}) {
  return {
    TMPDIR: dir,
    TEMP: dir,
    TMP: dir,
    ...extra,
  };
}

/** PATH with only explicit fixture directories and essential OS tools. */
export function fixturePath(...binDirs) {
  const flat = binDirs.flat().filter(Boolean);
  const defaults = IS_WINDOWS
    ? [path.join(process.env.SystemRoot || 'C:\\Windows', 'System32')]
    : ['/usr/bin', '/bin'];
  return [...flat, ...defaults].join(path.delimiter);
}

export function kiroCommandName(name = 'kiro-cli') {
  return IS_WINDOWS ? `${name}.cmd` : name;
}

export function kiroCommandPath(dir, name = 'kiro-cli') {
  return path.join(dir, kiroCommandName(name));
}

/** Write an executable wrapper for an existing Node mock script. */
export function writeMockKiroWrapper(binDir, scriptPath, name = 'kiro-cli') {
  fs.mkdirSync(binDir, { recursive: true });
  if (IS_WINDOWS) {
    const cmdPath = path.join(binDir, `${name}.cmd`);
    fs.writeFileSync(
      cmdPath,
      `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`,
      'utf8',
    );
    return cmdPath;
  }
  const shPath = path.join(binDir, name);
  fs.writeFileSync(
    shPath,
    `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`,
    { mode: 0o755 },
  );
  return shPath;
}

/** Create a cross-platform mock Kiro CLI backed by a Node.js script body. */
export function writeMockKiro(binDir, jsBody, options = {}) {
  const name = options.name || 'kiro-cli';
  const scriptPath = options.scriptPath || path.join(binDir, `${name}.mock.cjs`);
  fs.mkdirSync(binDir, { recursive: true });
  fs.writeFileSync(scriptPath, `'use strict';\n${jsBody}\n`, 'utf8');
  return writeMockKiroWrapper(binDir, scriptPath, name);
}

/** Make a directory junction on Windows where available, symlink elsewhere. */
export function linkDirectorySync(target, linkPath) {
  fs.symlinkSync(target, linkPath, IS_WINDOWS ? 'junction' : 'dir');
}

export function linkFileSync(target, linkPath) {
  fs.symlinkSync(target, linkPath, 'file');
}
