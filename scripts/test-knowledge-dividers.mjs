import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { chooseDefaultInterfaceLanguage } from './qa/first-run-language.mjs';
import { availablePort, killOwnedProcess } from './qa/runner.mjs';

const output = process.env.NOCTURNE_QA_DIR || 'release/qa/knowledge-dividers';
const port = await availablePort(), url = `http://localhost:${port}/`;
await mkdir(output, { recursive: true });
const server = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, PORT: String(port) }, windowsHide: true, stdio: 'ignore' });
const results = [], errors = [];
let browser, page;

const open = tab => page.evaluate(tab => window.nocturneApp.openKb(tab), tab);
const section = tab => page.locator(`#kb-sec-${tab}.active`);
const grid = tab => section(tab).locator('[data-dnd-zone]');
const order = tab => grid(tab).locator(':scope > [data-lore-id], :scope > [data-kb-divider-id]').evaluateAll(rows => rows.map(row => row.dataset.loreId || row.querySelector('[role="heading"]').textContent));
async function create(tab, text, style = 'body') {
  await open(tab);
  await section(tab).locator('[data-action="new-kb-divider"]').click();
  const form = page.locator('#form-overlay.active .kb-divider-form');
  await form.locator('[name="text"]').fill(text);
  await form.locator('[name="style"]').selectOption(style);
  await form.locator('[type="submit"]').click();
  await grid(tab).getByRole('heading', { name: text }).waitFor();
}

