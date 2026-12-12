import { waitForAsyncCondition } from './qa/wait-for-async-condition.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { chooseDefaultInterfaceLanguage } from './qa/first-run-language.mjs';
import { availablePort, killOwnedProcess } from './qa/runner.mjs';

const output = resolve(process.env.NOCTURNE_QA_DIR || 'release/qa/sidebar-timeline');
await mkdir(output, { recursive: true });
const port = await availablePort();
const url = 'http://127.0.0.1:' + port;
const server = spawn(process.execPath, ['server.mjs'], {
  env: { ...process.env, PORT: String(port) }, windowsHide: true, stdio: 'ignore',
});
const results = [], errors = [];
let browser;
function check(name, condition, details) {
  results.push({ name, passed: Boolean(condition), details, error: condition ? undefined : JSON.stringify(details) });
  console.log(condition ? 'PASS' : 'FAIL', name, JSON.stringify(details));
}

async function launch(mobile) {
  const page = await browser.newPage({
    viewport: mobile ? { width: 320, height: 740 } : { width: 1280, height: 720 },
    isMobile: mobile, hasTouch: mobile, reducedMotion: 'reduce',
  });
  page.setDefaultTimeout(10_000);
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(url);
  await chooseDefaultInterfaceLanguage(page);
  await page.waitForFunction(() => window.nocturneApp?.startupInteractionReady);
  await page.evaluate(async mobile => {
    const app = window.nocturneApp;
    const folder = app.state.folders.at(-1).id;
    const long = 'Северная' + 'башня'.repeat(24);
    const chapter = await app.createDoc(folder, 'Форпост' + long, '', { open: false });
    if (!mobile) {
      for (let i = 1; i <= 14; i++) await app.createDoc(folder, 'Глава ' + i, 'Вечер у моря', { open: false });
      app.selectDoc(chapter.id);
    }
    app.state.lore.timeline = Array.from({ length: 12 }, (_, i) => app.normalizeTimelineEvent({
      id: 'story-' + i, title: 'Событие ' + (i + 1), order: i, date: i === 1 ? long : 'День ' + (i + 1),
      body: i === 1 ? long : 'Встреча у ворот крепости. Город погрузился в тишину.',
      chapterIds: i === 1 ? [chapter.id] : [],
      subEvents: [{ id: 'part-' + i, title: 'Начало', date: 'Утро', body: long }],
    }));
    await app.saveLore();
    await document.fonts.ready;
  }, mobile);
  return page;
}

async function photo(page, name) {
  await page.screenshot({ path: resolve(output, name + '.png'), animations: 'disabled' });
}

async function sidebar(page, name) {
  const list = page.locator('#sidebar .docs-list-scroll');
  await list.evaluate(node => node.scrollTop = 0);
  await list.hover();
  await page.mouse.wheel(0, 5000);
  await page.waitForFunction(() => {
    const node = document.querySelector('#sidebar .docs-list-scroll');
    return node.scrollHeight - node.clientHeight - node.scrollTop < 2;
  });
  const bounds = await list.evaluate(node => {
    const last = [...node.querySelectorAll('.doc-item')].at(-1);
    const rect = last.getBoundingClientRect(), footer = document.querySelector('#sidebar .sidebar-footer');
    const hit = document.elementFromPoint(rect.x + 20, rect.bottom - 6);
    return { count: node.querySelectorAll('.doc-item').length, scroll: node.scrollTop, list: node.getBoundingClientRect().bottom,
      bottom: rect.bottom, footer: footer.getBoundingClientRect().top, reachable: last.contains(hit),
      blur: getComputedStyle(footer).backdropFilter, width: node.clientWidth, overflow: node.scrollWidth - node.clientWidth };
  });
  await photo(page, name);
  check(name, bounds.reachable && bounds.count === 15 && bounds.list <= bounds.footer + 1 &&
    bounds.bottom <= bounds.footer && bounds.overflow <= 1, bounds);
}

