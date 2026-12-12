import { waitForAsyncCondition } from './qa/wait-for-async-condition.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';

const output = process.env.NOCTURNE_QA_DIR || 'release/qa/luna-startup';
await mkdir(output, { recursive: true });
const port = 5359, url = `http://localhost:${port}`, results = [];
const server = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, PORT: String(port) }, windowsHide: true, stdio: 'ignore' });
let browser;
async function scenario(name, action, options = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, ...options });
  const page = await context.newPage(), errors = [];
  page.setDefaultTimeout(15000); page.on('pageerror', error => errors.push(error.message));
  try {
    await action(page); assert.deepEqual(errors, []);
    results.push({ name, status: 'PASS' }); console.log(`PASS ${name}`);
  } catch (error) {
    await page.screenshot({ path: `${output}/failure-${results.length}.png` }).catch(() => {});
    results.push({ name, status: 'FAIL', error: error.stack, errors }); console.error(`FAIL ${name}: ${error.message}`);
  } finally { await context.close(); }
}
async function welcome(page) {
  await page.goto(url); await page.locator('[data-confirm-language]').click();
  await page.locator('#luna-tutorial[data-step="welcome"] [data-luna-rig-ready="true"]').waitFor({ timeout: 20000 });
}
try {
  for (let i = 0; i < 70; i++) { try { if ((await fetch(url)).ok) break; } catch {} await new Promise(resolve => setTimeout(resolve, 100)); }
  browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-webgl', '--renderer-process-limit=1'] });
  const probe = await browser.newPage();
  const graphics = await probe.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl'), ext = gl?.getExtension('WEBGL_debug_renderer_info');
    const renderer = ext && gl.getParameter(ext.UNMASKED_RENDERER_WEBGL); gl?.getExtension('WEBGL_lose_context')?.loseContext(); return renderer;
  });
  await probe.close(); assert.ok(graphics && !/swiftshader|software|llvmpipe|basic render/i.test(graphics));
  await writeFile(`${output}/graphics.json`, JSON.stringify({ renderer: graphics }));
  await scenario('the first paint has only the backdrop while the scene script loads', async page => {
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    await page.route('**/src/ui/ink-preloader.js', async route => { await pending; await route.continue(); });
    try {
      await page.goto(url, { waitUntil: 'commit' });
      await page.locator('#preloader.ink-preloader-pending').waitFor();
      const initial = await page.locator('#preloader').evaluate(preloader => {
        const bounds = preloader.getBoundingClientRect();
        const copy = [...preloader.querySelectorAll('.ink-preloader-title, .ink-preloader-status')];
        return {
          covered: bounds.left === 0 && bounds.top === 0 && bounds.width === innerWidth && bounds.height === innerHeight,
          opacity: copy.map(element => getComputedStyle(element).opacity),
          canvasHidden: preloader.querySelector('canvas').hidden,
          buttons: preloader.querySelectorAll('button').length,
        };
      });
      assert.deepEqual(initial, { covered: true, opacity: ['0', '0'], canvasHidden: true, buttons: 0 });
      await page.screenshot({ path: `${output}/ink-preloader-before-script.png` });
    } finally { release(); }
    await page.locator('#preloader .ink-preloader-canvas').waitFor();
  });
  await scenario('the preloader forms the props from particles before lifting the quill', async page => {
    await page.addInitScript(() => { HTMLCanvasElement.prototype.transferControlToOffscreen = undefined; });
    const start = Date.UTC(2026, 0, 1, 12);
    await page.clock.install({ time: start });
    await page.clock.pauseAt(start + 1000);
    const response = await page.goto(`${url}/design-lab/nocturne-preloader/index.html`);
    assert.ok(response?.ok(), `Preloader fixture unavailable (HTTP ${response?.status()}). Include design-lab/nocturne-preloader in the test workspace.`);
    await page.locator('.ink-preloader-title-painted').waitFor({ state: 'attached' });
    const scenePixels = () => page.locator('.ink-preloader-canvas').evaluate(canvas => {
      const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
      let lit = 0, glass = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] > 100 && data[i + 2] > 145 && data[i + 3] > 45) lit++;
        if (data[i + 2] < 125 && data[i + 3] >= 240) glass++;
      }
      return { lit, glass };
    });
    assert.deepEqual(await scenePixels(), { lit: 0, glass: 0 }, 'The first animation frame contains only the backdrop');
    await page.clock.runFor(180);
    const gathering = await scenePixels();
    assert.ok(gathering.lit > 20, 'The opening frame shows illuminated particles');
    assert.equal(gathering.glass, 0, 'Particles arrive before the solid props');
    await page.screenshot({ path: `${output}/ink-preloader-gathering.png` });
    await page.clock.runFor(180);
    await page.screenshot({ path: `${output}/ink-preloader-forming.png` });
    await page.clock.runFor(235);
    assert.ok((await scenePixels()).glass > 200, 'The glass has formed by the end of the intro');
    await page.screenshot({ path: `${output}/ink-preloader-formed.png` });
  });
  await scenario('the scene falls back to the page when its rendering worker cannot load', async page => {
    await page.route('**/src/ui/ink-preloader-worker.js', route => route.fulfill({ status: 503, body: 'Unavailable' }));
    await page.goto(url);
    await page.locator('#preloader .ink-preloader-title-painted').waitFor({ state: 'attached' });
    assert.ok(await page.locator('#preloader canvas').evaluate(canvas => Boolean(canvas.getContext('2d'))));
  });
  await scenario('fast startup is opt-in, survives reload and waits for startup services', async page => {
    const appModule = '**/src/main.js*';
    await page.route(appModule, route => route.fulfill({ contentType: 'text/javascript', body: 'export {};' }));
    await page.goto(url);
    await page.evaluate(async () => {
      const { Database } = await import('/src/core/db.js');
      const db = new Database();
      await db.open();
      await db.put('settings', { id: 'interface-language', locale: 'ru', confirmed: true });
      await db.put('settings', { id: 'luna-tutorial', version: 1, status: 'skipped' });
      db.db.close();
    });
    await page.unroute(appModule);
    await page.addInitScript(() => {
      const services = new Promise(resolve => { window.__releaseStartupServices = resolve; });
      const animation = new Promise(resolve => { window.__releaseStartupAnimation = resolve; });
      Object.defineProperty(window, 'nocturneApp', {
        configurable: true,
        set(app) {
          Object.defineProperty(window, 'nocturneApp', { configurable: true, writable: true, value: app });
          document.getElementById('preloader').inkScene.finished = animation;
          const initialize = app.initializeStartupServices.bind(app);
          app.initializeStartupServices = async () => {
            await initialize();
            window.__startupServicesWaiting = true;
            await services;
          };
          const reveal = app.startPreloader.bind(app);
          app.startPreloader = ready => reveal(ready.then(() => { window.__startupPrerequisitesReady = true; }));
        },
      });
    });
    const setting = page.getByRole('switch', { name: 'Ускоренный прелоадер', exact: true });
    const openSettings = async () => {
      await page.locator('#app [data-action="open-settings"]:visible').first().click();
      await page.locator('#settings-overlay .settings-tab[data-settings-tab="misc"]').click();
      await setting.waitFor();
    };
    const releaseServices = async () => {
      await page.waitForFunction(() => window.__startupServicesWaiting);
      assert.equal(await page.locator('#preloader.hidden').count(), 0, 'The cover stays up while startup is still loading');
      await page.evaluate(() => window.__releaseStartupServices());
      await page.waitForFunction(() => window.__startupPrerequisitesReady);
    };

    await page.reload();
    await releaseServices();
    const usingWorker = await page.locator('#preloader canvas').evaluate(canvas => {
      try { canvas.getContext('2d'); return false; }
      catch (error) { return error.name === 'InvalidStateError'; }
    });
    assert.ok(usingWorker, 'The standard browser starts the scene in its own worker');
    assert.equal(await page.locator('#preloader.hidden').count(), 0, 'Standard startup still waits for the animation');
    await page.evaluate(() => window.__releaseStartupAnimation());
    await page.waitForFunction(() => window.nocturneApp.startupInteractionReady);
    await openSettings();
    assert.equal(await setting.getAttribute('aria-checked'), 'false');
    await setting.click();
    await waitForAsyncCondition(page, async () => (await window.nocturneApp.db.get('settings', 'app')).value.fastPreloader === true);

    await page.reload();
    await releaseServices();
    await page.waitForFunction(() => window.nocturneApp.startupInteractionReady);
    assert.equal(await page.locator('#preloader.startup-complete').count(), 1, 'Fast startup completes while the animation is still pending');
    await openSettings();
    assert.equal(await setting.getAttribute('aria-checked'), 'true');
    await page.screenshot({ path: `${output}/fast-preloader-setting.png` });
  });
  await scenario('first preloader waits for the real rig before language choice', async page => {
    let release; const pending = new Promise(resolve => { release = resolve; });
    await page.route('**/luna-rig/assets/manifest.json', async route => { await pending; await route.continue(); });
    try {
      await page.goto(url);
      await page.locator('#preloader .ink-preloader-canvas').waitFor();
      await page.screenshot({ path: `${output}/ink-preloader.png` });
      assert.equal(await page.locator('#preloader button').count(), 0);
      await page.locator('#preloader').evaluate(preloader => preloader.inkScene.finished);
      assert.equal(await page.locator('#preloader.hidden').count(), 0, 'The cover must outlast the animation while Luna is still loading');
      assert.equal(await page.locator('#language-onboarding.active').count(), 0);
      assert.equal(await page.locator('#luna-tutorial').count(), 0);
      release(); await page.locator('#language-onboarding.active').waitFor({ timeout: 20000 });
      const before = await page.evaluate(() => {
        window.__preparedRig = window.nocturneApp.lunaTutorial.preparedMascot.rig;
        return window.__preparedRig.time;
      });
      await page.waitForTimeout(200);
      assert.equal(await page.evaluate(() => window.__preparedRig.time), before, 'A prepared, hidden rig does not keep animating');
      await page.locator('[data-choose-language="uk"]').click(); await page.locator('[data-confirm-language]').click();
      await page.locator('#luna-tutorial[data-step="welcome"]').waitFor();
      assert.equal(await page.locator('#luna-tutorial [data-luna-rig-ready="true"]').count(), 1);
      assert.equal(await page.evaluate(() => window.nocturneApp.lunaTutorial.mascot.rig === window.__preparedRig), true, 'The prepared WebGL rig is reused');
      assert.equal(await page.locator('.luna-mascot img:visible').count(), 0);
      assert.equal(await page.locator('.luna-mascot canvas').isVisible(), true);
      await page.keyboard.press('Escape');
    } finally { release(); }
  });
  await scenario('a static startup remains usable without a canvas context', async page => {
    await page.addInitScript(() => {
      HTMLCanvasElement.prototype.transferControlToOffscreen = undefined;
      const getContext = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (...options) {
        return this.classList.contains('ink-preloader-canvas') ? null : getContext.apply(this, options);
      };
    });
    await page.goto(url);
    await page.locator('#preloader.ink-preloader-pending').waitFor({ state: 'detached' });
    assert.equal(await page.locator('#preloader .ink-preloader-canvas').isVisible(), false);
    assert.equal(await page.locator('#preloader .ink-preloader-title').evaluate(title => getComputedStyle(title).opacity), '1');
    await page.locator('[data-confirm-language]').waitFor();
    assert.equal(await page.locator('#preloader').isVisible(), false);
  }, { reducedMotion: 'reduce' });
  await scenario('larger Luna uses a supersampled drawing buffer', async page => {
    await welcome(page);
    const size = await page.locator('#luna-tutorial canvas').evaluate(canvas => ({ width: canvas.getBoundingClientRect().width, height: canvas.getBoundingClientRect().height, bufferWidth: canvas.width, bufferHeight: canvas.height }));
    assert.ok(size.width >= 232, JSON.stringify(size));
    assert.ok(size.bufferWidth >= size.width * 2 - 1 && size.bufferHeight >= size.height * 2 - 1, JSON.stringify(size));
    await page.screenshot({ path: `${output}/quality-desktop.png` }); await page.keyboard.press('Escape');
  });
  await scenario('left shoe tip follows the left leg when legs move independently', async page => {
    await welcome(page);
    const distance = await page.evaluate(() => {
      const rig = window.nocturneApp.lunaTutorial.mascot.rig;
      rig.setPaused(true); rig.legAngles.left.reset(.025); rig.legAngles.right.reset(-.025); rig.render();
      const part = rig.sprites['boot-tip-left'] || rig.sprites['boot-right'], x = 623, y = 1170;
      const u = (x - part.rect[0]) / part.rect[2], v = (y - part.rect[1]) / part.rect[3], p = part.positions;
      const actual = [p[0] + u * (p[2] - p[0]) + v * (p[4] - p[0]), p[1] + u * (p[3] - p[1]) + v * (p[5] - p[1])];
      const expected = rig.legTransform(x, y, 'left').map((value, index) => value * rig.scale + rig.offset[index]);
      return Math.hypot(actual[0] - expected[0], actual[1] - expected[1]);
    });
    assert.ok(distance < .01, `Shoe fragment is attached to the wrong leg: ${distance}px`);
    await page.screenshot({ path: `${output}/shoe-left.png` }); await page.keyboard.press('Escape');
  });
  await scenario('completed startup does not load a rig again on the next visit', async page => {
    await welcome(page); await page.locator('[data-luna-choice="no"]').click();
    await page.waitForFunction(() => window.nocturneApp.startupInteractionReady);
    let requested = 0;
    page.on('request', request => { if (request.url().includes('/luna-rig/assets/manifest.json')) requested++; });
    await page.reload(); await page.waitForFunction(() => window.nocturneApp?.startupInteractionReady);
    assert.equal(requested, 0); assert.equal(await page.locator('.luna-preparation, #luna-tutorial, #language-onboarding').count(), 0);
  });
  await scenario('failed first load uses a static fallback and permits editing', async page => {
    await page.route('**/luna-rig/assets/manifest.json', route => route.fulfill({ status: 503, body: 'unavailable' }));
    await page.goto(url); await page.locator('[data-confirm-language]').waitFor();
    await page.waitForFunction(() => getComputedStyle(document.getElementById('preloader')).visibility === 'hidden');
    await page.locator('[data-confirm-language]').click();
    await page.locator('#luna-tutorial [data-luna-degraded="true"]').waitFor();
    assert.equal(await page.locator('#luna-tutorial .luna-fallback').isVisible(), true);
    await page.locator('[data-luna-choice="no"]').click();
    await page.waitForFunction(() => window.nocturneApp.startupInteractionReady);
    const text = await page.evaluate(async () => {
      const a = window.nocturneApp;
      await a.createDoc(a.defaultFolderId(), 'Fallback editor');
      a.nocturneEditor.get('primary').commands.insertContent('WebGL fallback still saves text.');
      await a.saveDocById(a.getFocusedDoc().id, { silent: true });
      return (await a.db.get('docs', a.getFocusedDoc().id)).ast.blocks.map(block => block.html).join('');
    });
    assert.match(text, /WebGL fallback still saves text/);
  });
  await scenario('larger mobile Luna renders at retina resolution', async page => {
    await welcome(page);
    const size = await page.locator('#luna-tutorial canvas').evaluate(canvas => {
      const box = canvas.getBoundingClientRect(); return { width: box.width, right: box.right, bottom: box.bottom, buffer: canvas.width };
    });
    assert.ok(size.width >= 104 && size.right < 390 && size.bottom < 844, JSON.stringify(size));
    assert.ok(size.buffer >= size.width * 3 - 1, JSON.stringify(size));
    await page.screenshot({ path: `${output}/quality-mobile.png` }); await page.keyboard.press('Escape');
  }, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
} finally {
  await browser?.close(); server.kill(); await writeFile(`${output}/results.json`, JSON.stringify(results, null, 2));
}
if (results.some(result => result.status === 'FAIL')) process.exitCode = 1;
