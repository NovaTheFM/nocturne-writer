import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { availablePort, killOwnedProcess } from './qa/runner.mjs';

const output = resolve(process.env.NOCTURNE_QA_DIR || 'release/qa/knowledge-workspace');
await mkdir(output, { recursive: true });
const port = await availablePort(), url = `http://127.0.0.1:${port}`, results = [], errors = [];
const server = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, PORT: String(port) }, windowsHide: true, stdio: 'ignore' });
let browser, page;
async function check(name, run) {
  try { const measurements = await run(); results.push({ name, passed: true, measurements }); }
  catch (error) { results.push({ name, passed: false, error: error.stack }); await page.screenshot({ path: join(output, `failure-${results.length}.png`), fullPage: true }).catch(() => {}); }
  console.log(`${results.at(-1).passed ? 'PASS' : 'FAIL'} ${name}${results.at(-1).error ? '\n' + results.at(-1).error : ''}`);
  await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2));
}
const evaluate = (fn, arg) => page.evaluate(fn, arg);
const viewEval = fn => page.evaluate(`(${fn})([...window.nocturneApp.knowledgeWorkspace.views.values()][0])`);
async function menu(label) { await page.locator('.kw-context-menu button').filter({ hasText: label }).click(); }
async function drag(locator, dx, dy) {
  await locator.hover();
  const box = await locator.boundingBox(); assert.ok(box);
  await page.mouse.move(box.x + Math.min(50, box.width / 3), box.y + 45); await page.mouse.down(); await page.mouse.move(box.x + Math.min(50, box.width / 3) + dx, box.y + 45 + dy, { steps: 14 }); await page.mouse.up();
}
try {
  for (let i = 0; i < 100; i++) { try { if ((await fetch(url)).ok) break; } catch {} await new Promise(resolve => setTimeout(resolve, 100)); }
  browser = await chromium.launch({ channel: process.env.NOCTURNE_BROWSER_CHANNEL || 'chrome', headless: true });
  const context = await browser.newContext({ viewport: { width: 1600, height: 1100 } }); page = await context.newPage(); page.setDefaultTimeout(10_000);
  page.on('pageerror', error => { errors.push(error.message); console.log('PAGE ERROR', error.message); });
  page.on('dialog', dialog => dialog.accept());
  await page.goto(url); await page.waitForFunction(() => window.nocturneApp?.startupInteractionReady || document.querySelector('[data-choose-language]'));
  if (await page.locator('[data-choose-language="ru"]').isVisible()) {
    await page.locator('[data-choose-language="ru"]').click(); await page.locator('[data-confirm-language]').click(); await page.locator('[data-luna-choice="no"]').click();
  }
  await page.waitForFunction(() => window.nocturneApp?.startupInteractionReady);
  await evaluate(async () => {
    const a = window.nocturneApp; a.state.settings.automaticBackups = false; a.state.settings.timeMachine = false;
    await a.createDoc(a.defaultFolderId(), 'Глава для холста');
    const doc = a.getFocusedDoc(); window.__kwDocId = doc.id;
    a.state.lore.notes.push(a.normalizeNote({ id: 'kw-note', title: 'Сюжетная запись', body: 'Исходная запись' }));
    a.state.lore.characters.push(a.normalizeCharacter({ id: 'kw-character', firstName: 'Лада', body: 'Хранительница библиотеки' }));
    a.state.lore.locations.push(a.normalizeLocation({ id: 'kw-location', name: 'Обсерватория', body: 'Старинная башня' }));
    a.state.lore.timeline.push(a.normalizeTimelineEvent({ id: 'kw-event', title: 'Встреча', body: 'Событие', date: '1', subEvents: [{ id: 'kw-sub', title: 'Подсобытие', body: 'Вложенное событие', date: '2' }] }));
    a.state.lore.rules = [{ id: 'kw-rule', text: 'Магия требует света' }]; await a.saveLore();
    await a.db.put('lore', { id: 'kw-other-world', title: 'Другое произведение', characters: [], locations: [], timeline: [], notes: [{ id: 'kw-other-note', title: 'Другая запись', body: 'Текст другого мира' }], rules: [] });
    a.loreById.set('kw-other-world', await a.db.get('lore', 'kw-other-world'));
    a.openKb('workspaces');
  });

  await check('create and open workspace through the Knowledge Base interface', async () => {
    await page.locator('#kb-modal [data-kw-new]').click(); await page.locator('.kw-prompt input').fill('Карта романа'); await page.locator('.kw-prompt [type="submit"]').click();
    await page.locator('.knowledge-workspace').waitFor(); await page.locator('.kw-empty h2').waitFor();
    assert.equal(await viewEval(view => view.board.title), 'Карта романа');
  });

  await check('material picker lists all existing families and creates linked cards', async () => {
    const types = await evaluate(() => [...new Set(window.nocturneApp.knowledgeWorkspace.entities.catalog().map(item => item.ref.type))]);
    for (const type of ['docs', 'notes', 'characters', 'locations', 'timeline', 'subtimeline', 'rules', 'world', 'document-notes', 'global-notes', 'source-folder']) assert.ok(types.includes(type), type);
    await page.locator('.kw-topbar [data-kw-action="add"]').click(); await page.locator('[data-kw-picker-search]').fill('Глава для холста');
    await page.locator('.kw-picker-list .kw-material-row').filter({ hasText: 'Документ' }).first().click(); await page.locator('[data-kw-picker-close]').click();
    assert.equal(await viewEval(view => view.board.nodes[0].ref.id), await evaluate(() => window.__kwDocId));
    await viewEval(view => { const doc = view.board.nodes[0]; doc.x = 80; doc.y = 90; view.changed(); view.render(); });
  });

  await check('drag, cancel, undo, redo and cursor anchored zoom', async () => {
    const before = await viewEval(view => ({ ...view.board.nodes[0] })); await drag(page.locator('.kw-reference').first(), 100, 50);
    assert.equal(await viewEval(view => view.board.nodes[0].x), before.x + 100);
    await page.locator('[data-kw-action="undo"]').click(); assert.equal(await viewEval(view => view.board.nodes[0].x), before.x);
    await page.locator('[data-kw-action="redo"]').click(); assert.equal(await viewEval(view => view.board.nodes[0].x), before.x + 100);
    const box = await page.locator('.kw-reference').first().boundingBox(); await page.mouse.move(box.x + 50, box.y + 45); await page.mouse.down(); await page.mouse.move(box.x + 130, box.y + 95, { steps: 10 }); await page.keyboard.press('Escape'); await page.mouse.up();
    assert.equal(await viewEval(view => view.board.nodes[0].x), before.x + 100);
    const viewport = await page.locator('.kw-viewport').boundingBox(); const point = { x: 400, y: 300 };
    const worldBefore = await viewEval(view => ({ x: (400 - view.view.x) / view.view.zoom, y: (300 - view.view.y) / view.view.zoom }));
    await page.mouse.move(viewport.x + point.x, viewport.y + point.y); await page.keyboard.down('Control'); await page.mouse.wheel(0, -240); await page.keyboard.up('Control');
    const worldAfter = await viewEval(view => ({ x: (400 - view.view.x) / view.view.zoom, y: (300 - view.view.y) / view.view.zoom }));
    assert.ok(Math.abs(worldBefore.x - worldAfter.x) < .01 && Math.abs(worldBefore.y - worldAfter.y) < .01);
    await page.locator('[data-kw-action="reset-zoom"]').click();
  });

  await check('full rich editor writes the original document and closes only after saving', async () => {
    await viewEval(view => view.fit()); await page.locator('.kw-reference').first().click(); await page.locator('.knowledge-window .ProseMirror').waitFor();
    await page.locator('.knowledge-window .ProseMirror').fill('Новый текст главы с холста');
    await page.locator('.knowledge-window [data-kw-command="bold"]').click(); await page.keyboard.type(' жирный фрагмент');
    await page.locator('[data-kw-window-close]').click(); await page.waitForFunction(() => document.querySelectorAll('.knowledge-window').length === 0);
    const doc = await evaluate(async () => window.nocturneApp.db.get('docs', window.__kwDocId));
    assert.ok(JSON.stringify(doc.pmJson).includes('Новый текст главы')); assert.ok(JSON.stringify(doc.pmJson).includes('bold'));
  });

  await check('multiple note editors, including another work, save into their original lore', async () => {
    await viewEval(async view => {
      for (const ref of [{ type: 'notes', id: 'kw-note', worldId: 'world' }, { type: 'notes', id: 'kw-other-note', worldId: 'kw-other-world' }]) {
        const node = view.addNode('reference', { ref }); await view.controller.windows.open(view, node, { edit: true });
      }
    });
    await page.waitForFunction(() => document.querySelectorAll('.knowledge-window').length === 2);
    const editors = page.locator('.knowledge-window .ProseMirror');
    await editors.nth(0).fill('Изменённая запись'); await editors.nth(1).fill('Изменённая другая запись');
    await evaluate(() => window.nocturneApp.knowledgeWorkspace.windows.flushAll());
    assert.equal(await evaluate(async () => (await window.nocturneApp.db.get('lore', 'world')).notes.find(note => note.id === 'kw-note').body), 'Изменённая запись');
    assert.equal(await evaluate(async () => (await window.nocturneApp.db.get('lore', 'kw-other-world')).notes[0].body), 'Изменённая другая запись');
    await evaluate(async () => { const w = window.nocturneApp.knowledgeWorkspace.windows; for (const record of [...w.records.values()]) await w.close(record); });
    await page.waitForFunction(() => document.querySelectorAll('.knowledge-window').length === 0);
  });

  await check('folders, nested navigation, groups and inherited pin restrictions', async () => {
    const data = await viewEval(view => {
      const folder = view.addNode('folder', { title: 'Сцены', x: 80, y: 400 }), group = view.addNode('group', { title: 'Акт I', x: 420, y: 80, width: 550, height: 330 });
      const text = view.addNode('text', { text: 'План сцены', x: 450, y: 160, parentId: group.id });
      text.pinned = true; view.changed(); view.fit(); return { folder: folder.id, group: group.id, text: text.id };
    });
    const before = await viewEval(view => view.board.nodes.find(node => node.kind === 'group').x);
    await drag(page.locator(`[data-kw-node="${data.group}"] .kw-group-head`), 80, 60);
    assert.equal(await viewEval(view => view.board.nodes.find(node => node.kind === 'group').x), before);
    await viewEval(view => { view.board.nodes.find(node => node.kind === 'text').pinned = false; view.render(); });
    await drag(page.locator(`[data-kw-node="${data.group}"] .kw-group-head`), 80, 60);
    assert.notEqual(await viewEval(view => view.board.nodes.find(node => node.kind === 'group').x), before);
    await page.locator(`[data-kw-node="${data.folder}"]`).click(); assert.equal(await viewEval(view => view.board.folderId), data.folder);
    await viewEval(view => { view.addNode('text', { text: 'Внутри папки', x: 80, y: 100 }); view.addNode('folder', { title: 'Вложенная', x: 400, y: 100 }); });
    await page.locator('.kw-breadcrumbs button').first().click(); assert.equal(await viewEval(view => view.board.folderId), null);
  });

  await check('context pin allows reading and requires explicit editing; rename updates source', async () => {
    await viewEval(view => { view.board.nodes.filter(node => node.kind === 'reference').forEach((node, index) => { node.x = 60 + index * 290; node.y = 80; }); view.view = { x: 0, y: 0, zoom: 1 }; view.render(); });
    const card = page.locator('.kw-reference').first(); await card.click({ button: 'right' }); await menu('Закрепить');
    await card.click(); await page.locator('.knowledge-window .ProseMirror').waitFor(); assert.equal(await page.locator('.knowledge-window .ProseMirror').getAttribute('contenteditable'), 'false');
    await page.locator('[data-kw-window-close]').click(); await page.waitForFunction(() => !window.nocturneApp.knowledgeWorkspace.windows.records.size);
    await card.click({ button: 'right' }); await menu('Редактировать'); await page.locator('.knowledge-window .ProseMirror').waitFor(); assert.equal(await page.locator('.knowledge-window .ProseMirror').getAttribute('contenteditable'), 'true');
    await page.locator('[data-kw-window-close]').click(); await page.waitForFunction(() => !window.nocturneApp.knowledgeWorkspace.windows.records.size);
    await card.click({ button: 'right' }); await menu('Переименовать'); await page.locator('.kw-prompt input').fill('Новое название главы'); await page.locator('.kw-prompt [type="submit"]').click();
    await page.waitForFunction(() => window.nocturneApp.state.docs.find(doc => doc.id === window.__kwDocId).title === 'Новое название главы');
  });

  await check('existing complete character form edits a source within a floating surface', async () => {
    await viewEval(async view => { const node = view.addNode('reference', { ref: { type: 'characters', id: 'kw-character', worldId: 'world' } }); await view.controller.windows.open(view, node, { edit: true }); });
    await page.locator('.kw-embedded-form textarea[name="body"]').fill('Обновлённое досье');
    await evaluate(() => window.nocturneApp.knowledgeWorkspace.windows.flushAll());
    assert.equal(await evaluate(async () => (await window.nocturneApp.db.get('lore', 'world')).characters.find(item => item.id === 'kw-character').body), 'Обновлённое досье');
    await evaluate(async () => { const w = window.nocturneApp.knowledgeWorkspace.windows; for (const record of [...w.records.values()]) await w.close(record); });
  });

  await check('real Sortable drag from split notes adds a link without reordering or moving source', async () => {
    await evaluate(() => { const a = window.nocturneApp; a.state.workspace.mode = 'split'; a.openInPane('secondary', { type: 'kb-tab', kbTab: 'notes' }); });
    const initial = await viewEval(view => view.board.nodes.length);
    const source = page.locator('.secondary-pane .note-card').first(); await source.hover();
    const target = await page.locator('.primary-pane .kw-viewport').boundingBox(), sourceBox = await source.boundingBox();
    assert.ok(target && sourceBox); await page.mouse.move(sourceBox.x + 50, sourceBox.y + 75); await page.mouse.down(); await page.mouse.move(sourceBox.x + 70, sourceBox.y + 85, { steps: 4 });
    await page.mouse.move(target.x + 100, target.y + target.height - 130, { steps: 30 }); await page.mouse.up();
    await page.waitForFunction(count => [...window.nocturneApp.knowledgeWorkspace.views.values()][0].board.nodes.length > count, initial);
    assert.equal(await evaluate(() => window.nocturneApp.state.lore.notes[0].id), 'kw-note');
    await page.screenshot({ path: join(output, 'split-screen.png') });
  });

  await check('state, cameras, folders, pins and references survive reload exactly', async () => {
    await evaluate(() => window.nocturneApp.knowledgeWorkspace.flush());
    const before = await viewEval(view => JSON.stringify({ nodes: view.board.nodes, camera: view.board.camera, grid: view.board.grid, folderId: view.board.folderId, folderViews: view.board.folderViews }));
    await page.reload(); await page.waitForFunction(() => window.nocturneApp?.startupInteractionReady); await page.locator('.knowledge-workspace').waitFor();
    const after = await viewEval(view => JSON.stringify({ nodes: view.board.nodes, camera: view.board.camera, grid: view.board.grid, folderId: view.board.folderId, folderViews: view.board.folderViews }));
    assert.equal(after, before);
  });

  await check('ordinary folders accept real drops and extract links without touching source data', async () => {
    await evaluate(async () => {
      const k = window.nocturneApp.knowledgeWorkspace; window.__kwOriginalBoard = [...k.views.values()][0].board.id;
      const board = await k.repository.create('Проверка контейнеров'); await k.openBoard(board.id, 'primary');
    });
    const ids = await viewEval(view => {
      const folder = view.addNode('folder', { x: 80, y: 80, title: 'Материалы' }), text = view.addNode('text', { x: 80, y: 360, text: 'Переносимый текст' });
      return { folder: folder.id, text: text.id };
    });
    await drag(page.locator(`[data-kw-node="${ids.text}"]`), 30, -260);
    assert.equal(await viewEval(view => view.board.nodes.find(node => node.kind === 'text').parentId), ids.folder);
    await page.locator(`[data-kw-node="${ids.folder}"]`).click(); await page.locator(`[data-kw-node="${ids.text}"]`).waitFor();
    await page.locator(`[data-kw-node="${ids.text}"]`).click({ button: 'right' }); await menu('Извлечь из контейнера');
    assert.equal(await viewEval(view => view.board.nodes.find(node => node.kind === 'text').parentId), null);
    await page.locator('.kw-breadcrumbs button').first().click();
    await page.locator(`[data-kw-node="${ids.text}"]`).waitFor();
  });

  await check('canvas text editing, grid settings and source creation remain inside the workspace', async () => {
    const text = page.locator('.kw-text-content').first(); await text.dblclick(); await text.fill('Заголовок\nВторая строка');
    await page.locator('.kw-topbar').click(); assert.equal(await viewEval(view => view.board.nodes.find(node => node.kind === 'text').text), 'Заголовок\nВторая строка');
    await page.locator('[data-kw-action="grid"]').click(); await page.locator('[data-kw-action="snap"]').click();
    assert.deepEqual(await viewEval(view => [view.board.grid, view.board.snap]), [false, true]);
    await viewEval(view => view.contextMenuAt(350, 350, [])); await menu('Новый документ');
    await page.locator('.kw-prompt input').fill('Создан на холсте'); await page.locator('.kw-prompt [type="submit"]').click(); await page.locator('.knowledge-window .ProseMirror').waitFor();
    assert.equal(await page.locator('.knowledge-workspace').count(), 1); await page.locator('.knowledge-window .ProseMirror').fill('Текст нового документа');
    await page.locator('[data-kw-window-close]').click(); await page.waitForFunction(() => !document.querySelector('.knowledge-window'));
  });

  await check('document save failure keeps the editor open and retry commits the actual content', async () => {
    await viewEval(async view => { const node = view.board.nodes.find(node => node.ref?.type === 'docs'); await view.controller.windows.open(view, node, { edit: true }); });
    await evaluate(() => { const a = window.nocturneApp; window.__kwPut = a.db.put; a.db.put = function(store, value, ...rest) { return store === 'docs' ? Promise.reject(new Error('Injected document write failure')) : window.__kwPut.call(this, store, value, ...rest); }; });
    await page.locator('.knowledge-window .ProseMirror').fill('Текст после отказа'); await page.locator('[data-kw-window-close]').click();
    await page.waitForFunction(() => document.querySelector('.kw-document-status')?.dataset.state === 'error'); assert.equal(await page.locator('.knowledge-window').count(), 1);
    await evaluate(() => { window.nocturneApp.db.put = window.__kwPut; }); await page.locator('[data-kw-window-close]').click(); await page.waitForFunction(() => !document.querySelector('.knowledge-window'));
    assert.equal(await viewEval(async view => { const source = await view.app.db.get('docs', view.board.nodes.find(node => node.ref?.type === 'docs').ref.id); return source.pmJson.content[0].content[0].text; }), 'Текст после отказа');
  });

  await check('canvas transaction failures remain visible and retry saves all changes', async () => {
    await evaluate(() => { const k = window.nocturneApp.knowledgeWorkspace, a = window.nocturneApp; window.__kwAtomic = a.db.atomicWrite; a.db.atomicWrite = function(records, options) { if (records.settings?.some(record => record.id.startsWith('knowledge-workspace:'))) return Promise.reject(new Error('Injected canvas quota failure')); return window.__kwAtomic.call(this, records, options); }; });
    await viewEval(view => { view.addNode('text', { text: 'Сохранить после отказа', x: 600, y: 400 }); });
    await page.locator('.kw-save-error').waitFor(); assert.equal(await viewEval(view => view.controller.repository.dirty(view.board.id)), true);
    await evaluate(() => { window.nocturneApp.db.atomicWrite = window.__kwAtomic; }); await page.locator('.kw-save-error').click();
    await page.waitForFunction(() => !window.nocturneApp.knowledgeWorkspace.repository.hasPending());
    assert.ok(await viewEval(async view => (await view.app.db.get('settings', view.board.id)).nodes.some(node => node.text === 'Сохранить после отказа')));
  });

  await check('workspace duplication and simultaneous independent canvases preserve separate cameras', async () => {
    await viewEval(async view => {
      const clone = await view.controller.repository.create('Копия контейнеров', view.board);
      await view.controller.openBoard(clone.id, 'secondary');
    });
    await page.waitForFunction(() => document.querySelectorAll('.knowledge-workspace').length === 2);
    const positions = await evaluate(() => {
      const views = [...window.nocturneApp.knowledgeWorkspace.views.values()]; views[0].view = { x: 120, y: 250, zoom: .6 }; views[0].changed(); views[0].render();
      return views.map(view => ({ id: view.board.id, view: view.view }));
    });
    assert.notEqual(positions[0].id, positions[1].id); assert.notDeepEqual(positions[0].view, positions[1].view);
    await page.screenshot({ path: join(output, 'two-workspaces.png') });
    await evaluate(async () => { await window.nocturneApp.knowledgeWorkspace.leavePane('secondary'); window.nocturneApp.openInPane('secondary', { type: 'kb-tab', kbTab: 'notes' }, { workspaceFlushed: true }); });
  });

  await check('touch viewport and floating editor geometry stay inside the available panel', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await evaluate(() => { const a = window.nocturneApp; a.closeSecondaryPane({ workspaceFlushed: true }); });
    await page.waitForFunction(() => document.body.classList.contains('mobile-shell-active') && document.querySelector('.knowledge-workspace')?.clientWidth >= innerWidth - 20);
    await viewEval(async view => { view.view = { x: 0, y: 0, zoom: 1 }; view.render(); const node = view.board.nodes.find(node => node.ref?.type === 'docs'); await view.controller.windows.open(view, node); });
    await page.locator('.knowledge-window').waitFor();
    await page.locator('.knowledge-window').evaluate(async element => { await Promise.allSettled(element.getAnimations().map(animation => animation.finished)); });
    const geometry = await page.locator('.knowledge-window').evaluate(element => { const rect = element.getBoundingClientRect(), root = element.closest('.knowledge-workspace').getBoundingClientRect(); return { left: rect.left - root.left, right: root.right - rect.right, top: rect.top - root.top, width: rect.width, height: rect.height, rootHeight: root.height }; });
    assert.ok(geometry.left >= 0 && geometry.right >= -1 && geometry.width >= 280 && geometry.height <= geometry.rootHeight, JSON.stringify(geometry));
    await page.screenshot({ path: join(output, 'mobile-editor.png') });
    await page.locator('[data-kw-window-close]').click(); await page.waitForFunction(() => !document.querySelector('.knowledge-window'));
    await page.setViewportSize({ width: 1600, height: 1100 }); await evaluate(async () => { const a = window.nocturneApp; await a.knowledgeWorkspace.openBoard(window.__kwOriginalBoard, 'primary'); });
  });

  await check('concurrent tabs preserve both compositions and offer recovery as a separate workspace', async () => {
    await evaluate(() => window.nocturneApp.knowledgeWorkspace.flush());
    const id = await viewEval(view => view.board.id), other = await page.context().newPage();
    await other.goto(url); await other.waitForFunction(() => window.nocturneApp?.startupInteractionReady);
    await other.evaluate(async id => { const k = window.nocturneApp.knowledgeWorkspace, board = k.repository.get(id); board.title = 'Из другой вкладки'; k.repository.changed(id); await k.repository.flush(id); }, id);
    await viewEval(view => { view.addNode('text', { text: 'Моя сохранённая композиция', x: 1000, y: 700 }); });
    await page.locator('.kw-save-error').waitFor();
    assert.equal(await evaluate(async id => (await window.nocturneApp.db.get('settings', id)).title, id), 'Из другой вкладки');
    await page.locator('.kw-save-error').click(); await menu('Сохранить мою композицию отдельно');
    await page.waitForFunction(id => [...window.nocturneApp.knowledgeWorkspace.views.values()][0].board.id !== id, id);
    assert.ok(await viewEval(view => view.board.nodes.some(node => node.text === 'Моя сохранённая композиция'))); await other.close();
  });

  await check('hundreds of cards are culled outside the visible camera and remain searchable', async () => {
    const result = await viewEval(async view => {
      const { createNode } = await import('/src/features/knowledge-workspace/model.js');
      for (let index = 0; index < 600; index++) view.board.nodes.push(createNode('text', { x: 3000 + index % 30 * 300, y: Math.floor(index / 30) * 200, text: `Карточка ${index}` }));
      view.changed(); const started = performance.now(); view.render(); return { count: view.board.nodes.length, rendered: view.elements.size, duration: performance.now() - started };
    });
    assert.ok(result.count > 600); assert.ok(result.rendered < 60); assert.ok(result.duration < 350, JSON.stringify(result)); return result;
  });

  await check('workspace is protected by E2E and included in the project dump', async () => {
    const result = await evaluate(async () => {
      const a = window.nocturneApp, k = a.knowledgeWorkspace, view = [...k.views.values()][0]; await k.flush();
      const dump = await a.buildNocturneDump();
      a.state.settings.e2e = true; a.state.sessionPassword = 'workspace-test-password'; k.repository.changed(view.board.id); await k.repository.flushAll();
      const raw = await a.db.getRaw('settings', view.board.id), decoded = await a.db.decodeRecord('settings', raw);
      a.state.settings.e2e = false; a.state.sessionPassword = ''; return { protected: raw.protectedStore, plaintext: JSON.stringify(raw).includes('Карта романа'), decoded: decoded.title, exported: dump.payload.settingsRecords.some(record => record.id === view.board.id) };
    });
    assert.equal(result.protected, 'settings'); assert.equal(result.plaintext, false); assert.equal(result.decoded, 'Карта романа'); assert.equal(result.exported, true);
  });

  await check('no uncaught application errors', () => assert.deepEqual(errors, []));
  await evaluate(() => { const a = window.nocturneApp; a.state.settings.e2e = false; a.knowledgeWorkspace.repository.entries.forEach(entry => { entry.saved = entry.revision; }); });
} finally { await browser?.close(); killOwnedProcess(server); }
if (results.some(result => !result.passed)) process.exitCode = 1;
