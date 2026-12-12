import { waitForAsyncCondition } from './qa/wait-for-async-condition.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import JSZip from 'jszip';
import { chromium, _electron } from 'playwright';
import { chooseDefaultInterfaceLanguage } from './qa/first-run-language.mjs';
import { availablePort, killOwnedProcess } from './qa/runner.mjs';

const output = resolve(process.env.NOCTURNE_QA_DIR || 'release/qa/document-actions');
await mkdir(output, { recursive: true });
const port = await availablePort(), url = 'http://127.0.0.1:' + port;
const server = spawn(process.execPath, ['server.mjs'], {
  env: { ...process.env, PORT: String(port) }, windowsHide: true, stdio: 'ignore',
});
const results = [];
const native = process.argv.includes('--electron');
let browser, desktop;

async function scenario(name, mobile, exercise) {
  const page = native ? await desktop.firstWindow() : await browser.newPage({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 720 },
    isMobile: mobile, hasTouch: mobile, reducedMotion: 'reduce',
  });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(20_000);
  const root = page.locator(mobile ? '#mobile-tab-surface' : '#sidebar');
  const card = id => root.locator('.doc-item[data-doc-id="' + id + '"]');
  const shot = label => page.screenshot({ path: resolve(output, name + '-' + label + '.png'), animations: 'disabled' });
  const press = locator => mobile ? locator.tap() : locator.click();
  const library = async () => {
    if (mobile && !await page.locator('#mobile-tab-surface[data-mobile-tab="docs"]').isVisible()) {
      await page.locator('.mobile-bottom-nav [data-action="mobile-open-docs"]').tap();
    }
    await root.locator('.doc-search, [data-mobile-doc-search]').waitFor();
  };
  const ready = async (firstLaunch = false) => {
    await chooseDefaultInterfaceLanguage(page);
    await page.waitForFunction(() => window.nocturneApp?.startupInteractionReady, null, { timeout: 30_000 });
    if (native && firstLaunch && !await page.locator('html[data-skip-preloader][data-auto-language-english][data-skip-tutorial]').count()) {
      await page.locator('#whats-new-overlay [data-action="close-whats-new"]').click();
      await page.locator('#whats-new-overlay').waitFor({ state: 'detached' });
    }
    await library();
  };
  const reload = async () => { await page.reload(); await ready(); };
  const action = async (id, key) => {
    const item = card(id);
    if (!mobile) await item.hover();
    await press(item.locator('[data-doc-menu]'));
    await press(page.locator('#doc-menu-portal .doc-context-menu.open [data-action="' + key + '"]'));
  };
  const folderAction = async (id, key) => {
    const folder = root.locator((mobile ? '.mobile-folder' : '.section-title') + '[data-folder-id="' + id + '"]');
    if (mobile) {
      await folder.locator('.mobile-folder-menu').tap();
      await page.locator('#mobile-folder-menu [data-folder-action="' + key + '"]').tap();
    } else {
      await folder.hover();
      await folder.locator('[data-action="' + key + '"]').click();
    }
  };
  const submit = async (title, selector = '#doc-form') => {
    const form = page.locator('#form-overlay.active ' + selector);
    await form.locator('[name="title"]').fill(title);
    await press(form.locator('[type="submit"]'));
    await form.waitFor({ state: 'hidden' });
  };
  const create = async (title, folder) => {
    if (folder) await folderAction(folder, 'new-doc');
    else await press(root.locator('.documents-create, .mobile-panel-actions [data-action="new-doc"]'));
    await submit(title);
    await page.waitForFunction(title => window.nocturneApp.getFocusedDoc()?.title === title, title);
    await library();
    const id = await page.evaluate(() => window.nocturneApp.state.activeDocId);
    await card(id).waitFor();
    return id;
  };
  const check = async (label, ids, active) => {
    const counts = await root.evaluate((root, mobile) => {
      const lists = [...root.querySelectorAll(mobile ? '.mobile-folder-docs' : '.folder-docs')];
      return lists.map(list => {
        const rows = [...list.querySelectorAll(':scope > .doc-item')];
        const counter = list.previousElementSibling.querySelector(mobile ? '.mobile-folder-head small' : '.folder-doc-count');
        return { count: Number(counter.textContent), ids: rows.map(row => row.dataset.docId),
          current: rows.filter(row => row.getAttribute('aria-current') === 'true').map(row => row.dataset.docId),
          selected: rows.filter(row => row.classList.contains('active')).map(row => row.dataset.docId) };
      });
    }, mobile);
    const stored = await page.evaluate(async () => (await window.nocturneApp.db.getAll('docs')).map(doc => doc.id).sort());
    const actual = counts.flatMap(folder => folder.ids);
    assert.deepEqual(actual, ids, label + ' visible list order');
    assert.deepEqual(stored, [...ids].sort(), label + ' stored IDs');
    assert.deepEqual(counts.flatMap(folder => folder.current), active ? [active] : [], label + ' aria-current');
    assert.deepEqual(counts.flatMap(folder => folder.selected), active ? [active] : [], label + ' selected card');
    for (const folder of counts) assert.equal(folder.count, folder.ids.length, label + ' folder count');
    if (active) {
      assert.ok(await card(active).isVisible(), label + ' selected card is hidden');
      assert.equal(await card(active).evaluate(row => !!row.closest('.collapsed, .folder-docs[inert], .mobile-folder-docs[inert]')), false, label + ' selected card is inaccessible');
      assert.equal(await page.evaluate(() => window.nocturneApp.state.activeDocId), active, label + ' active document');
      if (native) {
        const currentTitle = await page.evaluate(() => window.nocturneApp.getFocusedDoc()?.title);
        assert.equal(await page.locator('#electron-titlebar .doc-name').textContent(), currentTitle, label + ' title bar');
      }
    }
    console.log('OK', name, label, ids.length);
  };
  try {
    if (!native) await page.goto(url);
    await ready(true);
    await exercise({ page, root, card, action, folderAction, library, submit, create, check, shot, reload, press });
    assert.deepEqual(errors, []);
    results.push({ name, status: 'PASS' });
    console.log('PASS', name);
  } catch (error) {
    await shot('failure').catch(() => {});
    results.push({ name, status: 'FAIL', error: [error.stack, ...errors].join('\n') });
    console.error('FAIL', name, error.message);
  } finally {
    if (!native) await page.close();
    await writeFile(resolve(output, 'results.json'), JSON.stringify({ results }, null, 2));
  }
}

