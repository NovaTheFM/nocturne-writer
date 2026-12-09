import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { availablePort, killOwnedProcess } from './qa/runner.mjs';
import { dismissDefaultTutorial } from './qa/first-run-language.mjs';

const output = resolve(process.env.NOCTURNE_QA_DIR || 'release/qa/knowledge-workspace-navigation');
await mkdir(output, { recursive: true });
const port = await availablePort();
const url = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, PORT: String(port) }, windowsHide: true, stdio: 'ignore' });
const results = [], errors = [];
let browser, page, primary, secondary, other;

async function scenario(name, run) {
  const result = { name, status: 'PASS' };
  results.push(result);
  try { await run(); }
  catch (error) {
    Object.assign(result, { status: 'FAIL', error: error.stack });
    await page.screenshot({ path: join(output, 'failure.png') }).catch(() => {});
    throw error;
  } finally { await writeFile(join(output, 'results.json'), JSON.stringify({ results, errors }, null, 2)); }
}

const board = id => page.locator(`[data-knowledge-workspace="${id}"]`);
const picker = () => page.locator('#form-overlay.active .kw-picker');
const search = () => picker().locator('[data-kw-picker-search]');
const ready = () => page.waitForFunction(() => window.nocturneApp?.startupInteractionReady, null, { timeout: 25_000 });
const dialogVisible = () => page.waitForFunction(() => {
  const dialog = document.querySelector('#form-overlay.active .kw-picker');
  if (!dialog) return false;
  const rect = dialog.getBoundingClientRect();
  return Number(getComputedStyle(dialog).opacity) > .98 && Number(getComputedStyle(dialog.parentElement).opacity) > .98
    && dialog.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
});

