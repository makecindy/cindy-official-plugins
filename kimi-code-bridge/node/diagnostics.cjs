'use strict';

/**
 * Read-only, redacted self-check diagnostics for Kimi Code (v0.5.0).
 *
 * Security invariants:
 *  - Checks credential/region presence strictly without reading tokens or secrets.
 *  - Reports configured proxy/TLS env var KEY NAMES only, never values.
 *  - Replaces the user's home directory prefix with `~` in reportText for safe sharing.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  detectKimi,
  isAbsoluteLocalPath,
  targetAccountLabel,
  kimiHomeDir,
  readConfig,
  credentialFileExists,
} = require('./resolve-kimi.cjs');
const { readEnvSettings } = require('./env-store.cjs');
const { kapStatus, discover } = require('./kimi-kap.cjs');

const PLUGIN_VERSION = '0.5.8';

function normalizeSlashes(rawPath) {
  return String(rawPath || '').replace(/\\/g, '/');
}

function redactHome(rawPath, env) {
  const s = String(rawPath || '');
  if (!s) return '';
  const normS = normalizeSlashes(s);
  const homes = [];
  if (env) {
    if (env.HOME) homes.push(String(env.HOME));
    if (env.USERPROFILE) homes.push(String(env.USERPROFILE));
  } else {
    const h = os.homedir();
    if (h) homes.push(h);
  }
  for (const rawHome of homes) {
    const normH = normalizeSlashes(rawHome).replace(/\/+$/, '');
    if (!normH) continue;
    if (normS.toLowerCase().startsWith(normH.toLowerCase())) {
      const rest = s.slice(normH.length);
      if (!rest || rest[0] === '\\' || rest[0] === '/') return `~${rest}`;
    }
  }
  return s;
}

function versionAtLeast(ver, minMajor, minMinor) {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(String(ver || ''));
  if (!m) return false;
  const maj = Number(m[1]);
  const min = Number(m[2]);
  return maj > minMajor || (maj === minMajor && min >= minMinor);
}

function isWindowsAppsPath(rawPath) {
  return /(?:^|\/)windowsapps(?:\/|$)/i.test(normalizeSlashes(rawPath));
}

function findGitBash(env = process.env, platform = process.platform) {
  if (platform !== 'win32') return { status: 'n/a', path: null };
  const isCustomEnv = Boolean(env && env !== process.env);
  const candidates = [];
  const prog = env.ProgramFiles || (isCustomEnv ? '' : 'C:\\Program Files');
  const prog86 = env['ProgramFiles(x86)'] || (isCustomEnv ? '' : 'C:\\Program Files (x86)');
  const userHome = env.USERPROFILE || (isCustomEnv ? '' : os.homedir());
  const localApp = env.LOCALAPPDATA || (userHome ? path.join(userHome, 'AppData', 'Local') : '');
  if (prog) {
    candidates.push(
      path.join(prog, 'Git', 'bin', 'bash.exe'),
      path.join(prog, 'Git', 'usr', 'bin', 'bash.exe'),
    );
  }
  if (prog86) candidates.push(path.join(prog86, 'Git', 'bin', 'bash.exe'));
  if (localApp) candidates.push(path.join(localApp, 'Programs', 'Git', 'bin', 'bash.exe'));
  const rawPath = env.PATH || env.Path || '';
  for (const dir of rawPath.split(';')) {
    const d = dir.trim().replace(/^"(.*)"$/, '$1');
    if (!d || isWindowsAppsPath(d)) continue;
    candidates.push(path.join(d, 'bash.exe'));
  }
  for (const c of candidates) {
    if (isWindowsAppsPath(c)) continue;
    try {
      if (fs.statSync(c).isFile()) return { status: 'ok', path: redactHome(c, env) };
    } catch { /* continue */ }
  }
  return { status: 'missing', path: null };
}

function readRegionMarker(env) {
  try {
    const file = path.join(kimiHomeDir(env), 'region');
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > 64) return null;
    const val = fs.readFileSync(file, 'utf8').trim();
    return (val === 'mainland-cn' || val === 'global') ? val : null;
  } catch {
    return null;
  }
}