try {
  for (let i = 0; i < 45; i++) {
    if (await fetch(url).then(response => response.ok).catch(() => false)) break;
    await delay(100);
  }
  browser = await chromium.launch({ headless: true, channel: process.env.NOCTURNE_BROWSER_CHANNEL || 'chrome' });
  page = await browser.newPage({ viewport: { width: 1480, height: 940 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(18_000);
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(url);
  await chooseDefaultInterfaceLanguage(page);
  await page.waitForFunction(() => window.nocturneApp?.startupInteractionReady);
  await page.evaluate(async () => {
    const a = window.nocturneApp;
    a.upsertCharacter({ id: 'anna', firstName: 'Анна', order: 0 });
    a.upsertCharacter({ id: 'boris', firstName: 'Борис', order: 1 });
    a.upsertLocation({ id: 'bridge', name: 'Мост', order: 0 });
    a.upsertLocation({ id: 'park', name: 'Парк', order: 1 });
    a.upsertNote({ id: 'idea', title: 'Идея', order: 0 });
    a.upsertNote({ id: 'done', title: 'Готовая запись', order: 1, completed: true });
    await a.saveLore();
  });

  await create('characters', 'Север <Юг>', 'heading');
  await create('locations', 'Места действия');
  await create('notes', 'Новые записи', 'caption');
  assert.deepEqual(await order('notes'), ['idea', 'Новые записи', 'done']);
  results.push({ name: 'All three tabs create independent text dividers, with completed notes kept at the bottom', status: 'PASS' });

  await open('characters');
  const divider = grid('characters').locator('[data-kb-divider-id]');
  const width = await divider.evaluate(element => [element.getBoundingClientRect().width, element.parentElement.getBoundingClientRect().width]);
  assert.ok(Math.abs(width[0] - width[1]) <= 2, JSON.stringify(width));
  const move = divider.locator('[data-action="kb-divider-up"]');
  await move.focus();
  await move.click();
  await page.waitForFunction(() => {
    const zone = document.querySelector('#kb-sec-characters.active [data-dnd-zone]');
    return zone?.children[1]?.hasAttribute('data-kb-divider-id');
  });
  assert.deepEqual(await order('characters'), ['anna', 'Север <Юг>', 'boris']);
  const edit = divider.locator('[data-action="edit-kb-divider"]');
  await edit.focus(); await edit.click();
  const form = page.locator('#form-overlay.active .kb-divider-form');
  await form.locator('[name="text"]').fill('Второстепенные');
  await form.locator('[name="align"]').selectOption('center');
  await form.locator('[type="submit"]').click();
  await divider.getByRole('heading', { name: 'Второстепенные' }).waitFor();
  assert.ok(await divider.locator('.kb-text-divider-center.kw-text-heading').count());
  await page.locator('#kb-search').fill('Борис');
  assert.ok(await divider.isVisible());
  await page.locator('#kb-search').fill('Анна');
  await divider.waitFor({ state: 'hidden' });
  await page.locator('#kb-search').fill('');
  await divider.hover();
  await page.screenshot({ path: resolve(output, 'knowledge-divider.png') });
  results.push({ name: 'A divider occupies the full grid and can be edited and moved between cards', status: 'PASS', width });

  await open('locations');
  const from = await grid('locations').locator('[data-kb-divider-id] [role="heading"]').boundingBox();
  const to = await grid('locations').locator(':scope > [data-lore-id="bridge"]').boundingBox();
  await page.mouse.move(from.x + 18, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + 10, to.y + 12, { steps: 15 });
  await page.mouse.up();
  await page.waitForFunction(() => document.querySelector('#kb-sec-locations.active [data-dnd-zone]')?.firstElementChild?.hasAttribute('data-kb-divider-id'));
  assert.deepEqual(await order('locations'), ['Места действия', 'bridge', 'park']);
  results.push({ name: 'The divider can be dragged to the beginning of a card grid', status: 'PASS' });

  await page.reload();
  await page.waitForFunction(() => window.nocturneApp?.startupInteractionReady);
  await open('characters');
  assert.deepEqual(await order('characters'), ['anna', 'Второстепенные', 'boris']);
  await open('locations');
  const remove = grid('locations').locator('[data-action="delete-kb-divider"]');
  await remove.focus(); await remove.click();
  await page.locator('#form-overlay.active [data-confirm-dialog]').click();
  await grid('locations').locator('[data-kb-divider-id]').waitFor({ state: 'detached' });
  assert.deepEqual(await order('locations'), ['bridge', 'park']);
  const saved = await page.evaluate(async () => (await window.nocturneApp.db.get('lore', 'world')).dividers.map(({ tab, text }) => [tab, text]));
  assert.deepEqual(saved, [['characters', 'Второстепенные'], ['notes', 'Новые записи']]);

  await page.evaluate(() => {
    const app = window.nocturneApp;
    app.closeOverlay(document.getElementById('kb-modal'));
    app.openSecondaryPane({ type: 'kb-tab', kbTab: 'characters' });
  });
  const pane = page.locator('#workspace-stage [data-pane-id="secondary"] .kb-pane-section');
  await pane.getByRole('heading', { name: 'Второстепенные' }).waitFor();
  await pane.locator('[data-action="new-kb-divider"]').waitFor();

  await page.setViewportSize({ width: 410, height: 860 });
  await page.evaluate(() => {
    const app = window.nocturneApp;
    app.state.mobile.kbTab = 'notes';
    app.switchMobileTab('lore');
  });
  const mobile = page.locator('[data-kb-divider-view="mobile"][data-dnd-zone="notes"]');
  await mobile.getByRole('heading', { name: 'Новые записи' }).waitFor();
  await page.locator('.mobile-kb-content [data-action="new-kb-divider"][data-divider-tab="notes"]').click();
  await form.locator('[name="text"]').fill('С телефона');
  await form.locator('[type="submit"]').click();
  await mobile.getByRole('heading', { name: 'С телефона' }).waitFor();
  assert.deepEqual(errors, []);
  results.push({ name: 'Saved headings survive reload and are available in side panes and mobile', status: 'PASS' });
  console.log('PASS text dividers in Characters, Locations and Entries');
} catch (error) {
  results.push({ name: 'Knowledge base dividers', status: 'FAIL', error: error.stack, errors });
  await page?.screenshot({ path: resolve(output, 'failure.png'), timeout: 3500 }).catch(() => {});
  console.error(error.stack);
  process.exitCode = 1;
} finally {
  await browser?.close();
  killOwnedProcess(server);
  await writeFile(resolve(output, 'results.json'), JSON.stringify(results, null, 2));
}
