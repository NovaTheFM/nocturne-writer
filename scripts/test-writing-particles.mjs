import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { chooseDefaultInterfaceLanguage } from './qa/first-run-language.mjs';
import { availablePort, killOwnedProcess } from './qa/runner.mjs';

const output = process.env.NOCTURNE_QA_DIR || 'release/qa/writing-particles';
await mkdir(output, { recursive: true });
const port = await availablePort();
const url = `http://localhost:${port}/`;
const server = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, PORT: String(port) }, windowsHide: true, stdio: 'ignore' });
const results = [];
let browser, page;

async function observeParticles(selector = '.writing-particle-letter') {
  await page.evaluate(selector => {
    window.particleEvidence = new Promise(resolve => {
      const start = performance.now();
      const editor = document.querySelector('.page-content-prosemirror');
      const typing = selector === '.writing-particle-letter';
      let inputAt;
      const onInput = () => { inputAt = performance.now(); };
      if (typing) editor.addEventListener('input', onInput, { once: true });
      const inkProbe = document.createElement('canvas').getContext('2d');
      inkProbe.fillStyle = getComputedStyle(editor.querySelector('p:last-child')).color;
      inkProbe.fillRect(0, 0, 1, 1);
      const ink = inkProbe.getImageData(0, 0, 1, 1).data;
      const evidence = { concurrent: 0, inkGlyphs: 0, painted: false, solidInk: false, firstParticlesMs: null, firstInkMs: null, canvasBlocks: 0 };
      let lastSample = -Infinity;
      const inspect = now => {
        const letters = [...document.querySelectorAll(selector)];
        evidence.concurrent = Math.max(evidence.concurrent, letters.length);
        evidence.inkGlyphs = Math.max(evidence.inkGlyphs, CSS.highlights.get('nocturne-writing-particles')?.size || 0);
        if (letters.length && now - lastSample >= 10 && (!evidence.painted || (typing && (!evidence.solidInk || evidence.firstParticlesMs === null)))) {
          lastSample = now;
          const elapsed = inputAt === undefined ? null : performance.now() - inputAt;
          for (const letter of letters) {
            const pixels = letter.getContext('2d').getImageData(0, 0, letter.width, letter.height).data;
            for (let i = 0; i < pixels.length; i += 4) {
              if (pixels[i + 3] <= 30) continue;
              evidence.painted = true;
              const difference = Math.max(Math.abs(pixels[i] - ink[0]), Math.abs(pixels[i + 1] - ink[1]), Math.abs(pixels[i + 2] - ink[2]));
              if (difference >= 18) evidence.firstParticlesMs ??= elapsed;
              if (pixels[i + 3] > 115 && difference <= 3) {
                evidence.solidInk = true;
                evidence.firstInkMs ??= elapsed;
              }
            }
          }
        }
        if (letters.length) evidence.canvasBlocks = Math.max(evidence.canvasBlocks, CSS.highlights.get('nocturne-canvas-ink')?.size || 0);
        if (now - start < 680) requestAnimationFrame(inspect);
        else {
          editor.removeEventListener('input', onInput);
          resolve(evidence);
        }
      };
      requestAnimationFrame(inspect);
    });
  }, selector);
}

async function checkShatter(key, paragraph, remaining, count) {
  await observeParticles('.writing-particle-shatter');
  await page.keyboard.press(key);
  const evidence = await page.evaluate(() => window.particleEvidence);
  assert.equal(await paragraph.textContent(), remaining);
  assert.equal(evidence.concurrent, count, JSON.stringify(evidence));
  assert.equal(evidence.painted, count > 0, JSON.stringify(evidence));
  assert.equal(evidence.inkGlyphs, 0, JSON.stringify(evidence));
  assert.equal(await page.locator('.writing-particle-shatter').count(), 0);
  return evidence;
}

async function selectParagraphText(paragraph, start, end = start) {
  await paragraph.evaluate((element, { start, end }) => {
    const editor = window.nocturneApp.nocturneEditor.get('primary');
    const textStart = editor.view.posAtDOM(element, 0);
    editor.commands.setTextSelection({ from: textStart + start, to: textStart + end });
  }, { start, end });
}

