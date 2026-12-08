import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { estimateBrowserRefreshRate } from '../src/platform/browser-refresh-rate.js';
import { dismissDefaultTutorial } from './qa/first-run-language.mjs';
import { availablePort, killOwnedProcess } from './qa/runner.mjs';

const output = process.env.NOCTURNE_QA_DIR || 'release/qa/browser-refresh-rate';
await mkdir(output, { recursive: true });
const results = [];
let server, browser, page;
try {
  const measured120 = Array.from({ length: 36 }, (_, i) => i % 6 === 0 ? 1000 / 60 : [8.3, 8.4, 8.3][i % 3]);
  assert.equal(estimateBrowserRefreshRate(measured120), 120);
  assert.equal(estimateBrowserRefreshRate(Array(36).fill(1000 / 60)), 60);
  assert.equal(estimateBrowserRefreshRate(Array.from({ length: 36 }, (_, i) => 2 + i)), null);
  results.push({ name: 'Browser estimate ignores occasional missed frames and rejects unstable samples', status: 'PASS' });

  let url = process.env.NOCTURNE_REFRESH_TEST_URL;
  if (!url) {
    const port = await availablePort();
    url = `http://localhost:${port}/index.html`;
    server = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, PORT: String(port) }, windowsHide: true, stdio: 'ignore' });
    for (let i = 0; i < 45; i++) {
      if (await fetch(url).then(response => response.ok).catch(() => false)) break;
      await delay(100);
    }
  }
  browser = await chromium.launch({ headless: true, channel: process.env.NOCTURNE_BROWSER_CHANNEL || 'chrome' });
  page = await browser.newPage({ viewport: { width: 1600, height: 950 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(15_000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(url);
  assert.equal(await page.evaluate(() => typeof window.nocturneElectron), 'undefined');
  await page.locator('[data-choose-language="en"]').click({ timeout: 30_000 });
  await page.locator('[data-confirm-language]').click();
  await dismissDefaultTutorial(page);
  await page.waitForFunction(() => window.nocturneApp?.startupInteractionReady);

  const openSettings = tab => page.evaluate(value => window.nocturneApp.openSettingsTab(value), tab);
  const setting = page.getByRole('switch', { name: 'Match monitor refresh rate' });
  const readEstimate = async () => {
    const rate = setting.locator('xpath=../..').locator('[data-display-refresh-rate]');
    await page.waitForFunction(() => /≈\s*\d+ FPS/u.test(document.querySelector('#settings-overlay [data-display-refresh-rate]')?.textContent || ''));
    return rate.textContent();
  };
  await openSettings('search');
  await page.locator('#settings-search-field').fill('match');
  assert.equal(await setting.getAttribute('aria-checked'), 'false');
  await setting.click();
  const searchedRate = await readEstimate();
  results.push({ name: 'Searching for match finds the switch and shows the measured browser FPS', status: 'PASS', url, searchedRate });

  await page.reload();
  await page.waitForFunction(() => window.nocturneApp?.startupInteractionReady);
  await openSettings('visual');
  assert.equal(await setting.getAttribute('aria-checked'), 'true');
  const appearanceRate = await readEstimate();
  await setting.click();
  assert.equal(await setting.getAttribute('aria-checked'), 'false');
  assert.equal(await page.locator('#settings-overlay [data-display-refresh-rate]').textContent(), '');
  assert.deepEqual(errors, []);
  results.push({ name: 'The enabled setting persists across reload and can be switched off in Appearance and interface', status: 'PASS', appearanceRate });
  console.log(`PASS Browser refresh rate at ${url}: ${searchedRate.trim()}`);
} catch (error) {
  results.push({ name: 'Browser refresh rate', status: 'FAIL', error: error.stack });
  await page?.screenshot({ path: resolve(output, 'failure.png'), timeout: 3000 }).catch(() => {});
  console.error(error.stack);
  process.exitCode = 1;
} finally {
  await browser?.close();
  if (server) killOwnedProcess(server);
  await writeFile(resolve(output, 'results.json'), JSON.stringify(results, null, 2));
}
