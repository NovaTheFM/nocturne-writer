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
    requests.push({ word, language, host: target.host });
    if (word === 'задержка') await delay(1500);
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
  host: page.locator('#translator-page'),
  query: page.locator('#translator-query'),
  card: index => page.locator('[data-translation-slot="' + index + '"]'),
  options: page.locator('[data-translator-options] summary'),
  history: page.locator('[data-translator-history] summary'),
  preset: page.locator('#translator-page').getByRole('button', { name: 'Набор языков' }),
  submit: page.locator('.translator-submit'),
});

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
  });
  await page.locator('.translator-nav').click();
  await host.waitFor({ state: 'visible' });
  assert.equal(await host.locator('h1').textContent(), 'Переводчик');
  assert.ok(await page.locator('#sidebar').isVisible());
  assert.ok(await host.locator('.toolbar .toolbar-left').isVisible());
  assert.ok(!(await host.evaluate(element => getComputedStyle(element).backgroundImage.includes('radial-gradient'))));
  assert.ok(await host.locator('.translator-header').evaluate(header =>
    header.getBoundingClientRect().right - header.querySelector('.toolbar-right').getBoundingClientRect().right < 30));
  assert.equal(await page.locator('[data-translation-slot]').count(), 10);
  assert.equal(requests.length, 0);
  if (native) {
    assert.match(page.url(), /^file:/);
    assert.ok(await host.evaluate(element => element.getBoundingClientRect().top >= document.getElementById('electron-titlebar').getBoundingClientRect().bottom - 1));
    assert.equal(await page.locator('#electron-titlebar .project-name').textContent(), 'Переводчик');
    assert.ok(!(await page.locator('.main-workspace .toolbar-center').isVisible()));
  }

  if (native) await capture(page, 'electron-translator-empty');
  await preset.click();
  await page.getByRole('option', { name: 'Мировой', exact: true }).click();
  await query.fill('луна');
  await page.waitForFunction(() => document.querySelectorAll('.translator-card[data-state="ready"]').length === 10);
  assert.equal(requests.filter(item => item.word === 'луна').length, 10);
  assert.equal(await card(5).locator('.translator-word').textContent(), 'Yueliang');
  assert.equal(await card(5).locator('.translator-native').textContent(), '月亮');
  await capture(page, native ? 'electron-translator' : 'browser-translator');
  await options.click();
  await host.locator('[data-ascii]').uncheck();
  assert.equal(await card(5).locator('.translator-word').textContent(), 'Yuèliàng');
  assert.equal(requests.filter(item => item.word === 'луна').length, 10);
  await options.click();
  await card(5).locator('[data-translate="speak"]').click();
  assert.deepEqual(await page.evaluate(() => window.__spokenTranslations), [{ text: '月亮', lang: 'zh-CN' }]);
  await card(5).locator('.translator-native').click();
  assert.equal(await page.evaluate(() => window.__copiedTranslation), '月亮');
  await host.locator('[data-translate="copy-all"]').click();
  assert.match(await page.evaluate(() => window.__copiedTranslation), /Русский — луна[\s\S]*Английский — moon[\s\S]*Yuèliàng \(月亮\)/);

  await host.locator('[data-action="close-translator"]').click();
  await host.waitFor({ state: 'hidden' });
  assert.ok(await page.locator('#sidebar').isVisible());
  assert.ok(await page.evaluate(() => window.__originalEditor === window.nocturneApp.nocturneEditor.get('primary')));
  assert.match(await page.evaluate(() => window.__originalEditor.getText()), /Черновик/);
  await page.locator('.translator-nav').click();
  assert.equal(await query.inputValue(), 'луна');
  assert.equal(await card(5).locator('.translator-native').textContent(), '月亮');
  if (native) {
    await card(5).locator('.translator-language').click();
    await page.locator('#form-overlay.active .translator-language-dialog').waitFor();
    await capture(page, 'electron-language-picker');
    await page.keyboard.press('Escape');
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
  assert.equal(await page.locator('#form-overlay.active .utility-row').count(), 1);
  await languageSearch.press('Enter');
  assert.equal(await card(1).locator('.translator-language').getAttribute('data-language'), 'en');
  await page.locator('#form-overlay:is(.active, .motion-exiting)').waitFor({ state: 'detached' });
  await query.fill('дубликаты');
  await query.press('Enter');
  await page.waitForFunction(() => document.querySelectorAll('.translator-card[data-state="ready"]').length === 10);
  assert.equal(requests.filter(item => item.word === 'дубликаты' && item.language === 'en').length, 1);
  await query.fill('я'.repeat(251));
  assert.equal(await query.getAttribute('aria-invalid'), 'true');
  assert.ok(!requests.some(item => item.word.startsWith('яяя')));
  await page.evaluate(() => window.nocturneApp.translator.writes);
  await page.reload();
  await page.locator('.translator-nav').click();
  await page.waitForFunction(() => document.querySelector('[data-translation-slot="1"] button')?.dataset.language === 'en');
  assert.equal(await query.inputValue(), '');
  await history.click();
  await host.getByRole('button', { name: 'дубликаты', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('.translator-card[data-state="ready"]').length === 10);
  assert.equal(await query.inputValue(), 'дубликаты');

  await page.evaluate(() => {
    const app = window.nocturneApp;
    app.state.settings.e2e = true;
    app.state.sessionPassword = 'isolated-test-password';
  });
  await query.fill('защищённый пример');
  await query.press('Enter');
  await page.waitForFunction(async () => !!(await window.nocturneApp.db.getRaw('settings', 'translator-history'))?.protectedStore);
  const record = await page.evaluate(() => window.nocturneApp.db.getRaw('settings', 'translator-history'));
  assert.equal(record.protectedStore, 'settings');
  assert.ok(!JSON.stringify(record).includes('защищённый пример'));
}

async function mobile(page) {
  const requests = await prepare(page);
  const { host, query, card, history } = pageParts(page);
  const nav = page.locator('.mobile-bottom-nav');
  await nav.locator('[data-action="open-translator"]').click();
  assert.equal(await nav.getAttribute('data-active-tab'), 'translator');
  assert.ok(await host.locator('.translator-header').isVisible());
  assert.ok(await host.evaluate(element => element.scrollWidth <= element.clientWidth));
  assert.equal(await host.locator('.translator-grid').evaluate(element => getComputedStyle(element).gridTemplateColumns.split(' ').length), 1);
  await host.getByRole('button', { name: 'солнце', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('.translator-card[data-state="ready"]').length === 10);
  assert.equal(await card(4).locator('.translator-native').textContent(), 'ἥλιος');
  assert.equal(await card(8).locator('.translator-provider').textContent(), 'Словарь Nocturne');
  assert.ok(requests.some(item => item.host === 'api.mymemory.translated.net'));
  assert.ok(await card(8).locator('.translator-provider').evaluate(element => element.clientWidth > 85));
  await host.locator('.translator-workbench').evaluate(element => { element.scrollTop = 0; });
  await capture(page, 'mobile-translator');
  await nav.locator('[data-action="mobile-open-more"]').click();
  await host.waitFor({ state: 'hidden' });
  await nav.locator('[data-action="open-translator"]').click();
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