async function duplicate({ page, action, create, check, library, shot, reload, card }) {
  const source = await create('Север');
  await check('create', [source], source);
  if (!page.viewportSize() || page.viewportSize().width > 768) {
    const editor = page.locator('.ProseMirror').first();
    await editor.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.insertText('Новая строка до автосохранения');
  }
  await action(source, 'duplicate-doc');
  await page.waitForFunction(id => window.nocturneApp.state.activeDocId !== id, source);
  await library();
  const copy = await page.evaluate(() => window.nocturneApp.state.activeDocId);
  if (page.viewportSize()?.width <= 768) {
    await page.locator('#toast.active').waitFor({ state: 'visible' });
    const notice = await page.evaluate(() => {
      const toast = document.querySelector('#toast'), nav = document.querySelector('.mobile-bottom-nav');
      const rect = toast.getBoundingClientRect(), bounds = nav.getBoundingClientRect();
      const accessible = [...nav.querySelectorAll('button')].every(button => {
        const box = button.getBoundingClientRect();
        return button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
      });
      return { bottom: rect.bottom, top: bounds.top, accessible, pointerEvents: getComputedStyle(toast).pointerEvents };
    });
    assert.ok(notice.bottom <= notice.top && notice.accessible && notice.pointerEvents === 'none', JSON.stringify(notice));
  }
  await shot('before-reload');
  await check('duplicate before any other action', [source, copy], copy);
  if (!page.viewportSize() || page.viewportSize().width > 768) {
    assert.match(await page.locator('.ProseMirror').first().innerText(), /Новая строка до автосохранения/);
  }
  assert.match(await card(copy).innerText(), /Север — (копия|copy)/i);
  await action(source, 'duplicate-doc');
  await page.waitForFunction(id => window.nocturneApp.state.activeDocId !== id, copy);
  await library();
  const second = await page.evaluate(() => window.nocturneApp.state.activeDocId);
  await check('duplicate inactive original', [source, second, copy], second);
  assert.match(await card(second).innerText(), /Север — (копия|copy) 2/i);
  await reload();
  await check('after restart', [source, second, copy], second);
}

