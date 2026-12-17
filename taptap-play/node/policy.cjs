'use strict';

// 与平台保持一致的常量和安全响应头。每一项都注明出处，test/parity.test.mjs 会逐项对比，
// 平台改了而这里没跟上时测试失败。不要在别处重复写这些数字。

// server/shared/open-policy.js · openSecurityHeaders
function openSecurityHeaders(prefix, parents) {
  const p = prefix.endsWith('/') ? prefix : prefix + '/';
  const csp = [
    'sandbox allow-scripts allow-pointer-lock',
    "default-src 'none'",
    `script-src ${p} 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob:`,
    `style-src ${p} 'unsafe-inline'`,
    `img-src ${p} data: blob:`,
    `media-src ${p} data: blob:`,
    `font-src ${p} data:`,
    `connect-src ${p} data: blob:`,
    `worker-src ${p} blob:`,
    "frame-src 'none'",
    "object-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    `frame-ancestors ${parents.join(' ')}`,
  ].join('; ');
  return {
    'Content-Security-Policy': csp,
    'Access-Control-Allow-Origin': '*',
    'Cross-Origin-Resource-Policy': 'cross-origin',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), bluetooth=(), serial=(), hid=(), display-capture=()',
  };
}

// server/shared/game-rules.js · GAME_COMPRESSIBLE_PATH_RE（按压缩后计入首屏，其余按原大小）
const COMPRESSIBLE_PATH_RE = /\.(?:html?|css|[cm]?js|json|svg|txt|atlas|fnt|xml|wasm|gltf|obj|mtl|csv|webmanifest)$/i;

// server/shared/game-rules.js · GAME_RUNTIME_LIMITS（只取评审用到的项）
const LIMITS = Object.freeze({
  initialTransferHardLimitBytes: 4 * 1048576,
  initialTransferWarnBytes: 2 * 1048576,
  initialTransferSuggestedBytes: 3 * 1048576,
  readyTimeoutMs: 9000,
  lazyStartTimeoutMs: 30000,
  heartbeatMinCount: 2,
  heartbeatMaxGapMs: 2000,
  hapticsPeakPerSecWarn: 12,
  rafMaxGapMsWarn: 250,
  longTaskCountWarn: 5,
  longTaskMaxMsWarn: 200,
  topBarDangerPx: 52,
  topBarMinWidthPx: 375,
});

// app.js · SAFE / SAFE_PLAY（看的时候右边让右侧栏；手机上接手后右侧栏收进底栏）
const SAFE_WATCH = Object.freeze({ top: 52, bottom: 76, right: 60 });
const SAFE_PLAY = Object.freeze({ top: 52, bottom: 76, right: 0 });

// dev/check-game.cjs · MOBILE_SIZES / WIDE_SIZE；docs/open/README.md「Sizes」里的展开与横屏
const MOBILE_SIZES = Object.freeze([[320, 568], [390, 844], [430, 932]]);
const DUO_SIZES = Object.freeze([[626, 890], [890, 626]]);
const WIDE_SIZE = Object.freeze([1280, 800]);

// open.js · SAVE_MAX_BYTES：开放作品的存档上限，超过外壳不保存
const SAVE_MAX_BYTES = 64 * 1024;

// docs/open/README.md「From the game」：超过 3 秒没有 state，外壳会重载游戏
const HOST_RELOAD_AFTER_SILENT_MS = 3000;
// docs/open/README.md「Demo」：观察 20 秒；maxMs ≤ 16000 时这段时间里要出现失手或重开
const DEMO_WATCH_MS = 20000;
const DEMO_RESET_REQUIRED_MAX_MS = 16000;
// tools/open-runner/review.mjs · REVIEW_DEFAULTS.sandbox.bootMs（玩家加载方式下等 ready 的上限）
const SANDBOX_BOOT_MS = 15000;

function insideSafe(box, w, h, s) {
  return box[1] >= s.top - 1 && box[3] <= h - s.bottom + 1 && box[2] <= w - s.right + 1;
}

module.exports = {
  openSecurityHeaders,
  COMPRESSIBLE_PATH_RE,
  LIMITS,
  SAFE_WATCH,
  SAFE_PLAY,
  MOBILE_SIZES,
  DUO_SIZES,
  WIDE_SIZE,
  HOST_RELOAD_AFTER_SILENT_MS,
  SAVE_MAX_BYTES,
  DEMO_WATCH_MS,
  DEMO_RESET_REQUIRED_MAX_MS,
  SANDBOX_BOOT_MS,
  insideSafe,
};
