import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { chooseDefaultInterfaceLanguage } from './qa/first-run-language.mjs';
import { availablePort, killOwnedProcess } from './qa/runner.mjs';

const output = process.env.NOCTURNE_QA_DIR || 'release/qa/knowledge-dividers';
const port = await availablePort(), url = `http://localhost:${port}/`;
await mkdir(output, { recursive: true });
const server = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, PORT: String(port) }, windowsHide: true, stdio: 'ignore' });
const results = [], errors = [];
let browser, page;

const open = tab => page.evaluate(tab => window.nocturneApp.openKb(tab), tab);
const section = tab => page.locator(`#kb-sec-${tab}.active`);
const grid = tab => section(tab).locator('[data-dnd-zone]');
const order = tab => grid(tab).locator(':scope > [data-lore-id], :scope > [data-kb-divider-id]').evaluateAll(rows => rows.map(row => row.dataset.loreId || row.querySelector('[role="heading"]').textContent));
async function liftAndMove(source, destination, offset) {
  await source.scrollIntoViewIfNeeded();
  const from = await source.boundingBox();
  const to = await destination.boundingBox();
  await page.mouse.move(from.x + from.width * .5, from.y + from.height * .5);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width * offset.x, to.y + to.height * offset.y, { steps: 18 });
}
async function drag(source, destination, offset) {
  await liftAndMove(source, destination, offset);
  await page.mouse.up();
}
async function choose(form, field, value) {
  const trigger = form.locator(`[aria-controls="form-select-kb-divider-${field}"]`);
  await trigger.click();
  const menu = page.locator(`#form-select-kb-divider-${field}`);
  await menu.waitFor({ state: 'visible' });
  await menu.locator(`[data-form-option][data-value="${value}"]`).click();
  assert.equal(await form.locator(`input[name="${field}"]`).inputValue(), value);
}
async function verifyLines(heading, sides) {
  const appearance = await heading.evaluate(element => {
    const before = getComputedStyle(element, '::before'), after = getComputedStyle(element, '::after');
    return { before: before.display !== 'none' && before.content !== 'none', after: after.display !== 'none' && after.content !== 'none',
      beforeColor: before.backgroundColor, afterColor: after.backgroundColor, color: getComputedStyle(element).color };
  });
  assert.equal(appearance.before, sides.before);
  assert.equal(appearance.after, sides.after);
  if (sides.before) assert.equal(appearance.beforeColor, appearance.color);
  if (sides.after) assert.equal(appearance.afterColor, appearance.color);
}
async function create(tab, text, style = 'body') {
  await open(tab);
  await section(tab).locator('[data-action="new-kb-divider"]').click();
  const form = page.locator('#form-overlay.active .kb-divider-form');
  await form.locator('[name="text"]').fill(text);
  assert.equal(await form.locator('select').count(), 0);
  await choose(form, 'style', style);
  await form.locator('[type="submit"]').click();
  await grid(tab).getByRole('heading', { name: text }).waitFor();
}

