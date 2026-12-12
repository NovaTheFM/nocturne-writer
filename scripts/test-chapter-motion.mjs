import { waitForAsyncCondition } from './qa/wait-for-async-condition.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { chooseDefaultInterfaceLanguage } from './qa/first-run-language.mjs';
import { availablePort, killOwnedProcess } from './qa/runner.mjs';

const output = resolve(process.env.NOCTURNE_QA_DIR || 'release/qa/chapter-motion');
await mkdir(output, { recursive: true });
const port = await availablePort();
const url = `http://127.0.0.1:${port}/`;
const server = spawn(process.execPath, ['server.mjs'], {
  env: { ...process.env, PORT: String(port) }, windowsHide: true, stdio: 'ignore',
});
const reports = [];
let browser;

async function scenario(name, run, device = {}) {
  const context = await browser.newContext({ viewport: { width: 1420, height: 900 }, reducedMotion: 'reduce', ...device });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.goto(url);
    await chooseDefaultInterfaceLanguage(page);
    await page.waitForFunction(() => window.nocturneApp?.startupInteractionReady, null, { timeout: 25_000 });
    const ids = await page.evaluate(async () => {
      const app = window.nocturneApp;
      const source = app.defaultFolderId();
      const destination = 'folder-chapter-motion';
      const folder = { id: destination, title: 'Следующая часть', order: app.state.folders.length, createdAt: Date.now() };
      app.state.folders.push(folder);
      await app.db.put('folders', folder);
      const first = await app.createDoc(source, 'Утро в городе', '', { open: false });
      const second = await app.createDoc(source, 'Под вечер', '', { open: false });
      const last = await app.createDoc(destination, 'Свет в окне', '', { open: false });
      app.selectDoc(first.id);
      if (app.isMobileLayout()) app.switchMobileTab('docs');
      return { source, destination, first: first.id, second: second.id, last: last.id };
    });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    const measurements = await run(page, ids);
    assert.deepEqual(errors, []);
    reports.push({ name, passed: true, measurements });
    console.log(`PASS ${name}`);
  } catch (error) {
    reports.push({ name, passed: false, error: error.stack });
    await page.screenshot({ path: resolve(output, `failure-${reports.length}.png`), timeout: 3000 }).catch(() => {});
    console.error(`FAIL ${name}: ${error.stack}`);
  } finally {
    await context.close();
  }
}

async function fold(page, ids, mobile = false) {
  const folder = page.locator(mobile ? `.mobile-folder[data-folder-id="${ids.source}"]` : `.section-title[data-folder-id="${ids.source}"]`);
  const button = folder.locator(mobile ? '.mobile-folder-head' : '.section-title-left');
  return page.evaluate(async ({ source, mobile }) => {
    const heading = document.querySelector(mobile ? `.mobile-folder[data-folder-id="${source}"] .mobile-folder-head` : `.section-title[data-folder-id="${source}"] .section-title-left`);
    const list = mobile ? heading.closest('.mobile-folder').querySelector('.mobile-folder-docs') : heading.parentElement.nextElementSibling;
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    const size = () => list.getBoundingClientRect().height;
    const height = size();
    heading.click();
    const closing = list.__chapterFolderMotion.animation;
    closing.pause();
    closing.currentTime = 122;
    await closing.ready;
    const before = size();
    const opacity = Number(getComputedStyle(list).opacity);
    const inert = list.inert;
    heading.click();
    const after = size();
    const next = list.__chapterFolderMotion.animation.effect.getKeyframes()[0];
    await list.__chapterFolderMotion.finished;
    await frame();
    return { height, before, after, opacity, initialOpacity: Number(next.opacity), inert,
      expanded: heading.getAttribute('aria-expanded'), end: size(), overflow: list.style.overflow };
  }, { source: await button.getAttribute('data-folder'), mobile });
}

function assertFold(result) {
  assert.ok(0 < result.before && result.before < result.height, JSON.stringify(result));
  assert.ok(Math.abs(result.before - result.after) < 2, JSON.stringify(result));
  assert.ok(Math.abs(result.initialOpacity - result.opacity) < .025, JSON.stringify(result));
  assert.equal(result.inert, true);
  assert.equal(result.expanded, 'true');
  assert.equal(result.end, result.height);
  assert.equal(result.overflow, '');
}

