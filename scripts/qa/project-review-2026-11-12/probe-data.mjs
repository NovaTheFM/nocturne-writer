import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';

const output = process.env.NOCTURNE_AUDIT_OUTPUT || 'reports/audit-2026-11-12/data-evidence';
await mkdir(output, { recursive: true });
const port = 5373, url = `http://localhost:${port}`;
const server = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, PORT: String(port) }, windowsHide: true, stdio: 'ignore' });
let browser;
const observations = [];
const record = (id, evidence) => { observations.push({ id, evidence }); console.log(JSON.stringify({ id, evidence })); };
try {
  for (let n = 0; n < 100; n++) { try { if ((await fetch(url)).ok) break; } catch {} await new Promise(resolve => setTimeout(resolve, 100)); }
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const first = await context.newPage(); first.setDefaultTimeout(15000);
  await first.goto(url); await first.locator('[data-choose-language="ru"]').click(); await first.locator('[data-confirm-language]').click();
  await first.locator('[data-luna-choice="no"]').click(); await first.waitForFunction(() => window.nocturneApp.startupInteractionReady);
  const second = await context.newPage(); second.setDefaultTimeout(15000);
  await second.goto(url); await second.waitForFunction(() => window.nocturneApp.startupInteractionReady);
  for (const page of [first, second]) await page.evaluate(() => {
    const a = window.nocturneApp, put = a.db.put.bind(a.db);
    window.__loreWrites = [];
    a.db.put = async function(store, value, ...options) {
      if (store === 'lore') window.__loreWrites.push({ names: value.characters?.map(c => c.name), stack: new Error().stack });
      return put(store, value, ...options);
    };
  });
  for (const [page, name] of [[first, 'Альфа'], [second, 'Бета']]) {
    await page.evaluate(() => window.nocturneApp.editLore('characters'));
    await page.locator('#form-overlay input[name="firstName"]').fill(name);
    await page.locator('#form-overlay textarea[name="body"]').fill('Описание для проверки сохранения из двух вкладок.');
    await page.locator('#form-overlay button[type="submit"]').click();
    await page.waitForFunction(name => window.nocturneApp.state.lore.characters.some(character => character.name === name), name);
    await page.waitForTimeout(500);
    record(`after-${name}`, await page.evaluate(async () => ({ state: window.nocturneApp.state.lore.characters.map(c => c.name), stored: (await window.nocturneApp.db.get('lore', 'world')).characters.map(c => c.name), writes: window.__loreWrites })));
  }
  record('two-tab-lore', await second.evaluate(async () => {
    const a = window.nocturneApp;
    return { names: (await a.db.get('lore', 'world')).characters.map(character => character.name), conflicts: await a.db.getAll('syncConflicts'), trash: (await a.db.getAll('trash')).map(record => record.title) };
  }));
  await first.evaluate(async () => { const a = window.nocturneApp; a.state.lore.characters.push(a.normalizeCharacter({ id: 'tab-a', name: 'ПЕРВАЯ ВКЛАДКА' })); await a.saveLore(); });
  record('two-tab-direct-first', await first.evaluate(async () => (await window.nocturneApp.db.get('lore', 'world')).characters.map(c => c.name)));
  await second.evaluate(async () => { const a = window.nocturneApp; a.state.lore.characters.push(a.normalizeCharacter({ id: 'tab-b', name: 'ВТОРАЯ ВКЛАДКА' })); await a.saveLore(); });
  record('two-tab-direct-second', await second.evaluate(async () => ({ names: (await window.nocturneApp.db.get('lore', 'world')).characters.map(c => c.name), conflicts: (await window.nocturneApp.db.getAll('syncConflicts')).length })));
  await second.screenshot({ path: `${output}/two-tab-lore.png` });
  record('entity-mentions-limit', await second.evaluate(async () => {
    const a = window.nocturneApp, character = a.state.lore.characters.find(character => character.name === 'Бета');
    await a.createDoc(a.defaultFolderId(), 'Двадцать пять упоминаний');
    a.nocturneEditor.get('primary').commands.setContent(`<p>${Array.from({ length: 25 }, (_, index) => `Бета пришла в сцену ${index + 1}.`).join(' ')}</p>`);
    await a.flushOpenDocuments();
    const doc = a.getFocusedDoc(), matches = a.collectDocMatches(doc, 'Бета', { caseSensitive: false, wholeWords: true });
    a.state.settings.searchShowAll = true;
    a.openEntityMentions('character', character.id);
    const modal = document.querySelector('.mentions-modal');
    return { expected: 25, matches: matches.length, summary: modal.querySelector('.modal-head-row p').textContent, displayed: modal.querySelectorAll('.search-snippet').length, showAll: a.state.settings.searchShowAll, actions: [...modal.querySelectorAll('button')].map(button => button.dataset.action || button.textContent.trim()) };
  }));
  await second.waitForTimeout(650);
  await second.screenshot({ path: `${output}/entity-mentions-limit.png` });
  await second.locator('.mentions-modal [data-close-form]').click();
  record('note-dump-immediate-edit', await second.evaluate(async () => {
    const a = window.nocturneApp;
    a.state.lore.notes.push(a.normalizeNote({ id: 'dump-note', title: 'Проверка резервной копии', body: 'ПРЕЖНИЙ ТЕКСТ' }));
    await a.saveLore(); a.openNoteAsDocument('dump-note');
    const editor = a.nocturneEditor.get('primary');
    editor.commands.setContent('<p>НОВЫЙ ТЕКСТ ДЛЯ КОПИИ</p>');
    const dump = await a.buildNocturneDump();
    return { editor: editor.getText(), exported: dump.payload.lores.find(world => world.id === 'world').notes.find(note => note.id === 'dump-note').body };
  }));
  record('note-spellcheck', await second.evaluate(() => {
    const a = window.nocturneApp, editor = a.nocturneEditor.get('primary');
    editor.commands.setContent('<p>сдесь слово</p>'); editor.commands.blur();
    a.state.settings.strictSpellcheck = true; a.updateTypoHighlights();
    const match = a.typoMatchIndex.find(match => match.rawText === 'сдесь');
    const before = editor.getText(), applied = match ? a.applyTypoReplacement(match) : null;
    return { match, before, after: editor.getText(), applied };
  }));
  record('note-live-draft', await second.evaluate(async () => {
    const a = window.nocturneApp;
    await a.flushOpenDocuments();
    a.state.settings.liveSave = true;
    const editor = a.nocturneEditor.get('primary');
    editor.commands.setContent('<p>ТЕКСТ ДЛЯ АВАРИЙНОГО ВОССТАНОВЛЕНИЯ</p>');
    await a.draftWrites.get('dump-note');
    return { enabled: a.state.settings.liveSave, editor: editor.getText(), draft: (await a.db.get('drafts', 'dump-note')) || null, stored: (await a.db.get('lore', 'world')).notes.find(note => note.id === 'dump-note').body };
  }));
  await context.close();
} finally {
  await browser?.close(); server.kill(); await writeFile(`${output}/observations.json`, JSON.stringify(observations, null, 2));
}