try {
  for (let i = 0; i < 45; i++) {
    if (await fetch(url).then(response => response.ok).catch(() => false)) break;
    await delay(100);
  }
  browser = await chromium.launch({ headless: true, channel: process.env.NOCTURNE_BROWSER_CHANNEL || 'chrome' });
  page = await browser.newPage({ viewport: { width: 1480, height: 940 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(18_000);
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(url);
  await chooseDefaultInterfaceLanguage(page);
  await page.waitForFunction(() => window.nocturneApp?.startupInteractionReady);
  await page.evaluate(async () => {
    const a = window.nocturneApp;
    a.upsertCharacter({ id: 'anna', firstName: 'Анна', order: 0 });
    a.upsertCharacter({ id: 'boris', firstName: 'Борис', order: 1 });
    a.upsertLocation({ id: 'bridge', name: 'Мост', order: 0 });
    a.upsertLocation({ id: 'park', name: 'Парк', order: 1 });
    a.upsertLocation({ id: 'tower', name: 'Башня', order: 2 });
    a.upsertNote({ id: 'idea', title: 'Идея', order: 0 });
    a.upsertNote({ id: 'done', title: 'Готовая запись', order: 1, completed: true });
    await a.saveLore();
  });

  await create('characters', 'Север <Юг>', 'heading');
  await create('locations', 'Места действия');
  await create('notes', 'Новые записи', 'caption');
  assert.deepEqual(await order('notes'), ['idea', 'Новые записи', 'done']);
  results.push({ name: 'All three tabs create independent text dividers, with completed notes kept at the bottom', status: 'PASS' });

  await open('characters');
  const divider = grid('characters').locator('[data-kb-divider-id]');
  const width = await divider.evaluate(element => [element.getBoundingClientRect().width, element.parentElement.getBoundingClientRect().width]);
  assert.ok(Math.abs(width[0] - width[1]) <= 2, JSON.stringify(width));
  assert.deepEqual(await divider.locator('.kb-text-divider-actions button').evaluateAll(buttons => buttons.map(button => button.dataset.action)), ['edit-kb-divider', 'delete-kb-divider']);
  const heading = divider.getByRole('heading');
  const anna = grid('characters').locator(':scope > [data-lore-id="anna"]');
  const heldDivider = grid('characters').locator('.kb-text-divider.sortable-ghost');
  await liftAndMove(heading, grid('characters'), { x: .89, y: -.03 });
  await heldDivider.waitFor({ state: 'visible' });
  await page.waitForFunction(() => document.querySelector('#kb-sec-characters.active [data-dnd-zone]')?.firstElementChild?.matches('.kb-text-divider.sortable-ghost'));
  assert.match(await heldDivider.textContent(), /Север <Юг>/);
  assert.ok((await heldDivider.boundingBox()).y < (await anna.boundingBox()).y);
  assert.ok((await heldDivider.boundingBox()).height > 24);
  assert.equal(await page.locator('.kb-divider-insertion').count(), 0);
  await page.mouse.up();
  await heldDivider.waitFor({ state: 'detached' });
  assert.deepEqual(await order('characters'), ['Север <Юг>', 'anna', 'boris']);
  await liftAndMove(heading, grid('characters'), { x: .89, y: 1.19 });
  await page.waitForFunction(() => document.querySelector('#kb-sec-characters.active [data-dnd-zone]')?.lastElementChild?.matches('.kb-text-divider.sortable-ghost'));
  const lastCard = await grid('characters').locator(':scope > [data-lore-id="boris"]').boundingBox();
  assert.ok((await heldDivider.boundingBox()).y > lastCard.y + lastCard.height);
  await page.mouse.up();
  assert.deepEqual(await order('characters'), ['anna', 'boris', 'Север <Юг>']);
  await drag(heading, grid('characters'), { x: .89, y: -.03 });
  await liftAndMove(heading, grid('characters'), { x: .89, y: 1.19 });
  await page.waitForFunction(() => document.querySelector('#kb-sec-characters.active [data-dnd-zone]')?.lastElementChild?.matches('.kb-text-divider.sortable-ghost'));
  const sidebar = await page.locator('#kb-modal .kb-sidebar').boundingBox();
  await page.mouse.move(sidebar.x + sidebar.width / 2, sidebar.y + 40, { steps: 6 });
  await page.mouse.up();
  assert.deepEqual(await order('characters'), ['Север <Юг>', 'anna', 'boris']);
  await drag(anna, divider, { x: .16, y: .18 });
  assert.deepEqual(await order('characters'), ['anna', 'Север <Юг>', 'boris']);
  const edit = divider.locator('[data-action="edit-kb-divider"]');
  await edit.focus(); await edit.click();
  const form = page.locator('#form-overlay.active .kb-divider-form');
  await form.locator('[name="text"]').fill('Второстепенные');
  const textWidth = await form.locator('[name="text"]').evaluate(field => [field.getBoundingClientRect().width, field.parentElement.getBoundingClientRect().width]);
  assert.ok(Math.abs(textWidth[0] - textWidth[1]) <= 2, JSON.stringify(textWidth));
  await choose(form, 'align', 'center');
  await form.getByRole('switch', { name: 'Визуальное разделение' }).check();
  await form.locator('[type="submit"]').click();
  await divider.getByRole('heading', { name: 'Второстепенные' }).waitFor();
  assert.ok(await divider.locator('.kb-text-divider-center.kw-text-heading').count());
  await verifyLines(divider.getByRole('heading'), { before: true, after: true });
  await edit.focus(); await edit.click();
  const align = form.locator('[aria-controls="form-select-kb-divider-align"]');
  await align.click();
  await page.screenshot({ path: resolve(output, 'divider-form-menu.png') });
  await page.locator('#form-select-kb-divider-align [data-form-option][data-value="right"]').click();
  await form.locator('[type="submit"]').click();
  await divider.locator('.kb-text-divider-right').waitFor();
  await verifyLines(divider.getByRole('heading'), { before: true, after: false });
  await page.locator('#kb-search').fill('Борис');
  assert.ok(await divider.isVisible());
  await page.locator('#kb-search').fill('Анна');
  await divider.waitFor({ state: 'hidden' });
  await page.locator('#kb-search').fill('');
  await divider.hover();
  await page.screenshot({ path: resolve(output, 'knowledge-divider.png') });
  results.push({ name: 'The full-width divider uses Nocturne controls and supports centered and right-aligned text-colored lines', status: 'PASS', width, textWidth });

  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.evaluate(() => {
    const app = window.nocturneApp, land = app.landSortableAtSlot.bind(app), pickup = app.animateSortablePickup.bind(app);
    app.state.settings.windowMaterial = true;
    app.applySettings();
    app.animateSortablePickup = (item, options) => {
      pickup(item, options);
      const { animation } = window.Sortable.ghost.__nocturneMotions.get('sortable-pickup');
      animation.pause();
      animation.currentTime = 0;
    };
    app.landSortableAtSlot = (item, release, options) => {
      window.knowledgeDrop.rect = release.slot.rect.toJSON();
      window.knowledgeDrop.floating = { x: release.left, y: release.top };
      const result = land(item, release, options);
      item.__nocturneMotions?.get('knowledge-card-landing')?.animation.pause();
      return result;
    };
    window.restoreKnowledgeLanding = () => {
      app.landSortableAtSlot = land;
      app.animateSortablePickup = pickup;
    };
  });
  await liftAndMove(anna, divider, { x: .16, y: .82 });
  const movingCard = page.locator('.char-card.sortable-fallback-drag[data-lore-id="anna"]');
  const pickupAlpha = await movingCard.evaluate(card => Number(getComputedStyle(card).opacity));
  assert.equal(pickupAlpha, 1);
  await page.waitForFunction(() => document.querySelector('#kb-sec-characters.active [data-dnd-zone]')?.firstElementChild?.matches('.kb-text-divider'));
  await anna.evaluate(slot => {
    window.knowledgeDrop = { slot };
  });
  await page.mouse.up();
  const handoff = await anna.evaluate(async slot => {
    const { rect, floating } = window.knowledgeDrop;
    const preview = document.querySelector('.sortable-destination-preview');
    const animation = slot.__nocturneMotions?.get('knowledge-card-landing')?.animation;
    if (!animation || !preview) return null;
    const inGrid = preview.parentElement === slot.parentElement;
    const belowCard = Number(getComputedStyle(preview).zIndex) < Number(getComputedStyle(slot).zIndex);
    const blurred = getComputedStyle(document.getElementById('kb-modal')).backdropFilter.includes('blur');
    preview.inert = false;
    preview.style.pointerEvents = 'auto';
    const frames = [];
    for (const offset of [0, .28, .6, .92, .99]) {
      animation.currentTime = animation.effect.getTiming().duration * offset;
      await new Promise(requestAnimationFrame);
      const bounds = preview.getBoundingClientRect();
      const flying = slot.getBoundingClientRect();
      let visible = 0, bleeding = 0;
      for (const u of [.08, .25, .5, .75, .92]) for (const v of [.08, .25, .5, .75, .92]) {
        const x = bounds.left + bounds.width * u, y = bounds.top + bounds.height * v;
        if (!document.elementsFromPoint(x, y).includes(preview)) continue;
        visible++;
        if (x > flying.left + 3 && x < flying.right - 3 && y > flying.top + 3 && y < flying.bottom - 3) bleeding++;
      }
      frames.push({ x: flying.left, y: flying.top, visible, bleeding, alpha: Number(getComputedStyle(slot).opacity),
        distance: Math.hypot(bounds.left - rect.left, bounds.top - rect.top), connected: preview.isConnected });
    }
    const result = { sameCard: slot === window.knowledgeDrop.slot && animation.effect.target === slot, inGrid, belowCard, blurred, floating, frames };
    animation.finish();
    window.restoreKnowledgeLanding();
    return result;
  });
  assert.ok(handoff?.sameCard && handoff.inGrid && handoff.belowCard && handoff.blurred, JSON.stringify(handoff));
  assert.ok(handoff.frames.every(frame => frame.connected && frame.distance < 1.5 && frame.alpha === 1 && !frame.bleeding), JSON.stringify(handoff));
  assert.ok(handoff.frames[0].visible > 0 && handoff.frames.at(-1).visible === 0, JSON.stringify(handoff));
  assert.ok(Math.hypot(handoff.frames[0].x - handoff.floating.x, handoff.frames[0].y - handoff.floating.y) < 1.5, JSON.stringify(handoff));
  assert.ok(Math.hypot(handoff.frames[0].x - handoff.frames.at(-1).x, handoff.frames[0].y - handoff.frames.at(-1).y) > 4, JSON.stringify(handoff));
  await page.locator('.sortable-destination-preview').waitFor({ state: 'detached' });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.deepEqual(await order('characters'), ['Второстепенные', 'anna', 'boris']);

  const boardId = await page.evaluate(async () => {
    const app = window.nocturneApp;
    const board = await app.knowledgeWorkspace.repository.create('Проверка фоновой рабочей области');
    app.closeOverlay(document.getElementById('kb-modal'));
    await app.knowledgeWorkspace.openBoard(board.id, 'primary');
    return board.id;
  });
  await page.locator('[data-knowledge-workspace]').waitFor();

  await open('locations');
  const locationDivider = grid('locations').locator('[data-kb-divider-id]');
  const bridge = grid('locations').locator(':scope > [data-lore-id="bridge"]');
  const tower = grid('locations').locator(':scope > [data-lore-id="tower"]');
  await drag(bridge, locationDivider, { x: .13, y: .82 });
  assert.deepEqual(await order('locations'), ['park', 'tower', 'Места действия', 'bridge']);
  assert.equal(await page.evaluate(id => window.nocturneApp.knowledgeWorkspace.repository.get(id).nodes.length, boardId), 0);
  await drag(locationDivider.locator('[role="heading"]'), tower, { x: .5, y: .23 });
  await page.waitForFunction(() => document.querySelector('#kb-sec-locations.active [data-dnd-zone]')?.firstElementChild?.hasAttribute('data-kb-divider-id'));
  assert.deepEqual(await order('locations'), ['Места действия', 'park', 'tower', 'bridge']);
  results.push({ name: 'Cards cross dividers and headings snap above the entire card row with a Workspace open in the background', status: 'PASS' });

  await page.reload();
  await page.waitForFunction(() => window.nocturneApp?.startupInteractionReady);
  await open('characters');
  assert.deepEqual(await order('characters'), ['Второстепенные', 'anna', 'boris']);
  await verifyLines(grid('characters').getByRole('heading', { name: 'Второстепенные' }), { before: true, after: false });
  await open('locations');
  const remove = grid('locations').locator('[data-action="delete-kb-divider"]');
  await remove.focus(); await remove.click();
  await page.locator('#form-overlay.active [data-confirm-dialog]').click();
  await grid('locations').locator('[data-kb-divider-id]').waitFor({ state: 'detached' });
  assert.deepEqual(await order('locations'), ['park', 'tower', 'bridge']);
  const saved = await page.evaluate(async () => (await window.nocturneApp.db.get('lore', 'world')).dividers.map(({ tab, text }) => [tab, text]));
  assert.deepEqual(saved, [['characters', 'Второстепенные'], ['notes', 'Новые записи']]);

  await open('notes');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await section('notes').locator('[data-action="new-kb-divider"]').click();
  await form.locator('[name="text"]').fill('С линией');
  await form.getByRole('switch', { name: 'Визуальное разделение' }).check();
  await form.locator('[type="submit"]').click();
  await page.waitForFunction(() => {
    const heading = [...document.querySelectorAll('#kb-sec-notes.active [data-divider-lines]')].find(item => item.textContent === 'С линией');
    const entrance = heading?.parentElement.__kbEntranceAnimation?.effect;
    return entrance?.getKeyframes()[0].translate === '0px 18px'
      && getComputedStyle(heading, '::after').animationName === 'kb-divider-lines-expand';
  });
  const animatedHeading = grid('notes').getByRole('heading', { name: 'С линией' });
  const animatedDivider = animatedHeading.locator('..');
  const animatedId = await animatedDivider.getAttribute('data-kb-divider-id');
  await verifyLines(animatedHeading, { before: false, after: true });
  await page.waitForFunction(id => !document.querySelector(`#kb-sec-notes.active [data-kb-divider-id="${id}"]`)?.classList.contains('kb-enter-card'), animatedId);
  await page.locator('#form-overlay.active').waitFor({ state: 'hidden' });
  await liftAndMove(animatedHeading, grid('notes').getByRole('heading', { name: 'Новые записи' }), { x: .55, y: .15 });
  const movingDivider = page.locator(`.sortable-fallback-drag[data-kb-divider-id="${animatedId}"]`);
  await movingDivider.waitFor();
  const movingHeading = movingDivider.getByRole('heading');
  assert.equal(await movingHeading.evaluate(heading => getComputedStyle(heading, '::after').animationName), 'kb-divider-lines-contract');
  await page.waitForFunction(id => {
    const heading = document.querySelector(`.sortable-fallback-drag[data-kb-divider-id="${id}"] [data-divider-lines]`);
    return heading && new DOMMatrixReadOnly(getComputedStyle(heading, '::after').transform).a < .02;
  }, animatedId);
  await page.evaluate(id => {
    const heading = document.querySelector(`#kb-sec-notes.active [data-kb-divider-id="${id}"] [data-divider-lines]`);
    heading.addEventListener('transitionrun', event => {
      if (event.pseudoElement === '::after' && event.propertyName === 'transform') {
        heading.dataset.lineExpansion = String(!heading.parentElement.__nocturneMotions?.has('knowledge-card-landing'));
      }
    });
    if (new DOMMatrixReadOnly(getComputedStyle(heading, '::after').transform).a > .15) throw new Error('Original divider line has not contracted');
  }, animatedId);
  await page.mouse.up();
  await page.waitForFunction(id => {
    const heading = document.querySelector(`#kb-sec-notes.active [data-kb-divider-id="${id}"] [data-line-expansion]`);
    return heading && new DOMMatrixReadOnly(getComputedStyle(heading, '::after').transform).a > .98;
  }, animatedId);
  assert.equal(await animatedHeading.getAttribute('data-line-expansion'), 'true');
  assert.deepEqual(await order('notes'), ['idea', 'С линией', 'Новые записи', 'done']);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  results.push({ name: 'Divider appearance uses the card entrance and lines contract on lift and expand after release', status: 'PASS' });

  await page.evaluate(async id => {
    const app = window.nocturneApp;
    app.closeOverlay(document.getElementById('kb-modal'));
    await app.knowledgeWorkspace.openBoard(id, 'primary');
    app.openSecondaryPane({ type: 'kb-tab', kbTab: 'characters' });
  }, boardId);
  const pane = page.locator('#workspace-stage [data-pane-id="secondary"] .kb-pane-section');
  await pane.getByRole('heading', { name: 'Второстепенные' }).waitFor();
  await pane.locator('[data-action="new-kb-divider"]').waitFor();
  const boardViewport = page.locator('[data-knowledge-workspace] .kw-viewport');
  await boardViewport.waitFor();
  await drag(pane.locator('.char-card[data-lore-id="anna"]'), boardViewport, { x: .5, y: .5 });
  await page.waitForFunction(id => window.nocturneApp.knowledgeWorkspace.repository.get(id).nodes.some(node => node.ref?.id === 'anna'), boardId);
  assert.equal(await pane.locator('.char-card[data-lore-id="anna"]').count(), 1);
  results.push({ name: 'Dragging into a visible Workspace adds a reference and keeps the source card', status: 'PASS' });

  await page.setViewportSize({ width: 410, height: 860 });
  await page.evaluate(() => {
    const app = window.nocturneApp;
    app.state.mobile.kbTab = 'notes';
    app.switchMobileTab('lore');
  });
  const mobile = page.locator('[data-kb-divider-view="mobile"][data-dnd-zone="notes"]');
  await mobile.getByRole('heading', { name: 'Новые записи' }).waitFor();
  await page.locator('.mobile-kb-content [data-action="new-kb-divider"][data-divider-tab="notes"]').click();
  await form.locator('[name="text"]').fill('С телефона');
  await form.locator('[type="submit"]').click();
  await mobile.getByRole('heading', { name: 'С телефона' }).waitFor();

  const batch = await page.evaluate(async () => {
    const { knowledgeDividerGeometry, dividerMotionPlan } = await import('/src/features/knowledge-divider-geometry.js');
    const engine = knowledgeDividerGeometry();
    if (!engine) return null;
    const app = window.nocturneApp;
    const zone = document.createElement('div');
    zone.dataset.kbDividerView = 'modal';
    zone.style.cssText = 'position:fixed;z-index:2147483647;top:10px;left:10px;width:360px;display:grid;grid-template-columns:repeat(4,1fr);gap:8px;pointer-events:none';
    const divider = document.createElement('div');
    divider.dataset.kbDividerId = 'geometry-test';
    divider.style.cssText = 'height:34px;grid-column:1/-1';
    const cards = Array.from({ length: 600 }, (_, index) => {
      const card = document.createElement('div');
      card.dataset.loreId = String(index);
      card.style.height = '20px';
      return card;
    });
    zone.append(divider, ...cards);
    document.body.append(zone);
    try {
      const { targets: moving } = dividerMotionPlan(engine, zone, divider, cards[4]);
      const unchangedOrder = zone.firstElementChild === divider;
      zone.style.pointerEvents = 'auto';
      cards[5].classList.add('hidden');
      cards[9].classList.add('note-card-completed');
      cards[10].style.transform = 'translateY(-9.25px)';
      let matches = 0;
      let placements = 0;
      for (let y = 47.125; y < 750; y += 6.625) {
        const point = { clientX: 21, clientY: y };
        const previous = app.kbDividerDropAt(zone, divider, point);
        const rust = app.kbDividerDropAt(zone, divider, point, engine);
        if (previous) placements++;
        if (!!previous === !!rust && previous?.before === rust?.before) matches++;
      }
      return { moving: moving.map(row => row.dataset.loreId), unchangedOrder, matches, placements };
    } finally {
      zone.remove();
    }
  });
  assert.deepEqual(batch, { moving: ['0', '1', '2', '3'], unchangedOrder: true, matches: 107, placements: 107 });
  results.push({ name: 'Rust divider geometry matches existing drop slots and only animates the shifted row in a 600-card grid', status: 'PASS', ...batch });

  assert.deepEqual(errors, []);
  results.push({ name: 'Saved headings survive reload and are available in side panes and mobile', status: 'PASS' });
  console.log('PASS text dividers in Characters, Locations and Entries');
} catch (error) {
  results.push({ name: 'Knowledge base dividers', status: 'FAIL', error: error.stack, errors });
  await page?.screenshot({ path: resolve(output, 'failure.png'), timeout: 3500 }).catch(() => {});
  console.error(error.stack);
  process.exitCode = 1;
} finally {
  await browser?.close();
  killOwnedProcess(server);
  await writeFile(resolve(output, 'results.json'), JSON.stringify(results, null, 2));
}