try {
  for (let i = 0; i < 45; i++) {
    if (await fetch(url).then(response => response.ok).catch(() => false)) break;
    await delay(100);
  }
  browser = await chromium.launch({ channel: process.env.NOCTURNE_BROWSER_CHANNEL || 'chrome', headless: true });
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(20_000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(url);
  await chooseDefaultInterfaceLanguage(page);
  await page.waitForFunction(() => window.nocturneApp?.startupInteractionReady);
  assert.deepEqual(errors, []);
  results.push({ name: 'Startup completes with the full preloader and no page errors', status: 'PASS' });
  await page.evaluate(async () => {
    const app = window.nocturneApp;
    await app.createDoc(app.defaultFolderId(), 'Проверка анимации');
    app.nocturneEditor.get('primary').commands.setContent('<p>Первая строка остаётся на холсте.</p><p></p>');
    app.openSettingsTab('focus');
  });
  const picker = page.locator('#settings-overlay [data-setting-select="writingAnimation"]');
  await picker.locator('[data-setting-select-toggle]').click();
  await picker.getByRole('option', { name: 'Буквы из частиц' }).click();
  assert.match(await picker.locator('[data-setting-select-toggle]').textContent(), /Буквы из частиц/u);
  await page.locator('[data-action="close-settings"]').click();
  await page.emulateMedia({ reducedMotion: 'no-preference' });

  const manuscript = page.locator('.page-content-prosemirror[data-pane-id="primary"]');
  const paragraph = manuscript.locator('p').last();
  await paragraph.click();
  await manuscript.evaluate(editor => {
    window.firstTypedFrame = new Promise(resolve => {
      editor.addEventListener('input', () => {
        const enteredAt = performance.now();
        requestAnimationFrame(() => {
          const afterInputMs = performance.now() - enteredAt;
          const paragraph = editor.lastElementChild;
          const inkGlyphs = CSS.highlights.get('nocturne-writing-particles')?.size || 0;
          const base = getComputedStyle(paragraph, '::highlight(nocturne-writing-particles)').color;
          resolve({ text: paragraph.textContent, inkGlyphs, base, afterInputMs });
        });
      }, { once: true });
    });
  });
  await observeParticles();
  await page.keyboard.type('Nocturne', { delay: 20 });
  await page.screenshot({ path: resolve(output, 'letters-in-motion.png') });
  const firstTypedFrame = await page.evaluate(() => window.firstTypedFrame);
  assert.match(firstTypedFrame.text, /^N/u);
  assert.ok(firstTypedFrame.inkGlyphs >= 1, JSON.stringify(firstTypedFrame));
  assert.equal(firstTypedFrame.base, 'rgba(0, 0, 0, 0)');
  const normal = await page.evaluate(() => window.particleEvidence);
  assert.ok(normal.concurrent >= 2 && normal.inkGlyphs >= 2 && normal.painted && normal.solidInk, JSON.stringify(normal));
  assert.ok(normal.firstParticlesMs !== null && normal.firstInkMs !== null && normal.firstParticlesMs < normal.firstInkMs
    && normal.firstInkMs >= 166 && normal.firstInkMs < 320, JSON.stringify(normal));
  assert.equal(await manuscript.locator('p').last().textContent(), 'Nocturne');
  // Each glyph starts its own 320 ms animation, including the last input event.
  await page.locator('.writing-particle-letter').first().waitFor({ state: 'detached', timeout: 650 });
  assert.equal(await page.locator('.writing-particle-letter').count(), 0);
  results.push({ name: 'Particles draw first and give way to visible ink during fast typing', status: 'PASS', firstTypedFrame, normal });

  const backward = await checkShatter('Backspace', paragraph, 'Nocturn', 1);
  await selectParagraphText(paragraph, 0);
  const forward = await checkShatter('Delete', paragraph, 'octurn', 1);
  await selectParagraphText(paragraph, 0, 2);
  const selected = await checkShatter('Delete', paragraph, 'turn', 2);
  await selectParagraphText(paragraph, 4);
  await checkShatter('Delete', paragraph, 'turn', 0);
  results.push({ name: 'Backspace, Delete, and selection removal draw particles for exactly the deleted letters', status: 'PASS', backward, forward, selected });

  await page.evaluate(async () => {
    const app = window.nocturneApp;
    Object.assign(app.state.settings, { experimentalRustWritingEngine: true, experimentalCanvasManuscript: true, autoPaginate: true, writerSyntax: false });
    await app.syncRustWritingEngine();
    await document.fonts.ready;
    app.applySettings();
    const editor = app.nocturneEditor.get('primary');
    editor.commands.setContent('<p>Первая строка остаётся на холсте.</p><p>Nocturne</p>');
    editor.commands.focus('end');
    app.nocturneEditor.flushVisualPages('primary');
  });
  const canvas = page.locator('.visual-page-shell[data-pane-id="primary"] > .canvas-manuscript');
  await canvas.waitFor({ state: 'visible' });
  await page.keyboard.press('End');
  await observeParticles();
  await page.keyboard.insertText(' Луна');
  const rustCanvas = await page.evaluate(() => window.particleEvidence);
  assert.ok(rustCanvas.concurrent >= 2 && rustCanvas.painted && rustCanvas.solidInk && rustCanvas.canvasBlocks >= 1, JSON.stringify(rustCanvas));
  await canvas.waitFor({ state: 'visible' });
  assert.equal(await manuscript.locator('p').last().textContent(), 'Nocturne Луна');
  results.push({ name: 'Particle letters work with Rust, Canvas, pagination, and committed text input', status: 'PASS', rustCanvas });

  const canvasDeletion = await checkShatter('Backspace', paragraph, 'Nocturne Лун', 1);
  assert.ok(canvasDeletion.canvasBlocks >= 1, JSON.stringify(canvasDeletion));
  results.push({ name: 'A deleted letter scatters with Rust and Canvas active', status: 'PASS', canvasDeletion });

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.keyboard.insertText('!');
  assert.equal(await page.locator('.writing-particle-letter').count(), 0);
  assert.equal(await manuscript.locator('p').last().textContent(), 'Nocturne Лун!');
  await checkShatter('Backspace', paragraph, 'Nocturne Лун', 0);
  assert.equal(await page.evaluate(async () => (await window.nocturneApp.db.get('settings', 'app')).value.writingAnimation), 'particles');
  results.push({ name: 'The choice persists and respects reduced motion', status: 'PASS' });

  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto(`${url}design-lab/nocturne-preloader/status-wave.html`);
  await page.waitForURL('**/nocturne-preloader/index.html?status=wave');
  await page.locator('.ink-preloader-status.painted').waitFor({ state: 'attached' });
  await page.locator('.ink-preloader-replay.ready').waitFor({ state: 'visible' });
  assert.deepEqual(errors, []);
  results.push({ name: 'The preserved preloader effect still plays to completion', status: 'PASS' });

  const localPreview = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const localErrors = [];
  localPreview.on('pageerror', error => localErrors.push(error.message));
  await localPreview.addInitScript(() => { HTMLCanvasElement.prototype.transferControlToOffscreen = undefined; });
  await localPreview.goto(`${url}design-lab/nocturne-preloader/index.html`);
  await localPreview.locator('.ink-preloader-status.painted').waitFor({ state: 'attached' });
  await localPreview.locator('.ink-preloader-replay.ready').waitFor({ state: 'visible' });
  assert.deepEqual(localErrors, []);
  results.push({ name: 'The full preloader plays to completion when canvas drawing stays in the main thread', status: 'PASS' });
  console.log('PASS particle letters in DOM and Rust + Canvas');
} catch (error) {
  results.push({ name: 'Typing animation', status: 'FAIL', error: error.stack });
  await page?.screenshot({ path: resolve(output, 'failure.png'), timeout: 3000 }).catch(() => {});
  console.error(error.stack);
  process.exitCode = 1;
} finally {
  await browser?.close();
  killOwnedProcess(server);
  await writeFile(resolve(output, 'results.json'), JSON.stringify(results, null, 2));
}