async function runDiagnostics(options) {
  const opts = options || {};
  const isCustomEnv = Boolean(opts.env && opts.env !== process.env);
  const rawEnv = opts.env || process.env;
  const platform = opts.platform || process.platform;
  const locale = opts.locale || 'en';
  const isAbs = (val) => typeof val === 'string' && isAbsoluteLocalPath(val.trim(), platform);
  const hasExplicitHome = !isCustomEnv || isAbs(rawEnv.HOME) || isAbs(rawEnv.USERPROFILE);
  const hasExplicitKimiHome = !isCustomEnv || isAbs(rawEnv.KIMI_CODE_HOME);
  const hasExplicitConfigRoot = !isCustomEnv || isAbs(platform === 'win32' ? rawEnv.APPDATA : rawEnv.XDG_CONFIG_HOME);
  // Strip invalid relative/~ overrides from custom env so mixed valid+invalid roots never leak into CWD.
  const env = isCustomEnv ? { ...rawEnv } : rawEnv;
  if (isCustomEnv) {
    for (const k of ['HOME', 'USERPROFILE', 'APPDATA', 'XDG_CONFIG_HOME', 'KIMI_CODE_HOME']) {
      if (env[k] === undefined) continue;
      if (k === 'KIMI_CODE_HOME' && hasExplicitHome && typeof env[k] === 'string' && /^~(?:[\\/]|$)/.test(env[k].trim())) {
        continue;
      }
      if (!isAbs(env[k])) delete env[k];
    }
  }
  const canProbeKimiHome = !isCustomEnv || hasExplicitKimiHome || hasExplicitHome;
  const canProbeConfig = !isCustomEnv || hasExplicitConfigRoot || hasExplicitHome;
  // Generic detectKimi reads config + default credential path + candidate home paths; require explicit absolute home for custom env.
  const canProbeCli = !isCustomEnv || hasExplicitHome;

  const cli = canProbeCli
    ? detectKimi({ env, platform, locale })
    : { available: false, source: null, kind: null, version: null, path: null, reason: 'custom-env-no-home' };
  const cfg = canProbeConfig
    ? readConfig(env, platform)
    : { kapToolsEnabled: false, kapAutoStart: true, defaultPermissionMode: 'manual' };
  const gitBash = findGitBash(env, platform);
  const region = canProbeKimiHome ? readRegionMarker(env) : null;
  const hasCred = canProbeKimiHome ? credentialFileExists(env) : false;

  let envKeys = [];
  let envInvalid = false;
  if (canProbeConfig) {
    try {
      const envRec = readEnvSettings({ env, platform });
      if (envRec.invalid) {
        envInvalid = true;
      } else if (envRec.ok && envRec.vars) {
        envKeys = Object.keys(envRec.vars);
      }
    } catch {
      envInvalid = true;
    }
  }

  const hasCustomKapTarget = Boolean(cfg.kapAccountDir || cfg.kapAccountDirInvalid);
  let kapTargetLabel = cfg.kapAccountDirInvalid
    ? 'invalid-config'
    : (cfg.kapAccountDir ? targetAccountLabel(cfg.kapAccountDir) : 'default');
  let kap = { online: false, version: null, authRejected: false, targetLabel: kapTargetLabel };
  try {
    if (typeof opts.kapStatus === 'function') {
      const ks = await opts.kapStatus({ autoStart: false, env });
      if (ks && typeof ks.targetLabel === 'string' && ks.targetLabel) kapTargetLabel = ks.targetLabel;
      kap = {
        online: Boolean(ks && ks.online),
        version: (ks && ks.conn && (ks.conn.version || ks.conn.kapVersion)) || null,
        authRejected: Boolean(ks && ks.authRejected),
        targetLabel: kapTargetLabel,
      };
    } else if (cfg.kapAccountDirInvalid) {
      kap = { online: false, version: null, authRejected: false, targetLabel: kapTargetLabel, invalidTarget: true };
    } else if (isCustomEnv) {
      if (canProbeKimiHome) {
        // Stateless env-scoped discovery so custom/test env never touches default server.token or cache.
        const inst = await discover({ env, timeoutMs: 1500, totalBudgetMs: 2500 });
        kap = {
          online: Boolean(inst),
          version: (inst && inst.version) || null,
          authRejected: false,
          targetLabel: kapTargetLabel,
        };
      } else {
        kap = { online: false, version: null, authRejected: false, skipped: true, targetLabel: kapTargetLabel };
      }
    } else {
      const ks = await kapStatus({ autoStart: false, ...(cfg.kapAccountDir ? { accountDir: cfg.kapAccountDir } : {}) });
      if (ks && typeof ks.targetLabel === 'string' && ks.targetLabel) kapTargetLabel = ks.targetLabel;
      kap = {
        online: Boolean(ks && ks.online),
        version: (ks && ks.conn && (ks.conn.version || ks.conn.kapVersion)) || null,
        authRejected: Boolean(ks && ks.authRejected),
        targetLabel: kapTargetLabel,
      };
    }
  } catch { /* keep offline summary */ }

  const compat211 = cli.available ? versionAtLeast(cli.version, 2, 11) : false;
  const report = {
    pluginVersion: PLUGIN_VERSION,
    platform,
    arch: process.arch,
    nodeVersion: process.version,
    cli: {
      available: cli.available,
      source: cli.source || null,
      kind: cli.kind || null,
      version: cli.version || null,
      path: cli.path ? redactHome(cli.path, env) : null,
      compat211,
      reason: cli.available ? null : (cli.reason || 'not-installed'),
    },
    windowsGitBash: gitBash,
    defaultCredentialsPresent: hasCred,
    regionMarker: region,
    proxyEnvKeys: envKeys,
    proxyEnvInvalid: envInvalid,
    kap,
    kapTools: {
      enabled: Boolean(cfg.kapToolsEnabled),
      autoStart: Boolean(cfg.kapAutoStart),
      defaultPermissionMode: cfg.defaultPermissionMode,
    },
  };

  const isCustomKapTarget = kapTargetLabel !== 'default';
  const lines = [
    `Kimi Code Plugin Diagnostics (v${PLUGIN_VERSION})`,
    `OS/Arch: ${platform}/${process.arch} · Node: ${process.version}`,
    `CLI: ${cli.available ? `OK (${cli.version || 'unknown'}, ${cli.kind || 'binary'}, ${cli.source})` : `MISSING (${report.cli.reason})`}${report.cli.path ? ` @ ${report.cli.path}` : ''}`,
    `CLI >= 2.11.0 (steering & remote workspace): ${cli.available ? (compat211 ? 'YES' : 'NO (upgrade recommended)') : 'N/A'}`,
    ...(platform === 'win32' ? [`Git Bash (Windows): ${gitBash.status === 'ok' ? `OK (${gitBash.path})` : 'MISSING (install Git for Windows from git-scm.com)'}`] : []),
    `Default credentials file (typically ~/.kimi-code, or KIMI_CODE_HOME): ${hasCred ? 'present' : 'absent'} · Region marker: ${region || 'unset'} (Cindy Model Providers logins use isolated account dirs)`,
    `Proxy/TLS env keys: ${envInvalid ? 'INVALID_FILE' : (envKeys.length ? envKeys.join(', ') : 'none')}`,
    `Local KAP service (target=${kapTargetLabel}${isCustomKapTarget ? ', separate from default CLI home' : ''}): ${kap.invalidTarget ? 'INVALID_CONFIG' : (kap.online ? `online${kap.version ? ` (v${kap.version})` : ''}${kap.authRejected ? ' [auth rejected]' : ''}` : 'offline')}`,
    `Cross-surface session tools: ${cfg.kapToolsEnabled ? `enabled (autoStart=${cfg.kapAutoStart}, ceiling=${cfg.defaultPermissionMode})` : 'disabled (default; read-only kimi_usage probes already-running KAP only)'}`,
  ];
  return { ...report, reportText: lines.join('\n') };
}

module.exports = {
  PLUGIN_VERSION,
  redactHome,
  findGitBash,
  readRegionMarker,
  runDiagnostics,
};