async function folders({ page, root, folderAction, submit, create, check, reload, press, action }) {
  await press(root.locator('[data-action="new-folder"]'));
  await submit('Папка теста', '#folder-form');
  const heading = root.locator('[data-action="toggle-folder"]').filter({ hasText: 'Папка теста' });
  const id = await heading.getAttribute('data-folder');
  await folderAction(id, 'rename-folder');
  await submit('Сцены', '#folder-form');
  const folder = root.locator('[data-action="toggle-folder"][data-folder="' + id + '"]');
  await folder.filter({ hasText: 'Сцены' }).waitFor();
  await press(folder);
  assert.equal(await folder.getAttribute('aria-expanded'), 'false');
  const source = await create('Ветер', id);
  assert.equal(await folder.getAttribute('aria-expanded'), 'true');
  await check('create in collapsed folder', [source], source);
  await folderAction(id, 'delete-folder');
  assert.equal(await page.locator('[data-confirm-folder-delete]').isVisible(), false);
  await action(source, 'delete-doc');
  await press(page.locator('[data-confirm-delete]'));
  await page.waitForFunction(() => !window.nocturneApp.state.docs.length);
  await check('delete last chapter', [], null);
  await folderAction(id, 'delete-folder');
  await press(page.locator('[data-confirm-folder-delete]'));
  await page.waitForFunction(id => !window.nocturneApp.state.folders.some(folder => folder.id === id), id);
  await folder.waitFor({ state: 'detached' });
  await reload();
  assert.equal(await folder.count(), 0);
  await check('persist folder deletion', [], null);
}

async function edits({ page, create, card, action, submit, check, reload, press, library }) {
  const a = await create('Лес'), b = await create('Мост');
  await action(a, 'edit-doc');
  await submit('Берег', '#edit-doc-form');
  await card(a).filter({ hasText: 'Берег' }).waitFor();
  await check('edit inactive', [a,b], b);
  await action(b, 'pin-doc');
  await check('pin', [b,a], b);
  await reload();
  await check('pin after reload', [b,a], b);
  await action(b, 'pin-doc');
  await check('unpin', [a,b], b);
  await action(a, 'delete-doc');
  await press(page.locator('#form-overlay.active [data-close-form]'));
  await check('cancel deletion', [a,b], b);
  await action(a, 'delete-doc');
  await press(page.locator('#form-overlay.active [data-confirm-delete]'));
  await page.waitForFunction(() => window.nocturneApp.state.docs.length === 1);
  await check('delete inactive', [b], b);
  await page.evaluate(() => window.nocturneApp.openTrash());
  const restore = page.locator('.trash-manager .utility-row').filter({ hasText: 'Берег' }).locator('[data-trash-restore]');
  await press(restore);
  await restore.waitFor({ state: 'detached' });
  await press(page.locator('.trash-manager [data-close-form]'));
  await library();
  await check('restore', [a,b], a);
  await reload();
  await check('restored after restart', [a,b], a);
}

