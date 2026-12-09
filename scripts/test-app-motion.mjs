import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';
import { mkdir, writeFile } from 'node:fs/promises';
import { chooseDefaultInterfaceLanguage } from './qa/first-run-language.mjs';

const url = 'http://localhost:5294';
const server = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, PORT: '5294', SYNC_PORT: '8894' }, stdio: 'ignore', windowsHide: true });
const browser = await chromium.launch({ headless: true });
const results = [];
async function check(name, run, options = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...options });
  const page = await context.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(url);
    await chooseDefaultInterfaceLanguage(page);
    await page.waitForSelector('.app-shell.ready');
    await page.emulateMedia({ reducedMotion: options.reducedMotion || 'no-preference' });
    const measurements = await run(page); assert.deepEqual(errors, []);
    results.push({ name, passed: true, measurements });
  } catch (error) { results.push({ name, passed: false, error: error.message }); }
  finally { await context.close(); }
}
try {
  for (let i = 0; i < 60; i++) { try { if ((await fetch(url)).ok) break; } catch {} await new Promise(resolve => setTimeout(resolve, 100)); }
  await check('settings keep the window and sidebar while the body transitions between sections', async page => {
    await page.evaluate(() => window.nocturneApp.openSettingsTab('visual')); await page.waitForTimeout(450);
    const result = await page.evaluate(async () => {
      const modal = document.querySelector('.settings-modal'), tab = modal.querySelector('[data-settings-tab="editor"]');
      tab.focus(); tab.click();
      const body = modal.querySelector('.settings-body > .tab-content'), oldBody = body.__exitGhost;
      const moving = body.getAnimations().length > 0;
      let overlap = 0;
      const until = performance.now() + 440;
      while (performance.now() < until) {
        await new Promise(resolve => requestAnimationFrame(resolve));
        if (oldBody?.isConnected) overlap = Math.max(overlap, Math.min(Number(getComputedStyle(oldBody).opacity), Number(getComputedStyle(body).opacity)));
      }
      return { same: modal === document.querySelector('.settings-modal'), focus: tab === document.activeElement, moving, overlap };
    });
    assert.equal(result.same, true); assert.equal(result.focus, true); assert.equal(result.moving, true);
    assert.ok(result.overlap < .24, JSON.stringify(result));
    return result;
  });
  await check('legacy folder and document forms share continuous window sizing', async page => {
    await page.evaluate(() => window.nocturneApp.openFolderForm()); await page.waitForTimeout(450);
    const result = await page.evaluate(async () => {
      const a = window.nocturneApp, modal = document.querySelector('#form-overlay .form-modal'), start = modal.offsetHeight;
      a.openDocForm(a.defaultFolderId()); const same = modal === document.querySelector('#form-overlay .form-modal');
      const frames = [], time = performance.now();
      while (performance.now() - time < 420) { await new Promise(resolve => requestAnimationFrame(resolve)); frames.push(document.querySelector('#form-overlay .form-modal').offsetHeight); }
      return { same, start, frames, end: document.querySelector('#form-overlay .form-modal').offsetHeight };
    });
    assert.equal(result.same, true); assert.ok(result.frames.some(value => value > Math.min(result.start, result.end) + 2 && value < Math.max(result.start, result.end) - 2), JSON.stringify(result)); return result;
  });
  await check('shortcut closing retains its content until the exit has finished', async page => {
    await page.evaluate(() => window.nocturneApp.openShortcutsModal()); await page.waitForTimeout(450);
    assert.equal(await page.evaluate(() => { window.nocturneApp.closeShortcutsModal(); return !!document.querySelector('#shortcuts-overlay .shortcuts-modal'); }), true);
    await page.waitForTimeout(70); await page.evaluate(() => window.nocturneApp.openShortcutsModal()); await page.waitForTimeout(450);
    assert.equal(await page.locator('#shortcuts-overlay').evaluate(element => element.classList.contains('active') && !!element.firstElementChild), true);
  });
  await check('command palette exits visibly and a quick reopen cancels old removal', async page => {
    await page.evaluate(() => window.nocturneApp.commandPalette.open()); await page.waitForTimeout(350);
    const retained = await page.evaluate(() => { window.nocturneApp.commandPalette.close(); return !!document.querySelector('.command-palette-panel') && getComputedStyle(document.getElementById('command-palette-overlay')).display !== 'none'; });
    assert.equal(retained, true); await page.waitForTimeout(65); await page.evaluate(() => window.nocturneApp.commandPalette.open()); await page.waitForTimeout(400);
    assert.equal(await page.locator('[data-command-palette-input]').isVisible(), true);
  });
  await check('command filtering keeps matching rows and does not replace the search input', async page => {
    const result = await page.evaluate(() => {
      const p = window.nocturneApp.commandPalette; p.open(); const input = document.querySelector('[data-command-palette-input]'), row = document.querySelector('[data-command-palette-run]');
      p.setQuery(row.querySelector('strong').textContent);
      return { input: input === document.querySelector('[data-command-palette-input]'), row: row.isConnected };
    });
    assert.equal(result.input, true); assert.equal(result.row, true); return result;
  });
  await check('mobile list refresh preserves its surface and native search field', async page => {
    const result = await page.evaluate(() => {
      const a = window.nocturneApp; a.switchMobileTab('docs'); const surface = document.getElementById('mobile-tab-surface'), input = document.querySelector('[data-mobile-doc-search]');
      input.focus(); input.value = 'chapter'; input.setSelectionRange(1, 4); a.state.docSearch = 'chapter'; a.renderMobileShell();
      return { surface: surface === document.getElementById('mobile-tab-surface'), input: input === document.querySelector('[data-mobile-doc-search]'), focus: input === document.activeElement, selection: [input.selectionStart, input.selectionEnd] };
    });
    assert.equal(result.surface, true); assert.equal(result.input, true); assert.equal(result.focus, true); assert.deepEqual(result.selection, [1, 4]); return result;
  }, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await check('mobile folder collapse interpolates size and quick reopening preserves its list', async page => {
    await page.evaluate(async () => { const a = window.nocturneApp; await a.createDoc(a.defaultFolderId(), 'Mobile animation chapter', ''); a.switchMobileTab('docs'); }); await page.waitForTimeout(450);
    const result = await page.evaluate(async () => {
      const a = window.nocturneApp, list = document.querySelector('.mobile-folder-docs'), start = list.getBoundingClientRect().height;
      a.toggleFolder(a.defaultFolderId()); a.renderMobileShell(); const frames = [], time = performance.now();
      while (performance.now() - time < 380) { await new Promise(resolve => requestAnimationFrame(resolve)); frames.push(document.querySelector('.mobile-folder-docs').getBoundingClientRect().height); }
      a.toggleFolder(a.defaultFolderId()); a.renderMobileShell(); await new Promise(resolve => setTimeout(resolve, 450));
      return { start, frames, same: list === document.querySelector('.mobile-folder-docs'), end: document.querySelector('.mobile-folder-docs').getBoundingClientRect().height };
    });
    assert.ok(result.start > 20); assert.ok(result.frames.some(value => value > 2 && value < result.start - 2), JSON.stringify(result)); assert.equal(result.same, true); assert.ok(result.end > 20); return result;
  }, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await check('document search moves matching cards rather than teleporting them', async page => {
    await page.evaluate(async () => { const a = window.nocturneApp; await a.createDoc(a.defaultFolderId(), 'Hide this first card', ''); await a.createDoc(a.defaultFolderId(), 'Keep this second card', ''); }); await page.waitForTimeout(650);
    const result = await page.evaluate(async () => {
      const a = window.nocturneApp, card = [...document.querySelectorAll('#docs-container .doc-item')].find(node => node.textContent.includes('Keep this second')), start = card.getBoundingClientRect().top;
      a.applyDocSearch('Keep'); const frames = [], time = performance.now();
      while (performance.now() - time < 550) { await new Promise(resolve => requestAnimationFrame(resolve)); frames.push(card.getBoundingClientRect().top); }
      return { start, frames, end: card.getBoundingClientRect().top, connected: card.isConnected };
    });
    assert.equal(result.connected, true); assert.ok(Math.abs(result.start - result.end) > 10); assert.ok(result.frames.some(value => value > Math.min(result.start, result.end) + 2 && value < Math.max(result.start, result.end) - 2), JSON.stringify(result)); return result;
  });
  await check('replacing an interrupted knowledge transition runs only the latest callback', async page => {
    const result = await page.evaluate(async () => {
      const a = window.nocturneApp; a.openKb('characters'); await new Promise(resolve => setTimeout(resolve, 400)); const calls = [];
      const first = a.transitionKbContent(() => calls.push('previous'));
      await new Promise(resolve => setTimeout(resolve, 35));
      const last = a.transitionKbContent(() => calls.push(getComputedStyle(document.querySelector('#kb-modal .kb-main')).opacity));
      await Promise.all([first, last]); return calls;
    });
    assert.deepEqual(result, ['0.15']); return result;
  });
  await check('mobile panels close with a continuous fade and reverse from the visible state', async page => {
    const result = await page.evaluate(async () => {
      const a = window.nocturneApp, overlay = document.querySelector('#mobile-overlay'), panel = document.querySelector('#mobile-panel');
      const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
      const sample = () => ({ opacity: Number(getComputedStyle(overlay).opacity), top: panel.getBoundingClientRect().top });
      a.openMobilePanel('settings');
      await wait(420);
      const opened = sample();
      a.closeMobilePanel({ restore: false });
      await wait(120);
      const closing = { ...sample(), obscuresInput: !overlay.inert, keepsMode: panel.classList.contains('mobile-panel-fullscreen') };
      a.openMobilePanel('settings');
      const reversing = sample();
      await wait(450);
      const reopened = sample();
      a.closeMobilePanel({ restore: false });
      await wait(380);
      return { opened, closing, reversing, reopened, hidden: getComputedStyle(overlay).visibility };
    });
    assert.equal(result.opened.opacity, 1);
    assert.ok(result.closing.opacity > 0 && result.closing.opacity < 1, JSON.stringify(result));
    assert.equal(result.closing.keepsMode, true);
    assert.equal(result.closing.obscuresInput, false);
    assert.ok(Math.abs(result.reversing.opacity - result.closing.opacity) < .2, JSON.stringify(result));
    assert.equal(result.reopened.opacity, 1);
    assert.equal(result.hidden, 'hidden');
    return result;
  }, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await check('desktop side panels slide in place and reverse without moving layout', async page => {
    const result = await page.evaluate(async () => {
      const a = window.nocturneApp, panel = document.querySelector('#notes-panel');
      const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
      const sample = () => ({ left: panel.getBoundingClientRect().left, layoutLeft: panel.offsetLeft, visible: getComputedStyle(panel).visibility === 'visible' });
      const closed = sample();
      a.togglePanel(panel.id);
      await wait(155);
      const opening = sample();
      a.togglePanel(panel.id);
      const reversed = sample();
      await wait(460);
      const settled = sample();
      return { closed, opening, reversed, settled };
    });
    assert.ok(result.closed.left - result.opening.left > 15, JSON.stringify(result));
    assert.equal(result.closed.layoutLeft, result.opening.layoutLeft);
    assert.ok(Math.abs(result.opening.left - result.reversed.left) < 4, JSON.stringify(result));
    assert.equal(result.settled.visible, false);
    return result;
  });
  await check('cleaner content replacement cancels old size cleanup and reaches the latest layout', async page => {
    const result = await page.evaluate(async () => {
      const a = window.nocturneApp, overlay = document.getElementById('form-overlay');
      a.presentFormModal('<div class="form-modal cleaner-modal"><div id="motion-cleaner-content"><div style="height:90px"></div></div></div>'); await new Promise(resolve => setTimeout(resolve, 400));
      const body = document.getElementById('motion-cleaner-content'), modal = body.closest('.form-modal'), start = modal.getBoundingClientRect().height; a.updateModalContent(body, '<div style="height:330px"></div>');
      const deadline = performance.now() + 800;
      while (modal.getBoundingClientRect().height < start + 8 && performance.now() < deadline) await new Promise(resolve => requestAnimationFrame(resolve));
      const before = modal.getBoundingClientRect().height; a.updateModalContent(body, '<div style="height:160px"></div>'); const after = modal.getBoundingClientRect().height;
      await new Promise(resolve => setTimeout(resolve, 480)); return { start, before, after, end: modal.getBoundingClientRect().height, height: modal.style.height, transition: modal.style.transition };
    });
    assert.ok(result.before > result.start + 8, JSON.stringify(result)); assert.ok(Math.abs(result.before - result.after) < 3, JSON.stringify(result)); assert.ok(result.end > result.start + 20, JSON.stringify(result)); assert.equal(result.height, ''); assert.equal(result.transition, ''); return result;
  });
  await check('split workspace interpolates pane width and survives quick close and reopen', async page => {
    await page.evaluate(async () => { const a = window.nocturneApp; await a.createDoc(a.defaultFolderId(), 'Split motion chapter', ''); }); await page.waitForTimeout(500);
    const result = await page.evaluate(async () => {
      const a = window.nocturneApp, pane = document.querySelector('[data-pane-id="primary"].workspace-pane'), start = pane.getBoundingClientRect().width;
      a.toggleSplitMode(); const frames = [], time = performance.now();
      while (performance.now() - time < 450) { await new Promise(resolve => requestAnimationFrame(resolve)); frames.push(pane.getBoundingClientRect().width); }
      const end = pane.getBoundingClientRect().width; a.closeSecondaryPane(); a.toggleSplitMode(); await new Promise(resolve => setTimeout(resolve, 500));
      return { start, frames, end, mode: a.state.workspace.mode, secondary: !!document.querySelector('.secondary-pane .workspace-pane-body') };
    });
    assert.ok(result.start > result.end + 20); assert.ok(result.frames.some(value => value > result.end + 2 && value < result.start - 2), JSON.stringify(result)); assert.equal(result.mode, 'split'); assert.equal(result.secondary, true); return result;
  });
  await check('rapid chapter switches preserve the geometry and opacity of the paper from the first frame', async page => {
    const result = await page.evaluate(async () => {
      const app = window.nocturneApp, folder = app.defaultFolderId();
      const docs = [];
      for (const title of ['Morning chapter', 'Afternoon chapter', 'Evening chapter']) {
        docs.push(await app.createDoc(folder, title, '', { open: false }));
      }
      const pane = document.querySelector('.workspace-pane[data-pane-id="primary"]');
      const body = () => pane.querySelector('.workspace-pane-body');
      const frames = [], textOpacity = [];
      for (const autoPaginate of [true, false]) {
        app.state.settings.autoPaginate = autoPaginate;
        app.applySettings();
        const capture = () => {
          const paper = body().querySelector(autoPaginate ? '.page-sheet-bg' : '.visual-page-shell');
          const style = paper && getComputedStyle(paper);
          return { top: paper?.getBoundingClientRect().top, width: paper?.getBoundingClientRect().width,
            opacity: Number(style?.opacity) * Number(getComputedStyle(body()).opacity),
            color: style?.backgroundColor, autoPaginate };
        };
        for (const doc of docs) {
          app.selectDoc(doc.id);
          frames.push(capture());
          const text = body().querySelector('.page-content');
          const initial = Number(getComputedStyle(text).opacity);
          await text.closest('.page').__nocturneMotions.get('manuscript-ink').animation.ready;
          for (let frame = 0; frame < 3; frame++) {
            await new Promise(requestAnimationFrame);
            frames.push(capture());
          }
          textOpacity.push([initial, Number(getComputedStyle(text).opacity)]);
        }
      }
      const ghosts = document.querySelectorAll('.surface-exit-ghost.workspace-pane').length;
      return { frames, textOpacity, text: body().querySelector('.page-content').textContent, ghosts };
    });
    for (const autoPaginate of [true, false]) {
      const frames = result.frames.filter(frame => frame.autoPaginate === autoPaginate);
      assert.ok(frames[0].width > 0 && frames[0].color !== 'rgba(0, 0, 0, 0)', JSON.stringify(frames));
      for (const frame of frames) assert.deepEqual(frame, { ...frames[0], opacity: 1 });
    }
    assert.match(result.text, /Evening chapter/u);
    assert.ok(result.textOpacity.every(([initial, later]) => initial > 0 && initial < .9 && later > initial), JSON.stringify(result.textOpacity));
    assert.equal(result.ghosts, 0);
    return result;
  });
  await check('floating notes fold and reopen from their current visible geometry', async page => {
    const result = await page.evaluate(async () => {
      const app = window.nocturneApp, wait = ms => new Promise(resolve => setTimeout(resolve, ms));
      const note = await app.createFloatingNote({ scope: 'global', title: 'Motion notes', body: 'Leave the lamp on.' });
      const find = () => document.querySelector(`.floating-note[data-note-id="${note.id}"]`);
      const element = find();
      await wait(380);
      const height = () => parseFloat(getComputedStyle(element).height);
      const expanded = height();
      app.toggleFloatingNoteMinimized(note.id);
      await wait(115);
      const collapsing = height(), inert = element.querySelector('.floating-note-body').inert;
      app.toggleFloatingNoteMinimized(note.id);
      const reversing = height();
      await wait(380);
      const restored = height();
      await app.closeFloatingNote(note.id);
      const ghost = document.querySelector('.surface-exit-ghost[data-floating-exit]');
      await wait(65);
      const fading = Number(getComputedStyle(ghost).opacity);
      app.updateFloatingNote(note.id, { hidden: false }, { save: false });
      const reopened = find();
      const fromExit = Number(reopened.__nocturneMotions.get('content').animation.effect.getKeyframes()[0].opacity);
      await wait(355);
      return { expanded, collapsing, reversing, restored, inert, fading, fromExit, ghostGone: !ghost.isConnected,
        text: reopened.querySelector('.floating-note-body').textContent, noteOpen: !note.minimized };
    });
    assert.ok(result.collapsing < result.expanded - 10 && result.collapsing > 44, JSON.stringify(result));
    assert.ok(Math.abs(result.reversing - result.collapsing) < 3, JSON.stringify(result));
    assert.equal(result.restored, result.expanded);
    assert.equal(result.inert, true);
    assert.ok(result.fading > 0 && result.fading < 1 && Math.abs(result.fading - result.fromExit) < .1, JSON.stringify(result));
    assert.ok(result.ghostGone && result.noteOpen);
    assert.equal(result.text, 'Leave the lamp on.');
    return result;
  });
  await check('replacing a toast animates its text while its shell remains anchored', async page => {
    const result = await page.evaluate(async () => {
      const app = window.nocturneApp, toast = document.getElementById('toast'), text = toast.firstElementChild;
      const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
      app.toast('Saved', 1000);
      await wait(370);
      const right = toast.getBoundingClientRect().right;
      app.toast('Draft saved to the current workspace', 1000);
      await text.__nocturneMotions.get('toast-message').animation.ready;
      const deadline = performance.now() + 600;
      let textOpacity;
      do {
        await new Promise(resolve => requestAnimationFrame(resolve));
        textOpacity = Number(getComputedStyle(text).opacity);
      } while (textOpacity <= .48 && performance.now() < deadline);
      const mid = toast.getBoundingClientRect().right;
      const opacity = getComputedStyle(toast).opacity;
      app.toast('Saved again', 1000);
      await wait(380);
      return { right, mid, opacity, textOpacity, sameText: text === toast.firstElementChild, content: toast.textContent,
        ghosts: document.querySelectorAll('.surface-exit-ghost.toast').length, width: toast.style.width };
    });
    assert.equal(result.mid, result.right);
    assert.equal(result.opacity, '1');
    assert.ok(result.textOpacity > .48 && result.textOpacity < 1, JSON.stringify(result));
    assert.ok(result.sameText && result.ghosts === 0);
    assert.equal(result.content, 'Saved again');
    assert.equal(result.width, '');
    return result;
  });
  await check('chapter menu can reopen after finishing its exit and cancel a pending exit', async page => {
    await page.evaluate(async () => { const a = window.nocturneApp; await a.createDoc(a.defaultFolderId(), 'Menu reopening chapter', ''); });
    const result = await page.evaluate(async () => {
      const a = window.nocturneApp, button = document.querySelector('[data-doc-menu]');
      const open = () => a.toggleDocContextMenu(button.dataset.docMenu, button);
      open(); await new Promise(resolve => setTimeout(resolve, 250)); a.closeDocContextMenu(); await new Promise(resolve => setTimeout(resolve, 250));
      open(); await new Promise(resolve => setTimeout(resolve, 250)); const afterExit = !!document.querySelector('#doc-menu-portal .doc-context-menu.open');
      a.closeDocContextMenu(); await new Promise(resolve => setTimeout(resolve, 60)); open(); await new Promise(resolve => setTimeout(resolve, 320));
      return { afterExit, afterCancel: !!document.querySelector('#doc-menu-portal .doc-context-menu.open') };
    });
    assert.equal(result.afterExit, true, JSON.stringify(result)); assert.equal(result.afterCancel, true, JSON.stringify(result)); return result;
  });
  await check('reversing a moving document filter resumes its visible position and cleans transforms', async page => {
    await page.evaluate(async () => { const a = window.nocturneApp; await a.createDoc(a.defaultFolderId(), 'First hidden chapter', ''); await a.createDoc(a.defaultFolderId(), 'Kept chapter', ''); }); await page.waitForTimeout(650);
    const result = await page.evaluate(async () => {
      const a = window.nocturneApp, card = [...document.querySelectorAll('#docs-container .doc-item')].find(node => node.textContent.includes('Kept chapter')), start = card.getBoundingClientRect().top;
      a.applyDocSearch('Kept'); const deadline = performance.now() + 600;
      while (Math.abs(start - card.getBoundingClientRect().top) < 5 && performance.now() < deadline) await new Promise(resolve => requestAnimationFrame(resolve));
      const before = card.getBoundingClientRect().top; a.applyDocSearch(''); const after = card.getBoundingClientRect().top;
      await new Promise(resolve => setTimeout(resolve, 650));
      return { start, before, after, end: card.getBoundingClientRect().top, transform: card.style.transform, flipping: card.classList.contains('is-flipping') };
    });
    assert.ok(Math.abs(result.start - result.before) > 5, JSON.stringify(result)); assert.ok(Math.abs(result.before - result.after) < 3, JSON.stringify(result)); assert.ok(Math.abs(result.start - result.end) < 2, JSON.stringify(result)); assert.equal(result.flipping, false); return result;
  });
  await check('resolving the last review mark retains the navigator during exit and permits reopening', async page => {
    await page.evaluate(async () => { const a = window.nocturneApp; await a.createDoc(a.defaultFolderId(), 'Review exit chapter', ''); });
    const result = await page.evaluate(async () => {
      const a = window.nocturneApp, doc = a.getFocusedDoc(); a.state.reviewMode = 'finalization';
      const mark = { id: 'motion-review', docId: doc.id, status: 'open', category: 'style', kind: 'comment', quote: 'Review', comment: 'Motion review comment', start: { blockId: doc.ast.blocks[0].id, offset: 0 }, end: { blockId: doc.ast.blocks[0].id, offset: 0 } };
      a.state.reviewMarks.push(mark); a.renderReviewNavigator(); await new Promise(resolve => setTimeout(resolve, 350));
      const nav = document.getElementById('review-navigator'); mark.status = 'resolved'; a.hideReviewNavigatorIfNoMarks();
      const retained = getComputedStyle(nav).display !== 'none' && !!nav.firstElementChild;
      await new Promise(resolve => setTimeout(resolve, 60)); mark.status = 'open'; a.renderReviewNavigator(); await new Promise(resolve => setTimeout(resolve, 350));
      return { retained, reopened: nav.classList.contains('active') && getComputedStyle(nav).display !== 'none' && !!nav.firstElementChild };
    });
    assert.equal(result.retained, true); assert.equal(result.reopened, true); return result;
  });
  await check('pagination retains existing paper sheets across growth and interrupted shrink', async page => {
    await page.evaluate(async () => {
      const a = window.nocturneApp; a.state.settings.autoPaginate = true; await a.createDoc(a.defaultFolderId(), 'Paper animation chapter', '');
      a.nocturneEditor.get('primary').commands.setContent('<p>Long manuscript paragraph for pagination.</p>'.repeat(80)); a.nocturneEditor.scheduleVisualPages('primary');
    }); await page.waitForFunction(() => document.querySelectorAll('.primary-pane .page-sheet-bg').length >= 2); await page.waitForTimeout(550);
    const result = await page.evaluate(async () => {
      const a = window.nocturneApp, editor = a.nocturneEditor.get('primary'), first = document.querySelector('.primary-pane .page-sheet-bg');
      editor.commands.setContent('<p>Long manuscript paragraph for pagination.</p>'.repeat(140)); a.nocturneEditor.scheduleVisualPages('primary');
      await new Promise(resolve => setTimeout(resolve, 550)); const retained = first === document.querySelector('.primary-pane .page-sheet-bg');
      editor.commands.setContent('<p>Short manuscript.</p>'); a.nocturneEditor.scheduleVisualPages('primary'); await new Promise(resolve => setTimeout(resolve, 45));
      editor.commands.setContent('<p>Long manuscript paragraph for pagination.</p>'.repeat(80)); a.nocturneEditor.scheduleVisualPages('primary'); await new Promise(resolve => setTimeout(resolve, 650));
      return { retained, afterReverse: first === document.querySelector('.primary-pane .page-sheet-bg'), count: document.querySelectorAll('.primary-pane .page-sheet-bg:not(.motion-sheet-exiting)').length, exiting: document.querySelectorAll('.primary-pane .motion-sheet-exiting').length, text: editor.getText().includes('Long manuscript') };
    });
    assert.equal(result.retained, true); assert.equal(result.afterReverse, true); assert.ok(result.count >= 2); assert.equal(result.exiting, 0); assert.equal(result.text, true); return result;
  });
  await check('reduced motion navigation applies the final state without ghosts or retained size', async page => {
    const result = await page.evaluate(() => {
      const a = window.nocturneApp; a.openFolderForm(); a.openDocForm(a.defaultFolderId()); a.openSettingsTab('visual'); a.openSettingsTab('editor');
      const modal = document.querySelector('.settings-modal'), body = modal.querySelector('.settings-body');
      return { ghosts: document.querySelectorAll('.surface-exit-ghost').length, height: modal.style.height, motions: body.__nocturneMotions?.size || 0, text: body.textContent.includes('Микро') || !!body.querySelector('[data-setting]') };
    });
    assert.equal(result.ghosts, 0); assert.equal(result.height, ''); assert.equal(result.motions, 0); assert.equal(result.text, true); return result;
  }, { reducedMotion: 'reduce' });
  await check('sentiment canvas interpolates rendered pixels and reverses from the displayed curve', async page => {
    await page.evaluate(async () => { const a = window.nocturneApp; await a.createDoc(a.defaultFolderId(), 'Canvas motion chapter', ''); a.togglePanel('ai-panel'); }); await page.waitForTimeout(400);
    const result = await page.evaluate(async () => {
      const a = window.nocturneApp, doc = a.getFocusedDoc(), canvas = document.getElementById('sentiment-graph'), context = canvas.getContext('2d');
      const center = () => {
        const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data; let weighted = 0, total = 0;
        for (let i = 3; i < pixels.length; i += 4) { weighted += Math.floor(i / 4 / canvas.width) * pixels[i]; total += pixels[i]; }
        return total ? weighted / total : null;
      };
      doc.ast.blocks[0].html = 'Тихо. Спокойно.'; a.drawSentiment(true); await new Promise(resolve => setTimeout(resolve, 300)); const start = center();
      doc.ast.blocks[0].html = 'Огонь. Страх.'; a.drawSentiment(true); const deadline = performance.now() + 600;
      while (Math.abs(center() - start) < 2 && performance.now() < deadline) await new Promise(resolve => requestAnimationFrame(resolve));
      const before = center(); doc.ast.blocks[0].html = 'Тихо. Спокойно.'; a.drawSentiment(true); const after = center(); await new Promise(resolve => setTimeout(resolve, 360));
      return { start, before, after, end: center() };
    });
    assert.notEqual(result.start, null); assert.ok(result.before < result.start - 2, JSON.stringify(result)); assert.ok(Math.abs(result.before - result.after) < .1, JSON.stringify(result)); assert.ok(Math.abs(result.start - result.end) < .5, JSON.stringify(result)); return result;
  });
  await check('review tools change layout during the invisible part of a continuous fade', async page => {
    const result = await page.evaluate(async () => {
      const a = window.nocturneApp, slot = document.getElementById('review-toolbar-slot'), toolbar = slot.closest('.toolbar-center'); await new Promise(resolve => setTimeout(resolve, 400));
      const start = slot.getBoundingClientRect().width; a.setReviewMode('editor'); const immediate = slot.getBoundingClientRect().width, frames = [], time = performance.now();
      while (performance.now() - time < 450) { await new Promise(resolve => requestAnimationFrame(resolve)); frames.push({ width: slot.getBoundingClientRect().width, opacity: Number(getComputedStyle(toolbar).opacity) }); }
      return { start, immediate, frames, end: slot.getBoundingClientRect().width, inline: slot.style.width, tools: slot.querySelectorAll('button').length, inert: toolbar.inert };
    });
    assert.ok(Math.abs(result.start - result.immediate) < 2, JSON.stringify(result)); assert.ok(result.end > 80); assert.ok(result.frames.some(frame => frame.opacity > .05 && frame.opacity < .95), JSON.stringify(result)); assert.equal(result.inline, ''); assert.equal(result.tools, 4); assert.equal(result.inert, false); return result;
  });
  await check('toolbar buttons remain separate in all review modes at compact desktop widths', async page => {
    const samples = [];
    for (const width of [1280, 1440, 1600]) {
      await page.setViewportSize({ width, height: 900 }); await page.waitForTimeout(350);
      for (const mode of ['write', 'editor', 'finalization']) {
        await page.evaluate(mode => window.nocturneApp.setReviewMode(mode), mode); await page.waitForTimeout(650);
        const sample = await page.evaluate(() => {
          const boxes = [...document.querySelectorAll('.toolbar button')].filter(button => {
            if (button.closest('[inert],[aria-hidden="true"]')) return false;
            for (let parent = button; parent; parent = parent.parentElement) {
              const style = getComputedStyle(parent);
              if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) < .01) return false;
              const box = parent.getBoundingClientRect(), rect = button.getBoundingClientRect();
              if (style.overflowX !== 'visible' && Math.min(box.right, rect.right) - Math.max(box.left, rect.left) < 1) return false;
              if (style.overflowY !== 'visible' && Math.min(box.bottom, rect.bottom) - Math.max(box.top, rect.top) < 1) return false;
            }
            return true;
          }).map(button => ({ label: button.getAttribute('title') || button.textContent, rect: button.getBoundingClientRect() })).filter(({rect}) => rect.width > 1 && rect.height > 1);
          const overlaps = [];
          boxes.forEach((a, index) => boxes.slice(index + 1).forEach(b => { if (Math.min(a.rect.right, b.rect.right) - Math.max(a.rect.left, b.rect.left) > 2 && Math.min(a.rect.bottom, b.rect.bottom) - Math.max(a.rect.top, b.rect.top) > 2) overlaps.push([a.label, b.label]); }));
          const saved = document.getElementById('save-indicator').getBoundingClientRect();
          const saveOverlap = boxes.some(({rect}) => Math.min(rect.right, saved.right) - Math.max(rect.left, saved.left) > 2 && Math.min(rect.bottom, saved.bottom) - Math.max(rect.top, saved.top) > 2);
          const aiIcon = document.querySelector('.toolbar [data-action="toggle-ai"] .toolbar-ai-svg');
          return { overlaps, saveOverlap, aiIconWidth: aiIcon.getBoundingClientRect().width, aiIconOpacity: getComputedStyle(aiIcon).opacity, overflow: document.documentElement.scrollWidth > innerWidth + 1 };
        });
        assert.deepEqual(sample.overlaps, [], `${width}/${mode}: ${JSON.stringify(sample)}`); assert.equal(sample.saveOverlap, false, `${width}/${mode}: ${JSON.stringify(sample)}`); assert.ok(sample.aiIconWidth >= 18 && Number(sample.aiIconOpacity) > .5, `${width}/${mode}: ${JSON.stringify(sample)}`); assert.equal(sample.overflow, false); samples.push({ width, mode, ...sample });
      }
    }
    return samples;
  });
  await check('mobile dictionary gives rule text and actions their own usable rows', async page => {
    await page.evaluate(() => window.nocturneApp.openSettingsTab('dictionary')); await page.waitForTimeout(450);
    const result = await page.evaluate(() => {
      const card = document.querySelector('#mobile-panel .dictionary-card'), main = card.querySelector('.dictionary-rule-main').getBoundingClientRect(), actions = card.querySelector('.dictionary-card-actions').getBoundingClientRect();
      const text = card.querySelector('.dictionary-rule-text').getBoundingClientRect(), controls = document.querySelector('#mobile-panel .dictionary-controls').getBoundingClientRect();
      return { textWidth: text.width, actionsBelow: actions.top >= main.bottom, controlsFit: [...document.querySelectorAll('#mobile-panel .dictionary-toggle')].every(element => element.getBoundingClientRect().right <= controls.right), minHit: Math.min(...[...card.querySelectorAll('button')].map(element => element.getBoundingClientRect().height)), overflow: document.documentElement.scrollWidth > innerWidth + 1 };
    });
    assert.ok(result.textWidth > 180, JSON.stringify(result)); assert.equal(result.actionsBelow, true); assert.equal(result.controlsFit, true); assert.ok(result.minHit >= 44); assert.equal(result.overflow, false); return result;
  }, { viewport: { width: 360, height: 800 }, isMobile: true, hasTouch: true });
  await mkdir('release/qa', { recursive: true }); await writeFile('release/qa/app-motion.json', JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2)); if (results.some(result => !result.passed)) process.exitCode = 1;
} finally { await browser.close(); server.kill(); }
