import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { chooseDefaultInterfaceLanguage } from './qa/first-run-language.mjs';
import { availablePort, killOwnedProcess } from './qa/runner.mjs';

const output = resolve(process.env.NOCTURNE_QA_DIR || 'release/qa/theme-colors');
await mkdir(output, { recursive: true });
const port = await availablePort();
const url = `http://localhost:${port}/`;
const server = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, PORT: String(port) }, windowsHide: true, stdio: 'ignore' });
const results = [];
let browser;

try {
  for (let attempt = 0; attempt < 60; attempt++) {
    if (await fetch(url).then(response => response.ok).catch(() => false)) break;
    await delay(100);
  }
  browser = await chromium.launch({ headless: true, channel: process.env.NOCTURNE_BROWSER_CHANNEL || 'chrome' });
  const page = await browser.newPage({ viewport: { width: 1120, height: 760 }, reducedMotion: 'reduce' });
  await page.goto(url);
  await chooseDefaultInterfaceLanguage(page);
  await page.waitForFunction(() => window.nocturneApp?.startupInteractionReady);
  await page.evaluate(() => window.nocturneApp.openSettingsTab('visual'));
  await page.locator('#settings-overlay.active .settings-modal').waitFor();
  const checks = new Map(['solid', 'material'].map(mode => [mode, []]));
  for (const theme of ['nocturne', 'adaptive', 'blazing', 'midnight', 'paper', 'matrix', 'lavender', 'crimson']) {
    for (const material of [false, true]) {
      const readColors = async accent => page.evaluate(async ({ theme, material, accent }) => {
        const app = window.nocturneApp;
        Object.assign(app.state.settings, { theme, windowMaterial: material, accent });
        app.applySettings();
        const dialogElement = document.querySelector('.settings-modal');
        await new Promise(resolve => requestAnimationFrame(resolve));
        const transitions = [document.body, dialogElement].flatMap(element => element.getAnimations());
        await Promise.allSettled(transitions.map(animation => animation.finished));
        const body = getComputedStyle(document.body);
        const dialog = getComputedStyle(dialogElement);
        const sidebar = document.querySelector('.settings-sidebar');
        const canvas = document.createElement('canvas').getContext('2d');
        const srgb = value => {
          canvas.fillStyle = '#000';
          canvas.fillStyle = value;
          canvas.clearRect(0, 0, 1, 1);
          canvas.fillRect(0, 0, 1, 1);
          return [...canvas.getImageData(0, 0, 1, 1).data];
        };
        return {
          dialog: srgb(dialog.backgroundColor), thumb: srgb(getComputedStyle(sidebar, '::-webkit-scrollbar-thumb').backgroundColor),
          nightSky: document.querySelector('.app-shell').classList.contains('night-sky-enabled'),
          buttonAccent: srgb(body.getPropertyValue('--accent')), ink: srgb(body.color), page: srgb(body.backgroundColor),
          selection: srgb(body.getPropertyValue('--line-highlight')), scheme: body.colorScheme,
          border: srgb(body.getPropertyValue('--popover-border')), accentText: srgb(body.getPropertyValue('--accent-hover')),
        };
      }, { theme, material, accent });
      const colors = await readColors('#398DB4');
      const secondAccent = await readColors('#E5A11B');
      const mode = material ? 'material' : 'solid';
      assert.deepEqual(colors.buttonAccent, [57, 141, 180, 255]);
      assert.ok(colors.thumb[3] > 0 && colors.selection[3] > 0);
      assert.ok(colors.dialog.slice(0, 3).every((channel, index) => Math.abs(channel - colors.page[index]) <= 2), JSON.stringify({ theme, mode, colors }));
      const dialogAlpha = material ? (colors.nightSky ? 153 : 222) : 255;
      assert.ok(Math.abs(colors.dialog[3] - dialogAlpha) <= 1, JSON.stringify({ theme, mode, colors }));
      assert.equal(colors.scheme, theme === 'paper' ? 'light' : 'dark');
      assert.notDeepEqual(secondAccent.selection, colors.selection);
      assert.notDeepEqual(secondAccent.accentText, colors.accentText);
      for (const role of ['dialog', 'thumb', 'ink', 'page', 'border']) {
        if (theme === 'adaptive') assert.notDeepEqual(secondAccent[role], colors[role], role);
        else assert.deepEqual(secondAccent[role], colors[role], `${theme}: ${role}`);
      }
      checks.get(mode).push(colors);
      if (material) await page.screenshot({ path: resolve(output, `${theme}.png`), animations: 'disabled' });
    }
    results.push({ name: theme, status: 'PASS' });
  }
  for (const colors of checks.values()) {
    assert.equal(new Set(colors.map(value => String(value.thumb))).size, 8);
    assert.equal(new Set(colors.map(value => String(value.dialog))).size, 8);
    assert.equal(new Set(colors.filter(value => value.scheme === 'dark').map(value => String(value.selection))).size, 1);
  }
} catch (error) {
  results.push({ name: 'Theme color consistency', status: 'FAIL', error: error.stack });
  console.error(error.stack);
  process.exitCode = 1;
} finally {
  await browser?.close();
  killOwnedProcess(server);
  await writeFile(resolve(output, 'results.json'), JSON.stringify(results, null, 2));
}