async function longList({ page, card, action, check, shot, reload }) {
  const ids = await page.evaluate(async () => {
    const app = window.nocturneApp;
    Object.assign(app.state.settings, { windowMaterial: true, compactPanels: true });
    app.applySettings();
    await app.persistSettings();
    const ids = [];
    for (let i = 1; i <= 16; i++) {
      const doc = await app.createDoc(app.defaultFolderId(), 'Глава ' + i, '', { open: false });
      ids.push(doc.id);
    }
    app.selectDoc(ids.at(-1));
    return ids;
  });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await action(ids.at(-1), 'duplicate-doc');
  await page.waitForFunction(() => window.nocturneApp.state.docs.length === 17);
  const copy = await page.evaluate(() => window.nocturneApp.state.activeDocId);
  await check('last chapter copied', [...ids, copy], copy);
  await page.waitForFunction(id => {
    const row = document.querySelector('#sidebar .doc-item[data-doc-id="' + id + '"]');
    const box = row.getBoundingClientRect(), list = row.closest('.docs-list-scroll').getBoundingClientRect();
    const footer = document.querySelector('#sidebar .sidebar-footer').getBoundingClientRect();
    return box.top >= list.top - 1 && box.bottom <= Math.min(footer.top, list.bottom) + 1
      && row.contains(document.elementFromPoint(box.x + 20, box.bottom - 5));
  }, copy, { timeout: 3500 });
  await shot('last-copy');
  await card(ids.at(-1)).click();
  await card(copy).click();
  await reload();
  await check('bottom copy after restart', [...ids, copy], copy);
}

async function storageFailure({ page, create, action, check, reload }) {
  const a = await create('Начало'), b = await create('Финал');
  await page.evaluate(() => {
    const db = window.nocturneApp.db;
    const write = db.atomicWrite.bind(db);
    db.atomicWrite = (records, options) => {
      if (!records.docs?.some(doc => doc.title?.includes('копия'))) return write(records, options);
      db.atomicWrite = write;
      window.rejectedCopy = true;
      return Promise.reject(new DOMException('Test quota', 'QuotaExceededError'));
    };
  });
  await action(a, 'duplicate-doc');
  await page.waitForFunction(() => window.rejectedCopy);
  await check('failed duplication', [a,b], b);
  assert.deepEqual(await page.evaluate(() => window.nocturneApp.state.docs.map(doc => doc.order)), [0,1]);
  await reload();
  await check('failed duplication after restart', [a,b], b);
}

async function recoverForms({ page, root, check, action, create, card, press, reload, folderAction }) {
  const original = await create('Пролог');
  await page.evaluate(() => {
    const db = window.nocturneApp.db;
    const atomicWrite = db.atomicWrite.bind(db), put = db.put.bind(db), remove = db.delete.bind(db);
    const fail = kind => {
      if (window.rejectOperation !== kind) return;
      window.rejectOperation = null;
      throw new DOMException('Test quota', 'QuotaExceededError');
    };
    db.put = async (store, record, ...args) => {
      if (store === 'docs' && record.title === 'Проба') fail('chapter');
      if (store === 'folders' && record.title === 'Архив') fail('folder');
      return put(store, record, ...args);
    };
    db.delete = async (store, id, ...args) => {
      if (store === 'folders') fail('remove');
      return remove(store, id, ...args);
    };
    db.atomicWrite = async (records, options) => {
      if (options?.deletes?.folders) fail('remove');
      if (options?.deletes?.docs) fail('removeDoc');
      return atomicWrite(records, options);
    };
  });
  const reject = kind => page.evaluate(value => { window.rejectOperation = value; }, kind);
  const rejected = () => page.waitForFunction(() => window.rejectOperation === null);
  const retryForm = async (kind, title) => {
    const form = page.locator('#form-overlay.active form');
    await form.locator('[name="title"]').fill(title);
    await reject(kind);
    await press(form.locator('[type="submit"]'));
    await rejected();
    await check('rejected ' + kind, [original], original);
    assert.ok(await form.isVisible(), 'form must retain unsaved fields');
    assert.equal(await form.locator('[name="title"]').inputValue(), title);
    await press(form.locator('[type="submit"]'));
    await form.waitFor({ state: 'hidden' });
  };
  await press(root.locator('[data-action="new-folder"]'));
  await retryForm('folder', 'Архив');
  const folder = root.locator('[data-action="toggle-folder"]').filter({ hasText: 'Архив' });
  const folderId = await folder.getAttribute('data-folder');
  await reject('remove');
  await folderAction(folderId, 'delete-folder');
  await press(page.locator('[data-confirm-folder-delete]'));
  await rejected();
  assert.ok(await folder.isVisible());
  assert.deepEqual(await page.evaluate(async id => {
    const app = window.nocturneApp;
    return [app.state.folders.some(f => f.id === id), !!await app.db.get('folders', id), (await app.db.getAll('trash')).length];
  }, folderId), [true, true, 0]);
  await reject('removeDoc');
  await action(original, 'delete-doc');
  await press(page.locator('[data-confirm-delete]'));
  await rejected();
  await check('failed deletion', [original], original);
  await action(original, 'edit-doc');
  await retryForm('chapter', 'Проба');
  await card(original).filter({ hasText: 'Проба' }).waitFor();
  await press(root.locator('.documents-create'));
  await retryForm('chapter', 'Проба');
  const second = await page.evaluate(() => window.nocturneApp.state.activeDocId);
  await check('resubmitted form', [original, second], second);
  await reload();
  await check('retried after restart', [original, second], second);
  assert.equal(await folder.count(), 1);
}