async function timeline(page, root, name) {
  const list = page.locator(root + ' [data-dnd-zone="timeline"]');
  await list.locator('.timeline-item').first().waitFor();
  if (root === '#kb-sec-timeline') {
    const sidebar = await page.locator('#kb-modal .kb-sidebar').evaluate(panel => {
      const bounds = panel.getBoundingClientRect();
      const overflow = [...panel.querySelectorAll('*')].filter(node => {
        const rect = node.getBoundingClientRect();
        return rect.width && (rect.right > bounds.right + 1 || rect.left < bounds.left - 1);
      }).map(node => ({ item: node.className, visible: node.checkVisibility({ opacityProperty: true, visibilityProperty: true }) }));
      return { width: panel.clientWidth, scrollWidth: panel.scrollWidth, overflow };
    });
    check(name + ' knowledge navigation stays inside sidebar', !sidebar.overflow.some(node => node.visible), sidebar);
  }
  const geometry = await list.evaluate(node => {
    const cards = [...node.querySelectorAll(':scope > .timeline-item')];
    const widths = cards.map(card => card.querySelector('.timeline-content').getBoundingClientRect().width);
    const overflow = [...node.querySelectorAll('.timeline-date, .timeline-content, .timeline-actions, .timeline-event-associations, p')]
      .filter(el => el.scrollWidth > el.clientWidth + 1).map(el => [el.className || el.tagName, el.scrollWidth - el.clientWidth]);
    return { count: cards.length, min: Math.min(...widths), max: Math.max(...widths), overflow,
      unused: node.parentElement.clientWidth - node.clientWidth,
      last: cards.filter(card => card.matches('.last')).length, horizontal: node.scrollWidth - node.clientWidth };
  });
  await photo(page, name);
  check(name, geometry.count === 12 && geometry.min > 0 && geometry.max - geometry.min < 1 &&
    (root !== '#kb-sec-timeline' || geometry.unused < 2) &&
    geometry.horizontal <= 1 && geometry.overflow.length === 0 && geometry.last === 1, geometry);
}

async function lifecycle(page) {
  const roundTrip = await page.evaluate(() => {
    const id = 'Ветер "Север" & море';
    const template = document.createElement('template');
    template.innerHTML = window.nocturneApp.timelineCard({ id, title: 'Встреча', date: '', body: '' });
    return [...template.content.querySelectorAll('[data-lore-id]')].every(node => node.dataset.loreId === id);
  });
  check('Event and button IDs preserve punctuation', roundTrip, { roundTrip });
  const search = page.locator('#doc-search');
  await search.fill('Белая птица');
  const id = await page.evaluate(async () => {
    const app = window.nocturneApp;
    await app.createDoc(app.state.folders.at(-1).id, 'Белая птица', '');
    return app.state.activeDocId;
  });
  const folder = page.locator('#sidebar .folder-docs').last();
  const chapter = folder.locator('.doc-item.active');
  const count = page.locator('#sidebar .folder-doc-count').last();
  const created = { count: await count.textContent(), visible: await chapter.isVisible(),
    noMatches: await page.locator('.global-doc-search-empty').isVisible(), current: await page.locator('#sidebar [aria-current="true"]').count() };
  check('Creating a chapter updates filtered results and folder count',
    created.count === '1' && created.visible && !created.noMatches && created.current === 1, created);
  await search.fill('');
  assert.equal(await count.textContent(), '16', 'clearing the query restores the complete count after creation');
  await search.fill('Белая птица');
  await page.evaluate(id => window.nocturneApp.confirmDeleteDoc(id), id);
  await page.locator('[data-confirm-delete]').click();
  await page.waitForFunction(id => !window.nocturneApp.state.docs.some(doc => doc.id === id), id);
  const deleted = { count: await count.textContent(), noMatches: await page.locator('.global-doc-search-empty').isVisible() };
  check('Deleting the only match refreshes the empty search state', deleted.count === '0' && deleted.noMatches, deleted);
  await search.fill('');
  assert.equal(await count.textContent(), '15', 'clearing the query restores the complete count after deletion');
  await page.evaluate(() => window.nocturneApp.openKb('timeline'));
  const grid = page.locator('#kb-sec-timeline .timeline-container');
  const last = grid.locator(':scope > .timeline-item').last();
  await last.locator('[data-action="edit-lore"]').focus();
  const visible = await last.locator('.timeline-actions').evaluate(actions => getComputedStyle(actions).opacity);
  check('Keyboard focus reveals card actions', visible === '1', visible);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await last.hover();
  await last.locator('[data-action="delete-lore"]').click();
  await page.locator('[data-confirm-delete-lore]').click();
  await waitForAsyncCondition(page, async () => (await window.nocturneApp.db.get('lore', 'world')).timeline.length === 11);
  await page.locator('#kb-modal [data-kb-tab="timeline"] .kb-total').filter({ hasText: /^11$/ }).waitFor({ state: 'attached' });
  const after = { count: await page.locator('#kb-modal [data-kb-tab="timeline"] .kb-total').textContent(),
    ends: await grid.locator(':scope > .timeline-item.last').count(), danglingLine: await last.locator('.timeline-line').isVisible() };
  check('Removing the last event updates sidebar total and connectors',
    after.count === '11' && after.ends === 1 && !after.danglingLine, after);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const first = grid.locator(':scope > .timeline-item').first();
  await first.hover();
  await first.locator('[data-action="open-subtimeline"]').click();
  const sub = page.locator('#kb-modal .subtimeline-container');
  await sub.locator('.timeline-item').hover();
  await sub.locator('[data-action="delete-lore"]').click();
  await page.locator('[data-confirm-delete-lore]').click();
  await waitForAsyncCondition(page, async () => (await window.nocturneApp.db.get('lore', 'world')).timeline[0].subEvents.length === 0);
  const removed = { count: await first.locator('.subtimeline-count').count(), placeholder: await sub.locator('.empty-card').isVisible() };
  check('Removing the only subevent updates the parent and placeholder', removed.count === 0 && removed.placeholder, removed);
  await photo(page, 'subtimeline-empty');
}

