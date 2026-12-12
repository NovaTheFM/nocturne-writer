import { waitForAsyncCondition } from '../wait-for-async-condition.mjs';
import { chromium } from 'playwright';
import JSZip from 'jszip';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';

const output = process.env.NOCTURNE_AUDIT_OUTPUT || 'reports/audit-2026-11-12/evidence';
await mkdir(output, { recursive: true });
const port = 5371, url = `http://localhost:${port}`;
const server = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, PORT: String(port) }, windowsHide: true, stdio: 'ignore' });
let browser;
const observations = [];
const record = (id, evidence) => { observations.push({ id, evidence }); console.log(JSON.stringify({ id, evidence })); };
try {
  for (let n = 0; n < 100; n++) { try { if ((await fetch(url)).ok) break; } catch {} await new Promise(resolve => setTimeout(resolve, 100)); }
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage(); page.setDefaultTimeout(15000);
  page.on('pageerror', error => record('pageerror', error.message));
  await page.goto(url);
  await page.locator('[data-choose-language="ru"]').click();
  await page.locator('[data-confirm-language]').click();
  await page.locator('[data-luna-choice="no"]').click();
  await page.waitForFunction(() => window.nocturneApp.startupInteractionReady);
  await page.evaluate(async () => {
    const a = window.nocturneApp;
    await a.createDoc(a.defaultFolderId(), 'Контрольная глава');
    window.__manuscriptId = a.getFocusedDoc().id;
    a.nocturneEditor.get('primary').commands.setContent('<p>Текст контрольной главы.</p>');
    await a.flushOpenDocuments();
    a.state.lore.notes.push(a.normalizeNote({ id: 'audit-note', title: 'Запись для аудита', body: 'Исходный текст записи.' }));
    await a.saveLore();
    a.openNoteAsDocument('audit-note');
  });
  await page.locator('.page-content-prosemirror').first().waitFor();
  await page.locator('.page-content-prosemirror').first().click();
  await page.keyboard.press('Control+f'); await page.waitForTimeout(350);
  record('note-search', await page.evaluate(() => ({ session: window.nocturneApp.searchSession, panelActive: document.getElementById('doc-search-panel').classList.contains('active'), activeDoc: window.nocturneApp.getFocusedDoc()?.id })));
  await page.evaluate(() => { window.nocturneApp.closeDocumentSearch(); window.nocturneApp.nocturneEditor.get('primary').chain().focus().setTextSelection({ from: 1, to: 9 }).run(); });
  await page.keyboard.press('Control+Shift+b'); await page.waitForTimeout(500);
  record('note-bookmark', await page.evaluate(() => ({ source: window.nocturneApp.bookmarks.paneSource('primary')?.key || null, count: window.nocturneApp.state.lore.notes.find(n => n.id === 'audit-note').bookmarks.length, toast: document.getElementById('toast')?.textContent })));
  record('note-history', await page.evaluate(async () => {
    const a = window.nocturneApp; await a.createSnapshot(false, { name: 'Проверочная версия' }); await a.showHistory();
    return { snapshots: (await a.db.getAll('snapshots')).filter(s => s.docId === 'audit-note').length, modal: !!document.querySelector('.history-modal'), toast: document.getElementById('toast')?.textContent };
  }));
  await page.evaluate(() => window.nocturneApp.closeOverlay(document.getElementById('form-overlay')));
  await page.waitForTimeout(350);
  record('note-export', await page.evaluate(() => {
    const a = window.nocturneApp, blob = a.exportDocById('audit-note', { returnBlob: true });
    return { exported: !!blob, toast: document.getElementById('toast')?.textContent };
  }));
  record('note-ai-apply', await page.evaluate(() => {
    const a = window.nocturneApp, doc = a.getFocusedDoc(), editor = a.nocturneEditor.get('primary');
    editor.commands.focus('end');
    const target = a.captureAssistantTargetSnapshot('continue', doc, 'primary');
    const before = editor.getText();
    const inserted = a.insertSuggestion(' Продолжение для проверки.', { ok: true, doc, paneId: 'primary', target, kind: 'continue', silent: true });
    a.acceptSuggestion();
    const result = { inserted, target: !!target, before, after: a.nocturneEditor.get('primary').getText(), suggestionRemains: !!a.state.suggestion };
    a.clearSuggestion(); return result;
  }));
  await page.evaluate(() => window.nocturneApp.openReplaceWindow());
  await page.locator('[data-replace-find]').fill('Исходный');
  record('note-replace', await page.evaluate(() => ({ matches: window.nocturneApp.replaceSession?.matches.length, text: window.nocturneApp.nocturneEditor.get('primary').getText(), summary: document.getElementById('replace-summary')?.textContent })));
  await page.locator('#form-overlay [data-close-form]').click();
  record('note-typo-correction', await page.evaluate(() => {
    const a = window.nocturneApp, editor = a.nocturneEditor.get('primary');
    editor.commands.setContent('<p>превет </p>'); editor.commands.blur();
    a.state.settings.strictSpellcheck = true; a.updateTypoHighlights();
    const match = a.typoMatchIndex.find(match => match.rawText === 'превет');
    const applied = match ? a.applyTypoReplacement(match) : null;
    return { match, applied, text: editor.getText() };
  }));
  await page.evaluate(() => window.nocturneApp.selectDoc(window.__manuscriptId));
  await page.waitForTimeout(650);
  record('sticky-note-controls', await page.evaluate(() => ({ pane: window.nocturneApp.getPane('primary'), docIsNote: !!window.nocturneApp.getFocusedDoc()?.isNoteDoc, closeNoteButtons: [...document.querySelectorAll('.workspace-pane [data-action="exit-note-doc"]')].filter(el => el.checkVisibility()).length })));
  await page.screenshot({ path: `${output}/sticky-note-controls.png` });
  await page.evaluate(() => window.nocturneApp.openNoteAsDocument('audit-note'));
  await page.evaluate(async () => {
    const a = window.nocturneApp;
    a.state.settings.bookmarkConfirmTextDeletion = false;
    a.nocturneEditor.get('primary').commands.setContent('<p><strong>СТАРЫЙ</strong> <em>текст.</em></p>');
    await a.flushOpenDocuments(); await a.exitNoteDoc();
  });
  const cardExport = await page.evaluate(async () => {
    const a = window.nocturneApp, note = a.state.lore.notes.find(note => note.id === 'audit-note');
    const download = a.downloadBlob;
    let blob, filename;
    a.downloadBlob = (value, name) => { blob = value; filename = name; };
    try { a.exportNoteAsDocx(note, 'rich-note'); }
    finally { a.downloadBlob = download; }
    return { source: note.pmJson, body: note.body, filename, mime: blob.type, bytes: Array.from(new Uint8Array(await blob.arrayBuffer())) };
  });
  const archive = await JSZip.loadAsync(Buffer.from(cardExport.bytes));
  const documentXml = await archive.file('word/document.xml').async('string');
  await writeFile(`${output}/note-card-export-document.xml`, documentXml);
  const { bytes, ...exportSummary } = cardExport;
  record('note-card-export', { ...exportSummary, bytes: bytes.length, containsText: documentXml.includes('СТАРЫЙ') && documentXml.includes('текст.'), boldRun: /<w:b(?:\s|\/|>)/u.test(documentXml), italicRun: /<w:i(?:\s|\/|>)/u.test(documentXml) });
  await page.waitForTimeout(1000);
  await page.evaluate(() => window.nocturneApp.editLore('notes', 'audit-note'));
  await page.locator('#form-overlay textarea[name="body"]').fill('НОВЫЙ текст из формы.');
  await page.locator('#form-overlay form button[type="submit"]').click();
  await waitForAsyncCondition(page, async () => (await window.nocturneApp.db.get('lore', 'world')).notes.find(n => n.id === 'audit-note').body === 'НОВЫЙ текст из формы.');
  await page.waitForTimeout(1000);
  record('note-form-storage', await page.evaluate(async () => (await window.nocturneApp.db.get('lore', 'world')).notes.find(n => n.id === 'audit-note')));
  await page.reload(); await page.waitForFunction(() => window.nocturneApp.startupInteractionReady);
  await page.evaluate(() => window.nocturneApp.openNoteAsDocument('audit-note'));
  record('note-form-reopen', await page.evaluate(() => ({ body: window.nocturneApp.state.lore.notes.find(n => n.id === 'audit-note').body, editorText: window.nocturneApp.nocturneEditor.get('primary').getText() })));
  await page.screenshot({ path: `${output}/note-form-reopen.png` });
  record('note-search-internals', await page.evaluate(async () => {
    const { searchKnowledge } = await import('/src/features/knowledge-search.js');
    const a = window.nocturneApp;
    return searchKnowledge([{ ...a.state.lore, id: 'world' }], 'paragraph').filter(result => result.id === 'audit-note');
  }));
  record('note-world-switch', await page.evaluate(async () => {
    const a = window.nocturneApp;
    await a.flushOpenDocuments();
    const original = structuredClone(a.state.lore);
    await a.db.put('lore', { id: 'audit-other-world', title: 'Другое произведение', characters: [], locations: [], notes: [], timeline: [], rules: [] });
    a.state.settings.activeLoreId = 'audit-other-world'; a.applySettingSideEffects('activeLoreId');
    await new Promise(resolve => setTimeout(resolve, 600));
    const editor = a.nocturneEditor.get('primary');
    editor.commands.insertContent(' НОВАЯ ФРАЗА ПОСЛЕ СМЕНЫ МИРА.');
    const saved = await a.saveDocById('audit-note', { silent: true });
    return { activeLore: a.state.activeLoreId, focused: a.getFocusedDoc()?.id, editorText: editor.getText(), saved, storedBody: (await a.db.get('lore', 'world')).notes.find(n => n.id === 'audit-note').body, originalBody: original.notes.find(n => n.id === 'audit-note').body };
  }));
  record('note-delete-no-manuscripts', await page.evaluate(async () => {
    const a = window.nocturneApp;
    a.state.settings.activeLoreId = 'world'; a.state.activeLoreId = 'world'; a.state.lore = await a.loadLore();
    await a.db.clear('docs'); a.state.docs = [];
    a.openNoteAsDocument('audit-note');
    await a.deleteLore('notes', 'audit-note');
    return { pane: a.getPane('primary'), editorPresent: !!document.querySelector('.page-content-prosemirror'), editorText: document.querySelector('.page-content-prosemirror')?.textContent, recordPresent: (await a.db.get('lore', 'world')).notes.some(note => note.id === 'audit-note') };
  }));
  if (await page.locator('.page-content-prosemirror').count()) {
    await page.locator('.page-content-prosemirror').click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type(' ПОСЛЕ УДАЛЕНИЯ МОЖНО ПЕЧАТАТЬ');
    record('note-delete-editor-input', await page.evaluate(async () => ({ editorText: document.querySelector('.page-content-prosemirror')?.textContent, recordPresent: (await window.nocturneApp.db.get('lore', 'world')).notes.some(note => note.id === 'audit-note') })));
  }
  await context.close();
} finally {
  await browser?.close(); server.kill();
  await writeFile(`${output}/note-observations.json`, JSON.stringify(observations, null, 2));
}
