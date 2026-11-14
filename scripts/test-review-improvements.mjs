import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { availablePort, killOwnedProcess } from './qa/runner.mjs';

const output = resolve(process.env.NOCTURNE_QA_DIR || 'release/qa/review-improvements');
await mkdir(output, { recursive: true });
const results = [], port = await availablePort(), url = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, PORT: String(port) }, windowsHide: true, stdio: 'ignore' });
let browser;
async function check(name, run, options = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, ...options });
  const page = await context.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.goto(url);
    await page.waitForFunction(() => window.nocturneApp?.startupInteractionReady || document.querySelector('[data-choose-language]'));
    if (await page.locator('[data-choose-language="ru"]').isVisible()) {
      await page.locator('[data-choose-language="ru"]').click(); await page.locator('[data-confirm-language]').click();
      await page.locator('[data-luna-choice="no"]').click();
    }
    await page.waitForFunction(() => window.nocturneApp?.startupInteractionReady);
    await page.evaluate(async () => {
      const a = window.nocturneApp;
      a.state.settings.automaticBackups = false; a.state.settings.timeMachine = false;
      a.state.settings.bookmarkConfirmTextDeletion = false;
      window.__reviewMessages = [];
      const toast = a.toast.bind(a);
      a.toast = (...args) => { window.__reviewMessages.push(args[0]); return toast(...args); };
      await a.createDoc(a.defaultFolderId(), 'Проверка улучшений');
    });
    const measurements = await run(page);
    assert.deepEqual(errors, []);
    results.push({ name, passed: true, measurements });
  } catch (error) {
    const state = await page.evaluate(() => {
      const a = window.nocturneApp, target = a?.history.fragmentTarget, editor = a?.nocturneEditor.getByDocId(a?.getFocusedDoc()?.id);
      return { messages: window.__reviewMessages, text: editor?.getText(), html: editor?.getHTML(), target: target && { docId: target.docId, from: target.from, to: target.to, sameEditor: target.editor === editor, sameContent: target.content === JSON.stringify(editor?.getJSON()) } };
    }).catch(() => null);
    results.push({ name, passed: false, error: error.stack, errors, state });
    await page.screenshot({ path: join(output, `failure-${results.length}.png`), fullPage: true }).catch(() => {});
  } finally { await context.close(); }
  await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2));
  console.log(`${results.at(-1).passed ? 'PASS' : 'FAIL'} ${name}${results.at(-1).error ? '\n' + results.at(-1).error : ''}`);
}

