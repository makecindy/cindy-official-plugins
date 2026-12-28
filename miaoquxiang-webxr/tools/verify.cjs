'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fail } = require('./project.cjs');

const CHROME_ARGS = [
  '--use-angle=swiftshader',
  '--enable-unsafe-swiftshader',
  '--ignore-gpu-blocklist',
  '--mute-audio',
  '--autoplay-policy=no-user-gesture-required',
];

function loadPlaywright() {
  const packaged = path.resolve(__dirname, '../vendor/playwright-core');
  const source = fs.existsSync(packaged) ? packaged : 'playwright-core';
  try {
    return { chromium: require(source).chromium, PNG: require(source + '/lib/utilsBundle').PNG };
  } catch (error) {
    fail('PLAYWRIGHT_UNAVAILABLE', '无法加载 playwright-core：' + error.message);
  }
}

// Device scale factor is one. Inspect the visible canvas region, excluding the
// page headers and controls outside it. Size alone cannot detect a blank frame.
function hasCanvasContrast(image, rect) {
  const left = Math.max(0, Math.ceil(rect.x));
  const top = Math.max(0, Math.ceil(rect.y));
  const right = Math.min(image.width, Math.floor(rect.x + rect.width));
  const bottom = Math.min(image.height, Math.floor(rect.y + rect.height));
  const first = (top * image.width + left) * 4;
  let different = 0;
  for (let y = top; y < bottom; y++) {
    for (let x = left; x < right; x++) {
      const offset = (y * image.width + x) * 4;
      for (let channel = 0; channel < 3; channel++) {
        if (Math.abs(image.data[first + channel] - image.data[offset + channel]) > 8) {
          different++;
          break;
        }
      }
      if (different >= 16) return true;
    }
  }
  return false;
}

function findBrowserExecutable() {
  if (process.env.WEBXR_VERIFY_BROWSER && fs.existsSync(process.env.WEBXR_VERIFY_BROWSER)) {
    return process.env.WEBXR_VERIFY_BROWSER;
  }
  const candidates = [];
  if (process.platform === 'win32') {
    const roots = [
      process.env.ProgramFiles,
      process.env['ProgramFiles(x86)'],
      process.env.LOCALAPPDATA,
      'C:\\Program Files',
      'C:\\Program Files (x86)',
    ].filter(Boolean);
    for (const root of new Set(roots)) {
      candidates.push(
        path.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(root, 'Chromium', 'Application', 'chrome.exe'),
      );
    }
  } else if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      path.join(os.homedir(), 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
    );
  } else {
    candidates.push(
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/usr/bin/microsoft-edge',
    );
  }
  return candidates.find(file => fs.existsSync(file)) || undefined;
}

