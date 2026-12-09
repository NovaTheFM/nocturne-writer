import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { chooseDefaultInterfaceLanguage } from './qa/first-run-language.mjs';
import { availablePort, killOwnedProcess } from './qa/runner.mjs';

const output = resolve(process.env.NOCTURNE_QA_DIR || 'release/qa/night-sky');
const port = await availablePort(), url = `http://localhost:${port}/`;
const server = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, PORT: String(port) }, windowsHide: true, stdio: 'ignore' });
const results = [], errors = [];
let browser, page, scenario;

try {
  await mkdir(output, { recursive: true });
  for (let i = 0; i < 60; i++) {
    if (await fetch(url).then(response => response.ok).catch(() => false)) break;
    await delay(100);
  }
  browser = await chromium.launch({ headless: true });
  page = await browser.newPage({ viewport: { width: 1400, height: 920 }, reducedMotion: 'reduce' });
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(url);
  await chooseDefaultInterfaceLanguage(page);
  await page.waitForFunction(() => window.nocturneApp?.startupInteractionReady);
  const sky = page.locator('.night-sky');
  const settings = page.locator('#settings-overlay');
  const control = key => settings.locator(`[data-setting="${key}"]`);
  const open = tab => page.evaluate(value => window.nocturneApp.openSettingsTab(value), tab);

  scenario = 'Default sky uses the bundled assets and keeps independent star and layer motion';
  await page.locator('.app-shell.night-sky-enabled').waitFor();
  assert.ok(await sky.isVisible());
  const assetSizes = await page.evaluate(() => window.nocturneApp.nightSky.images.map(image => image.naturalWidth));
  assert.deepEqual(assetSizes, [2720, 2720, 2720, 500]);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.waitForFunction(() => window.nocturneApp.nightSky.parallax);
  await page.mouse.move(1100, 480);
  await page.waitForFunction(() => Math.abs(window.nocturneApp.nightSky.offsets[0]) > .5);
  const shifts = await page.evaluate(() => window.nocturneApp.nightSky.offsets);
  assert.ok(Math.abs(shifts[2]) > Math.abs(shifts[1]) && Math.abs(shifts[1]) > Math.abs(shifts[0]));
  await open('background');
  assert.equal(await control('nightSkyEnabled').getAttribute('aria-checked'), 'true');
  assert.equal(await control('nightSkyBlur').isDisabled(), true);
  await control('nightSkyParallax').click();
  assert.deepEqual(await page.evaluate(() => {
    const sky = window.nocturneApp.nightSky;
    return [sky.parallax, sky.moving, sky.settings.nightSkyStars];
  }), [false, true, true]);
  await page.evaluate(() => window.nocturneApp.nightSky.shoot());
  await page.waitForFunction(() => window.nocturneApp.nightSky.meteor);
  await control('nightSkyStars').click();
  assert.equal(await page.evaluate(() => window.nocturneApp.nightSky.meteor), null);
  results.push({ name: scenario, status: 'PASS', assetSizes, shifts });

  scenario = 'Settings have no horizontal bar during rapid navigation; blur follows window material';
  const scroll = await page.evaluate(async () => {
    const app = window.nocturneApp, body = document.querySelector('.settings-body');
    const samples = [];
    for (const tab of ['visual', 'background', 'editor', 'visual', 'background']) {
      app.openSettingsTab(tab);
      for (let frame = 0; frame < 3; frame++) {
        await new Promise(requestAnimationFrame);
        samples.push([getComputedStyle(body).overflowX, body.offsetHeight - body.clientHeight, body.scrollLeft]);
      }
    }
    return samples;
  });
  assert.ok(scroll.every(([overflow, bar, offset]) => overflow === 'hidden' && bar <= 1 && offset === 0), JSON.stringify(scroll));
  await open('visual');
  await control('windowMaterial').click();
  await open('background');
  assert.equal(await control('nightSkyBlur').isEnabled(), true);
  await control('nightSkyBlur').click();
  await page.waitForFunction(() => window.nocturneApp.nightSky.blur === 8);
  await control('nightSkyBlurStrength').evaluate(input => { input.value = 14; input.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.waitForFunction(() => window.nocturneApp.nightSky.blur === 14);
  await open('visual');
  await control('windowMaterial').click();
  await open('background');
  assert.equal(await control('nightSkyBlur').isDisabled(), true);
  assert.equal(await control('nightSkyBlur').getAttribute('aria-checked'), 'false');
  results.push({ name: scenario, status: 'PASS', scroll });

  scenario = 'Theme and accent tint all layers, and user controls persist';
  const filters = await page.evaluate(() => {
    const app = window.nocturneApp;
    const themes = ['nocturne', 'adaptive', 'blazing', 'midnight', 'paper', 'matrix', 'lavender', 'crimson'];
    const values = themes.map(theme => {
      app.state.settings.theme = theme;
      app.applySettings();
      return app.nightSky.filter;
    });
    app.state.settings.accent = '#42D99A';
    app.applySettings();
    return [...values, app.nightSky.filter];
  });
  assert.equal(new Set(filters).size, filters.length);
  await control('nightSkyOpacity').evaluate(input => { input.value = 61; input.dispatchEvent(new Event('input', { bubbles: true })); });
  await control('nightSkyEnabled').click();
  await sky.waitFor({ state: 'hidden' });
  await page.waitForFunction(async () => {
    const { value } = await window.nocturneApp.db.get('settings', 'app');
    return value.nightSkyOpacity === 61 && value.nightSkyEnabled === false;
  });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.reload();
  await page.waitForFunction(() => window.nocturneApp?.startupInteractionReady);
  await open('background');
  assert.equal(await control('nightSkyOpacity').inputValue(), '61');
  assert.equal(await control('nightSkyParallax').getAttribute('aria-checked'), 'false');
  assert.equal(await control('nightSkyStars').getAttribute('aria-checked'), 'false');
  assert.ok(await sky.isHidden());
  assert.deepEqual(errors, []);
  results.push({ name: scenario, status: 'PASS', filters });
} catch (error) {
  results.push({ name: scenario || 'Startup', status: 'FAIL', error: error.stack });
  await page?.screenshot({ path: resolve(output, 'failure.png') }).catch(() => {});
  console.error(error);
  process.exitCode = 1;
} finally {
  await writeFile(resolve(output, 'results.json'), JSON.stringify({ results, errors }, null, 2));
  await browser?.close();
  killOwnedProcess(server);
}