try {
  for (let i = 0; i < 100; i++) { try { if ((await fetch(url)).ok) break; } catch {} await new Promise(resolve => setTimeout(resolve, 100)); }
  browser = await chromium.launch({ channel: process.env.NOCTURNE_BROWSER_CHANNEL || 'chrome', headless: true });
  for (const width of [1440, 390, 320]) await check(`history search, filters, rich fragment, safety restore and native undo at ${width}px`, async page => {
    const ids = await page.evaluate(async () => {
      const a = window.nocturneApp, editor = a.nocturneEditor.get('primary'), doc = a.getFocusedDoc();
      editor.commands.setContent('<p>Old <strong>golden phrase</strong> survives.</p>'); a.nocturneEditor.syncDocFromEditorByDocId(doc.id);
      const saved = await a.history.capture(doc, { reason: 'manual', name: 'Финал до правок' });
      editor.commands.setContent('<p>Other text.</p>'); a.nocturneEditor.syncDocFromEditorByDocId(doc.id);
      await a.history.capture(doc, { reason: 'timer', name: 'Автоматическая версия' });
      editor.commands.setContent('<p>Before <em>current</em> ending.</p>'); await a.saveDocById(doc.id, { silent: true });
      editor.commands.setTextSelection({ from: 1, to: 7 });
      await a.history.open(doc.id);
      return { doc: doc.id, saved: saved.id };
    });
    const search = page.locator('[data-history-search]');
    await search.evaluate(input => { input.__identity = true; });
    await page.locator('[data-history-filter="automatic"]').click();
    assert.equal(await page.locator('[data-history-preview]').count(), 1);
    await page.locator('[data-history-filter="manual"]').click(); await search.fill('golden');
    await page.waitForFunction(() => document.querySelectorAll('[data-history-preview]').length === 1);
    assert.equal(await search.evaluate(input => input.__identity), true);
    assert.equal(await search.evaluate(input => input === document.activeElement), true);
    await page.locator(`[data-history-preview="${ids.saved}"]`).click();
    await page.locator('[data-history-mode="compare"]').click();
    if (width < 600) {
      const paper = page.locator('[data-history-fragment-source] .history-paper-scroll');
      await paper.scrollIntoViewIfNeeded();
      const visibleHeight = await paper.evaluate(node => {
        const rect = node.getBoundingClientRect(); let top = Math.max(0, rect.top), bottom = Math.min(innerHeight, rect.bottom);
        for (let parent = node.parentElement; parent; parent = parent.parentElement) if (/auto|scroll|hidden|clip/.test(getComputedStyle(parent).overflowY)) { const box = parent.getBoundingClientRect(); top = Math.max(top, box.top); bottom = Math.min(bottom, box.bottom); }
        return bottom - top;
      });
      assert.ok(visibleHeight >= 120, `History preview is clipped to ${visibleHeight}px`);
      await page.screenshot({ path: join(output, `history-preview-${width}.png`) });
    }
    const selectFragment = async () => {
      await page.locator('[data-history-fragment-source] strong').evaluate(node => {
        const range = document.createRange(); range.selectNode(node);
        const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range);
      });
      await page.waitForFunction(() => !document.querySelector('[data-history-fragment]').disabled);
      await page.locator('[data-history-fragment]').click();
      await page.waitForFunction(() => window.nocturneApp.nocturneEditor.get('primary').getText().startsWith('golden phrase') && !document.querySelector('[data-history-fragment][aria-busy]'));
    };
    await selectFragment();
    const restored = await page.evaluate(async () => {
      const a = window.nocturneApp, doc = a.getFocusedDoc(), editor = a.nocturneEditor.get('primary');
      const safety = await a.db.get('snapshots', doc.historyUndoId);
      return { text: editor.getText(), html: editor.getHTML(), safety: safety.ast.blocks[0].html, persisted: (await a.db.get('docs', doc.id)).pmJson };
    });
    assert.equal(restored.text, 'golden phrase current ending.'); assert.match(restored.html, /<strong>golden phrase<\/strong>/); assert.match(restored.safety, /Before/);
    assert.match(JSON.stringify(restored.persisted), /golden phrase/);
    await page.evaluate(async () => { const a = window.nocturneApp; await a.history.undo(); });
    assert.equal(await page.evaluate(() => window.nocturneApp.nocturneEditor.get('primary').getText()), 'Before current ending.');
    await page.evaluate(async ids => { const a = window.nocturneApp; document.getElementById('form-overlay').classList.remove('active'); a.nocturneEditor.get('primary').commands.setTextSelection({ from: 1, to: 7 }); await a.history.open(ids.doc, ids.saved, 'compare'); }, ids);
    await selectFragment();
    await page.evaluate(() => window.nocturneApp.nocturneEditor.get('primary').commands.undo());
    assert.equal(await page.evaluate(() => window.nocturneApp.nocturneEditor.get('primary').getText()), 'Before current ending.');
    await page.screenshot({ path: join(output, `history-${width}.png`) });
    const overflow = await page.locator('.history-modal').evaluate(node => node.scrollWidth > node.clientWidth + 2);
    assert.equal(overflow, false);
    return { width, inputPreserved: true, richFragment: true, safetyVersion: true, nativeUndo: true };
  }, { viewport: { width, height: width === 320 ? 740 : 1000 }, ...(width < 600 ? { isMobile: true, hasTouch: true } : {}) });

  await check('rich note bookmarks, history restore/undo, copy and form editing survive reopening', async page => {
    const result = await page.evaluate(async () => {
      const a = window.nocturneApp;
      const { anchorAt, makeBookmark, textIndex } = await import('/src/features/bookmark-model.js');
      a.state.lore.notes.push(a.normalizeNote({ id: 'cycle-note', title: 'Полный цикл', body: 'First\nSecond', bookmarks: [makeBookmark(anchorAt(textIndex('First\nSecond'), 6, 12, 'range'))] }));
      await a.saveLore(); a.openNoteAsDocument('cycle-note');
      const doc = a.getFocusedDoc(), editor = a.nocturneEditor.get('primary');
      const initial = doc.bookmarks[0].parts[0].anchor;
      editor.commands.setTextSelection({ from: 8, to: 14 }); editor.commands.toggleBold();
      await a.saveDocById(doc.id, { silent: true });
      const snapshot = await a.history.capture(doc, { reason: 'manual', name: 'Запись с закладкой' });
      editor.commands.insertContentAt(1, 'New '); await a.saveDocById(doc.id, { silent: true });
      await a.history.restore(snapshot.id, { text: true, bookmarks: true });
      const restored = editor.getText();
      await a.history.undo(doc.id);
      const undone = editor.getText(), copy = await a.history.copy(snapshot);
      return { initial, restored, undone, copyIsNote: !!copy.isNoteDoc, copyTitle: copy.title, persistedNote: (await a.db.get('lore', 'world')).notes.find(note => note.id === doc.id).body };
    });
    assert.equal(result.initial.quote, 'Second'); assert.equal(result.initial.from, 8);
    assert.equal(result.restored, 'First\n\nSecond'); assert.equal(result.undone, 'New First\n\nSecond'); assert.equal(result.copyIsNote, false);
    await page.evaluate(() => { const a = window.nocturneApp; a.openNoteAsDocument('cycle-note'); a.editLore('notes', 'cycle-note'); });
    const body = page.locator('#lore-form [name="body"]');
    const original = await body.inputValue(); await body.fill(`Prefix ${original}`);
    await page.locator('#lore-form [type="submit"]').click();
    await page.waitForFunction(async () => (await window.nocturneApp.db.get('lore', 'world')).notes.find(note => note.id === 'cycle-note').body.startsWith('Prefix'));
    const bookmark = await page.evaluate(() => window.nocturneApp.getNoteDoc('cycle-note').bookmarks[0].parts[0].anchor);
    assert.equal(bookmark.quote, 'Second'); assert.equal(bookmark.status, 'attached');
    await page.reload(); await page.waitForFunction(() => window.nocturneApp?.startupInteractionReady);
    const reopened = await page.evaluate(() => { const a = window.nocturneApp; a.openNoteAsDocument('cycle-note'); return { text: a.nocturneEditor.get('primary').getText(), bookmarks: a.getFocusedDoc().bookmarks }; });
    assert.match(reopened.text, /^Prefix New First/); assert.equal(reopened.bookmarks[0].parts[0].anchor.quote, 'Second');
    return { ...result, formBookmark: bookmark, reload: true };
  });

  await check('history rejects a stale fragment destination without changing its text', async page => {
    const result = await page.evaluate(async () => {
      const a = window.nocturneApp, editor = a.nocturneEditor.get('primary'), doc = a.getFocusedDoc();
      editor.commands.setContent('<p>Initial text.</p>'); await a.saveDocById(doc.id, { silent: true });
      await a.history.open(doc.id);
      editor.commands.insertContentAt(1, 'New ');
      let rejected = false;
      try { await a.history.restoreFragment('<strong>Old text</strong>'); } catch { rejected = true; }
      return { rejected, text: editor.getText(), snapshots: (await a.history.records(doc.id)).length };
    });
    assert.equal(result.rejected, true); assert.equal(result.text, 'New Initial text.'); assert.equal(result.snapshots, 0);
    return result;
  });

  await check('failed note history write preserves the current card, editor and stored text', async page => {
    const result = await page.evaluate(async () => {
      const a = window.nocturneApp;
      a.state.lore.notes.push(a.normalizeNote({ id: 'failure-note', title: 'Failure', body: 'Original' })); await a.saveLore(); a.openNoteAsDocument('failure-note');
      const doc = a.getFocusedDoc(), editor = a.nocturneEditor.get('primary');
      doc.notes = 'Side notes before'; await a.saveDocById(doc.id, { silent: true });
      const version = await a.history.capture(doc, { reason: 'manual' });
      editor.commands.insertContentAt(1, 'Current '); doc.notes = 'Side notes after'; await a.saveDocById(doc.id, { silent: true });
      const atomic = a.db.atomicWrite.bind(a.db);
      a.db.atomicWrite = (records, ...args) => records.snapshots && records.lore ? Promise.reject(new Error('Controlled history write failure')) : atomic(records, ...args);
      let rejected = false;
      try { await a.history.restore(version.id, { text: true, notes: true }); } catch { rejected = true; } finally { a.db.atomicWrite = atomic; }
      const stored = (await a.db.get('lore', 'world')).notes.find(note => note.id === doc.id);
      const unchanged = { rejected, editor: editor.getText(), card: a.state.lore.notes.find(note => note.id === doc.id).body, stored: stored.body, notes: stored.notes };
      await a.history.restore(version.id, { text: true, notes: true });
      const restored = (await a.db.get('lore', 'world')).notes.find(note => note.id === doc.id);
      return { unchanged, restored: { body: restored.body, notes: restored.notes } };
    });
    assert.deepEqual(result.unchanged, { rejected: true, editor: 'Current Original', card: 'Current Original', stored: 'Current Original', notes: 'Side notes after' });
    assert.deepEqual(result.restored, { body: 'Original', notes: 'Side notes before' });
    return result;
  });

  await check('two tabs preserve both conflicting versions of the same rich note', async page => {
    await page.evaluate(async () => {
      const a = window.nocturneApp; a.state.settings.liveSave = false;
      a.state.lore.notes.push(a.normalizeNote({ id: 'concurrent-note', title: 'Concurrent', body: 'Original' })); await a.saveLore(); a.openNoteAsDocument('concurrent-note');
      await a.saveDocById('concurrent-note', { silent: true });
    });
    const other = await page.context().newPage();
    try {
      await other.goto(url); await other.waitForFunction(() => window.nocturneApp?.startupInteractionReady);
      await other.evaluate(() => { const a = window.nocturneApp; a.state.settings.liveSave = false; a.openNoteAsDocument('concurrent-note'); });
      assert.equal(await page.evaluate(async () => { const a = window.nocturneApp; a.nocturneEditor.get('primary').commands.setContent('<p>Remote version</p>'); return a.saveDocById('concurrent-note', { silent: true }); }), true);
      const result = await other.evaluate(async () => {
        const a = window.nocturneApp; a.nocturneEditor.get('primary').commands.setContent('<p>Local version</p>');
        const saved = await a.saveDocById('concurrent-note', { silent: true });
        const conflicts = await a.db.getAll('syncConflicts');
        const stored = (await a.db.get('lore', 'world')).notes.find(note => note.id === 'concurrent-note');
        return { saved, stored: stored.body, conflicts: conflicts.filter(record => record.store === 'lore').map(record => ({ local: record.local.value.notes.find(note => note.id === 'concurrent-note').body, remote: record.remote.value.notes.find(note => note.id === 'concurrent-note').body })) };
      });
      assert.equal(result.saved, false); assert.equal(result.stored, 'Remote version');
      assert.ok(result.conflicts.some(record => record.local === 'Local version' && record.remote === 'Remote version'));
      return result;
    } finally { await other.close(); }
  });

  await check('encrypted rich note history and immediate backup retain protection and current text', async page => {
    const result = await page.evaluate(async () => {
      const a = window.nocturneApp; a.state.settings.e2e = true; a.state.sessionPassword = 'isolated-review-password';
      a.state.lore.notes.push(a.normalizeNote({ id: 'encrypted-note', title: 'Protected note', body: 'Private original' })); await a.saveLore(); a.openNoteAsDocument('encrypted-note');
      const doc = a.getFocusedDoc(), editor = a.nocturneEditor.get('primary');
      await a.saveDocById(doc.id, { silent: true }); const snapshot = await a.history.capture(doc, { reason: 'manual' });
      editor.commands.insertContentAt(1, 'Latest '); const dump = await a.buildNocturneDump();
      const raw = dump.payload.lores.find(world => world.id === 'world'), decoded = await a.db.decodeRecord('lore', raw);
      const body = decoded.notes.find(note => note.id === doc.id).body;
      await a.history.restore(snapshot.id, { text: true });
      return { body, protected: raw.protectedStore, leaked: JSON.stringify(raw).includes('Private original'), snapshotProtected: (await a.db.getRaw('snapshots', snapshot.id)).protectedStore, restored: editor.getText() };
    });
    assert.equal(result.body, 'Latest Private original'); assert.equal(result.protected, 'lore'); assert.equal(result.leaked, false); assert.equal(result.snapshotProtected, 'snapshots'); assert.equal(result.restored, 'Private original');
    return result;
  });

  for (const width of [1440, 320]) await check(`backup comparison uses current unsaved editor and all worlds at ${width}px`, async page => {
    await page.evaluate(async () => {
      const a = window.nocturneApp, editor = a.nocturneEditor.get('primary');
      editor.commands.setContent('<p>Original text.</p>'); await a.flushOpenDocuments();
      const dump = await a.buildNocturneDump();
      editor.commands.setContent('<p>Unsaved change.</p>');
      dump.payload.docs.push({ ...structuredClone(dump.payload.docs[0]), id: 'backup-only', title: 'Только в копии' });
      for (let i = 0; i < 60; i++) dump.payload.docs.push({ id: `extra-${i}`, title: `Extra ${i}`, ast: { blocks: [] } });
      a.openProjectImportPreview(dump, 'comparison.nocturnedump');
    });
    await page.locator('[data-backup-filter="changed"]').waitFor();
    assert.match(await page.locator('[data-backup-filter="changed"]').innerText(), /[1-9]/);
    await page.locator('[data-backup-filter="added"]').click();
    assert.match(await page.locator('[data-backup-comparison-list]').innerText(), /Только в копии/);
    assert.equal(await page.locator('.backup-comparison-row').count(), 50);
    await page.locator('[data-backup-more]').click();
    assert.equal(await page.locator('.backup-comparison-row').count(), 61);
    const bounds = await page.locator('.project-dump-modal').evaluate(node => ({ overflow: node.scrollWidth > node.clientWidth + 2, width: node.getBoundingClientRect().width, viewport: innerWidth }));
    assert.equal(bounds.overflow, false); assert.ok(bounds.width <= bounds.viewport);
    for (const button of await page.locator('.project-dump-modal > .form-actions button').all()) {
      await button.scrollIntoViewIfNeeded();
      const rect = await button.boundingBox(); assert.ok(rect.x >= 0 && rect.x + rect.width <= width + 1);
    }
    await page.screenshot({ path: join(output, `backup-${width}.png`) });
    return bounds;
  }, { viewport: { width, height: width === 320 ? 740 : 1000 }, ...(width < 600 ? { isMobile: true, hasTouch: true } : {}) });

  await check('new history and comparison controls translate into English and Ukrainian', async page => {
    const result = [];
    for (const language of ['en', 'uk']) {
      await page.evaluate(async language => { const { setLocale } = await import('/src/core/i18n.js'); setLocale(language); await window.nocturneApp.history.open(); }, language);
      const search = await page.locator('[data-history-search]').getAttribute('placeholder');
      assert.match(search, language === 'en' ? /Search version/ : /Пошук за назвою/);
      await page.evaluate(async () => { const a = window.nocturneApp; const dump = await a.buildNocturneDump(); a.openProjectImportPreview(dump, 'test.nocturnedump'); });
      await page.locator('[data-backup-filter="same"]').waitFor();
      const same = await page.locator('[data-backup-filter="same"]').innerText();
      assert.match(same, language === 'en' ? /Unchanged/ : /Збігаються/);
      result.push({ language, search, same });
    }
    return result;
  });
} finally { await browser?.close(); await killOwnedProcess(server); }
if (results.some(result => !result.passed)) process.exitCode = 1;