async function verifyProject({ dir, quick = false, tools }) {
  const built = await tools.call('project/build', { dir });
  if (!built.ok) fail(built.code || 'BUILD_FAILED', built.message, built.details);
  const preview = await tools.call('preview/start', { dir });
  if (!preview.ok) fail(preview.code || 'PREVIEW_FAILED', preview.message, preview.details);

  const { chromium, PNG } = loadPlaywright();
  const executablePath = findBrowserExecutable();
  let browser;
  try {
    browser = await chromium.launch({
      headless: true,
      ...(executablePath ? { executablePath } : {}),
      args: [...CHROME_ARGS],
      timeout: 25000,
    });
  } catch (error) {
    fail(
      'VERIFY_BROWSER_UNAVAILABLE',
      '无法启动本机 Chrome/Edge 执行视觉复验；请确认已安装 Chrome 或 Edge，或设置 WEBXR_VERIFY_BROWSER。',
      { executablePath: executablePath || null, reason: error?.message || String(error) },
    );
  }

  const consoleErrors = [];
  const pageErrors = [];
  const failedRequests = [];
  const screenshots = [];

  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
    const page = await context.newPage();

    page.on('console', msg => {
      if (msg.type() === 'error') consoleErrors.push(msg.text().slice(0, 1000));
    });
    page.on('pageerror', err => {
      pageErrors.push((err?.stack || err?.message || String(err)).slice(0, 1000));
    });
    page.on('response', res => {
      if (res.status() >= 400 && !res.url().endsWith('/favicon.ico')) {
        failedRequests.push({ status: res.status(), url: res.url() });
      }
    });
    page.on('requestfailed', request => {
      failedRequests.push({ url: request.url(), error: request.failure()?.errorText });
    });

    await page.goto(preview.result.url, { waitUntil: 'networkidle', timeout: 25000 });
    await page.waitForTimeout(600);

    const canvasCheck = await page.evaluate(() => {
      const canvas = document.querySelector('canvas');
      if (!canvas) return { present: false, width: 0, height: 0, nonBlank: false };
      const rect = canvas.getBoundingClientRect();
      return {
        present: true,
        x: rect.x,
        y: rect.y,
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        pixelWidth: canvas.width,
        pixelHeight: canvas.height,
        visible: canvas.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
      };
    });

    const initialPng = await page.screenshot({ type: 'png' });
    canvasCheck.nonBlank = canvasCheck.present && canvasCheck.visible &&
      canvasCheck.pixelWidth > 0 && canvasCheck.pixelHeight > 0 &&
      hasCanvasContrast(PNG.sync.read(initialPng), canvasCheck);
    screenshots.push({
      name: 'desktop-initial',
      label: 'Desktop initial view (1280x720)',
      width: 1280,
      height: 720,
      base64: initialPng.toString('base64'),
    });

    // Probe interactive targets if exposed by sandbox/custom scene
    let interactionCheck = { probed: false, clicked: false, changed: false };
    const probeInfo = await page.evaluate(() => {
      if (!window.__webxrProbe) return null;
      return {
        before: window.__webxrProbe.getState(),
        targets: window.__webxrProbe.getTargets(),
      };
    });
    if (probeInfo) {
      const visibleTarget = (probeInfo.targets || []).find(t => t.visible && Number.isFinite(t.clientX) && Number.isFinite(t.clientY));
      if (visibleTarget) {
        await page.mouse.click(visibleTarget.clientX, visibleTarget.clientY);
        await page.waitForTimeout(300);
        const after = await page.evaluate(() => window.__webxrProbe.getState());
        const changed = after.selected !== probeInfo.before.selected || after.feedback !== probeInfo.before.feedback;
        interactionCheck = {
          probed: true,
          targetCount: probeInfo.targets.length,
          clicked: true,
          clickedTarget: visibleTarget.id || visibleTarget.name,
          changed,
          before: probeInfo.before,
          after,
        };
        const afterClickPng = await page.screenshot({ type: 'png' });
        screenshots.push({
          name: 'desktop-after-click',
          label: `After clicking target: ${visibleTarget.name || visibleTarget.id}`,
          width: 1280,
          height: 720,
          base64: afterClickPng.toString('base64'),
        });
      } else {
        interactionCheck = { probed: true, targetCount: (probeInfo.targets || []).length, clicked: false, changed: false };
      }
    }

    let simulation = null;
    if (!quick) {
      await page.setViewportSize({ width: 720, height: 720 });
      const simUrl = new URL(preview.result.url);
      simUrl.searchParams.set('webxrSimulation', '45');
      await page.goto(simUrl.href, { waitUntil: 'networkidle', timeout: 25000 });
      await page.waitForTimeout(450);
      simulation = await page.evaluate(() => window.__webxrSimulation || null);
      const simPng = await page.screenshot({ type: 'png' });
      screenshots.push({
        name: 'sim-xr-viewport',
        label: simulation?.verticalFov === 45 ? 'Simulated vertical FOV 45° (720x720)' : 'Square viewport only (720x720)',
        width: 720,
        height: 720,
        base64: simPng.toString('base64'),
      });
    }

    const interactionPassed = !interactionCheck.probed || (interactionCheck.clicked && interactionCheck.changed);
    const simulatedFit = simulation?.active === true && simulation.verticalFov === 45 &&
      simulation.fits === true && ['near', 'preferred', 'far'].every(key =>
        simulation.checks?.some(check => check.key === key && check.fits === true && check.distance > 0));
    const passed = canvasCheck.nonBlank && interactionPassed && (!simulation || simulatedFit) &&
      consoleErrors.length === 0 && pageErrors.length === 0 && failedRequests.length === 0;
    return {
      passed,
      dir: built.result.dir,
      buildId: preview.result.buildId,
      browser: executablePath ? path.basename(executablePath) : 'playwright-chromium',
      quick,
      canvasCheck,
      interactionCheck,
      simulation,
      consoleErrors,
      pageErrors,
      failedRequests,
      screenshots,
      verificationScope: {
        verified: ['desktop-browser-headless', ...(quick ? [] : ['square-viewport-reference']),
          ...(simulatedFit ? ['simulated-fov-45'] : []),
          ...(interactionCheck.probed && interactionPassed ? ['desktop-click'] : [])],
        notVerified: ['real-xr-headset', 'rayneo-glasses-passthrough', 'xr-projection',
          ...(!simulatedFit ? ['simulated-fov-45'] : []),
          ...(!interactionCheck.probed ? ['desktop-click'] : [])],
        note: '按可见画布区域的像素差异检查空白画面。仅有交互探针时测试点击。支持模拟的作品按垂直视野 45° 检查双眼范围，真实设备的投影和输入需另行验证。',
      },
    };
  } finally {
    await browser.close().catch(() => {});
  }
}

module.exports = { verifyProject, findBrowserExecutable };
