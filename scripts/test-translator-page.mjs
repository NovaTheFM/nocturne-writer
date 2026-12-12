import { waitForAsyncCondition } from './qa/wait-for-async-condition.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron, chromium } from 'playwright';
import { chooseDefaultInterfaceLanguage } from './qa/first-run-language.mjs';

const native = process.argv.includes('--electron');
const output = process.env.NOCTURNE_QA_DIR || (native ? 'release/qa/translator-electron' : 'release/qa/translator-browser');
const url = 'http://localhost:5362';
const providers = /^https:\/\/(translate\.googleapis\.com|api\.mymemory\.translated\.net|ru\.wiktionary\.org)\//;
const results = [];
const data = {
  en: ['moon', 'satellite'], es: ['luna'], fr: ['lune', 'astre'], de: ['Mond', 'Erdmond'], it: ['luna'],
  'zh-CN': ['月亮', 'Yuèliàng'], ja: ['月', 'Tsuki'], ar: ['قمر', 'Qamar'], tr: ['ay'], ko: ['달', 'Dal'],
};
let browser, electron, server;
await mkdir(output, { recursive: true });

async function scenario(page, name, run) {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await run(page);
    assert.deepEqual(errors, []);
    results.push({ name, status: 'PASS' });
  } catch (error) {
    await capture(page, 'failure-' + results.length).catch(() => {});
    results.push({ name, status: 'FAIL', error: error.stack, errors });
    console.error(error.stack);
    process.exitCode = 1;
  }
}

async function capture(page, name) {
  const path = resolve(output, name + '.png');
  if (!native) { await page.screenshot({ path, animations: 'disabled' }); return; }
  const image = await electron.evaluate(async ({ BrowserWindow }) =>
    (await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString('base64'));
  await writeFile(path, Buffer.from(image, 'base64'));
}

async function prepare(page) {
  const requests = [];
  await page.route(providers, async route => {
    const target = new URL(route.request().url());
    const word = target.searchParams.get('q') || target.searchParams.get('page');
    const language = target.searchParams.get('tl') || target.searchParams.get('langpair')?.split('|')[1];
    const source = target.searchParams.get('sl') || target.searchParams.get('langpair')?.split('|')[0];
    requests.push({ word, source, language, host: target.host });
    if (word === 'задержка') await delay(1500);
    if (word === 'пауза') await delay(480);
    const headers = { 'access-control-allow-origin': '*' };
    if (word === 'отказ' || word === 'солнце') {
      await route.fulfill({ status: 429, headers }).catch(() => {});
      return;
    }
    const [text, variant] = word === 'задержка' ? ['Old result'] : data[language] || ['moon'];
    const withRomanization = ['zh-CN', 'ja', 'ar', 'ko'].includes(language);
    await route.fulfill({
      json: [[[text, word], [null, null, withRomanization ? variant : null]], variant && !withRomanization ? [['noun', [text, variant]]] : []],
      headers,
    }).catch(() => {});
  });
  if (native) await page.reload();
  else await page.goto(url);
  await chooseDefaultInterfaceLanguage(page);
  await page.waitForFunction(() => window.nocturneApp.startupInteractionReady);
  if (native) {
    const whatsNew = page.locator('#whats-new-overlay');
    await whatsNew.locator('[data-action="close-whats-new"]').click();
    await whatsNew.waitFor({ state: 'detached' });
  }
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async value => { window.__copiedTranslation = value; } } });
    const spoken = window.__spokenTranslations = [];
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: {
      getVoices: () => [],
      speak: utterance => spoken.push({ text: utterance.text, lang: utterance.lang }),
      cancel: () => {},
    } });
  });
  return requests;
}

const pageParts = page => ({
  host: page.locator('[data-kb-translator]'),
  query: page.locator('#translator-query'),
  card: index => page.locator('[data-translation-slot="' + index + '"]'),
  options: page.locator('[data-translator-options] summary'),
  history: page.locator('[data-translator-history] summary'),
  preset: page.locator('[data-kb-translator]').getByRole('button', { name: 'Набор языков' }),
  submit: page.locator('.translator-submit'),
});

async function openDesktopTranslator(page) {
  await page.locator('[data-action="toggle-kb-menu"]').click();
  await page.locator('#kb-modal.active [data-kb-tab="translator"]').click();
  await page.locator('#kb-modal.active #translator-query').waitFor();
}

