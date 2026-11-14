import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { _electron } from 'playwright';

const output = process.env.NOCTURNE_QA_DIR || 'release/qa/luna-rig-native';
const applicationRoot = resolve(process.env.NOCTURNE_NATIVE_APP_ROOT || '.');
await mkdir(`${output}/profile`, { recursive: true });
const env = { ...process.env, NOCTURNE_TEST_PROFILE: resolve(output, 'profile') };
delete env.NOCTURNE_DEV_URL; delete env.ELECTRON_DEV_URL; delete env.ELECTRON_RUN_AS_NODE;
let app, page, authorBefore;
const results = [], errors = [], consoleErrors = [];
try {
  app = await _electron.launch({ executablePath: resolve(applicationRoot, 'node_modules/electron/dist/electron.exe'), args: [resolve(applicationRoot, 'electron/main.cjs')], env });
  page = await app.firstWindow();
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text().slice(0, 1000)); });
  assert.match(page.url(), /^file:/);
  await page.locator('[data-confirm-language]').click();
  await page.locator('[data-luna-rig-ready="true"]').waitFor({ timeout: 25000 });
  const state = await page.evaluate(() => window.nocturneApp.lunaTutorial.mascot.rig.getState());
  assert.equal(state.layers, 56); assert.equal(state.poseState, 'wave');
  const image = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString('base64'));
  await writeFile(`${output}/electron-wave.png`, Buffer.from(image, 'base64'));
  results.push({ name: 'real Electron loads the original rig from file origin', status: 'PASS' });
  await page.keyboard.press('Escape'); await page.locator('#luna-tutorial').waitFor({ state: 'detached' });
  await page.waitForFunction(() => window.nocturneApp.startupInteractionReady);
  const before = authorBefore = await page.evaluate(async () => {
    const a = window.nocturneApp;
    await a.createDoc(a.defaultFolderId(), 'Native manuscript');
    a.nocturneEditor.get('primary').commands.setContent('<p>Keep the native author’s work.</p>'); await a.flushOpenDocuments();
    return a.db.getAllRaw('docs');
  });
  await page.addInitScript(() => { window.__practiceMessages = []; addEventListener('message', event => { window.__practiceMessages.push({ type: event.data?.type, session: event.data?.session, origin: event.origin, fromParent: event.source === parent }); }); });
  await page.evaluate(() => { window.__practiceMessages = []; addEventListener('message', event => { window.__practiceMessages.push({ type: event.data?.type, session: event.data?.session, origin: event.origin, fromFrame: event.source === document.querySelector('iframe[data-luna-practice]')?.contentWindow }); }); });
  await page.evaluate(() => { void window.nocturneApp.lunaTutorial.start(); });
  await page.locator('.luna-practice-host.is-ready').waitFor({ timeout: 25000 });
  assert.ok(await page.locator('#electron-titlebar .titlebar-controls').evaluate(element => !element.closest('[inert]')));
  assert.ok(await page.locator('iframe[data-luna-practice]').evaluate(frame => frame.getBoundingClientRect().top >= document.getElementById('electron-titlebar').getBoundingClientRect().bottom));
  const practice = page.frameLocator('iframe[data-luna-practice]');
  await practice.locator('[data-luna-choice="yes"]').click();
  await practice.locator('#luna-tutorial[data-step="write"]').waitFor();
  await practice.locator('.page-content-prosemirror').first().fill('Native tutorial practice');
  await page.waitForTimeout(700);
  await practice.locator('[data-luna-choice="skip"]').click(); await page.locator('iframe[data-luna-practice]').waitFor({ state: 'detached' });
  assert.deepEqual(await page.evaluate(() => window.nocturneApp.db.getAllRaw('docs')), before);
  assert.deepEqual(errors, []);
  results.push({ name: 'file-origin tutorial replay edits only its in-memory manuscript', status: 'PASS' });
  await page.evaluate(() => window.nocturneApp.db.delete('settings', 'luna-tutorial'));
  await page.reload();
  await page.locator('.luna-practice-host.is-ready').waitFor({ timeout: 25000 });
  await page.frameLocator('iframe[data-luna-practice]').locator('[data-luna-choice="no"]').click();
  await page.locator('iframe[data-luna-practice]').waitFor({ state: 'detached' });
  await page.waitForFunction(() => window.nocturneApp.startupInteractionReady);
  assert.deepEqual(await page.evaluate(() => window.nocturneApp.db.getAllRaw('docs')), before);
  results.push({ name: 'existing file-origin profile prepares isolated training before startup', status: 'PASS' });
  console.log('PASS real Electron loads original rig from file origin');
} catch (error) {
  const frames = await Promise.all((page?.frames() || []).map(async frame => {
    try {
      return await frame.evaluate(async () => {
        let context, name;
        try { context = (await import(new URL('./src/core/tutorial-context.js', document.baseURI).href)).tutorialContext; } catch {}
        try { name = JSON.parse(window.name); } catch {}
        const a = window.nocturneApp;
        const tour = a?.lunaTutorial, rig = tour?.mascot?.rig;
        return { url: location.href, origin: location.origin, top: parent === window, nameLength: window.name.length, name: name && { kind: name.kind, session: name.session, locale: name.locale }, context: context && { kind: context.kind, session: context.session, locale: context.locale }, database: a?.db.constructor.name, startupReady: a?.startupInteractionReady, tutorialStep: tour?.step, changing: tour?.changing, practiceLoaded: tour?.practice?.loaded, practiceSession: tour?.practice?.session, visibility: document.visibilityState, mascot: tour?.mascot?.host?.dataset && { ...tour.mascot.host.dataset }, rigState: rig?.getState(), messages: window.__practiceMessages, animations: document.querySelector('.luna-companion')?.getAnimations().map(item => ({ state: item.playState, time: item.currentTime })), bodyClass: document.body.className, text: document.querySelector('.app-error-panel')?.textContent };
      });
    } catch (error) { return { url: frame.url(), error: error.message }; }
  }));
  const documents = await page?.evaluate(() => window.nocturneApp?.db.getAllRaw('docs')).catch(() => null);
  await page?.screenshot({ path: `${output}/electron-replay-failure.png` }).catch(() => {});
  const diagnostics = { applicationRoot, frames, errors, consoleErrors, authorDocumentsPreserved: authorBefore ? JSON.stringify(authorBefore) === JSON.stringify(documents) : null };
  await writeFile(`${output}/replay-diagnostics.json`, JSON.stringify(diagnostics, null, 2));
  results.push({ name: 'file-origin tutorial replay edits only its in-memory manuscript', status: 'FAIL', error: error.stack, diagnostics });
  console.error(error.stack); process.exitCode = 1;
} finally { await app?.close(); await writeFile(`${output}/results.json`, JSON.stringify(results, null, 2)); }
