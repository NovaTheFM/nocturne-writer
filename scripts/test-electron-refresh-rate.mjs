import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { _electron } from 'playwright';
import { createVisualFrames } from '../src/core/visual-frames.js';
import { chooseDefaultInterfaceLanguage } from './qa/first-run-language.mjs';

function sampleFrames(nativeHz, targetHz) {
  let scheduled;
  const frames = createVisualFrames(callback => { scheduled = callback; return 1; }, () => { scheduled = null; });
  frames.setRefreshRate(targetHz);
  let count = 0;
  const tick = () => { count++; frames.request(tick); };
  frames.request(tick);
  frames.cancel(frames.request(() => assert.fail('Cancelled frame fired')));
  for (let i = 0; i < nativeHz; i++) scheduled(i * 1000 / nativeHz + (i % 2 ? 0.12 : 0));
  return count;
}

async function measureCadence(page) {
  return page.evaluate(() => new Promise(resolve => {
    const native = [], adaptive = [];
    const fps = times => times.length > 1 ? Math.round(1000 * (times.length - 1) / (times.at(-1) - times[0])) : 0;
    let frameId;
    const collectAdaptive = time => {
      adaptive.push(time);
      frameId = window.testVisualFrames.request(collectAdaptive);
    };
    frameId = window.testVisualFrames.request(collectAdaptive);
    const collectNative = time => {
      native.push(time);
      if (time - native[0] < 700) requestAnimationFrame(collectNative);
      else {
        window.testVisualFrames.cancel(frameId);
        resolve({ chromiumFps: fps(native), adaptiveFps: fps(adaptive) });
      }
    };
    requestAnimationFrame(collectNative);
  }));
}

const output = process.env.NOCTURNE_QA_DIR || 'release/qa/electron-refresh-rate';
const profile = resolve(output, 'profile');
await mkdir(profile, { recursive: true });
const env = { ...process.env, NOCTURNE_TEST_PROFILE: profile };
delete env.NOCTURNE_DEV_URL;
delete env.ELECTRON_DEV_URL;
delete env.ELECTRON_RUN_AS_NODE;
const results = [];
let app, page;
try {
  const counts = [sampleFrames(120, 60), sampleFrames(175, 175), sampleFrames(60, 175), sampleFrames(144, null)];
  assert.deepEqual(counts, [60, 175, 60, 144]);
  results.push({ name: 'Redraw cadence follows the cap without dropping frames at the same refresh rate', status: 'PASS', counts });

  app = await _electron.launch({
    executablePath: resolve('node_modules/electron/dist/electron.exe'),
    args: [resolve('electron/main.cjs')],
    env,
  });
  page = await app.firstWindow();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const nativeHz = await app.evaluate(({ BrowserWindow, screen }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.webContents.setBackgroundThrottling(false);
    return screen.getDisplayMatching(win.getBounds()).displayFrequency;
  });
  assert.ok(Number.isFinite(nativeHz) && nativeHz > 0, `Invalid native refresh rate ${nativeHz}`);
  await chooseDefaultInterfaceLanguage(page);
  await page.waitForFunction(() => window.nocturneApp?.startupInteractionReady);
  const openVisualSettings = () => page.evaluate(async () => {
    const { visualFrames } = await import(new URL('src/core/visual-frames.js', document.baseURI).href);
    window.testVisualFrames = visualFrames;
    window.nocturneApp.openSettingsTab('visual');
  });
  const toggle = page.getByRole('switch', { name: 'Адаптировать частоту обновления' });
  const waitForRate = rate => page.waitForFunction(expected => window.testVisualFrames.refreshRate === expected, rate);

  await openVisualSettings();
  assert.equal(await toggle.getAttribute('aria-checked'), 'false');
  await waitForRate(null);
  assert.ok(await page.evaluate(() => window.nocturneApp.getSettingsRegistry().some(setting => setting.key === 'adaptRefreshRate')));
  await toggle.click();
  await waitForRate(nativeHz);
  assert.equal(await toggle.getAttribute('aria-checked'), 'true');
  const nativeLabel = await page.locator('[data-display-refresh-rate]').textContent();
  assert.match(nativeLabel, /\d.*Гц/u);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].showInactive());
  await page.waitForFunction(() => document.visibilityState === 'visible');
  const nativeCadence = await measureCadence(page);
  results.push({ name: 'The Electron switch activates the actual Windows monitor frequency', status: 'PASS', nativeHz, nativeLabel, nativeCadence });

  await app.evaluate(({ BrowserWindow, screen }) => {
    const getDisplay = screen.getDisplayMatching.bind(screen);
    screen.getDisplayMatching = bounds => ({ ...getDisplay(bounds), displayFrequency: 175 });
    BrowserWindow.getAllWindows()[0].emit('move');
  });
  await waitForRate(175);
  assert.match(await page.locator('[data-display-refresh-rate]').textContent(), /175 Гц/u);
  await app.evaluate(({ screen }) => {
    const getDisplay = screen.getDisplayMatching.bind(screen);
    screen.getDisplayMatching = bounds => ({ ...getDisplay(bounds), displayFrequency: 119.88 });
  });
  await waitForRate(119.88);
  assert.match(await page.locator('[data-display-refresh-rate]').textContent(), /119,88 Гц/u);
  const cappedCadence = await measureCadence(page);
  results.push({ name: 'The window updates on monitor moves and frequency-only changes', status: 'PASS', cappedCadence });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide());

  assert.equal(await page.evaluate(async () => (await window.nocturneApp.db.get('settings', 'app')).value.adaptRefreshRate), true);
  await page.reload();
  await page.waitForFunction(() => window.nocturneApp?.startupInteractionReady);
  await openVisualSettings();
  assert.equal(await toggle.getAttribute('aria-checked'), 'true');
  await waitForRate(119.88);
  await toggle.click();
  await waitForRate(null);
  assert.equal(await toggle.getAttribute('aria-checked'), 'false');
  assert.equal(await page.locator('[data-display-refresh-rate]').textContent(), '');
  results.push({ name: 'The setting survives a reload and can be turned off during use', status: 'PASS' });
  console.log(`PASS Electron refresh rate read from Windows: ${nativeHz} Hz`);
} catch (error) {
  results.push({ name: 'Electron refresh rate', status: 'FAIL', error: error.stack });
  await page?.screenshot({ path: resolve(output, 'failure.png'), timeout: 3000 }).catch(() => {});
  console.error(error.stack);
  process.exitCode = 1;
} finally {
  await app?.close();
  await writeFile(resolve(output, 'results.json'), JSON.stringify(results, null, 2));
}