async function desktop(page) {
  await sidebar(page, 'sidebar-default');
  await page.evaluate(() => window.nocturneApp.openSettingsTab('visual'));
  const settings = page.locator('#settings-overlay');
  await settings.locator('[data-setting="windowMaterial"]').click();
  await settings.locator('[data-setting="transparentToolbar"]').click();
  await settings.locator('[data-action="close-settings"]').click();
  await page.locator('body.material .toolbar-transparent').waitFor();
  await sidebar(page, 'sidebar-blur');
  const threshold = await page.locator('#sidebar .doc-item').last().evaluate(last => {
    const list = last.closest('.docs-list-scroll');
    return Math.ceil(last.getBoundingClientRect().bottom + list.scrollTop + 46);
  });
  await page.setViewportSize({ width: 1280, height: threshold });
  await sidebar(page, 'sidebar-threshold');
  await page.locator('#sidebar .doc-item').last().click();
  const selected = await page.locator('#sidebar .doc-item').last().getAttribute('aria-current');
  check('Last chapter can be opened at the scroll threshold', selected === 'true', selected);
  await page.evaluate(() => window.nocturneApp.openSettingsTab('visual'));
  await settings.locator('[data-action="open-compact-settings"]').click();
  for (const key of ['compactPanels', 'compactKbSidebar', 'compactToolbar']) {
    await page.locator('.compact-settings-modal [data-setting="' + key + '"]').click();
  }
  await page.locator('.compact-settings-modal [data-close-form]').click();
  await settings.locator('[data-action="close-settings"]').click();
  await page.locator('body.compact.compact-kb-sidebar').waitFor();
  await page.setViewportSize({ width: 1024, height: 594 });
  await sidebar(page, 'sidebar-compact');
  await page.evaluate(() => {
    const app = window.nocturneApp;
    app.state.settings.theme = 'paper';
    app.applySettings();
    app.openKb('timeline');
  });
  await timeline(page, '#kb-sec-timeline', 'timeline-paper');
  const main = page.locator('#kb-modal .kb-main');
  const last = page.locator('#kb-sec-timeline .timeline-item').last();
  await last.hover();
  await last.locator('[data-action="open-subtimeline"]').click();
  const overlay = main.locator('.subtimeline-overlay');
  await overlay.waitFor();
  await photo(page, 'subtimeline-scrolled');
  const position = await main.evaluate(node => {
    const dialog = node.querySelector('.subtimeline-modal').getBoundingClientRect();
    const frame = node.getBoundingClientRect();
    const scroll = node.querySelector('.subtimeline-scroll');
    return { top: dialog.top, bottom: dialog.bottom, height: dialog.height, parentTop: frame.top, parentBottom: frame.bottom,
      overflow: scroll.scrollWidth - scroll.clientWidth };
  });
  check('Subtimeline stays inside the scrolled library', position.top >= position.parentTop - 1 &&
    position.bottom <= position.parentBottom + 1 && position.height > 0 && position.overflow <= 1, position);
  await page.keyboard.press('Escape');
  const restored = await last.evaluate(card => {
    const rect = card.getBoundingClientRect();
    return { top: rect.top, bottom: rect.bottom, open: !!card.closest('#kb-modal.active'), visible: rect.bottom > 0 && rect.top < innerHeight,
      closed: !document.querySelector('#kb-modal .subtimeline-overlay') };
  });
  check('Escape returns to the same event', restored.open && restored.visible && restored.closed, restored);
  await page.evaluate(() => {
    const app = window.nocturneApp;
    app.closeSubtimeline();
    app.openSecondaryPane({ type: 'kb-tab', kbTab: 'timeline' });
    app.openKb('timeline');
  });
  await page.locator('.kb-pane-section .timeline-item').first().waitFor();
  await page.locator('#kb-search').fill('Событие 12');
  const counts = await page.evaluate(() => ({
    library: document.querySelectorAll('#kb-sec-timeline .timeline-item:not(.hidden)').length,
    pane: document.querySelectorAll('.kb-pane-section .timeline-item:not(.hidden)').length,
  }));
  check('Filtering the library preserves the independent side pane', counts.library === 1 && counts.pane === 12, counts);
  await page.locator('#kb-search').fill('');
  await page.locator('#kb-modal .kb-exit').click();
  await timeline(page, '.kb-pane-section', 'timeline-split');
  const heading = await page.locator('.kb-pane-section > h2').evaluate(el => ({
    heading: getComputedStyle(el).color, body: getComputedStyle(document.body).color,
  }));
  check('Split pane heading uses paper theme ink', heading.heading === heading.body, heading);
  await page.setViewportSize({ width: 1440, height: 900 });
  const first = page.locator('.kb-pane-section .timeline-item').first();
  await first.hover();
  await first.locator('[data-action="edit-lore"]').click();
  await page.locator('#lore-form [name="title"]').fill('Новый рассвет');
  await page.locator('#lore-form [type="submit"]').click();
  await page.waitForFunction(() => document.querySelector('.kb-pane-section .timeline-content h3')?.textContent === 'Новый рассвет');
  const edited = await first.evaluate(item => ({
    nested: item.querySelectorAll('.timeline-item').length, controls: item.querySelectorAll('.timeline-actions button').length,
  }));
  check('Editing a split event preserves the action buttons', edited.nested === 0 && edited.controls === 4, edited);
  await page.evaluate(() => window.nocturneApp.openKb('timeline'));
  await timeline(page, '#kb-sec-timeline', 'timeline-wide');
  const order = await page.evaluate(async () => {
    const app = window.nocturneApp;
    const zone = document.querySelector('#kb-sec-timeline .timeline-container');
    zone.prepend(zone.lastElementChild);
    await app.persistKbDomOrder('timeline', zone, Promise.resolve());
    return app.state.lore.timeline.map(event => [event.id, event.order]);
  });
  check('Reordering uses card positions without counting nested buttons',
    order[0][0] === 'story-11' && order.every(([, rank], index) => rank === index), order);
  const paneOrder = await page.locator('.kb-pane-section .timeline-item').evaluateAll(rows => rows.map(row => row.dataset.loreId));
  check('Split timeline receives reordered events', order.every(([id], index) => id === paneOrder[index]), paneOrder);
}