async function overlappingCopies({ page, create, action, check, reload, shot }) {
  const source = await create('Ручей');
  await page.evaluate(() => {
    const db = window.nocturneApp.db;
    const write = db.atomicWrite.bind(db);
    db.atomicWrite = async (records, options) => {
      if (records.docs?.some(doc => doc.title?.includes('копия')) && !window.completeFirstWrite) {
        await new Promise(resolve => { window.completeFirstWrite = resolve; });
      }
      return write(records, options);
    };
  });
  await action(source, 'duplicate-doc');
  await page.waitForFunction(() => !!window.completeFirstWrite);
  await action(source, 'duplicate-doc');
  await page.evaluate(() => window.completeFirstWrite());
  await page.waitForFunction(() => window.nocturneApp.state.docs.length === 3);
  const rows = await page.evaluate(() => window.nocturneApp.state.docs.map(({ title, id, order }) => ({ title, id, order })));
  await shot('two-copies');
  assert.deepEqual(rows.map(row => row.title), ['Ручей','Ручей — копия','Ручей — копия 2']);
  assert.deepEqual(rows.map(row => row.order), [0,2,1]);
  const ids = [source, rows[2].id, rows[1].id];
  await check('slow double duplication', ids, rows[2].id);
  await reload();
  await check('slow double duplication after restart', ids, rows[2].id);
}

async function preview({ page, create, card, shot, reload }) {
  const id = await create('Тетрадь');
  const editor = page.locator('.primary-pane .ProseMirror').first();
  await editor.click();
  await page.keyboard.press('Control+End');
  const line = 'Листья на ветру';
  await page.keyboard.insertText(line);
  const search = page.locator('#doc-search');
  await search.fill('листья');
  const saved = async text => {
    await waitForAsyncCondition(page, async ({ id, text }) => (await window.nocturneApp.db.get('docs', id))?.summary?.includes(text), { id, text }, { timeout: 6000 });
    assert.equal(await page.evaluate(id => window.nocturneApp.docSaves.get(id), id), true);
  };
  await saved(line);
  await shot('after-save');
  const description = card(id).locator('.doc-desc');
  assert.match(await description.textContent(), /Листья на ветру/);
  await card(id).waitFor({ timeout: 2500 });
  await editor.click();
  await page.keyboard.press('Control+End');
  await page.keyboard.press('Shift+Home');
  await page.keyboard.insertText('Зелёный   холм');
  await saved('Зелёный холм');
  assert.equal(await editor.evaluate(node => getComputedStyle(node).whiteSpace), 'pre-wrap');
  await card(id).waitFor({ state: 'hidden', timeout: 2500 });
  await search.clear();
  await card(id).waitFor({ timeout: 2500 });
  assert.match(await description.textContent(), /Зелёный холм/);
  await reload();
  assert.match(await description.textContent(), /Зелёный холм/);
  assert.match(await editor.innerText(), /Зелёный   холм/);
}