try {
  for (let index = 0; index < 80; index++) {
    if (await fetch(url).then(result => result.ok).catch(() => false)) break;
    await delay(100);
  }
  browser = await chromium.launch({ headless: true });

  await scenario('Desktop folders reverse from the visible height and selection follows a fresh click', async (page, ids) => {
    const result = await fold(page, ids);
    assertFold(result);
    const next = page.locator(`#docs-container .doc-item[data-doc-id="${ids.second}"] .doc-title`);
    const prev = page.locator(`#docs-container .doc-item[data-doc-id="${ids.first}"] .doc-title`);
    await next.click();
    await prev.click();
    assert.equal(await prev.locator('..').getAttribute('aria-current'), 'true');
    assert.equal(await next.locator('..').getAttribute('aria-current'), null);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const reduced = await page.evaluate(source => {
      const app = window.nocturneApp, list = document.querySelector(`.folder-docs[data-folder-id="${source}"]`);
      app.toggleFolder(source);
      return { height: list.offsetHeight, active: !!list.__chapterFolderMotion };
    }, ids.source);
    assert.deepEqual(reduced, { height: 0, active: false });
    return result;
  });

  for (const selected of [true, false]) await scenario(`A ${selected ? 'selected document' : 'non-selected book chapter'} keeps its destination through every frame of landing`, async (page, ids) => {
    const card = id => page.locator(`#docs-container .doc-item[data-doc-id="${id}"]`);
    const folder = id => page.locator(`.folder-docs[data-folder-id="${id}"]`);
    const begin = async id => {
      const box = await card(id).boundingBox();
      const x = box.x + 35, y = box.y + box.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x, y + 9, { steps: 4 });
      await page.locator('body > .sortable-drag.doc-item').waitFor();
    };
    const moveAfter = async id => {
      const box = await card(id).boundingBox();
      await page.mouse.move(box.x + 40, box.y + box.height - 5, { steps: 15 });
      const targetFolder = await card(id).evaluate(node => node.parentElement.dataset.folderId);
      await page.waitForFunction(({ id, targetFolder }) => document.querySelector(`#docs-container [data-doc-id="${id}"]`)?.parentElement.dataset.folderId === targetFolder, { id: ids.first, targetFolder });
    };
    if (!selected) {
      await page.evaluate(id => {
        const app = window.nocturneApp;
        Object.assign(app.state.docs.find(doc => doc.id === id), { docType: 'book-chapter', workTitle: 'Ночной город', volume: 'Том I', chapterNumber: '5', bookStatus: 'На редакции' });
        app.renderDocs();
      }, ids.first);
      assert.match(await card(ids.first).locator('.book-chapter-meta').textContent(), /Ночной город · Том I/);
      await card(ids.second).locator('.doc-title').click();
    }
    await page.evaluate(() => {
      const app = window.nocturneApp;
      app.state.settings.windowMaterial = true;
      app.applySettings();
      const land = app.landSidebarChapter.bind(app);
      const pickup = app.animateSortablePickup.bind(app);
      app.animateSortablePickup = (item, options) => {
        pickup(item, options);
        const ghost = document.querySelector('body > .chapter-drag-card');
        const frames = ghost?.__nocturneMotions?.get('sortable-pickup')?.animation.effect.getKeyframes();
        window.pickupChapter = ghost;
        window.pickupChapterStyle = { solid: !!ghost && getComputedStyle(ghost).opacity === '1',
          hasLift: frames?.length === 2 && frames[0].boxShadow !== frames[1].boxShadow };
      };
      app.landSidebarChapter = (item, source) => {
        const release = { left: source.left, top: source.top, width: source.width, height: source.height };
        const finished = land(item, source);
        if (window.chapterDrop) {
          window.chapterDrop.release = release;
          item.__chapterLanding?.animation.pause();
        }
        return finished;
      };
    });
    await begin(ids.first);
    const pickup = await page.evaluate(() => window.pickupChapterStyle);
    assert.deepEqual(pickup, { solid: true, hasLift: true });
    await moveAfter(ids.last);
    await page.waitForFunction(id => {
      const slot = document.querySelector(`#docs-container .doc-item[data-doc-id="${id}"]`);
      return slot?.classList.contains('sortable-ghost') && !slot.__nocturneMotions?.has('sortable-placeholder');
    }, ids.first);
    await card(ids.first).evaluate(slot => {
      window.chapterDrop = { slot, rect: slot.getBoundingClientRect().toJSON(), opacity: Number(getComputedStyle(slot).opacity) };
    });
    await page.mouse.up();
    await folder(ids.destination).locator(`[data-doc-id="${ids.first}"]`).waitFor();
    const landing = await card(ids.first).evaluate(async node => {
      const { slot, rect, opacity, release } = window.chapterDrop;
      const { flight, animation } = node.__chapterLanding || {};
      if (!animation || !flight) return null;
        // A pending pause can reset currentTime on the next frame, after the first seek.
        await animation.ready;
      const frame = () => new Promise(requestAnimationFrame);
      const samples = [];
      const duration = animation.effect.getTiming().duration;
      const steps = Math.ceil(duration / (1000 / 60));
      for (let index = 0; index <= steps; index++) {
        animation.currentTime = Math.min(duration - .05, index * duration / steps);
        if (index === Math.floor(steps / 3)) window.nocturneApp.renderDocs();
        if (index === Math.floor(steps / 2)) node.closest('.docs-list-scroll').scrollTop += 14;
        await frame();
        const pose = slot.getBoundingClientRect(), moving = flight.getBoundingClientRect();
        samples.push({ connected: slot.isConnected && slot.classList.contains('chapter-drop-slot'),
          opacity: Number(getComputedStyle(slot).opacity), airborne: flight.isConnected && getComputedStyle(flight).opacity === '1',
          hover: flight.classList.contains('active'), clip: getComputedStyle(slot).clipPath,
          distance: Math.hypot(pose.left - moving.left, pose.top - moving.top),
          slotShift: Math.hypot(pose.left - rect.left, pose.top - rect.top),
          startError: Math.max(...['left', 'top', 'width', 'height'].map(key => Math.abs(moving[key] - release[key]))) });
      }
      const result = { sameSlot: node === slot, sameFlight: flight === window.pickupChapter && flight === animation.effect.target,
        opacity, samples };
      animation.finish();
      window.chapterDrop = null;
      return result;
    });
    assert.ok(landing?.sameSlot && landing.sameFlight && landing.opacity > 0 && landing.opacity < 1, JSON.stringify(landing));
    assert.ok(landing.samples.every(sample => sample.connected && sample.airborne && sample.hover === selected &&
      sample.clip === 'none' && Math.abs(sample.opacity - landing.opacity) < .02), JSON.stringify(landing));
    assert.ok(landing.samples[0].startError < 1 && landing.samples[0].slotShift < 1 &&
      landing.samples[0].distance > 4 && landing.samples.at(-1).distance < 1, JSON.stringify(landing));
    assert.ok(landing.samples.every((sample, index, samples) => !index || sample.distance <= samples[index - 1].distance + 1), JSON.stringify(landing));
    await page.locator('.chapter-landing-flight').waitFor({ state: 'detached' });
    assert.equal(await card(ids.first).evaluate(node => node.classList.contains('chapter-drop-slot')), false);
    assert.equal(await card(ids.first).evaluate(node => Number(getComputedStyle(node).opacity)), 1);
    await waitForAsyncCondition(page, async ({ first, destination }) => (await window.nocturneApp.db.get('docs', first))?.folderId === destination, ids);
    for (const id of [ids.source, ids.destination]) {
      const counts = await folder(id).evaluate(list => ({
        label: Number(list.previousElementSibling.querySelector('.folder-doc-count').textContent),
        actual: list.querySelectorAll(':scope > .doc-item').length,
      }));
      assert.equal(counts.label, counts.actual, 'Folder totals must follow the moved chapter');
    }
    if (!selected) return landing;
    await card(ids.second).locator('.doc-title').click();
    assert.equal(await card(ids.second).getAttribute('aria-current'), 'true');

    const captures = [];
    for (const byEscape of [true, false]) {
      await begin(ids.first);
      await moveAfter(ids.second);
      await page.mouse.move(750, 250, { steps: 10 });
      if (byEscape) await page.keyboard.press('Escape');
      else await page.mouse.up();
      await page.locator('body > .sortable-drag.doc-item').waitFor({ state: 'detached' });
      const returned = await card(ids.first).evaluate(node => ({
        folder: node.parentElement.dataset.folderId,
        running: !!node.__chapterLanding,
      }));
      assert.equal(returned.folder, ids.destination);
      assert.equal(returned.running, true);
      if (byEscape) await page.mouse.up();
      await page.locator('.chapter-landing-flight').waitFor({ state: 'detached' });
      assert.equal(await card(ids.first).evaluate(node => node.style.visibility), '');
      assert.equal(await page.evaluate(async id => (await window.nocturneApp.db.get('docs', id)).folderId, ids.first), ids.destination);
      captures.push(returned);
    }
    return { ...landing, captures };
  });

  await scenario('Mobile folder reversal and touch cancellation preserve state and chapter order', async (page, ids) => {
    const result = await fold(page, ids, true);
    assertFold(result);
    const cards = page.locator(`.mobile-folder[data-folder-id="${ids.source}"] .mobile-doc-card`);
    const order = await cards.evaluateAll(nodes => nodes.map(node => node.dataset.docId));
    const top = await cards.first().boundingBox(), bottom = await cards.last().boundingBox();
    const cdp = await page.context().newCDPSession(page);
    const touch = (type, y) => cdp.send('Input.dispatchTouchEvent', {
      type, touchPoints: y === undefined ? [] : [{ x: bottom.x + 32, y }],
    });
    try {
      const startY = bottom.y + bottom.height / 2;
      await touch('touchStart', startY);
      await delay(375);
      await touch('touchMove', startY - 14);
      await page.locator('body > .sortable-drag.mobile-doc-card').waitFor();
      await touch('touchMove', top.y + 12);
      await page.waitForFunction(source => document.querySelector(`.mobile-folder[data-folder-id="${source}"] .mobile-doc-card`).dataset.docId !== window.nocturneApp.state.activeDocId, ids.source);
      await touch('touchCancel');
      await page.locator('body > .sortable-drag.mobile-doc-card').waitFor({ state: 'detached' });
      assert.deepEqual(await cards.evaluateAll(nodes => nodes.map(node => node.dataset.docId)), order);
      await page.locator('.chapter-return-clone').waitFor({ state: 'detached' });
      assert.deepEqual(await page.evaluate(async ids => Promise.all(ids.map(async id => (await window.nocturneApp.db.get('docs', id)).order)), order), [0, 1]);
    } finally {
      await cdp.detach();
    }
    return { ...result, order };
  }, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  await scenario('Rapid settings changes retain the still visible outgoing screen', async page => {
    await page.evaluate(() => window.nocturneApp.openSettingsTab('visual'));
    await page.waitForTimeout(410);
    const result = await page.evaluate(async () => {
      const modal = document.querySelector('.settings-modal');
      const body = modal.querySelector('.settings-body > .tab-content');
      const appearance = root => {
        const heading = getComputedStyle(root.querySelector('.settings-group-heading'));
        const group = getComputedStyle(root.querySelector('.settings-group'));
        return [heading.fontFamily, heading.color, group.backgroundColor, group.borderRadius];
      };
      const beforeStyle = appearance(body);
      modal.querySelector('[data-settings-tab="editor"]').click();
      const before = body.__exitGhost;
      const styled = modal.contains(before) && appearance(before).every((value, index) => value === beforeStyle[index]);
      modal.querySelector('[data-settings-tab="visual"]').click();
      const retained = before?.isConnected && before === body.__exitGhost;
      await before?.__nocturneMotions?.get('content')?.finished;
      return { styled, retained, remaining: document.querySelectorAll('.surface-exit-ghost.tab-content').length };
    });
    assert.deepEqual(result, { styled: true, retained: true, remaining: 0 });
    return result;
  });

  await scenario('Chapter search reverses its fade and closing keeps stale focus off the field', async page => {
    const result = await page.evaluate(async () => {
      const app = window.nocturneApp;
      const panel = document.getElementById('doc-search-panel');
      const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
      app.openDocumentSearch({ query: 'Утро' });
      await wait(340);
      app.closeDocumentSearch();
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
      const deadline = performance.now() + 600;
      let closing;
      do {
        await frame();
        closing = Number(getComputedStyle(panel).opacity);
      } while (closing >= .98 && performance.now() < deadline);
      app.openDocumentSearch({ query: 'город' });
      const reversing = Number(getComputedStyle(panel).opacity);
      await wait(310);
      const query = panel.querySelector('input').value;
      app.closeDocumentSearch();
      app.openDocumentSearch({ query: 'Свет' });
      app.closeDocumentSearch();
      const closeDeadline = performance.now() + 1000;
      do { await frame(); } while (getComputedStyle(panel).visibility !== 'hidden' && performance.now() < closeDeadline);
      return { closing, reversing, query, focusOutside: !panel.contains(document.activeElement), visibility: getComputedStyle(panel).visibility };
    });
    assert.ok(result.closing > 0 && result.closing < 1, JSON.stringify(result));
    assert.ok(Math.abs(result.closing - result.reversing) < .03, JSON.stringify(result));
    assert.equal(result.query, 'город');
    assert.equal(result.focusOutside, true);
    assert.equal(result.visibility, 'hidden');
    return result;
  });
} finally {
  await browser?.close();
  killOwnedProcess(server);
  await writeFile(resolve(output, 'results.json'), JSON.stringify(reports, null, 2));
}
if (reports.some(result => !result.passed)) process.exitCode = 1;