async function mobile(page) {
  await page.evaluate(async () => {
    const app = window.nocturneApp;
    await app.createDoc(app.state.folders.at(-1).id, {
      title: 'Сады', docType: 'book-chapter', workTitle: 'Янтарь', volume: 'Вторая книга', chapterNumber: '42',
    }, '', { open: false });
    app.switchMobileTab('docs');
  });
  const folder = page.locator('#mobile-tab-surface .mobile-folder').last();
  const button = folder.locator('.mobile-folder-head');
  await button.tap();
  const chapters = page.locator('#mobile-tab-surface [data-mobile-doc-search]');
  await chapters.fill('Сады');
  const found = await folder.locator('.doc-item').isVisible() && await button.getAttribute('aria-expanded') === 'true';
  await chapters.fill('Янтарь');
  const book = await folder.locator('.doc-item').count();
  await photo(page, 'touch-chapter-search');
  await chapters.fill('');
  const restored = await button.getAttribute('aria-expanded') === 'false';
  check('Mobile search includes book metadata and temporarily opens matching folders', found && book === 1 && restored,
    { found, book, restored });
  await page.evaluate(() => {
    const app = window.nocturneApp;
    app.state.mobile.kbTab = 'timeline';
    app.switchMobileTab('lore');
  });
  for (const width of [640, 320, 390]) {
    await page.setViewportSize({ width, height: 740 });
    await timeline(page, '#mobile-tab-surface', 'timeline-touch-' + width);
  }
  const search = page.locator('#mobile-tab-surface [data-mobile-lore-search]');
  await search.fill('Форпост');
  const linked = await page.locator('#mobile-tab-surface .timeline-item').evaluateAll(cards => cards.map(card => card.dataset.loreId));
  check('Mobile timeline can find an event by its linked chapter', linked.length === 1 && linked[0] === 'story-1', linked);
  await search.fill('Событие 12');
  const list = page.locator('#mobile-tab-surface [data-dnd-zone="timeline"]');
  await page.waitForFunction(() => document.querySelectorAll('#mobile-tab-surface .timeline-item').length === 1);
  const disabled = await list.evaluate(el => el.__sortable?.option('disabled'));
  const hint = page.locator('#mobile-tab-surface .mobile-panel-actions .mobile-drag-hint');
  const hidden = !await hint.isVisible();
  await search.fill('');
  await page.waitForFunction(() => document.querySelectorAll('#mobile-tab-surface .timeline-item').length === 12);
  const enabled = await list.evaluate(el => el.__sortable?.option('disabled') === false);
  check('Filtered mobile timeline disables reordering until search is cleared', disabled && enabled, { disabled, enabled });
  check('Drag hint follows the filtered list', hidden && await hint.isVisible(), { hidden });
  await list.locator('[data-action="open-subtimeline"]').first().tap();
  const actions = page.locator('.mobile-subtimeline-screen .timeline-actions');
  await actions.waitFor();
  await photo(page, 'subtimeline-touch');
  const appearance = await actions.evaluate(el => ({ opacity: getComputedStyle(el).opacity, buttons: el.childElementCount }));
  check('Touch actions are visible without hover', appearance.opacity === '1' && appearance.buttons === 3, appearance);
}

try {
  for (let i = 0; i < 60; i++) {
    if (await fetch(url).then(r => r.ok).catch(() => false)) break;
    await delay(100);
  }
  browser = await chromium.launch({ headless: true, channel: process.env.NOCTURNE_BROWSER_CHANNEL || 'chrome' });
  for (const run of [desktop, lifecycle, mobile]) {
    let page;
    try {
      page = await launch(run === mobile);
      await run(page);
    } catch (error) {
      if (page) await photo(page, run.name + '-failure').catch(() => {});
      check(run.name, false, error.stack);
    } finally { await page?.close(); }
  }
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  killOwnedProcess(server);
  await writeFile(resolve(output, 'results.json'), JSON.stringify({ results, errors }, null, 2));
}
if (results.some(test => !test.passed)) process.exitCode = 1;