async function activeRight({ page, create, action, check, shot, reload, card }) {
  const doc = await create('Только одна глава');
  const editor = page.locator('.primary-pane .ProseMirror').first();
  await editor.click();
  await page.keyboard.press('Control+End');
  await page.keyboard.insertText('Строка перед сменой стороны');
  await action(doc, 'open-doc-right');
  await shot('opened');
  const panes = await page.evaluate(() => ({
    layout: document.getElementById('workspace-stage').dataset.mode,
    state: window.nocturneApp.state.workspace.mode,
    focused: window.nocturneApp.state.workspace.focusedPaneId,
  }));
  assert.deepEqual(panes, { layout: 'split', state: 'split', focused: 'secondary' });
  const selected = page.locator('.workspace-pane .page-content[data-doc-id="' + doc + '"]');
  assert.equal(await selected.count(), 1);
  await page.locator('.secondary-pane .ProseMirror').first().waitFor();
  assert.match(await selected.first().innerText(), /Строка перед сменой стороны/);
  await check('move the only chapter to the right', [doc], doc);
  await page.locator('.secondary-pane [data-action="close-secondary-pane"]').click();
  await page.locator('#workspace-stage[data-mode="single"] .primary-pane .ProseMirror').first().waitFor({ timeout: 3500 });
  assert.match(await editor.innerText(), /Строка перед сменой стороны/);
  await check('close secondary with empty primary', [doc], doc);
  const other = await create('Следующая глава');
  await action(doc, 'open-doc-right');
  await check('open another on right', [doc,other], doc);
  await action(other, 'open-doc-right');
  await page.locator('.secondary-pane .page-content[data-doc-id="' + other + '"]').waitFor({ timeout: 3500 });
  await page.locator('.primary-pane .page-content[data-doc-id="' + doc + '"]').waitFor({ timeout: 3500 });
  await check('swap by menu', [doc,other], other);
  await card(doc).click();
  await check('focus opposite pane', [doc,other], doc);
  await reload();
  await check('split after restart', [doc,other], doc);
  assert.match(await editor.innerText(), /Строка перед сменой стороны/);
}

async function splitDelete({ page, create, action, check, press, shot, reload }) {
  const left = await create('Запад'), right = await create('Восток');
  await action(left, 'open-doc-right');
  const stale = page.locator('.workspace-pane .page-content[data-doc-id="' + left + '"]');
  await page.locator('.secondary-pane .page-content[data-doc-id="' + left + '"]').waitFor();
  await action(left, 'delete-doc');
  await press(page.locator('[data-confirm-delete]'));
  await page.waitForFunction(() => window.nocturneApp.state.docs.length === 1);
  await shot('after-delete');
  await check('delete document in split', [right], right);
  await stale.waitFor({ state: 'detached', timeout: 2500 });
  assert.equal(await page.locator('.workspace-pane .page-content[data-doc-id="' + right + '"]').count(), 1);
  await reload();
  await check('after restart', [right], right);
}

async function imports({ page, root, create, action, check, reload, shot }) {
  const source = await create('Вступление');
  await root.locator('[data-action="toggle-folder"]').first().click();
  await page.evaluate(() => {
    const db = window.nocturneApp.db;
    const put = db.put.bind(db);
    db.put = (store, record, ...args) => {
      if (store === 'docs' && record.title === 'Сбой') {
        window.failedImport = true;
        throw new DOMException('Test quota', 'QuotaExceededError');
      }
      return put(store, record, ...args);
    };
  });
  await page.locator('#import-input').setInputFiles(['Сбой', 'Рассвет'].map(title =>
    ({ name: title + '.txt', mimeType: 'text/plain', buffer: Buffer.from('Текст главы ' + title) })));
  await page.waitForFunction(() => window.failedImport);
  await page.locator('#kb-import-overlay.active').waitFor({ state: 'detached' });
  const imported = await page.evaluate(() => window.nocturneApp.state.activeDocId);
  await shot('mixed-import');
  await check('only successful import shown', [source, imported], imported);
  await action(imported, 'duplicate-doc');
  await page.waitForFunction(id => window.nocturneApp.state.activeDocId !== id, imported);
  const copy = await page.evaluate(() => window.nocturneApp.state.activeDocId);
  await check('copy of imported chapter', [source, imported, copy], copy);
  await reload();
  await check('import after restart', [source, imported, copy], copy);
  assert.match(await page.locator('.ProseMirror').first().innerText(), /Текст главы Рассвет/);
}

