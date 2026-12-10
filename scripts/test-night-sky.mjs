import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron, chromium } from 'playwright';
import { chooseDefaultInterfaceLanguage } from './qa/first-run-language.mjs';
import { availablePort, killOwnedProcess } from './qa/runner.mjs';

const native = process.argv.includes('--electron');
const output = resolve(process.env.NOCTURNE_QA_DIR || 'release/qa/night-sky');
const results = [], errors = [];
let browser, electron, server, page, scenario;

try {
  await mkdir(output, { recursive: true });
  if (native) {
    const env = { ...process.env, NOCTURNE_TEST_PROFILE: await mkdtemp(resolve(output, 'profile-')) };
    delete env.NOCTURNE_DEV_URL;
    delete env.ELECTRON_DEV_URL;
    delete env.ELECTRON_RUN_AS_NODE;
    electron = await _electron.launch({ args: ['electron/main.cjs'], executablePath: resolve('node_modules/electron/dist/electron.exe'), env });
    page = await electron.firstWindow();
    await electron.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      window.setContentSize(1400, 920);
      window.showInactive();
    });
    await page.emulateMedia({ reducedMotion: 'reduce' });
  } else {
    const port = await availablePort(), url = `http://localhost:${port}/`;
    server = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, PORT: String(port) }, windowsHide: true, stdio: 'ignore' });
    for (let i = 0; i < 60; i++) {
      if (await fetch(url).then(response => response.ok).catch(() => false)) break;
      await delay(100);
    }
    browser = await chromium.launch({ headless: true });
    page = await browser.newPage({ viewport: { width: 1400, height: 920 }, reducedMotion: 'reduce' });
    await page.goto(url);
  }
  page.on('pageerror', error => errors.push(error.message));
  await chooseDefaultInterfaceLanguage(page);
  await page.waitForFunction(() => window.nocturneApp?.startupInteractionReady);
  if (native) await page.locator('#whats-new-overlay [data-action="close-whats-new"]').click();
  const sky = page.locator('.night-sky');
  const settings = page.locator('#settings-overlay');
  const control = key => settings.locator(`[data-setting="${key}"]`);
  const open = tab => page.evaluate(value => window.nocturneApp.openSettingsTab(value), tab);

  scenario = 'Default sky uses the bundled assets and keeps independent star and layer motion';
  await page.locator('.app-shell.night-sky-enabled').waitFor();
  assert.ok(await sky.isVisible());
  const assetSizes = await page.evaluate(() => window.nocturneApp.nightSky.images.map(image => image.naturalWidth));
  assert.deepEqual(assetSizes, [2720, 2720, 2720, 500]);
  const textures = await page.evaluate(() => window.nocturneApp.nightSky.plates.map(plate =>
    [plate.width, plate.height, parseFloat(plate.style.width), parseFloat(plate.style.height)]));
  assert.ok(textures.every(([width, height, cssWidth, cssHeight]) => width >= cssWidth && height >= cssHeight), JSON.stringify(textures));
  const skyDetail = await page.evaluate(() => {
    const sky = window.nocturneApp.nightSky, plate = sky.plates[0], context = plate.getContext('2d');
    const upperSky = [.15, .23, .32, .4].map(y => {
      const data = context.getImageData(0, Math.floor(y * plate.height), plate.width, 1).data;
      const light = Array.from({ length: plate.width }, (_, x) => data[x * 4 + 2]);
      return Math.max(...light) - Math.min(...light);
    });
    const moon = sky.moon.getBoundingClientRect(), shell = sky.shell.getBoundingClientRect();
    const toolbar = sky.shell.querySelector('.toolbar').getBoundingClientRect();
    return { upperSky, stars: sky.stars.length + sky.steadyStars.length, starsTop: sky.starLayer.getBoundingClientRect().top,
      moonTop: moon.top, toolbar: toolbar.bottom, right: shell.right - moon.right, bottom: shell.bottom - moon.bottom };
  });
  assert.ok(skyDetail.upperSky.every(contrast => contrast <= 2), JSON.stringify(skyDetail));
  assert.ok(skyDetail.starsTop > skyDetail.toolbar + 30, JSON.stringify(skyDetail));
  assert.ok(skyDetail.stars >= 140 && skyDetail.moonTop >= skyDetail.toolbar + 10 && skyDetail.right >= 10 && skyDetail.bottom >= 10, JSON.stringify(skyDetail));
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
  const profiles = ['glow', 'flicker', 'flare', 'sleeper'];
  await page.waitForFunction(types => types.every(type => window.nocturneApp.nightSky.stars.some(star =>
    star.node.dataset.profile === type && star.animation)), profiles);
  const pulses = await page.evaluate(types => {
    const { stars } = window.nocturneApp.nightSky;
    return types.map(type => {
      const star = stars.find(star => star.node.dataset.profile === type && star.animation);
      return { type, duration: star.animation.effect.getTiming().duration,
        points: star.animation.effect.getKeyframes().map(frame => Number(frame.opacity)),
        pause: star.nextPulse - star.animation.startTime - star.animation.effect.getTiming().duration };
    });
  }, profiles);
  assert.ok(new Set(pulses.map(pulse => pulse.points.length)).size >= 3, JSON.stringify(pulses));
  const sleeper = pulses.find(pulse => pulse.type === 'sleeper');
  assert.ok(sleeper.points.at(-1) < .03 && Math.max(...sleeper.points) > .65 && sleeper.pause > 8500, JSON.stringify(sleeper));
  await page.evaluate(() => window.nocturneApp.nightSky.shoot());
  await page.waitForFunction(() => window.nocturneApp.nightSky.meteor);
  await control('nightSkyStars').click();
  assert.equal(await page.evaluate(() => window.nocturneApp.nightSky.meteor), null);
  results.push({ name: scenario, status: 'PASS', assetSizes, textures, skyDetail, shifts, pulses });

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
  await settings.locator('[data-action="close-settings"]').click();
  const stripe = await page.evaluate(() => {
    const sidebar = document.querySelector('.sidebar').getBoundingClientRect();
    const x = sidebar.left + 92, y = sidebar.bottom - 220;
    const test = document.createElement('i');
    test.id = 'night-sky-blur-probe';
    test.style.cssText = `position:absolute;left:${x - 35}px;top:${y - 36}px;width:150px;height:90px;background:repeating-linear-gradient(90deg,white 0 4px,#111 4px 8px)`;
    document.querySelector('.night-sky').append(test);
    return { x, y, width: 70, height: 14 };
  });
  await page.waitForTimeout(420);
  const blurred = await page.screenshot({ clip: stripe });
  await page.locator('.sidebar').evaluate(sidebar => {
    sidebar.style.setProperty('backdrop-filter', 'none', 'important');
    sidebar.style.setProperty('-webkit-backdrop-filter', 'none', 'important');
  });
  const sharp = await page.screenshot({ clip: stripe });
  const contrast = await page.evaluate(async images => Promise.all(images.map(async base64 => {
    const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes]));
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height), ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, 0, 0);
    const data = ctx.getImageData(0, Math.floor(bitmap.height / 2), bitmap.width, 1).data;
    const channels = Array.from({ length: bitmap.width }, (_, index) => data[index * 4]);
    return Math.max(...channels) - Math.min(...channels);
  })), [blurred, sharp].map(image => image.toString('base64')));
  assert.ok(contrast[1] > 45 && contrast[0] < contrast[1] * .25, JSON.stringify(contrast));
  await page.evaluate(() => {
    const sidebar = document.querySelector('.sidebar');
    sidebar.style.removeProperty('backdrop-filter');
    sidebar.style.removeProperty('-webkit-backdrop-filter');
    document.getElementById('night-sky-blur-probe').remove();
  });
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
  results.push({ name: scenario, status: 'PASS', scroll, contrast });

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
  await electron?.close();
  killOwnedProcess(server);
}