async function checkTranslatorPane(page) {
  const stage = page.locator('#workspace-stage');
  const left = stage.locator('.primary-pane');
  const right = stage.locator('.secondary-pane');
  const query = right.locator('#translator-query');
  const modal = page.locator('#kb-modal');
  const openRight = async (captureMenu = false) => {
    await page.locator('[data-action="toggle-kb-menu"]').click();
    if (captureMenu && !native) await page.locator('#kb-modal.active .kb-sidebar').screenshot({ path: resolve(output, 'translator-knowledge-menu.png'), animations: 'disabled' });
    const row = page.locator('#kb-modal.active .kb-nav-row:has([data-kb-tab="translator"])');
    await row.hover();
    await row.locator('.kb-open-side').click();
    await query.waitFor();
  };
  await openRight(true);
  assert.equal(await stage.getAttribute('data-mode'), 'split');
  assert.equal(await right.locator('.workspace-pane-header strong').textContent(), 'Переводчик');
  assert.match(await left.locator('.ProseMirror').textContent(), /Черновик/);
  assert.equal(await page.locator('#kb-modal.active').count(), 0);
  assert.equal(await query.inputValue(), 'луна');
  await right.locator('[data-translation-slot="0"] [data-translate="copy"]').click();
  assert.equal(await page.evaluate(() => window.__copiedTranslation), 'moon');
  await capture(page, native ? 'electron-translator-right' : 'browser-translator-right');

  await openDesktopTranslator(page);
  assert.equal(await modal.locator('#translator-query').inputValue(), 'луна');
  assert.equal(await page.locator('#translator-query').count(), 1);
  await page.locator('#kb-modal.active .kb-exit').click();
  await query.waitFor();
  assert.equal(await query.inputValue(), 'луна');

  await right.locator('[data-action="swap-panes"]').click();
  await left.locator('#translator-query').waitFor();
  await openRight();
  assert.equal(await page.locator('[data-kb-translator] #translator-query').count(), 1);
  assert.match(await left.locator('.ProseMirror').textContent(), /Черновик/);
  await right.locator('[data-action="close-secondary-pane"]').click();
  await right.locator('[data-kb-translator]').waitFor({ state: 'detached' });
}

async function saveVariants(page, card, ...names) {
  for (const name of names) {
    await card.getByRole('button', { name: 'Сохранить «' + name + '»', exact: true }).click();
    const saved = card.getByRole('button', { name: 'Сохранённый перевод «' + name + '»', exact: true });
    await saved.waitFor();
    assert.ok(await saved.evaluate(button => document.activeElement === button));
  }
  assert.equal(await page.locator('#form-overlay.active').count(), 0);
}

async function checkRequestControls(page, requests) {
  const { host, query, card, options, preset } = pageParts(page);
  await preset.click();
  await page.getByRole('option', { name: 'Мировой', exact: true }).click();
  await query.fill('старт');
  await query.press('Enter');
  await page.waitForFunction(() => document.querySelectorAll('.translator-card[data-state="ready"]').length === 10);
  await options.click();
  await host.locator('[data-automatic]').uncheck();
  await options.click();
  await query.fill('комета');
  assert.equal(await host.locator('.translator-card[data-state="stale"] .translator-word').count(), 10);
  assert.ok(await card(0).locator('[data-translate="copy"]').isDisabled());
  assert.ok(await card(0).locator('[data-translate="save"]').isDisabled());
  await card(0).locator('.translator-language').click();
  const search = page.locator('#form-overlay.active .translator-language-search input');
  await search.fill('nl');
  await page.locator('#form-overlay.active [data-target-language="nl"]').click();
  await page.locator('#form-overlay:is(.active, .motion-exiting)').waitFor({ state: 'detached' });
  await delay(520);
  assert.equal(requests.filter(item => item.word === 'комета').length, 0);
  await query.fill('пауза');
  await Promise.all([
    page.waitForRequest(request => request.url().includes(encodeURIComponent('пауза'))),
    query.press('Enter'),
  ]);
  await query.press('Enter');
  await page.waitForFunction(() => document.querySelectorAll('.translator-card[data-state="ready"]').length === 10);
  assert.equal(requests.filter(item => item.word === 'пауза').length, 10);
}