async function split({ page, root, create, action, check, shot, card }) {
  const a = await create('Гора'), b = await create('Река');
  const search = root.locator('#doc-search');
  await search.fill('Гора');
  await action(a, 'duplicate-doc');
  await page.waitForFunction(() => window.nocturneApp.state.docs.length === 3 && window.nocturneApp.getFocusedDoc()?.title.includes('копия'));
  const copy = await page.evaluate(() => window.nocturneApp.state.activeDocId);
  assert.equal(await card(copy).isVisible(), true);
  assert.equal(await card(b).isVisible(), false);
  assert.equal(await root.locator('.section-title:not(.hidden) .folder-doc-count').textContent(), '2', 'only matching rows are counted during search');
  await search.fill('');
  await check('filter cleared', [a,copy,b], copy);
  assert.ok(await root.locator('.doc-folder-empty [data-action="new-doc"]:visible').count(), 'empty folder has a create button after search');
  const download = page.waitForEvent('download');
  await action(a, 'export-doc-menu');
  const file = await download;
  assert.match(file.suggestedFilename(), /Гора.*\.docx$/i);
  const archive = await JSZip.loadAsync(await readFile(await file.path()));
  assert.match(await archive.file('word/document.xml').async('string'), /Гора/);
  await action(b, 'open-doc-right');
  await page.locator('.secondary-pane .page-content').waitFor();
  await shot('split');
  await check('right pane focused', [a,copy,b], b);
  await action(b, 'duplicate-doc');
  await page.waitForFunction(() => window.nocturneApp.state.docs.length === 4 && window.nocturneApp.getFocusedDoc()?.title.startsWith('Река —'));
  const next = await page.evaluate(() => window.nocturneApp.state.activeDocId);
  await check('duplicate while split', [a,copy,b,next], next);
  await page.locator('.secondary-pane [data-action="close-secondary-pane"]').click();
  await check('return to primary', [a,copy,b,next], copy);
}

try {
  for (let i = 0; i < 60; i++) {
    if (await fetch(url).then(response => response.ok).catch(() => false)) break;
    await delay(100);
  }
  if (native) {
    const env = { ...process.env, NOCTURNE_TEST_PROFILE: resolve(output, 'profile') };
    delete env.NOCTURNE_DEV_URL;
    delete env.ELECTRON_DEV_URL;
    delete env.ELECTRON_RUN_AS_NODE;
    desktop = await _electron.launch({ executablePath: resolve('node_modules/electron/dist/electron.exe'), args: ['electron/main.cjs'], env });
    await desktop.firstWindow();
    await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBackgroundThrottling(false));
    await scenario('electron-duplicate', false, duplicate);
  } else {
    browser = await chromium.launch();
    for (const mobile of [false, true]) {
      const device = mobile ? 'touch' : 'desktop';
      await scenario(device + '-duplicate', mobile, duplicate);
      await scenario(device + '-edits', mobile, edits);
      await scenario(device + '-folders', mobile, folders);
    }
    await scenario('filtered-export-split', false, split);
    await scenario('storage-failure', false, storageFailure);
    await scenario('storage-retry', false, recoverForms);
    await scenario('split-delete', false, splitDelete);
    await scenario('import-documents', false, imports);
    await scenario('long-list-blur', false, longList);
    await scenario('open-active-right', false, activeRight);
    await scenario('overlapping-copies', false, overlappingCopies);
    await scenario('autosave-preview', false, preview);
  }
} finally {
  await desktop?.close();
  await browser?.close();
  killOwnedProcess(server);
}
if (results.some(result => result.status === 'FAIL')) process.exitCode = 1;