try {
  for (let i = 0; i < 80; i++) {
    try { if ((await fetch(url)).ok) break; } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  browser = await chromium.launch({ channel: process.env.NOCTURNE_BROWSER_CHANNEL || 'chrome', headless: true });
  page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(10_000);
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(url);
  await page.locator('[data-choose-language="en"]').click({ timeout: 20_000 });
  await page.locator('[data-confirm-language]').click();
  await dismissDefaultTutorial(page);
  await ready();
  await page.emulateMedia({ reducedMotion: 'no-preference' });

  [primary, secondary, other] = await page.evaluate(async () => {
    const controller = window.nocturneApp.knowledgeWorkspace;
    const names = ['Daybook', 'Orchard & Notes', 'Night edition'];
    const boards = await Promise.all([...names, ...Array.from({ length: 32 }, (_, i) => `Draft board ${i + 1}`)].map(name => controller.repository.create(name)));
    await controller.openBoard(boards[0].id, 'primary');
    return boards.slice(0, names.length).map(item => item.id);
  });

  await scenario('Searchable workspace switcher, keyboard focus and command palette', async () => {
    const toggle = board(primary).locator('[data-kw-action="manager"]');
    await toggle.focus();
    await page.keyboard.press('Space');
    await dialogVisible();
    assert.equal(await picker().locator('[aria-current="true"]').innerText(), 'Daybook\nCurrent workspace');
    await page.screenshot({ path: join(output, 'workspace-switcher.png') });
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.activeElement?.matches('[data-kw-action="manager"]'));
    await page.keyboard.press('Enter');
    await search().fill('orchard notes');
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.evaluate(() => document.activeElement?.dataset.kwPick !== undefined), true);
    await page.keyboard.press('Enter');
    await board(secondary).waitFor();
    await page.keyboard.press('Control+k');
    await page.locator('[data-command-palette-input]').fill('Night edition');
    await page.locator(`[data-command-palette-run="${other}"]`).click();
    await board(other).waitFor();
  });

  await scenario('Rapid switches wait for saving and focus an existing workspace once', async () => {
    const result = await page.evaluate(async ({ primary, secondary, other }) => {
      const app = window.nocturneApp, controller = app.knowledgeWorkspace;
      const current = [...controller.views.values()][0];
      const atomic = app.db.atomicWrite.bind(app.db);
      let start, release;
      const entered = new Promise(resolve => { start = resolve; });
      const gate = new Promise(resolve => { release = resolve; });
      app.db.atomicWrite = async (records, options) => {
        if (records.settings?.some(record => record.id === other)) { start(); await gate; }
        return atomic(records, options);
      };
      try {
        current.addNode('text', { text: 'Saved during switch' });
        const first = controller.openBoard(primary, 'primary');
        await entered;
        const last = controller.openBoard(secondary, 'primary');
        release();
        await Promise.all([first, last]);
        await controller.openBoard(secondary, 'secondary');
        return {
          panes: [...controller.views.values()].map(view => view.board.id),
          focused: app.state.workspace.focusedPaneId,
          saved: (await app.db.get('settings', other)).nodes[0].text,
        };
      } finally { app.db.atomicWrite = atomic; }
    }, { primary, secondary, other });
    assert.deepEqual(result, { panes: [secondary], focused: 'primary', saved: 'Saved during switch' });
  });

  let target, folder;
  await scenario('Search reveals nested content, preserves scroll and returns focus to the object', async () => {
    [folder, target] = await page.evaluate(id => {
      const view = [...window.nocturneApp.knowledgeWorkspace.views.values()].find(view => view.board.id === id);
      const outer = view.addNode('folder', { title: 'Field notes' }, { x: 100, y: 100 });
      const inner = view.addNode('folder', { title: 'Evidence', parentId: outer.id }, { x: 0, y: 0 });
      for (let i = 0; i < 28; i++) view.addNode('text', { parentId: inner.id, order: i, text: `Field entry ${i}\nEvidence pending`, fontSize: 18 }, { x: 0, y: 0 });
      const target = view.addNode('text', { parentId: inner.id, order: 29, text: 'Hidden clue' }, { x: 0, y: 0 });
      return [inner.id, target.id];
    }, secondary);
    await page.keyboard.press('Control+f');
    await search().fill('field evidence hidden clue');
    await search().press('Enter');
    await page.waitForFunction(id => document.activeElement?.dataset.kwNode === id, target);
    const located = page.locator(`[data-kw-node="${target}"]`);
    const ratio = await located.evaluate(element => new Promise(resolve => {
      const observer = new IntersectionObserver(([entry]) => { observer.disconnect(); resolve(entry.intersectionRatio); });
      observer.observe(element);
    }));
    const geometry = await located.evaluate(element => {
      const view = [...window.nocturneApp.knowledgeWorkspace.views.values()][0];
      const parents = [];
      for (let parent = element.parentElement; parent; parent = parent.parentElement) if (parent.matches('.kw-container-scroll')) {
        const id = parent.closest('[data-kw-node]').dataset.kwNode;
        parents.push({ id, offset: view.scrollOffsets.get(id), scroll: parent.scrollTop, total: parent.scrollHeight, available: parent.clientHeight, bounds: parent.getBoundingClientRect().toJSON() });
      }
      const { worldX, worldY, width, height } = view.rects.get(element.dataset.kwNode);
      return { parents, model: { worldX, worldY, width, height }, camera: view.view, bounds: element.getBoundingClientRect().toJSON() };
    });
    await writeFile(join(output, 'nested-geometry.json'), JSON.stringify({ ratio, ...geometry }, null, 2));
    const inner = page.locator(`[data-kw-node="${folder}"] > .kw-presence > .kw-container-surface > .kw-container-scroll`);
    const top = await inner.evaluate(element => element.scrollTop);
    assert.ok(top > 100);
    await page.keyboard.press('Shift+F10');
    await page.getByRole('menuitem', { name: 'Edit', exact: true }).waitFor();
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => document.activeElement?.dataset.kwNode), target);
    await page.waitForFunction(() => !document.querySelector('.kw-context-menu'));
    await page.screenshot({ path: join(output, 'nested-search.png') });
    await page.evaluate(() => window.nocturneApp.knowledgeWorkspace.flush());
    const persisted = await page.evaluate(async ({ id, folder }) => (await window.nocturneApp.db.get('settings', id)).folderViews[folder], { id: secondary, folder });
    assert.ok(Math.abs(persisted.y - top) <= 1, JSON.stringify({ top, persisted }));
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.reload();
    await ready();
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await board(secondary).waitFor();
    await inner.waitFor();
    const restored = await inner.evaluate(element => {
      const id = element.closest('[data-kw-node]').dataset.kwNode;
      const view = [...window.nocturneApp.knowledgeWorkspace.views.values()][0];
      return { actual: element.scrollTop, offset: view.scrollOffsets.get(id), saved: view.board.folderViews[id], height: element.scrollHeight, available: element.clientHeight };
    });
    assert.ok(Math.abs(restored.actual - top) <= 1, JSON.stringify({ top, restored }));
    assert.ok(ratio > .9, `Search result intersection ratio was ${ratio}`);
  });

  await scenario('Cross-workspace clipboard and interruptible camera pan', async () => {
    await board(secondary).focus();
    await page.evaluate(id => {
      const view = [...window.nocturneApp.knowledgeWorkspace.views.values()][0];
      view.selection = new Set([id]);
      view.render();
    }, target);
    await page.keyboard.press('Control+c');
    await page.evaluate(id => window.nocturneApp.knowledgeWorkspace.openBoard(id, 'primary'), other);
    await board(other).waitFor();
    await page.keyboard.press('Control+v');
    const pasted = board(other).locator('.kw-selected');
    assert.equal(await pasted.getAttribute('aria-label'), 'Hidden clue');
    assert.equal(await pasted.getAttribute('data-kw-contained'), null);
    const readCamera = () => page.evaluate(() => ({ ...[...window.nocturneApp.knowledgeWorkspace.views.values()][0].view }));
    const initial = await readCamera();
    await page.mouse.move(310, 200);
    await page.mouse.down({ button: 'middle' });
    await page.mouse.move(470, 260, { steps: 5 });
    await page.waitForFunction(initial => [...window.nocturneApp.knowledgeWorkspace.views.values()][0].view.x !== initial.x, initial);
    await page.keyboard.press('Escape');
    await page.mouse.up({ button: 'middle' });
    assert.deepEqual(await readCamera(), initial);
    await page.evaluate(id => window.nocturneApp.knowledgeWorkspace.openBoard(id, 'primary'), secondary);
    await board(secondary).waitFor();
  });

  await scenario('Split layout, light theme and reduced motion at narrow widths', async () => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 1280, height: 760 });
    await page.waitForFunction(() => {
      const view = [...window.nocturneApp.knowledgeWorkspace.views.values()][0];
      return view.viewportSize.width === view.viewport.clientWidth;
    });
    const worldCenter = await page.evaluate(id => {
      const view = [...window.nocturneApp.knowledgeWorkspace.views.values()].find(view => view.board.id === id);
      return (view.viewport.clientWidth / 2 - view.view.x) / view.view.zoom;
    }, secondary);
    await page.evaluate(id => {
      const app = window.nocturneApp;
      app.state.workspace.splitRatio = .66;
      return app.knowledgeWorkspace.openBoard(id, 'secondary');
    }, primary);
    await board(primary).waitFor();
    await page.waitForFunction(() => document.querySelectorAll('.knowledge-workspace').length === 2);
    await page.waitForFunction(({ id, worldCenter }) => {
      const view = [...window.nocturneApp.knowledgeWorkspace.views.values()].find(view => view.board.id === id);
      return Math.abs((view.viewport.clientWidth / 2 - view.view.x) / view.view.zoom - worldCenter) < 1;
    }, { id: secondary, worldCenter });
    const chromeBounds = id => board(id).evaluate(root => {
      const { left, right } = root.getBoundingClientRect();
      return [...root.querySelectorAll('.kw-navigation, .kw-top-actions, .kw-camera-tools')].every(toolbar => {
        const bounds = toolbar.getBoundingClientRect();
        return bounds.left >= left - 1 && bounds.right <= right + 1;
      });
    });
    assert.equal(await chromeBounds(primary), true);
    assert.equal(await chromeBounds(secondary), true);
    await page.screenshot({ path: join(output, 'narrow-split.png') });
    await board(primary).locator('[data-kw-action="exit"]').click();
    const returned = page.locator('.secondary-pane [data-kw-board]:focus');
    assert.equal(await returned.getAttribute('data-kw-board'), primary);
    assert.equal(await page.locator('.kw-mode-transition').count(), 0);
    await page.evaluate(() => window.nocturneApp.closeSecondaryPane());
    await board(primary).waitFor({ state: 'detached' });
    await page.setViewportSize({ width: 360, height: 780 });
    await page.evaluate(() => {
      const app = window.nocturneApp;
      app.state.settings.theme = 'paper';
      app.applySettings();
    });
    assert.equal(await chromeBounds(secondary), true);
    assert.equal(await board(secondary).evaluate(root => getComputedStyle(root).backgroundColor), 'rgb(244, 236, 223)');
    await board(secondary).locator('[data-kw-action="manager"]').click();
    await dialogVisible();
    assert.equal(await picker().locator('.kw-material-row').first().evaluate(el => getComputedStyle(el).transitionDuration), '0s');
    await page.screenshot({ path: join(output, 'mobile-switcher.png') });
    await page.keyboard.press('Escape');
    assert.deepEqual(errors, []);
  });

  await scenario('Encrypted workspaces stay out of navigation while locked', async () => {
    const outcome = await page.evaluate(async () => {
      const app = window.nocturneApp, controller = app.knowledgeWorkspace;
      const { e2e } = app.state.settings, password = app.state.sessionPassword;
      app.state.settings.e2e = true;
      app.state.sessionPassword = 'isolated workspace test password';
      try {
        const board = await controller.repository.create('Protected storyboard');
        const raw = await app.db.getRaw('settings', board.id);
        app.state.sessionPassword = '';
        await controller.reload();
        const locked = controller.repository.get(board.id) === null;
        const visibleInPalette = app.commandPalette.buildCommands().some(command => command.id === board.id);
        app.state.sessionPassword = 'isolated workspace test password';
        await controller.reload();
        return {
          encrypted: raw.protectedStore === 'settings' && !('title' in raw) && !('nodes' in raw),
          locked, visibleInPalette, unlockedTitle: controller.repository.get(board.id)?.title,
        };
      } finally {
        app.state.settings.e2e = e2e;
        app.state.sessionPassword = password;
      }
    });
    assert.deepEqual(outcome, { encrypted: true, locked: true, visibleInPalette: false, unlockedTitle: 'Protected storyboard' });
    assert.deepEqual(errors, []);
  });
} catch (error) {
  console.error(error.stack);
  process.exitCode = 1;
} finally {
  await writeFile(join(output, 'results.json'), JSON.stringify({ results, errors }, null, 2));
  await browser?.close();
  killOwnedProcess(server);
}