async function desktop(page) {
  const requests = await prepare(page);
  const { host, query, card, options, history, preset } = pageParts(page);
  await page.evaluate(async () => {
    const app = window.nocturneApp;
    await app.createDoc(app.defaultFolderId(), 'Манускрипт');
    const editor = app.nocturneEditor.get('primary');
    editor.commands.setContent('<p>Черновик для проверки навигации.</p>');
    await app.flushOpenDocuments();
    window.__originalEditor = editor;
    const runMotion = app.runMotion;
    app.runMotion = function (element, frames, options) {
      if (element?.matches('#kb-modal .kb-main') && element.querySelector('.translator-page') && options?.channel === 'view' && frames.at(-1).opacity === 1) {
        window.translatorEntrance = options.duration;
      }
      return runMotion.call(this, element, frames, options);
    };
  });
  await openDesktopTranslator(page);
  await host.waitFor({ state: 'visible' });
  assert.equal(await host.locator('h1').textContent(), 'Переводчик');
  assert.ok(await page.locator('#kb-modal.active .kb-sidebar [data-kb-tab="translator"].active').isVisible());
  assert.ok(await host.locator('.kb-header').isVisible());
  assert.ok(await host.locator('.translator-glossary').isVisible());
  assert.equal(await page.evaluate(() => window.translatorEntrance), 245);
  assert.equal(await page.locator('[data-translation-slot]').count(), 10);
  assert.equal(requests.length, 0);
  if (native) {
    assert.match(page.url(), /^file:/);
    assert.ok(await host.evaluate(element => element.getBoundingClientRect().top >= document.getElementById('electron-titlebar').getBoundingClientRect().bottom - 1));
  }

  if (native) await capture(page, 'electron-translator-empty');
  await preset.click();
  await page.getByRole('option', { name: 'Мировой', exact: true }).click();
  await query.fill('луна');
  await page.waitForFunction(() => document.querySelectorAll('.translator-card[data-state="ready"]').length === 10);
  assert.equal(requests.filter(item => item.word === 'луна').length, 10);
  assert.equal(await card(5).locator('.translator-word').textContent(), 'Yueliang');
  assert.equal(await card(5).locator('.translator-native').textContent(), '月亮');
  await page.evaluate(() => {
    const list = document.querySelector('[data-glossary-list]'), content = list.closest('.kb-main');
    const start = performance.now(), frames = [];
    window.translatorScrollFrames = new Promise(resolve => {
      const read = time => {
        frames.push({
          width: list.clientWidth, rows: list.querySelectorAll('[data-entry-id]').length,
          overflow: list.scrollHeight > list.clientHeight + 1, horizontalOverflow: content.scrollWidth > content.clientWidth + 1,
        });
        if (time - start >= 600) resolve(frames);
        else requestAnimationFrame(read);
      };
      requestAnimationFrame(read);
    });
  });
  await saveVariants(page, card(0), 'moon', 'satellite');
  await saveVariants(page, card(1), 'Mond');
  const scrollFrames = await page.evaluate(() => window.translatorScrollFrames);
  assert.ok(scrollFrames.some(frame => frame.rows === 0) && scrollFrames.some(frame => frame.rows > 0));
  assert.ok(scrollFrames.every(frame => !frame.overflow && !frame.horizontalOverflow));
  assert.equal(new Set(scrollFrames.map(frame => frame.width)).size, 1);
  const glossary = host.locator('.translator-glossary');
  assert.equal(await glossary.locator('.translator-glossary-group').count(), 1);
  assert.equal(await glossary.locator('.translator-glossary-source').textContent(), 'луна');
  assert.deepEqual(await glossary.locator('.translator-glossary-row strong').allTextContents(), ['moon', 'satellite', 'Mond']);
  assert.ok(await card(0).locator('[data-translate="save"]').isDisabled());
  await capture(page, native ? 'electron-translator' : 'browser-translator');
  await options.click();
  await host.locator('[data-ascii]').uncheck();
  assert.equal(await card(5).locator('.translator-word').textContent(), 'Yuèliàng');
  assert.equal(requests.filter(item => item.word === 'луна').length, 10);
  await options.click();
  assert.equal(await host.locator('[data-translate="speak"], [data-translate-examples]').count(), 0);
  await host.locator('[data-translate="speak-source"]').click();
  assert.deepEqual(await page.evaluate(() => window.__spokenTranslations), [{ text: 'луна', lang: 'ru-RU' }]);
  await card(5).locator('.translator-native').click();
  assert.equal(await page.evaluate(() => window.__copiedTranslation), '月亮');
  await host.locator('[data-translate="copy-all"]').click();
  assert.match(await page.evaluate(() => window.__copiedTranslation), /Русский — луна[\s\S]*Английский — moon[\s\S]*Yuèliàng \(月亮\)/);
  await glossary.locator('[data-glossary-search]').fill('satellite');
  await glossary.locator('[data-translate="export-saved"]').click();
  const exported = page.locator('#form-overlay.active .translator-export-modal');
  await exported.waitFor();
  assert.deepEqual(await exported.locator('.dump-summary-grid span').allTextContents(), ['1 слово', '3 перевода']);
  await waitForAsyncCondition(page, async () => (await window.nocturneApp.db.get('lore', 'world')).notes.some(note => note.title === 'Сохранённые переводы'));
  const savedNote = await page.evaluate(async () => (await window.nocturneApp.db.get('lore', 'world')).notes.find(note => note.title === 'Сохранённые переводы'));
  assert.match(savedNote.body, /луна — moon[\s\S]*луна — satellite[\s\S]*луна — Mond/);
  await exported.getByRole('button', { name: 'Готово' }).click();
  await exported.waitFor({ state: 'hidden' });
  await glossary.locator('[data-glossary-search]').clear();

  await page.locator('#kb-modal.active .kb-exit').click();
  await page.locator('#kb-modal.active').waitFor({ state: 'detached' });
  assert.ok(await page.locator('#sidebar').isVisible());
  assert.ok(await page.evaluate(() => window.__originalEditor === window.nocturneApp.nocturneEditor.get('primary')));
  assert.match(await page.evaluate(() => window.__originalEditor.getText()), /Черновик/);
  await checkTranslatorPane(page);
  await openDesktopTranslator(page);
  assert.equal(await query.inputValue(), 'луна');
  assert.equal(await card(5).locator('.translator-native').textContent(), '月亮');
  if (native) {
    await card(5).locator('.translator-language').click();
    await page.locator('#form-overlay.active .translator-language-dialog').waitFor();
    await capture(page, 'electron-language-picker');
    await page.keyboard.press('Escape');
    await page.locator('#form-overlay:is(.active, .motion-exiting)').waitFor({ state: 'detached' });
    await checkRequestControls(page, requests);
    return;
  }

  await query.fill('задержка');
  await page.waitForRequest(request => request.url().includes(encodeURIComponent('задержка')));
  await query.fill('новый запрос');
  await page.waitForFunction(() => document.querySelectorAll('.translator-card[data-state="ready"]').length === 10);
  assert.ok(!(await host.textContent()).includes('Old result'));
  await host.locator('[data-translate="clear"]').click();
  await card(1).locator('.translator-language').click();
  const languageSearch = page.locator('#form-overlay.active .translator-language-search input');
  await languageSearch.fill('англ');
  assert.equal(await page.locator('#form-overlay.active [data-target-language="en"]').count(), 0);
  await languageSearch.fill('нидерландский');
  assert.equal(await page.locator('#form-overlay.active .utility-row').count(), 1);
  await languageSearch.press('Enter');
  assert.equal(await card(1).locator('.translator-language').getAttribute('data-language'), 'nl');
  await page.locator('#form-overlay:is(.active, .motion-exiting)').waitFor({ state: 'detached' });
  // Older profiles allowed repeated languages. Keep testing request coalescing separately from the picker.
  await page.evaluate(() => { window.nocturneApp.translator.preferences.languages[1] = 'en'; });
  await query.fill('дубликаты');
  await query.press('Enter');
  await page.waitForFunction(() => document.querySelectorAll('.translator-card[data-state="ready"]').length === 10);
  assert.equal(requests.filter(item => item.word === 'дубликаты' && item.language === 'en').length, 1);
  await page.evaluate(() => { window.nocturneApp.translator.preferences.languages[1] = 'nl'; });
  await host.locator('[data-translate="choose-source"]').click();
  await languageSearch.fill('немецкий');
  await languageSearch.press('Enter');
  await query.fill('Geschenk');
  await query.press('Enter');
  await page.waitForFunction(() => window.nocturneApp.translator.slots.every(slot => slot?.word === 'Geschenk' && slot.value));
  assert.ok(requests.some(item => item.word === 'Geschenk' && item.source === 'de'));
  assert.ok(!requests.some(item => item.word === 'Geschenk' && item.source !== 'de'));
  await page.evaluate(() => window.nocturneApp.translator.writes);
  await page.reload();
  await openDesktopTranslator(page);
  await page.waitForFunction(() => document.querySelector('#translator-query')?.lang === 'de');
  await host.locator('[data-translate="choose-source"]').click();
  await languageSearch.fill('русский');
  await languageSearch.press('Enter');
  await query.fill('я'.repeat(251));
  assert.equal(await query.getAttribute('aria-invalid'), 'true');
  assert.ok(!requests.some(item => item.word.startsWith('яяя')));
  await page.evaluate(() => window.nocturneApp.translator.writes);
  await page.reload();
  await openDesktopTranslator(page);
  await page.waitForFunction(() => document.querySelector('[data-translation-slot="1"] button')?.dataset.language === 'nl');
  assert.equal(await query.inputValue(), '');
  await glossary.locator('.translator-glossary-source').waitFor();
  const savedSearch = glossary.locator('[data-glossary-search]');
  await savedSearch.fill('satellite');
  assert.deepEqual(await glossary.locator('.translator-glossary-row strong').allTextContents(), ['satellite']);
  await glossary.locator('[data-translate="remove-saved"]').click();
  await glossary.getByText('Совпадений нет', { exact: true }).waitFor();
  await savedSearch.clear();
  assert.deepEqual(await glossary.locator('.translator-glossary-row strong').allTextContents(), ['moon', 'Mond']);
  await page.evaluate(async () => {
    const app = window.nocturneApp;
    const other = { id: 'glossary-test-world', title: 'Другое произведение', characters: [], locations: [], timeline: [], notes: [] };
    await app.db.put('lore', other);
    app.state.kbProjects.push({ id: other.id, title: other.title });
    app.renderKb();
  });
  const workSwitcher = page.locator('#kb-project-switcher-btn');
  await workSwitcher.click();
  await workSwitcher.locator('[data-project-id="glossary-test-world"]').click();
  await glossary.getByText('Нажмите на закладку рядом с переводом, чтобы сохранить его.', { exact: true }).waitFor();
  await workSwitcher.click();
  await workSwitcher.locator('[data-project-id="world"]').click();
  await glossary.locator('.translator-glossary-row').first().waitFor();
  assert.deepEqual(await glossary.locator('.translator-glossary-row strong').allTextContents(), ['moon', 'Mond']);
  await history.click();
  await host.getByRole('button', { name: 'дубликаты Русский', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('.translator-card[data-state="ready"]').length === 10);
  assert.equal(await query.inputValue(), 'дубликаты');

  await page.evaluate(() => {
    const app = window.nocturneApp;
    app.state.settings.e2e = true;
    app.state.sessionPassword = 'isolated-test-password';
  });
  await query.fill('защищённый пример');
  await query.press('Enter');
  await page.waitForFunction(() => window.nocturneApp.translator.history[0]?.text === 'защищённый пример');
  const record = await page.evaluate(async () => {
    const app = window.nocturneApp;
    await app.translator.writes;
    return app.db.getRaw('settings', 'translator-history');
  });
  assert.equal(record.protectedStore, 'settings');
  assert.ok(!JSON.stringify(record).includes('защищённый пример'));
  await saveVariants(page, card(0), 'moon');
  const glossaryRecord = await page.evaluate(() => window.nocturneApp.db.getRaw('settings', 'translation-glossary:world'));
  assert.equal(glossaryRecord.protectedStore, 'settings');
  assert.ok(!JSON.stringify(glossaryRecord).includes('защищённый пример'));
  const backupEntries = await page.evaluate(async () => {
    const app = window.nocturneApp;
    const dump = await app.buildNocturneDump();
    await app.importProjectDump(dump, { mode: 'merge' });
    const copies = (await app.db.getAll('settings'))
      .filter(row => row.id.startsWith('translation-glossary:') && row.id !== 'translation-glossary:world');
    return copies.map(row => row.value.map(entry => entry.text));
  });
  assert.deepEqual(backupEntries, [['moon', 'Mond', 'moon']]);
  await checkRequestControls(page, requests);
}

async function mobile(page) {
  const requests = await prepare(page);
  const { host, query, card, history } = pageParts(page);
  const nav = page.locator('.mobile-bottom-nav');
  await nav.locator('[data-action="mobile-open-lore"]').click();
  await page.locator('[data-mobile-kb-tab="translator"]').click();
  assert.equal(await nav.getAttribute('data-active-tab'), 'lore');
  assert.ok(await host.locator('.translator-header').isVisible());
  assert.ok(await host.evaluate(element => element.scrollWidth <= element.clientWidth));
  assert.equal(await host.locator('.translator-grid').evaluate(element => getComputedStyle(element).gridTemplateColumns.split(' ').length), 1);
  await query.fill('солнце');
  await query.press('Enter');
  await page.waitForFunction(() => document.querySelectorAll('.translator-card[data-state="ready"]').length === 10);
  assert.equal(await card(4).locator('.translator-native').textContent(), 'ἥλιος');
  assert.equal(await card(8).locator('.translator-provider').textContent(), 'Словарь Nocturne');
  assert.ok(requests.some(item => item.host === 'api.mymemory.translated.net'));
  assert.ok(await card(8).locator('.translator-provider').evaluate(element => element.clientWidth > 85));
  await host.locator('.translator-header').scrollIntoViewIfNeeded();
  await capture(page, 'mobile-translator');
  await saveVariants(page, card(4), 'helios');
  const animated = await host.evaluate(element => {
    element.querySelector('[data-translate="glossary-view"]').click();
    return element.querySelector('.translator-glossary').__nocturneMotions?.has('translator-view');
  });
  assert.ok(animated);
  const saved = host.locator('.translator-glossary');
  assert.ok(await saved.isVisible());
  assert.equal(await saved.locator('.translator-glossary-source').textContent(), 'солнце');
  assert.match(await saved.locator('.translator-glossary-row strong').textContent(), /helios/);
  assert.ok(!(await host.locator('.translator-source').isVisible()));
  await saved.locator('[data-glossary-search]').fill('hel');
  await capture(page, 'mobile-glossary');
  await nav.locator('[data-action="mobile-open-more"]').click();
  await host.waitFor({ state: 'hidden' });
  await nav.locator('[data-action="mobile-open-lore"]').click();
  assert.ok(await saved.isVisible());
  assert.equal(await saved.locator('[data-glossary-search]').inputValue(), 'hel');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const reducedAnimation = await host.evaluate(element => {
    element.querySelector('[data-translate="results-view"]').click();
    return element.querySelector('.translator-results').__nocturneMotions?.has('translator-view');
  });
  assert.ok(!reducedAnimation);
  assert.equal(await query.inputValue(), 'солнце');
  await history.click();
  await host.locator('[data-translate="clear-history"]').click();
  assert.equal(await host.locator('[data-history-list]').textContent(), 'История пуста');
  await page.keyboard.press('Escape');
  assert.ok(await host.isVisible());
  await page.keyboard.press('Escape');
  await host.waitFor({ state: 'hidden' });
  assert.equal(await nav.getAttribute('data-active-tab'), 'write');
}

try {
  if (native) {
    const profile = await mkdtemp(resolve(output, 'profile-'));
    const env = { ...process.env, NOCTURNE_TEST_PROFILE: profile };
    delete env.NOCTURNE_DEV_URL;
    delete env.ELECTRON_DEV_URL;
    delete env.ELECTRON_RUN_AS_NODE;
    electron = await _electron.launch({ args: ['electron/main.cjs'], executablePath: resolve('node_modules/electron/dist/electron.exe'), env });
    const page = await electron.firstWindow();
    await electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].maximize());
    await scenario(page, 'maximized Electron file origin, translation, clipboard and manuscript navigation', desktop);
  } else {
    server = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, PORT: '5362' }, windowsHide: true, stdio: 'ignore' });
    for (let attempt = 0; ; attempt++) {
      try { if ((await fetch(url)).ok) break; } catch {}
      if (attempt >= 60) throw new Error('Development server did not start');
      await delay(100);
    }
    browser = await chromium.launch();
    const desktopPage = await browser.newPage({ viewport: { width: 1440, height: 960 } });
    await scenario(desktopPage, 'browser page, fallback, stale responses, storage and encrypted history', desktop);
    const mobilePage = await browser.newPage({ viewport: { width: 360, height: 800 }, isMobile: true, hasTouch: true });
    await scenario(mobilePage, 'mobile tab, responsive cards, offline fallback, history and back navigation', mobile);
  }
} finally {
  await browser?.close();
  await electron?.close();
  server?.kill();
  await writeFile(resolve(output, 'results.json'), JSON.stringify(results, null, 2));
}
