import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { availablePort, killOwnedProcess } from './qa/runner.mjs';
import { chooseDefaultInterfaceLanguage } from './qa/first-run-language.mjs';

const output = resolve(process.env.NOCTURNE_QA_DIR || 'release/qa/knowledge-workspace');
await mkdir(output, { recursive: true });
const port = await availablePort(), url = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, PORT: String(port) }, windowsHide: true, stdio: 'ignore' });
const names = ['Fullscreen and linked native cards', 'Free fractional movement and immediate press', 'Independent grid alignment', 'Object magnet and combined priorities', 'Magnetic width and height', 'Create a folder and drop without opening', 'Folder grid, reorder and compact geometry', 'Interrupt folder transitions', 'Ordered and free group layouts', 'Independent group controls and cached free positions', 'Creation, text bounds and native deletion', 'Menu switching and dismissal', 'Seamless split-screen drop', 'Rich editing, pinning and exact restoration', 'Native workspace manager, order and transitions', 'Full-width native card titles'];
const results = names.map(name => ({ name, status: 'PENDING' })), errors = [];
names.push('Resizable text and ordered section dividers', 'Stable extraction, boundary hysteresis and section restoration'); results.push(...names.slice(16).map(name => ({ name, status: 'PENDING' })));
names.push('Live exit and uninterrupted mixed-content shuffle', 'Group magnet and stable resize release', 'Nested group sizing and row packing'); results.push(...names.slice(18).map(name => ({ name, status: 'PENDING' })));
let browser, page, a, b, c, folderId, groupId, docId, linked;
let textId, sectionFolder, sectionCards, secondDivider, sectionGroup, otherGroup, groupCards;
const viewEval = (fn, arg) => page.evaluate(({ source, arg }) => eval(`(${source})`)([...window.nocturneApp.knowledgeWorkspace.views.values()][0], arg), { source: fn.toString(), arg });
const node = id => page.locator(`[data-kw-node="${id}"]`);
const activeMenu = () => page.locator('.kw-context-menu:not([inert])');
const menu = label => activeMenu().getByRole('menuitem', { name: label, exact: true }).click();
async function step(index, run) {
  try { await run(); results[index].status = 'PASS'; console.log(`PASS ${names[index]}`); }
  catch (error) { results[index].status = 'FAIL'; results[index].error = error.stack; results[index].geometry = await viewEval(v => ({ camera: v.view, nodes: v.board.nodes.map(({ id, kind, parentId, x, y, width, height }) => ({ id, kind, parentId, x, y, width, height })) })).catch(() => null); await page.screenshot({ path: join(output, `failure-${index + 1}.png`) }).catch(() => {}); throw error; }
  finally { await writeFile(join(output, 'results.json'), JSON.stringify({ results }, null, 2)); }
}
async function settle() {
    await page.waitForFunction(() => { const v = [...window.nocturneApp.knowledgeWorkspace.views.values()][0]; return v && !v.camera.raf && !v.gesture && !v.motion.active.size && !v.motion.flights.size && !v.motion.proposals.size; });
}
async function reloadWorkspace() {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.reload();
  await page.waitForFunction(() => window.nocturneApp?.startupInteractionReady);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
}
function shadowLayers(value) {
  let depth = 0, layer = ''; const layers = [];
  for (const char of value) { if (char === '(') depth++; if (char === ')') depth--; if (char === ',' && !depth) { layers.push(layer.trim()); layer = ''; } else layer += char; }
  layers.push(layer.trim()); return layers;
}
async function releaseProbe(id, label) {
  await page.waitForTimeout(240);
  await node(id).evaluate(element => {
    const surface = element.querySelector(':scope > .kw-presence > .kw-object-surface'), started = performance.now(), samples = [];
    const sample = () => { const style = surface ? getComputedStyle(surface) : getComputedStyle(element, '::after'); return { time: performance.now() - started, selected: element.classList.contains('kw-selected'), connected: element.isConnected, text: !surface, border: style.borderColor, shadow: style.boxShadow, opacity: style.opacity, transform: style.transform }; };
    samples.push(sample());
    window.workspaceReleaseProbe = new Promise(resolve => { const tick = () => { samples.push(sample()); if (performance.now() - started < 500) requestAnimationFrame(tick); else resolve(samples); }; requestAnimationFrame(tick); });
  });
  await page.mouse.up(); const frames = await page.evaluate(() => window.workspaceReleaseProbe);
  await writeFile(join(output, `${label}-release.json`), JSON.stringify(frames, null, 2));
  const ring = frames[0].text ? frames[0].shadow : shadowLayers(frames[0].shadow)[1];
  assert.ok(ring && ring !== 'none');
  for (const frame of frames) {
    assert.ok(frame.selected && frame.connected && Number(frame.opacity) === 1, JSON.stringify(frame));
    assert.equal(frame.border, frames[0].border); assert.equal(frame.text ? frame.shadow : shadowLayers(frame.shadow)[1], ring, 'Selection ring must remain unchanged throughout release');
  }
}
async function drag(locator, dx, dy, hold = 0, during = null, probe = null) {
  const size = await locator.boundingBox();
  const grip = { x: Math.min(55, size.width / 3), y: Math.min(55, size.height / 2) };
  await locator.hover({ position: grip });
  const box = await locator.boundingBox(), x = box.x + grip.x, y = box.y + grip.y;
  await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + dx, y + dy, { steps: 18 });
  if (hold) await page.waitForTimeout(hold);
  if (during) await during();
  if (probe) await releaseProbe(probe.id, probe.label); else await page.mouse.up(); await settle();
}
async function drop(id, parentId, probe = null) {
  const from = await node(id).boundingBox(), target = await node(parentId).boundingBox();
  await drag(node(id), target.x + Math.min(100, target.width / 2) - from.x - 55, target.y + 125 - from.y - Math.min(55, from.height / 2), 0, null, probe);
}
async function resize(id, edge, delta) {
  const handle = node(id).locator(`:scope > [data-kw-resize="${edge}"]`); await handle.hover(); const box = await handle.boundingBox();
  const x = box.x + Math.min(3, box.width / 2), y = box.y + Math.min(35, box.height / 2);
  await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + (edge === 'e' ? delta : 0), y + (edge === 's' ? delta : 0), { steps: 16 }); assert.equal(await page.locator('.kw-placement-preview').count(), 0); await page.mouse.up(); await settle();
}
async function toggle(key, value) {
  const button = page.locator(`[data-kw-action="${key}"]`); if ((await button.getAttribute('aria-pressed')) !== String(value)) await button.click();
}
async function groupControl(label) {
  await node(groupId).locator('.kw-container-head').click({ button: 'right' }); await menu('Компоновка группы');
  await activeMenu().getByRole('menuitemcheckbox', { name: label, exact: true }).click(); await settle();
}
try {
  for (let i = 0; i < 80; i++) { try { if ((await fetch(url)).ok) break; } catch {} await new Promise(resolve => setTimeout(resolve, 100)); }
  browser = await chromium.launch({ channel: process.env.NOCTURNE_BROWSER_CHANNEL || 'chrome', headless: true });
  page = await browser.newPage({ viewport: { width: 1600, height: 1100 }, reducedMotion: 'reduce' }); page.setDefaultTimeout(12_000);
  page.on('pageerror', error => errors.push(error.message)); page.on('dialog', dialog => dialog.accept());
  await page.goto(url); await chooseDefaultInterfaceLanguage(page);
  await page.waitForFunction(() => window.nocturneApp?.startupInteractionReady);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  docId = await page.evaluate(async () => {
    const app = window.nocturneApp; app.state.settings.timeMachine = false; app.state.settings.automaticBackups = false;
    app.state.lore.notes.push(app.normalizeNote({ id: 'journey-note', title: 'Scene notes', body: 'The night journey starts at the observatory.' }));
    app.state.lore.characters.push(app.normalizeCharacter({ id: 'journey-character', firstName: 'Mira', body: 'Keeper of the manuscripts.' }));
    app.state.lore.locations.push(app.normalizeLocation({ id: 'journey-location', name: 'Observatory', body: 'An ancient tower.', image: '/src/assets/icon.png' }));
    app.state.lore.timeline.push({ id: 'journey-event', title: 'Nightfall', date: 'First night', body: 'The journey begins.', characterIds: ['journey-character'], subEvents: [] });
    await app.saveLore(); const doc = await app.createDoc(app.defaultFolderId(), { title: 'Workspace chapter' }, '', { open: false }); app.openKb('workspaces'); return doc.id;
  });

  await step(0, async () => {
    await page.locator('#kb-modal [data-kw-new]').click(); await page.locator('.kw-prompt input').fill('Novel workspace'); await page.locator('.kw-prompt [type="submit"]').click();
    await page.locator('.knowledge-workspace').waitFor(); await settle();
    await page.locator('.knowledge-workspace').evaluate(async e => { await Promise.allSettled(e.getAnimations().map(animation => animation.finished)); });
    const rect = await page.locator('.knowledge-workspace').boundingBox(); assert.ok(rect.x < 1 && rect.y < 1 && rect.width > 1598 && rect.height > 1098);
    await page.locator('.kw-topbar [data-kw-action="add"]').click();
    for (const title of ['Scene notes', 'Mira', 'Observatory']) { await page.locator('[data-kw-picker-search]').fill(title); await page.locator('.kw-picker-list .kw-material-row').first().click(); }
    await page.locator('[data-kw-picker-close]').click();
    [a, b, c] = await viewEval(v => { const nodes = v.board.nodes; nodes.forEach((n, index) => { n.x = 80.25 + index * 360; n.y = 140.75; }); v.view = { x: 0, y: 0, zoom: 1.37 }; v.changed(); v.render(); return nodes.map(n => n.id); });
    await viewEval((v, id) => v.addNode('reference', { ref: { type: 'docs', id, worldId: 'world' } }, { x: 1200, y: 140 }), docId);
    await viewEval(v => v.addNode('reference', { ref: { type: 'timeline', id: 'journey-event', worldId: 'world' } }, { x: 1200, y: 360 }));
    assert.equal(await node(a).locator('.note-card .char-info').count(), 1); assert.equal(await node(b).locator('.char-img').count(), 1); assert.equal(await node(c).locator('.loc-card').count(), 1);
    assert.equal(await page.locator('.knowledge-document-card h3').textContent(), 'Workspace chapter'); assert.equal(await page.locator('.knowledge-workspace .doc-item').count(), 0);
    assert.equal(await page.locator('.knowledge-workspace .timeline-content h3').textContent(), 'Nightfall'); assert.ok((await page.locator('.knowledge-workspace .timeline-event-associations').textContent()).includes('Mira'));
    const initial = await viewEval(v => ({ ...v.view })); await page.mouse.move(1000, 900); await page.mouse.wheel(0, -120); await settle();
    const zoomed = await viewEval(v => ({ ...v.view })); assert.ok(zoomed.zoom > initial.zoom); assert.ok(Math.abs((1000 - zoomed.x) / zoomed.zoom - (1000 - initial.x) / initial.zoom) < .0001);
    const card = node(b);
    await card.hover();
    const pan = await card.boundingBox();
    const x = pan.x + pan.width / 2, y = pan.y + pan.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down({ button: 'middle' });
    await page.mouse.move(x + 45, y + 29, { steps: 18 });
    await page.mouse.up({ button: 'middle' });
    await settle();
    assert.ok(Math.abs(await viewEval(v => v.view.x) - zoomed.x - 45) < .0001); assert.ok(Math.abs(await viewEval(v => v.view.y) - zoomed.y - 29) < .0001);
    await viewEval((v, camera) => { v.view = camera; v.render(); }, initial);
  });
  await step(1, async () => {
    const before = await viewEval((v, id) => structuredClone(v.board.nodes.find(n => n.id === id)), a);
    await node(a).hover(); const box = await node(a).boundingBox(); await page.mouse.move(box.x + 55, box.y + 55); await page.mouse.down();
    assert.equal(await node(a).evaluate(e => e.classList.contains('kw-pressed')), true);
    await page.mouse.move(box.x + 86, box.y + 72, { steps: 18 });
    await releaseProbe(a, 'note'); await settle();
    const after = await viewEval((v, id) => v.board.nodes.find(n => n.id === id), a);
    assert.ok(Math.abs(after.x - before.x - 31 / 1.37) < .0001 && Math.abs(after.y - before.y - 17 / 1.37) < .0001);
    assert.equal(after.width, before.width); assert.equal(after.height, before.height);
    await viewEval(v => { v.view = { x: 0, y: 0, zoom: 1 }; v.board.nodes[0].x = 100; v.board.nodes[0].y = 140; v.board.nodes[1].x = 440.5; v.changed(); v.render(); });
  });
  await step(2, async () => {
    await toggle('align', true); await toggle('magnet', false); await drag(node(a), 17, 0, 0, async () => {
      const preview = page.locator('.kw-placement-preview');
      await preview.waitFor();
      assert.equal(await preview.count(), 1);
      assert.deepEqual(await viewEval((v, id) => {
        const held = v.overrides.get(id), target = v.gesture.magnetPreview;
        return [held.x, held.y, target.x, target.y];
      }, a), [117, 140, 120, 144]);
      await page.screenshot({ path: join(output, 'alignment-preview.png') });
    });
    const position = await viewEval((v, id) => v.board.nodes.find(n => n.id === id), a); assert.equal(position.x, 120); assert.equal(position.y, 144);
    assert.equal(await viewEval(v => v.board.magnet), false); await toggle('align', false);
  });
  await step(3, async () => {
    const trajectories = [];
    for (const enabled of [false, true]) {
      await toggle('magnet', enabled); await viewEval((v, id) => { Object.assign(v.board.nodes.find(n => n.id === id), { x: 100, y: 140.75 }); v.render(); }, a);
      const box = await node(a).boundingBox(), points = [];
      await page.mouse.move(box.x + 55, box.y + 55); await page.mouse.down();
      for (const [dx, dy] of [[40.25, 21.5], [180.5, -13.25], [337.5, 0]]) {
        await page.mouse.move(box.x + 55 + dx, box.y + 55 + dy, { steps: 6 });
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        points.push(await viewEval((v, id) => ({ ...v.overrides.get(id), transform: v.elements.get(id).style.transform }), a));
      }
      await page.waitForTimeout(180); points.push(await viewEval((v, id) => ({ ...v.overrides.get(id), transform: v.elements.get(id).style.transform }), a));
      trajectories.push(points); await page.keyboard.press('Escape'); await page.mouse.up(); await settle();
    }
    assert.deepEqual(trajectories[1], trajectories[0], 'Magnet and its confirmation timer must never alter held geometry');
    // Keep Y clear of existing edges while testing a fast crossing of the X target.
    await toggle('magnet', true); await viewEval((v, id) => { const n = v.board.nodes.find(n => n.id === id); n.x = 100; n.y = 195; v.render(); }, a);
    await drag(node(a), 337.5, 0, 0, async () => { assert.equal(await page.locator('.kw-placement-preview').count(), 0); }); assert.equal(await viewEval((v, id) => v.board.nodes.find(n => n.id === id).x, a), 437.5);
    await viewEval((v, id) => { v.board.nodes.find(n => n.id === id).x = 100; v.render(); }, a);
    await drag(node(a), 337.5, 0, 180, async () => {
      assert.equal(await page.locator('.kw-placement-preview').count(), 1);
      assert.equal(await viewEval((v, id) => v.overrides.get(id).x, a), 437.5);
      await viewEval((v, id) => {
        window.testWorkspaceHandoff = new Promise(resolve => v.viewport.addEventListener('pointerup', () => {
          const landing = v.motion.active.get(v.elements.get(id));
          const preview = v.motion.proposals.get(id)?.element;
          if (!landing || !preview) { resolve({ missing: true }); return; }
          landing.pause();
          landing.currentTime = landing.effect.getTiming().duration / 2;
          const before = Number(getComputedStyle(preview).opacity);
          setTimeout(() => {
            const held = preview.isConnected && Number(getComputedStyle(preview).opacity) >= before - .01;
            landing.finish();
            resolve({ held, before });
          }, 420);
        }, { once: true }));
      }, a);
      await page.screenshot({ path: join(output, 'stable-magnet.png') });
    });
    const handoff = await page.evaluate(() => window.testWorkspaceHandoff);
    assert.equal(handoff.held, true, JSON.stringify(handoff));
    assert.ok(handoff.before > 0);
    assert.equal(await page.locator('.kw-placement-preview').count(), 0);
    assert.equal(await viewEval((v, id) => v.board.nodes.find(n => n.id === id).x, a), 440.5);
    await toggle('align', true); await viewEval((v, id) => { v.board.nodes.find(n => n.id === id).x = 100; v.render(); }, a);
    await drag(node(a), 338, 0, 180); assert.equal(await viewEval((v, id) => v.board.nodes.find(n => n.id === id).x, a), 440.5); await toggle('align', false);
  });
  await step(4, async () => {
    await viewEval((v, ids) => { Object.assign(v.board.nodes.find(n => n.id === ids[0]), { x: 100, y: 140 }); Object.assign(v.board.nodes.find(n => n.id === ids[1]), { x: 650, y: 140, width: 280, height: 340 }); v.render(); }, [a, b]);
    await resize(a, 'e', 57); await resize(a, 's', 27);
    assert.deepEqual(await viewEval((v, id) => { const n = v.board.nodes.find(n => n.id === id); return [n.width, n.height]; }, a), [280, 340]); await toggle('magnet', false);
  });
  await step(5, async () => {
    await page.locator('[data-kw-action="create"]').click(); await menu('Новая папка'); folderId = await viewEval(v => v.board.nodes.at(-1).id);
    await viewEval((v, ids) => { Object.assign(v.board.nodes.find(n => n.id === ids[0]), { x: 80, y: 560 }); Object.assign(v.board.nodes.find(n => n.id === ids[1]), { x: 400, y: 560 }); v.render(); }, [folderId, c]);
    await node(a).hover(); const from = await node(a).boundingBox(), target = await node(folderId).boundingBox();
    await page.mouse.move(from.x + 55, from.y + 55); await page.mouse.down(); await page.mouse.move(target.x + 90, target.y + 125, { steps: 24 });
    await page.waitForTimeout(750); assert.equal(await viewEval((v, id) => v.board.nodes.find(n => n.id === id).expanded, folderId), false);
    await page.mouse.up(); await settle(); await drop(c, folderId);
    assert.equal(await node(folderId).locator('[data-kw-miniature]').count(), 2); assert.equal(await node(folderId).locator('.note-card').count(), 1); assert.equal(await node(folderId).locator('.loc-card').count(), 1); assert.equal(await viewEval((v, id) => v.board.nodes.find(n => n.id === id).expanded, folderId), false);
    await node(a).evaluate(e => { window.workspaceFolderCard = e; });
    const compact = await node(folderId).locator('[data-kw-miniature]').evaluateAll(elements => elements.map(e => { const r = e.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; })); assert.ok(compact[0].right <= compact[1].left || compact[1].right <= compact[0].left || compact[0].bottom <= compact[1].top || compact[1].bottom <= compact[0].top);
    const shapes = await viewEval((v, ids) => ids.map(id => { const rect = v.rects.get(id); return [rect.width / rect.height, rect.sourceWidth / rect.sourceHeight]; }), [a, c]); shapes.forEach(([compact, full]) => assert.ok(Math.abs(compact - full) < .00001));
    assert.ok(await node(c).locator('img').evaluate(e => e.getBoundingClientRect().width > 65));
    await page.screenshot({ path: join(output, 'closed-folder.png') });
  });
  await step(6, async () => {
    const textWidth = await node(a).locator('.char-info').evaluate(e => e.offsetWidth);
    await node(folderId).locator('.kw-container-head strong').click();
    await page.waitForTimeout(65); assert.equal(await node(a).locator('.char-info').evaluate(e => e.offsetWidth), textWidth); await page.screenshot({ path: join(output, 'folder-opening.png') }); await settle(); assert.equal(await node(a).locator('.char-info').evaluate(e => e.offsetWidth), textWidth);
    assert.equal(await node(a).evaluate(e => e === window.workspaceFolderCard), true); assert.equal(await node(folderId).locator('.kw-container-head small').textContent(), '');
    await node(folderId).locator('.kw-container-head').click({ button: 'right' }); await menu('Нормализировать размеры'); await settle();
    const normalized = await viewEval((v, id) => v.rects.get(id).children.map(child => [child.width, child.height]), folderId); assert.deepEqual(normalized[0], normalized[1]); await page.keyboard.press('Control+z'); await settle();
    const geometry = await viewEval((v, id) => v.rects.get(id), folderId); assert.ok(geometry.width <= 640 && geometry.columns === 2);
    const scroll = await node(folderId).locator('.kw-container-scroll').evaluate(e => [e.scrollHeight - e.clientHeight, e.scrollWidth - e.clientWidth]); assert.ok(scroll[0] <= 1 && scroll[1] <= 1, JSON.stringify(scroll));
    const from = await node(a).boundingBox(), to = await node(c).boundingBox(); await drag(node(a), to.x + to.width - from.x - 70, 0);
    assert.ok(await viewEval((v, ids) => v.board.nodes.find(n => n.id === ids[0]).order > v.board.nodes.find(n => n.id === ids[1]).order, [a, c]));
  });
  await step(7, async () => {
    const box = await node(folderId).boundingBox(); await page.mouse.click(box.x + 75, box.y + 30); await page.waitForTimeout(80); await page.screenshot({ path: join(output, 'folder-transition.png') }); await page.mouse.click(box.x + 75, box.y + 30); await page.waitForTimeout(80); await page.mouse.click(box.x + 75, box.y + 30); await settle();
    assert.equal(await page.locator('.kw-flight').count(), 0); assert.equal(await viewEval((v, id) => v.board.nodes.find(n => n.id === id).expanded, folderId), false);
    assert.equal(await node(a).evaluate(e => e === window.workspaceFolderCard), true);
    await node(folderId).locator('.kw-container-head strong').click(); await settle();
  });
  await step(8, async () => {
    await page.locator('[data-kw-action="create"]').click(); await menu('Новая группа'); groupId = await viewEval(v => v.board.nodes.at(-1).id);
    await viewEval((v, id) => { Object.assign(v.board.nodes.find(n => n.id === id), { x: 750, y: 220, width: 560 }); v.render(); }, groupId);
    await node(c).click({ button: 'right' }); await menu('Извлечь из контейнера'); await settle(); await drop(c, groupId, { id: c, label: 'container-drop' }); await drop(b, groupId);
    assert.ok(await viewEval((v, ids) => ids.slice(1).every(id => v.board.nodes.find(n => n.id === id).parentId === ids[0]), [groupId, b, c]));
    await groupControl('Свободное размещение'); await drag(node(c), 45.5, 51.25);
    const resizeStates = await viewEval((v, id) => Array.from({ length: 4 }, () => {
      v.render();
      return v.elements.get(id).hasAttribute('data-kw-resize-disabled');
    }), c);
    assert.deepEqual(resizeStates, [false, false, false, false]);
    await resize(c, 'e', 33.75);
    assert.equal(await node(groupId).locator(':scope > .kw-presence > .kw-container-surface > .kw-container-scroll').evaluate(e => getComputedStyle(e).overflow), 'visible');
  });
  await step(9, async () => {
    const free = await viewEval((v, id) => { const n = v.board.nodes.find(n => n.id === id); return [n.x, n.y, n.width, n.height]; }, c);
    await groupControl('Упорядоченная раскладка'); await groupControl('Свободное размещение');
    assert.deepEqual(await viewEval((v, id) => { const n = v.board.nodes.find(n => n.id === id); return [n.x, n.y, n.width, n.height]; }, c), free);
    await groupControl('Изменение размеров карточек'); assert.equal(await node(c).getAttribute('data-kw-resize-disabled'), ''); await groupControl('Изменение размеров карточек');
    await groupControl('Внутренняя сетка');
    const delta = await viewEval((v, id) => { const n = v.board.nodes.find(n => n.id === id); return { x: Math.round((n.x + 30) / 24) * 24 + 2 - n.x, y: Math.round((n.y + 30) / 24) * 24 + 2 - n.y }; }, c);
    await drag(node(c), delta.x, delta.y);
    const position = await viewEval((v, id) => v.board.nodes.find(n => n.id === id), c); assert.ok(Math.abs(position.x / 24 - Math.round(position.x / 24)) < .0001 && Math.abs(position.y / 24 - Math.round(position.y / 24)) < .0001);
    assert.equal(await viewEval(v => v.board.align), false); await page.screenshot({ path: join(output, 'free-group.png') });
    const layout = await viewEval((v, id) => { const r = v.rects.get(id); return [r.width, r.height, ...r.children.flatMap(c => [c.x, c.y, c.width, c.height])]; }, groupId);
    await drag(node(groupId).locator('.kw-container-head'), 31, 17, 0, null, { id: groupId, label: 'group' });
    assert.deepEqual(await viewEval((v, id) => { const r = v.rects.get(id); return [r.width, r.height, ...r.children.flatMap(c => [c.x, c.y, c.width, c.height])]; }, groupId), layout);
    await node(groupId).locator('.kw-container-head').click({ button: 'right' }); await menu('Нормализировать размеры'); await settle();
    const sizes = await viewEval((v, id) => v.rects.get(id).children.map(c => [c.width, c.height]), groupId); assert.deepEqual(sizes[0], sizes[1]); await page.keyboard.press('Control+z'); await settle();
    await groupControl('Упорядоченная раскладка'); const childSizes = await viewEval((v, id) => v.rects.get(id).children.map(c => [c.id, c.width, c.height]), groupId);
    await viewEval((v, parentId) => v.addNode('folder', { parentId }, { x: 0, y: 0 }), groupId); await resize(groupId, 'e', -220);
    const packed = await viewEval((v, id) => v.rects.get(id), groupId); assert.ok(packed.children.every(child => child.x >= 0 && child.x + child.width <= packed.width - 42.01 + .02));
    for (const [id, width, height] of childSizes) assert.deepEqual(await viewEval((v, id) => { const r = v.rects.get(id); return [r.width, r.height]; }, id), [width, height]);
    await page.keyboard.press('Control+z'); await page.keyboard.press('Control+z'); await page.keyboard.press('Control+z'); await settle();
  });
  await step(10, async () => {
    await page.locator('[data-kw-action="create"]').click(); await menu('Текст на холсте'); const textId = await viewEval(v => v.board.nodes.at(-1).id);
    await node(textId).locator('.kw-text-content').fill('Act heading'); await page.locator('.kw-viewport').click({ position: { x: 1450, y: 950 } }); await node(textId).hover();
    const shape = await node(textId).evaluate(e => { const outer = e.getBoundingClientRect(), text = e.querySelector('.kw-text-content').getBoundingClientRect(); return [outer.width - text.width, outer.height - text.height, getComputedStyle(e).borderTopColor]; });
    assert.ok(shape[0] < 12 && shape[1] < 12 && shape[2] === 'rgba(0, 0, 0, 0)', JSON.stringify(shape));
    await node(textId).click({ button: 'right' }); await menu('Закрепить'); assert.equal(await node(textId).locator('.kw-native-pin').count(), 0);
    const before = await viewEval((v, id) => v.board.nodes.find(n => n.id === id).x, textId); await drag(node(textId), 30, 20); assert.equal(await viewEval((v, id) => v.board.nodes.find(n => n.id === id).x, textId), before);
    await node(textId).click({ button: 'right' }); await menu('Удалить из рабочей области'); assert.equal(await node(textId).count(), 1);
    await page.waitForFunction(id => ![...window.nocturneApp.knowledgeWorkspace.views.values()][0].board.nodes.some(n => n.id === id), textId); await settle();
  });
  await step(11, async () => {
    const create = page.locator('[data-kw-action="create"]'); await create.click(); const anchor = await create.boundingBox(), box = await activeMenu().boundingBox(); assert.ok(Math.abs(box.y - anchor.y - anchor.height) < 14);
    await page.locator('[data-kw-action="area-menu"]').click(); assert.equal(await activeMenu().count(), 1); assert.ok((await activeMenu().innerText()).includes('Управление рабочей областью'));
    await page.keyboard.press('Escape'); await page.waitForFunction(() => !window.nocturneApp.knowledgeWorkspace.menuElement);
    await create.click(); await create.click(); assert.equal(await activeMenu().count(), 0);
    await create.click(); await page.locator('.kw-viewport').click({ position: { x: 1450, y: 950 } }); assert.equal(await activeMenu().count(), 0);
    const roots = await viewEval(v => v.board.nodes.filter(n => n.ref?.type === 'docs' || n.ref?.type === 'timeline').map(n => n.id));
    await page.keyboard.down('Shift'); for (const id of roots) await node(id).click(); await page.keyboard.up('Shift');
    await page.locator('.kw-viewport').click({ button: 'right', position: { x: 1450, y: 950 } }); assert.equal(await activeMenu().getByRole('menuitem', { name: 'Создать папку из выделенного', exact: true }).count(), 1);
    assert.equal(await activeMenu().evaluate(e => e.offsetWidth), 248);
    await menu('Расположение и размеры'); await menu('Одинаковая ширина'); await settle();
    assert.equal(await viewEval((v, ids) => v.board.nodes.find(n => n.id === ids[0]).width === v.board.nodes.find(n => n.id === ids[1]).width, roots), true); await page.keyboard.press('Control+z'); await settle();
  });
  await step(12, async () => {
    const initialCamera = await viewEval(v => ({ ...v.view }));
    await node(folderId).locator('[data-kw-action="collapse-folder"]').click(); await settle();
    await page.evaluate(() => { const app = window.nocturneApp; app.state.workspace.mode = 'split'; app.openInPane('secondary', { type: 'kb-tab', kbTab: 'notes' }); });
    await viewEval((v, id) => v.fit(v.board.nodes.filter(node => node.id === id)), folderId);
    await settle();
    const source = page.locator('.secondary-pane .note-card'); await source.hover(); const from = await source.boundingBox(), target = await node(folderId).boundingBox();
    await page.mouse.move(from.x + 55, from.y + 80); await page.mouse.down(); await page.mouse.move(from.x + 85, from.y + 105, { steps: 5 }); await page.mouse.move(target.x + 80, target.y + 120, { steps: 24 });
    assert.equal(await page.locator('.sortable-fallback-drag.note-card').count(), 1); await page.waitForTimeout(750); assert.equal(await viewEval((v, id) => v.board.nodes.find(n => n.id === id).expanded, folderId), false);
    await page.evaluate(() => {
      const controller = window.nocturneApp.knowledgeWorkspace, motion = [...controller.views.values()][0].motion, flight = motion.flight.bind(motion), original = controller.external.overlay;
      motion.flight = (key, source, from, to, options) => { flight(key, source, from, to, options); window.workspaceOverlayContinued = motion.flights.get(key)?.element === original && original.isConnected; };
    });
    await page.screenshot({ path: join(output, 'split-drag.png') }); await page.mouse.up(); assert.equal(await page.evaluate(() => window.workspaceOverlayContinued), true); await settle(); linked = await viewEval(v => v.board.nodes.at(-1).id);
    assert.equal(await viewEval((v, id) => v.board.nodes.find(n => n.id === id).parentId, linked), folderId);
    assert.equal(await page.evaluate(() => window.nocturneApp.state.lore.notes[0].id), 'journey-note');
    await page.locator('.secondary-pane [data-action="close-secondary-pane"]').click(); await page.waitForFunction(() => document.body.classList.contains('kw-immersive'));
    await page.waitForFunction(() => {
      const v = [...window.nocturneApp.knowledgeWorkspace.views.values()][0];
      return v.viewportSize.width === v.viewport.clientWidth;
    });
    await viewEval((v, camera) => { v.view = camera; v.changed(); v.render(); }, initialCamera);
  });
  await step(13, async () => {
    const documentNode = await viewEval((v, id) => v.board.nodes.find(n => n.ref?.id === id).id, docId);
    await drag(node(documentNode), 17, 9, 0, null, { id: documentNode, label: 'document' });
    await node(documentNode).locator('.kw-document-head').click({ position: { x: 16, y: 16 } });
    await page.locator('.knowledge-window .ProseMirror').fill('Updated chapter preview');
    assert.deepEqual(await page.locator('.knowledge-window').evaluate(e => { const style = getComputedStyle(e); return [style.position, style.display, style.borderTopWidth]; }), ['absolute', 'flex', '1px']);
    const header = await page.locator('.kw-window-header').evaluate(element => ({
      height: element.offsetHeight, overflow: element.scrollWidth - element.clientWidth,
    }));
    assert.deepEqual(header, { height: 52, overflow: 0 });
    await page.evaluate(() => { const record = [...window.nocturneApp.knowledgeWorkspace.windows.records.values()][0]; window.workspaceEditorInstance = window.nocturneApp.nocturneEditor.get(record.id); });
    const editorWidth = await page.locator('.knowledge-window').evaluate(e => e.getBoundingClientRect().width);
    await page.locator('[data-kw-window-maximize]').click(); await page.waitForTimeout(70);
    const expanding = await page.locator('.knowledge-window').evaluate(e => ({ width: e.getBoundingClientRect().width, running: !!e.__nocturneMotions?.get('kw-window-geometry') })); assert.ok(expanding.running && expanding.width > editorWidth && expanding.width < 1584);
    await page.screenshot({ path: join(output, 'editor-expanding.png') });
    await page.locator('[data-kw-window-maximize]').click({ force: true }); await page.waitForTimeout(30);
    assert.equal(await page.evaluate(() => { const record = [...window.nocturneApp.knowledgeWorkspace.windows.records.values()][0]; return window.nocturneApp.nocturneEditor.get(record.id) === window.workspaceEditorInstance; }), true);
    assert.equal(await page.locator('.knowledge-window .ProseMirror').evaluate(e => e.contains(document.activeElement)), true);
    await page.locator('.knowledge-window').evaluate(async e => { await Promise.allSettled(e.getAnimations().map(animation => animation.finished)); });
    await toggle('align', true); const windowWidth = await page.locator('.knowledge-window').evaluate(e => e.offsetWidth), handle = await page.locator('.knowledge-window [data-kw-resize="e"]').boundingBox();
    await page.mouse.move(handle.x + 3, handle.y + 35); await page.mouse.down(); await page.mouse.move(handle.x + 20, handle.y + 35, { steps: 12 }); await page.waitForTimeout(50);
    assert.equal(await page.locator('.kw-placement-preview').count(), 0);
    await page.mouse.up(); await settle(); assert.ok(await page.locator('.knowledge-window').evaluate(e => e.offsetWidth) > windowWidth);
    await toggle('align', false); await page.locator('[data-kw-window-close]').click();
    await page.waitForFunction(() => [...window.nocturneApp.knowledgeWorkspace.windows.records.values()][0]?.element.__nocturneMotions?.has('kw-window-presence'));
    assert.equal(await page.locator('.knowledge-window .ProseMirror').count(), 1); await page.screenshot({ path: join(output, 'editor-closing.png') });
    const reopened = await viewEval(async (v, id) => { const windows = v.controller.windows, record = [...windows.records.values()][0], editor = window.nocturneApp.nocturneEditor.get(record.id); if (!record.closing) return false; await windows.open(v, v.board.nodes.find(n => n.id === id)); return !record.closing && window.nocturneApp.nocturneEditor.get(record.id) === editor; }, documentNode);
    assert.equal(reopened, true); await page.locator('.knowledge-window').evaluate(async e => { await Promise.allSettled(e.getAnimations().map(animation => animation.finished)); }); await page.locator('[data-kw-window-close]').click();
    await page.waitForFunction(() => !window.nocturneApp.knowledgeWorkspace.windows.records.size);
    assert.ok((await node(documentNode).locator('p').textContent()).includes('Updated chapter preview'));
    await page.evaluate(async id => { const app = window.nocturneApp, doc = app.state.docs.find(doc => doc.id === id); doc.notes = 'Linked field content'; await app.saveDocById(id, { silent: true }); }, docId);
    const fieldNode = await viewEval((v, id) => v.addNode('reference', { ref: { type: 'document-notes', id, worldId: 'world' } }, { x: 80, y: 160 }).id, docId);
    await node(fieldNode).click(); await page.waitForFunction(() => document.querySelector('.knowledge-window .ProseMirror')?.innerText === 'Linked field content'); assert.equal(await page.locator('.kw-window-body h2').count(), 0);
    await page.locator('.knowledge-window .ProseMirror').fill('Edited original field'); await page.keyboard.press('Control+b'); await page.keyboard.type(' formatted'); await page.screenshot({ path: join(output, 'document-notes-editor.png') });
    await page.locator('[data-kw-window-close]').click(); await page.waitForFunction(() => !window.nocturneApp.knowledgeWorkspace.windows.records.size);
    assert.ok(await page.evaluate(async id => { const doc = await window.nocturneApp.db.get('docs', id); return doc.notes.includes('Edited original field') && JSON.stringify(doc.notesRich.pmJson).includes('bold') && JSON.stringify(doc.ast).includes('Updated chapter preview'); }, docId));
    await node(folderId).locator('.kw-container-head strong').click(); await settle(); await node(linked).click(); await page.locator('.knowledge-window .ProseMirror').fill('Updated original note');
    await page.keyboard.press('Control+b'); await page.keyboard.type(' bold text'); await page.locator('[data-kw-window-close]').click(); await page.waitForFunction(() => !window.nocturneApp.knowledgeWorkspace.windows.records.size);
    assert.ok(await page.evaluate(async () => JSON.stringify((await window.nocturneApp.db.get('lore', 'world')).notes[0].pmJson).includes('bold')));
    await node(linked).click({ button: 'right' }); await menu('Закрепить'); await node(linked).click(); await page.locator('.knowledge-window .ProseMirror').waitFor(); assert.equal(await page.locator('.knowledge-window .ProseMirror').getAttribute('contenteditable'), 'false');
    await page.locator('[data-kw-window-close]').click(); await page.waitForFunction(() => !window.nocturneApp.knowledgeWorkspace.windows.records.size);
    await page.evaluate(() => window.nocturneApp.knowledgeWorkspace.flush()); const before = await viewEval(v => JSON.stringify(v.board));
    await reloadWorkspace(); await page.locator('.knowledge-workspace').waitFor();
    assert.equal(await viewEval(v => JSON.stringify(v.board)), before); assert.deepEqual(errors, []);
    await page.screenshot({ path: join(output, 'restored-workspace.png') });
  });
  await step(14, async () => {
    const original = await viewEval(v => ({ id: v.board.id, camera: { ...v.board.camera } }));
    await page.locator('[data-kw-action="exit"]').click(); await page.locator('#kb-modal [data-kw-manager]').waitFor();
    const manager = page.locator('#kb-modal [data-kw-manager]'); assert.equal(await page.locator('#kb-modal .kb-exit[data-action="close-kb"]').count(), 1);
    const card = manager.locator(`[data-kw-board="${original.id}"]`); assert.equal(await card.locator('.char-img .kw-board-map').count(), 1); await card.evaluate(e => { window.workspaceManagerCard = e; });
    await card.locator('[data-kw-manage]').click(); await menu('Дублировать'); await page.waitForFunction(() => document.querySelectorAll('#kb-modal .kw-board-card').length === 2);
    const copy = await page.evaluate(id => window.nocturneApp.knowledgeWorkspace.repository.list().find(b => b.id !== id).id, original.id), copyCard = manager.locator(`[data-kw-board="${copy}"]`);
    await copyCard.locator('[data-kw-manage]').click(); await menu('Переименовать'); await page.locator('.kw-prompt input').fill('Second workspace'); await page.locator('.kw-prompt [type="submit"]').click(); await copyCard.getByRole('heading', { name: 'Second workspace' }).waitFor();
    await manager.locator('[data-kw-manager-search]').fill('Second'); assert.equal(await card.evaluate(e => e === window.workspaceManagerCard && e.classList.contains('hidden')), true); await manager.locator('[data-kw-manager-search]').fill('');
    const from = await copyCard.boundingBox(), to = await card.boundingBox();
    await page.mouse.move(from.x + 55, from.y + 65); await page.mouse.down(); await page.mouse.move(to.x + to.width - 30, to.y + 100, { steps: 25 }); await page.mouse.up();
    await page.waitForFunction(id => document.querySelector('#kb-modal [data-kw-board]')?.dataset.kwBoard === id, original.id);
    await page.waitForTimeout(370); assert.equal(await page.evaluate(() => window.nocturneApp.knowledgeWorkspace.repository.list()[0].id), original.id);
    await page.screenshot({ path: join(output, 'workspace-manager.png') });
    await page.locator('#kb-modal .kb-exit').click(); await page.waitForFunction(() => !document.getElementById('kb-modal').classList.contains('active'));
    await page.evaluate(() => window.nocturneApp.openKb('workspaces')); await card.click(); await page.locator('.knowledge-workspace').waitFor(); await settle();
    assert.deepEqual(await viewEval(v => v.board.camera), original.camera); assert.ok((await page.locator('.knowledge-workspace').boundingBox()).width > 1598);
    await page.locator('[data-kw-action="exit"]').click(); await manager.waitFor();
    await copyCard.locator('[data-kw-manage]').click(); await menu('Удалить рабочую область'); await page.locator('[data-confirm-dialog]').click();
    await page.waitForFunction(id => !document.querySelector(`#kb-modal [data-kw-board="${id}"]`), copy);
    assert.equal(await page.evaluate(() => window.nocturneApp.state.lore.notes.length), 1);
    await reloadWorkspace(); await page.evaluate(() => window.nocturneApp.openKb('workspaces'));
    assert.equal(await page.locator('#kb-modal .kw-board-card').count(), 1); assert.equal(await page.locator('#kb-modal .kw-board-card h3').textContent(), 'Novel workspace');
  });
  await step(15, async () => {
    await page.evaluate(() => { const app = window.nocturneApp; app.state.lore.notes[0].title = 'Ещё один документ для большой истории'; app.openKb('notes'); });
    const title = page.locator('#kb-modal .note-card .char-info h3'); await title.waitFor();
    const bounds = await title.evaluate(e => { const style = getComputedStyle(e), info = e.parentElement; return { padding: parseFloat(style.paddingRight), width: e.clientWidth, available: info.clientWidth - parseFloat(getComputedStyle(info).paddingLeft) - parseFloat(getComputedStyle(info).paddingRight), height: e.clientHeight, line: parseFloat(style.lineHeight) }; });
    assert.equal(bounds.padding, 0); assert.ok(bounds.width >= bounds.available - 1 && bounds.height <= bounds.line * 2 + 1);
    await page.waitForFunction(() => { const modal = document.getElementById('kb-modal'), card = modal.querySelector('.note-card'); return Number(getComputedStyle(modal).opacity) > .99 && Number(getComputedStyle(card).opacity) > .99; });
    await title.evaluate(async e => { await Promise.allSettled(e.closest('#kb-modal').getAnimations({ subtree: true }).map(animation => animation.finished)); });
    await page.screenshot({ path: join(output, 'native-card-titles.png') }); assert.deepEqual(errors, []);
  });
  await step(16, async () => {
    await page.evaluate(() => window.nocturneApp.openKb('workspaces')); await page.locator('#kb-modal [data-kw-new]').click(); await page.locator('.kw-prompt input').fill('Text sections'); await page.locator('.kw-prompt [type="submit"]').click(); await page.locator('.knowledge-workspace').waitFor(); await settle();
    await page.locator('[data-kw-action="create"]').click(); await menu('Текст на холсте'); textId = await viewEval(v => v.board.nodes.at(-1).id);
    await node(textId).locator('.kw-text-content').fill('Персонажи и другие герои истории\nНовая глава'); await page.locator('.kw-viewport').click({ position: { x: 1500, y: 1000 } });
    await viewEval((v, id) => { Object.assign(v.board.nodes.find(n => n.id === id), { x: 80, y: 110 }); v.render(); }, textId);
    await page.waitForFunction(id => Number(getComputedStyle(document.querySelector(`[data-kw-node="${id}"]`), '::after').opacity) < .001, textId);
    await node(textId).click(); await page.waitForTimeout(55);
    const selection = await node(textId).evaluate(e => ({ opacity: Number(getComputedStyle(e, '::after').opacity), width: e.offsetWidth, textWidth: e.querySelector('.kw-text-content').offsetWidth })); assert.ok(selection.opacity > 0 && selection.opacity < 1 && selection.width - selection.textWidth <= 7, JSON.stringify(selection));
    await resize(textId, 'e', -100); const wrapped = await viewEval((v, id) => ({ ...v.rects.get(id) }), textId); await resize(textId, 's', 65);
    assert.ok(await viewEval((v, { id, height }) => v.rects.get(id).height >= height + 60 && v.board.nodes.find(n => n.id === id).textHeight > height, { id: textId, height: wrapped.height }));
    await node(textId).click({ button: 'right' }); await menu('Оформление текста'); await activeMenu().getByRole('menuitemcheckbox', { name: '24 px', exact: true }).click(); await settle(); assert.equal(await node(textId).locator('.kw-text-content').evaluate(e => getComputedStyle(e).fontSize), '24px');
    await node(textId).click({ button: 'right' }); await menu('Автоматический размер'); await settle(); assert.equal(await viewEval((v, id) => v.board.nodes.find(n => n.id === id).wrapWidth, textId), undefined);
    await page.locator('.kw-viewport').click({ position: { x: 1500, y: 1000 } }); await page.waitForTimeout(55); const fading = await node(textId).evaluate(e => Number(getComputedStyle(e, '::after').opacity)); assert.ok(fading > 0 && fading < 1);
    [sectionFolder, sectionCards] = await viewEval((v, docId) => { const folder = v.addNode('folder', {}, { x: 80, y: 400 }); const cards = Array.from({ length: 3 }, (_, order) => v.addNode('reference', { parentId: folder.id, order, width: 220, height: 180, ref: { type: 'docs', id: docId, worldId: 'world' } }, { x: 0, y: 0 }).id); return [folder.id, cards]; }, docId);
    await drop(textId, sectionFolder); assert.equal(await viewEval((v, id) => v.board.nodes.find(n => n.id === id).expanded, sectionFolder), false); assert.equal(await viewEval((v, id) => v.rects.get(id).children.at(-1).id, sectionFolder), textId); await node(sectionFolder).locator('.kw-container-head strong').click(); await settle();
    assert.equal(await node(textId).getAttribute('data-kw-separator'), '');
    const first = await node(sectionCards[0]).boundingBox(), text = await node(textId).boundingBox(); await drag(node(textId), first.x + 45 - text.x - Math.min(55, text.width / 3), first.y + 10 - text.y - Math.min(55, text.height / 2));
    assert.equal(await viewEval((v, id) => v.rects.get(id).children[0].id, sectionFolder), textId);
    secondDivider = await viewEval((v, parentId) => v.addNode('text', { parentId, order: 2.5, text: 'Локации', textAlign: 'center' }, { x: 0, y: 0 }).id, sectionFolder);
    await node(secondDivider).click({ button: 'right' }); await menu('Выравнивание текста'); await activeMenu().getByRole('menuitemcheckbox', { name: 'По левому краю', exact: true }).click(); await node(secondDivider).click({ button: 'right' }); await menu('Выравнивание текста'); await activeMenu().getByRole('menuitemcheckbox', { name: 'По центру', exact: true }).click(); await settle();
    assert.equal(await node(secondDivider).locator('.kw-text-content').evaluate(e => getComputedStyle(e).textAlign), 'center');
    const from = await node(sectionCards[0]).boundingBox(), end = await node(sectionCards[2]).boundingBox(); await drag(node(sectionCards[0]), end.x + end.width - 10 - from.x - 55, end.y + 80 - from.y - 55);
    const sequence = await viewEval((v, id) => v.rects.get(id).children.map(child => child.id), sectionFolder); assert.ok(sequence.indexOf(sectionCards[0]) > sequence.indexOf(secondDivider));
    await resize(sectionFolder, 'e', -230); const rect = await viewEval((v, id) => v.rects.get(id), sectionFolder); assert.equal(rect.columns, 1); assert.deepEqual(rect.children.map(child => child.id), sequence);
    assert.ok(rect.children.filter(child => child.separator).every(separator => separator.x === 0 && separator.width === rect.contentWidth && rect.children.every(child => child === separator || child.y >= separator.y + separator.height || child.y + child.height <= separator.y)));
    await page.screenshot({ path: join(output, 'text-sections.png') }); await node(sectionFolder).locator('[data-kw-action="collapse-folder"]').click(); await settle();
  });
  await step(17, async () => {
    [sectionGroup, otherGroup, groupCards] = await viewEval((v, docId) => { const first = v.addNode('group', { width: 540 }, { x: 820, y: 130 }), second = v.addNode('group', { width: 540 }, { x: 820, y: 720 }); v.addNode('text', { parentId: first.id, text: 'Первая секция', order: 0 }, { x: 0, y: 0 }); const cards = [first.id, first.id, second.id].map((parentId, order) => v.addNode('reference', { parentId, order: order + 1, width: 220, height: 180, ref: { type: 'docs', id: docId, worldId: 'world' } }, { x: 0, y: 0 }).id); v.addNode('text', { parentId: second.id, text: 'Вторая секция', order: 0 }, { x: 0, y: 0 }); return [first.id, second.id, cards]; }, docId);
    const original = await viewEval((v, id) => v.board.nodes.filter(n => n.parentId === id).map(n => [n.id, n.order]), sectionGroup), from = await node(groupCards[0]).boundingBox(), group = await node(sectionGroup).boundingBox();
    await node(groupCards[0]).evaluate(e => { window.sectionHeldCard = e; }); await viewEval(v => { const layout = v.motion.layout.bind(v.motion); window.sectionLayoutCalls = 0; v.motion.layout = (...args) => { window.sectionLayoutCalls++; return layout(...args); }; });
    await page.mouse.move(from.x + 55, from.y + 55); await page.mouse.down(); await page.mouse.move(group.x + group.width + 5, from.y + 55, { steps: 20 }); await page.waitForTimeout(40);
    const session = await viewEval(v => v.gesture.id), calls = await page.evaluate(() => window.sectionLayoutCalls);
    for (const dx of [1, 4, -1, 6, 2]) { await page.mouse.move(group.x + group.width + dx, from.y + 55); await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve))); }
    assert.equal(await viewEval(v => v.gesture.id), session); assert.equal(await page.evaluate(() => window.sectionLayoutCalls), calls); assert.deepEqual(await viewEval((v, id) => v.board.nodes.filter(n => n.parentId === id).map(n => [n.id, n.order]), sectionGroup), original);
    await page.mouse.move(group.x + group.width + 40, from.y + 55); await page.waitForTimeout(30); assert.equal(await viewEval(v => v.gesture.phase), 'extracting'); assert.equal(await node(groupCards[0]).evaluate(e => e === window.sectionHeldCard && e.parentElement.classList.contains('kw-world')), true);
    await page.keyboard.press('Escape'); await page.mouse.up(); await settle(); assert.deepEqual(await viewEval((v, id) => v.board.nodes.filter(n => n.parentId === id).map(n => [n.id, n.order]), sectionGroup), original);
    await viewEval((v, { id, x, y }) => { Object.assign(v.board.nodes.find(n => n.id === id), { x, y }); v.render(); }, { id: otherGroup, x: group.x + group.width - 40, y: group.y });
    const source = await node(groupCards[0]).boundingBox(); await page.mouse.move(source.x + 55, source.y + 55); await page.mouse.down(); await page.mouse.move(group.x + group.width - 20, source.y + 55, { steps: 20 }); await page.waitForTimeout(30); assert.equal(await viewEval(v => v.gesture.preview?.parentId), otherGroup); await page.keyboard.press('Escape'); await page.mouse.up(); await settle();
    await viewEval((v, id) => { Object.assign(v.board.nodes.find(n => n.id === id), { x: 820, y: 720 }); v.render(); }, otherGroup);
    await drop(groupCards[0], otherGroup); assert.equal(await viewEval((v, id) => v.board.nodes.find(n => n.id === id).parentId, groupCards[0]), otherGroup);
    const divider = await viewEval((v, id) => v.board.nodes.find(n => n.parentId === id && n.kind === 'text').id, otherGroup); assert.equal(await node(divider).getAttribute('data-kw-separator'), '');
    await node(otherGroup).locator('.kw-container-head').click({ button: 'right' }); await menu('Компоновка группы'); await activeMenu().getByRole('menuitemcheckbox', { name: 'Свободное размещение', exact: true }).click(); await settle();
    assert.equal(await node(divider).getAttribute('data-kw-separator'), null); await drag(node(divider), 25.5, 18.25, 0, null, { id: divider, label: 'text' }); await resize(divider, 'e', 45);
    await page.screenshot({ path: join(output, 'text-free-group.png') }); await page.evaluate(() => window.nocturneApp.knowledgeWorkspace.flush()); const before = await viewEval(v => JSON.stringify(v.board)); await reloadWorkspace(); await page.locator('.knowledge-workspace').waitFor(); await settle(); assert.equal(await viewEval(v => JSON.stringify(v.board)), before); assert.deepEqual(errors, []);
  });
  await step(18, async () => {
    const closing = await viewEval(v => {
      const root = v.root, { x, y, width, height } = root.getBoundingClientRect();
      window.exitFrames = new Promise(resolve => {
        const frames = [];
        const sample = () => {
          if (!root.isConnected) { resolve(frames); return; }
          const surface = root.closest('.kw-mode-surface');
          if (surface) {
            const rect = surface.getBoundingClientRect();
            frames.push({ x: rect.x, y: rect.y, width: rect.width, height: rect.height, opacity: Number(getComputedStyle(surface).opacity), inert: root.inert });
          }
          requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
      });
      return { x, y, width, height, id: v.board.id };
    });
    await page.locator('[data-kw-action="exit"]').click();
    const exitFrames = await page.evaluate(() => window.exitFrames);
    await writeFile(join(output, 'live-exit.json'), JSON.stringify(exitFrames, null, 2));
    assert.ok(exitFrames.some(frame => frame.opacity > 0 && frame.opacity < .85));
    assert.ok(exitFrames.every(frame => frame.inert && ['x', 'y', 'width', 'height'].every(key => Math.abs(frame[key] - closing[key]) < 1)));
    assert.equal(await page.locator('.kw-mode-transition').count(), 0);
    assert.equal(await page.locator('#kb-modal').evaluate(e => getComputedStyle(e).opacity), '1');
    assert.equal(await page.locator('#kb-modal [data-kw-board]:focus').getAttribute('data-kw-board'), closing.id);
    await page.locator('#kb-modal [data-kw-new]').click(); await page.locator('.kw-prompt input').fill('Mixed shuffle'); await page.locator('.kw-prompt [type="submit"]').click(); await page.locator('.knowledge-workspace').waitFor(); await settle();
    const fixture = await viewEval((v, docId) => {
      const group = v.addNode('group', { width: 600 }, { x: 50, y: 100 }), folder = v.addNode('folder', { expanded: true, expandedWidth: 480 }, { x: 850, y: 550 });
      const cards = [], labels = [];
      for (let section = 0; section < 2; section++) { labels.push(v.addNode('text', { parentId: group.id, order: section * 4, text: `Секция ${section + 1}` }, { x: 0, y: 0 }).id); for (let i = 0; i < 3; i++) cards.push(v.addNode('reference', { parentId: group.id, order: section * 4 + i + 1, width: 160, height: 140, ref: { type: 'docs', id: docId, worldId: 'world' } }, { x: 0, y: 0 }).id); }
      const folderCards = [0, 1].map(order => v.addNode('reference', { parentId: folder.id, order, width: 160, height: 140, ref: { type: 'docs', id: docId, worldId: 'world' } }, { x: 0, y: 0 }).id); return { group: group.id, folder: folder.id, cards, labels, folderCards };
    }, docId); await settle();
    await viewEval((v, ids) => { const run = v.motion.layout.bind(v.motion), watch = new Set(ids); window.shuffleJumps = []; v.motion.layout = (before, elements, options) => { const result = run(before, elements, options); for (const id of watch) { const old = before.get(id), e = elements.get(id); if (!old || !e || !v.motion.active.has(e)) continue; const r = e.getBoundingClientRect(), jump = Math.hypot(r.left - old.left, r.top - old.top); if (jump > 3) window.shuffleJumps.push({ id, jump, from: [old.left, old.top], to: [r.left, r.top] }); } return result; }; }, [...fixture.cards, ...fixture.labels, ...fixture.folderCards]);
    const [cardA, cardB, cardC, cardD, cardE] = fixture.cards, from = await node(cardB).boundingBox(), first = await node(cardA).boundingBox(), lower = await node(cardD).boundingBox(), end = await node(cardE).boundingBox(), oldC = await node(cardC).boundingBox();
    await page.mouse.move(from.x + 55, from.y + 55); await page.mouse.down(); await page.mouse.move(lower.x + 100, lower.y + 45); await page.waitForTimeout(35); await page.mouse.move(first.x + 10, first.y + 45); await page.waitForTimeout(20); await page.mouse.move(end.x + 140, end.y + 45); await page.mouse.up();
    await node(cardC).evaluate(e => { window.shuffleFrames = new Promise(resolve => { const frames = [], started = performance.now(); const tick = () => { const r = e.getBoundingClientRect(); frames.push({ t: performance.now() - started, x: r.left, y: r.top }); if (performance.now() - started < 360) requestAnimationFrame(tick); else resolve(frames); }; tick(); }); });
    await page.waitForTimeout(55); await page.screenshot({ path: join(output, 'section-shuffle.png') }); const frames = await page.evaluate(() => window.shuffleFrames); await settle(); const finalC = await node(cardC).boundingBox(); assert.ok(frames.some(r => r.x > finalC.x + 1 && r.x < oldC.x - 1));
    const order = await viewEval((v, id) => v.rects.get(id).children.map(r => r.id), fixture.group); assert.ok(order.indexOf(cardB) > order.indexOf(fixture.labels[1]));
    for (const [parentId, targetId] of [[fixture.group, cardA], [fixture.folder, fixture.folderCards[0]]]) {
      const text = await viewEval(v => v.addNode('text', { text: 'Быстрый разделитель' }, { x: 680, y: 870 }).id), source = await node(text).boundingBox(), target = await node(targetId).boundingBox();
      await page.mouse.move(source.x + 10, source.y + 10); await page.mouse.down(); await page.mouse.move(target.x + 25, target.y + 5); await page.mouse.up(); assert.equal(await viewEval((v, id) => v.board.nodes.find(n => n.id === id).parentId, text), parentId); assert.equal(await node(text).getAttribute('data-kw-separator'), ''); assert.ok(await viewEval(v => v.motion.active.size) > 0); await settle();
    }
    const jumps = await page.evaluate(() => window.shuffleJumps); await writeFile(join(output, 'shuffle-continuity.json'), JSON.stringify({ jumps, frames }, null, 2)); assert.deepEqual(jumps, []);
  });
  await step(19, async () => {
    await page.locator('[data-kw-action="exit"]').click(); await page.waitForFunction(() => !document.querySelector('.kw-mode-transition') && document.querySelector('#kb-modal.active')); await page.locator('#kb-modal [data-kw-new]').click(); await page.locator('.kw-prompt input').fill('Spatial alignment'); await page.locator('.kw-prompt [type="submit"]').click(); await page.locator('.knowledge-workspace').waitFor(); await settle();
    const [left, right] = await viewEval(v => [v.addNode('group', { width: 360, manualHeight: true, expandedHeight: 300 }, { x: 80, y: 150 }).id, v.addNode('group', { width: 360, manualHeight: true, expandedHeight: 300 }, { x: 760, y: 150 }).id]); await settle(); await toggle('magnet', true);
    await viewEval(async v => {
      const animations = [];
      for (let surface = v.root; surface; surface = surface.parentElement) {
        animations.push(...surface.getAnimations().filter(animation => Number.isFinite(animation.effect.getComputedTiming().endTime)));
      }
      await Promise.allSettled(animations.map(animation => animation.finished));
    });
    await drag(node(left).locator('.kw-container-head'), 306, 8, 200, async () => {
      const state = await viewEval((v, id) => ({
        drag: v.overrides.get(id), preview: v.gesture.magnetPreview,
        start: v.gesture.start, input: v.gesture.input, base: v.gesture.base.get(id),
        camera: v.view, viewport: v.viewport.getBoundingClientRect().toJSON(),
        scroll: { stage: v.root.closest('.workspace-stage').scrollLeft, document: window.scrollX },
      }), left);
      assert.equal(state.drag.x, 386, JSON.stringify(state));
      assert.equal(state.drag.y, 158);
      assert.equal(state.preview.x, 376);
      assert.equal(state.preview.y, 150);
      await page.screenshot({ path: join(output, 'group-magnet.png') });
    });
    assert.deepEqual(await viewEval((v, id) => { const n = v.board.nodes.find(n => n.id === id); return [n.x, n.y, n.width, n.expandedHeight]; }, left), [376, 150, 360, 300]);
    await viewEval((v, id) => { v.board.nodes.find(n => n.id === id).width = 420; v.changed(); v.render(); }, right);
    const handle = await node(left).locator(':scope > [data-kw-resize="e"]').boundingBox(), x = handle.x + 3, y = handle.y + 35; await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 58, y, { steps: 12 }); await page.waitForFunction(() => [...window.nocturneApp.knowledgeWorkspace.views.values()][0].gesture?.sizeX.phase === 'held');
    const held = [];
    for (const delta of [60, 63, 56, 65, 59]) { await page.mouse.move(x + delta, y); await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve))); held.push(await node(left).evaluate(e => e.getBoundingClientRect().width)); }
    assert.ok(held.every(width => width === 420)); assert.equal(await page.locator('.kw-placement-preview').count(), 0); await page.mouse.move(x + 82, y);
    const released = await node(left).evaluate(e => new Promise(resolve => { const frames = [], start = performance.now(); const tick = () => { frames.push(e.getBoundingClientRect().width); if (performance.now() - start < 180) requestAnimationFrame(tick); else resolve(frames); }; tick(); })); assert.ok(released.every((w, i) => !i || w >= released[i - 1] - .05)); assert.ok(released.at(-1) > 440);
    await page.mouse.move(x + 60, y); await page.waitForFunction(() => [...window.nocturneApp.knowledgeWorkspace.views.values()][0].gesture?.sizeX.phase === 'held'); await page.mouse.up(); await settle(); assert.equal(await node(left).evaluate(e => e.getBoundingClientRect().width), 420); await writeFile(join(output, 'resize-capture.json'), JSON.stringify({ held, released }, null, 2)); await toggle('magnet', false);
  });
  await step(20, async () => {
    await page.locator('[data-kw-action="exit"]').click(); await page.waitForFunction(() => !document.querySelector('.kw-mode-transition') && document.querySelector('#kb-modal.active')); await page.locator('#kb-modal [data-kw-new]').click(); await page.locator('.kw-prompt input').fill('Nested containers'); await page.locator('.kw-prompt [type="submit"]').click(); await page.locator('.knowledge-workspace').waitFor(); await settle();
    const fixture = await viewEval((v, docId) => { const parent = v.addNode('group', { width: 1050 }, { x: 70, y: 100 }), first = v.addNode('reference', { parentId: parent.id, order: 0, width: 220, height: 180, ref: { type: 'docs', id: docId, worldId: 'world' } }, { x: 0, y: 0 }), nested = v.addNode('group', { parentId: parent.id, order: 1, width: 350 }, { x: 0, y: 0 }); const children = [220, 180].map((width, order) => v.addNode('reference', { parentId: nested.id, order, width, height: 140, ref: { type: 'docs', id: docId, worldId: 'world' } }, { x: 0, y: 0 }).id), tail = v.addNode('reference', { parentId: parent.id, order: 2, width: 220, height: 180, ref: { type: 'docs', id: docId, worldId: 'world' } }, { x: 0, y: 0 }); return { parent: parent.id, nested: nested.id, first: first.id, tail: tail.id, children }; }, docId); await settle();
    const layout = await viewEval((v, f) => [v.rects.get(f.first), v.rects.get(f.nested)], fixture); assert.equal(layout[0].y, layout[1].y); assert.ok(layout[1].x >= layout[0].x + layout[0].width + 24);
    const childSizes = await viewEval((v, f) => f.children.map(id => [v.rects.get(id).width, v.rects.get(id).height]), fixture);
    await node(fixture.parent).locator(':scope > .kw-presence > .kw-container-surface > .kw-container-head').click(); await page.keyboard.down('Shift'); await node(fixture.nested).locator(':scope > .kw-presence > .kw-container-surface > .kw-container-head').click(); await page.keyboard.up('Shift');
    const handle = await node(fixture.nested).locator(':scope > [data-kw-resize="se"]').boundingBox(); await page.mouse.move(handle.x + 5, handle.y + 5); await page.mouse.down(); assert.equal(await viewEval(v => v.gesture.type), 'resize'); assert.equal(await viewEval(v => v.gesture.nodeId), fixture.nested); await page.mouse.move(handle.x + 85, handle.y + 75, { steps: 16 }); await page.mouse.up(); await settle();
    assert.equal(await viewEval((v, id) => v.board.nodes.find(n => n.id === id).width, fixture.nested), 430); assert.deepEqual(await viewEval((v, f) => f.children.map(id => [v.rects.get(id).width, v.rects.get(id).height]), fixture), childSizes);
    const oldTail = await node(fixture.tail).boundingBox(); await resize(fixture.nested, 'e', 200); const movedTail = await node(fixture.tail).boundingBox(); assert.ok(movedTail.y > oldTail.y + 100);
    await viewEval(async (v, id) => { await v.deleteSelection([id], true); }, fixture.tail); await settle();
    await viewEval((v, f) => { window.nestedBoundsFrames = new Promise(resolve => { const frames = [], start = performance.now(), parent = v.elements.get(f.parent), child = v.elements.get(f.nested); const tick = () => { const a = parent.getBoundingClientRect(), b = child.getBoundingClientRect(); frames.push({ t: performance.now() - start, left: b.left - a.left, right: a.right - b.right, bottom: a.bottom - b.bottom, width: b.width, height: b.height }); if (performance.now() - start < 600) requestAnimationFrame(tick); else resolve(frames); }; tick(); }); }, fixture);
    await resize(fixture.parent, 'e', -450); const frames = await page.evaluate(() => window.nestedBoundsFrames); await writeFile(join(output, 'nested-resize.json'), JSON.stringify(frames, null, 2)); assert.ok(frames.every(f => f.left >= 19 && f.right >= 19 && f.bottom >= 19), JSON.stringify(frames.filter(f => f.left < 19 || f.right < 19 || f.bottom < 19)));
    assert.ok(frames.every(f => Math.abs(f.width - 630) < .1)); assert.deepEqual(await viewEval((v, f) => f.children.map(id => [v.rects.get(id).width, v.rects.get(id).height]), fixture), childSizes);
    await node(fixture.nested).locator(':scope > .kw-presence > .kw-container-surface > .kw-container-head').click({ button: 'right' }); await menu('Нормализировать размеры'); await settle(); assert.equal(await viewEval((v, f) => v.board.nodes.find(n => n.id === f.children[1]).width, fixture), 220);
    await page.screenshot({ path: join(output, 'nested-containers.png') }); await page.evaluate(() => window.nocturneApp.knowledgeWorkspace.flush()); const before = await viewEval(v => JSON.stringify(v.board)); await reloadWorkspace(); await page.locator('.knowledge-workspace').waitFor(); await settle(); assert.equal(await viewEval(v => JSON.stringify(v.board)), before); assert.deepEqual(errors, []);
  });
} catch (error) { console.error(error.stack); process.exitCode = 1; }
finally {
  for (const result of results) if (result.status === 'PENDING') { result.status = 'SKIP'; result.reason = 'Earlier journey step failed.'; }
  await writeFile(join(output, 'results.json'), JSON.stringify({ results, errors }, null, 2));
  await browser?.close(); killOwnedProcess(server);
}
