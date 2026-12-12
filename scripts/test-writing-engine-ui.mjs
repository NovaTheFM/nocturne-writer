import { waitForAsyncCondition } from './qa/wait-for-async-condition.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron, chromium } from 'playwright';
import { chooseDefaultInterfaceLanguage } from './qa/first-run-language.mjs';

const native = process.argv.includes('--electron');
const output = resolve(process.env.NOCTURNE_QA_OUTPUT || 'release/qa/writing-engine-ui');
const url = 'http://localhost:5363';
const results = [];
await mkdir(output, { recursive: true });
let server, browser, electron, page;

const status = page => page.evaluate(async () => {
  const { writingEngineStatus } = await import('./src/editor/rust-writing-engine.js');
  return writingEngineStatus();
});

async function mode(enabled) {
  await page.evaluate(() => window.nocturneApp.openSettingsTab('editor'));
  const toggle = page.locator('#settings-overlay [data-setting="experimentalRustWritingEngine"]');
  assert.equal(await toggle.getAttribute('aria-checked'), String(!enabled));
  await toggle.click();
  await waitForAsyncCondition(page, async expected => {
    const { writingEngineStatus } = await import('./src/editor/rust-writing-engine.js');
    return writingEngineStatus().enabled === expected
      && (await window.nocturneApp.db.get('settings', 'app')).value.experimentalRustWritingEngine === expected;
  }, enabled);
  await page.locator('[data-action="close-settings"]').click();
}

async function canvasMode(enabled) {
  await page.evaluate(() => window.nocturneApp.openSettingsTab('editor'));
  const toggle = page.locator('#settings-overlay [data-setting="experimentalCanvasManuscript"]');
  assert.equal(await toggle.getAttribute('aria-checked'), String(!enabled));
  await toggle.click();
  await waitForAsyncCondition(page, async expected =>
    (await window.nocturneApp.db.get('settings', 'app')).value.experimentalCanvasManuscript === expected, enabled);
  await page.locator('[data-action="close-settings"]').click();
}

async function canvasEvidence() {
  const text = 'Nocturne renders the manuscript with a smooth page layout. Русский и український текст. ';
  await page.evaluate(async text => {
    const app = window.nocturneApp;
    Object.assign(app.state.settings, { autoPaginate: true, writerSyntax: false, readability: false });
    app.applySettings();
    await app.createDoc(app.defaultFolderId(), 'Canvas manuscript', '');
    const { editor, pageShell } = app.nocturneEditor.instances.get('primary');
    editor.commands.setContent(`<p>${text.repeat(4).trim()}</p><p style="text-align: justify">${text.repeat(5)}</p>`
      + `<p>${text.repeat(3).trim()}</p>`.repeat(26));
    editor.view.dom.blur();
    pageShell.closest('.editor-scroll-area').scrollTop = 0;
    await document.fonts.ready;
    app.nocturneEditor.flushVisualPages('primary');
  }, text);
  const manuscript = page.locator('.page-content-prosemirror[data-pane-id="primary"]');
  const paragraph = manuscript.locator(':scope > p').first();
  const canvas = page.locator('.visual-page-shell[data-pane-id="primary"] > .canvas-manuscript');
  const shot = name => paragraph.screenshot({ animations: 'disabled', caret: 'hide', path: resolve(output, `canvas-${name}.png`) });
  const before = await shot('dom');
  await canvasMode(true);
  await canvas.waitFor({ state: 'visible' });
  const after = await shot('ink');
  await canvas.evaluate(element => { element.style.visibility = 'hidden'; });
  const empty = await shot('suppressed');
  await canvas.evaluate(element => { element.style.removeProperty('visibility'); });
  const pixels = await page.evaluate(async images => {
    const rasters = await Promise.all(images.map(async image => {
      const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(image), value => value.charCodeAt(0))]));
      const tile = document.createElement('canvas');
      tile.width = bitmap.width; tile.height = bitmap.height;
      const ctx = tile.getContext('2d');
      ctx.drawImage(bitmap, 0, 0);
      return { width: tile.width, height: tile.height, rgba: ctx.getImageData(0, 0, tile.width, tile.height).data };
    }));
    const [dom, canvas, empty] = rasters;
    if (rasters.some(item => item.width !== dom.width || item.height !== dom.height)) throw Error('Canvas changed the paragraph dimensions');
    let original = 0, painted = 0, delta = 0;
    const luminance = (rgba, index) => .2126 * rgba[index] + .7152 * rgba[index + 1] + .0722 * rgba[index + 2];
    for (let index = 0; index < dom.rgba.length; index += 4) {
      const background = luminance(empty.rgba, index);
      const baseline = luminance(dom.rgba, index);
      const raster = luminance(canvas.rgba, index);
      original += Math.abs(baseline - background);
      painted += Math.abs(raster - background);
      delta += Math.abs(baseline - raster);
    }
    return { original, painted, relativeDifference: delta / Math.max(original, 1) };
  }, [before, after, empty].map(image => image.toString('base64')));
  assert.ok(pixels.original > 5000 && pixels.painted > 5000, JSON.stringify(pixels));
  assert.ok(pixels.relativeDifference < .2, JSON.stringify(pixels));

  await page.evaluate(() => {
    const app = window.nocturneApp;
    app.state.settings.readability = true;
    app.updateReadabilityHighlights();
  });
  await canvas.waitFor({ state: 'hidden' });
  await page.evaluate(() => {
    const app = window.nocturneApp;
    app.state.settings.readability = false;
    app.updateReadabilityHighlights();
  });
  await canvas.waitFor({ state: 'visible' });

  const points = await paragraph.evaluate(element => {
    const node = document.createTreeWalker(element, NodeFilter.SHOW_TEXT).nextNode();
    const range = document.createRange();
    return Array.from({ length: 30 }, (_, offset) => {
      range.setStart(node, offset);
      range.collapse(true);
      const { x, y, height } = range.getBoundingClientRect();
      return { x, y: y + height / 2, height };
    });
  });
  await canvas.evaluate(element => {
    const probe = { ranges: [...CSS.highlights.get('nocturne-canvas-ink')], hiddenChanges: 0 };
    probe.observer = new MutationObserver(records => { probe.hiddenChanges += records.length; });
    probe.observer.observe(element, { attributes: true, attributeFilter: ['hidden'] });
    window.clickInk = probe;
  });
  const clickInk = [];
  for (const index of [10, 24, 5]) {
    await page.mouse.move(points[index].x, points[index].y);
    await page.mouse.down();
    clickInk.push(await canvas.evaluate(async element => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const ranges = CSS.highlights.get('nocturne-canvas-ink');
      return { visible: !element.hidden, sameRanges: window.clickInk.ranges.every(range => ranges.has(range)) };
    }));
    await page.mouse.up();
  }
  assert.ok(clickInk.every(sample => sample.visible && sample.sameRanges), JSON.stringify(clickInk));
  const hiddenChanges = await canvas.evaluate(() => {
    const { observer, hiddenChanges } = window.clickInk;
    observer.disconnect();
    delete window.clickInk;
    return hiddenChanges;
  });
  assert.equal(hiddenChanges, 0);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.evaluate(() => {
    const layer = window.nocturneApp.ensureNocturneSelectionLayer();
    const frames = [];
    const observer = new MutationObserver(() => {
      const selection = getSelection();
      if (!selection?.rangeCount || selection.isCollapsed) return;
      const rect = [...layer.querySelectorAll('.nocturne-selection-rect')].find(element => element.__selectionRect);
      if (!rect) return;
      const native = selection.getRangeAt(0).getBoundingClientRect(), painted = rect.getBoundingClientRect();
      frames.push({ left: painted.left, right: painted.right, nativeLeft: native.left, nativeRight: native.right,
        backwards: selection.anchorOffset > selection.focusOffset, geometryTransitions: rect.getAnimations().filter(item => item.transitionProperty).length });
    });
    observer.observe(layer, { subtree: true, childList: true, attributes: true });
    window.selectionProbe = { observer, frames };
  });
  await page.mouse.move(points[29].x, points[29].y);
  await page.mouse.down();
  for (const [offset, jitter, wait] of [[27, -.2, 4], [22, .19, 0], [13, -.14, 27], [16, .23, 0],
    [6, .13, 8], [5, -.21, 0], [9, .19, 19], [2, -.24, 1], [14, .21, 25], [0, 0, 0]]) {
    const { x, y, height } = points[offset];
    await page.mouse.move(x, y + height * jitter);
    if (wait) await delay(wait);
    if (wait >= 4) await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  }
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const sweep = await page.evaluate(() => {
    window.selectionProbe.observer.disconnect();
    return window.selectionProbe.frames;
  });
  assert.ok(await canvas.isHidden());
  assert.ok(sweep.length >= 5, JSON.stringify(sweep));
  for (const frame of sweep) assert.ok(frame.backwards && !frame.geometryTransitions
    && Math.abs(frame.left - (frame.nativeLeft - 2)) < .09
    && Math.abs(frame.right - (frame.nativeRight + 2)) < .09
    && Math.abs(frame.right - sweep[0].right) < .09, JSON.stringify(frame));
  await page.mouse.up();
  await page.evaluate(() => {
    const editor = window.nocturneApp.nocturneEditor.get('primary');
    editor.commands.setTextSelection(editor.state.selection.to);
  });
  await page.waitForFunction(() => getSelection().isCollapsed);
  await canvas.waitFor({ state: 'visible' });
  await page.emulateMedia({ reducedMotion: 'reduce' });

  const bufferedScroll = await page.evaluate(async () => {
    const { view } = window.nocturneApp.nocturneEditor.get('primary');
    const scroll = view.dom.closest('.editor-scroll-area');
    const canvas = view.dom.closest('.visual-page-shell').querySelector('.canvas-manuscript');
    const before = canvas.getBoundingClientRect();
    const start = scroll.scrollTop, behavior = scroll.style.scrollBehavior;
    const ranges = [...CSS.highlights.get('nocturne-canvas-ink')];
    scroll.style.scrollBehavior = 'auto';
    const samples = [];
    try {
      for (const delta of [44, 95, 144, 82, 176]) {
        scroll.scrollTop = start + delta;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const resident = CSS.highlights.get('nocturne-canvas-ink');
        samples.push({
          moved: scroll.scrollTop - start,
          sameInk: ranges.every(range => resident.has(range)),
          covered: !canvas.hidden,
          drift: Math.abs(canvas.getBoundingClientRect().top - before.top + scroll.scrollTop - start),
        });
      }
    } finally { scroll.style.scrollBehavior = behavior; }
    return { samples, originalRanges: ranges.length };
  });
  assert.ok(bufferedScroll.originalRanges > 0 && bufferedScroll.samples.every(sample =>
    sample.moved > 0 && sample.sameInk && sample.covered && sample.drift < 1), JSON.stringify(bufferedScroll));

  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const wheelTarget = await manuscript.evaluate(element => {
    const scroll = element.closest('.editor-scroll-area'), rect = scroll.getBoundingClientRect();
    const ink = element.closest('.visual-page-shell').querySelector('.canvas-manuscript');
    window.wheelProbe = { top: scroll.scrollTop, ink, tiles: [...ink.children], steps: [] };
    window.wheelProbe.onScroll = () => window.wheelProbe.steps.push(scroll.scrollTop);
    scroll.addEventListener('scroll', window.wheelProbe.onScroll);
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  });
  await page.mouse.move(wheelTarget.x, wheelTarget.y);
  for (const delta of [240, 720, -120]) await page.mouse.wheel(0, delta);
  await page.waitForFunction(() => {
    const { top, ink, tiles } = window.wheelProbe;
    return Math.abs(ink.closest('.editor-scroll-area').scrollTop - top - 840) < 1
      && [...ink.children].some(tile => !tiles.includes(tile));
  });
  const wheel = await manuscript.evaluate(element => {
    const scroll = element.closest('.editor-scroll-area');
    const { top, ink, tiles, steps, onScroll } = window.wheelProbe;
    scroll.removeEventListener('scroll', onScroll);
    delete window.wheelProbe;
    return { moved: scroll.scrollTop - top, steps: steps.length, reused: [...ink.children].some(tile => tiles.includes(tile)) };
  });
  assert.ok(wheel.steps > 6 && wheel.reused && Math.abs(wheel.moved - 840) < 1, JSON.stringify(wheel));
  await page.emulateMedia({ reducedMotion: 'reduce' });

  await page.evaluate(() => {
    const view = window.nocturneApp.nocturneEditor.get('primary').view;
    view.dom.closest('.editor-scroll-area').scrollTop = view.dom.closest('.editor-scroll-area').scrollHeight;
  });
  await page.waitForFunction(() => {
    const ranges = CSS.highlights.get('nocturne-canvas-ink');
    const editor = window.nocturneApp.nocturneEditor.get('primary');
    return ranges?.size && [...ranges].some(range => editor.view.dom.lastElementChild.contains(range.startContainer));
  });
  const scrollChange = await page.evaluate(() => {
    const bridge = window.nocturneApp.nocturneEditor;
    const scroll = bridge.get('primary').view.dom.closest('.editor-scroll-area');
    const before = scroll.scrollTop;
    bridge.flushVisualPages('primary');
    return { before, after: scroll.scrollTop };
  });
  assert.ok(scrollChange.before > 0 && Math.abs(scrollChange.before - scrollChange.after) <= 1, JSON.stringify(scrollChange));
  await page.evaluate(() => {
    const editor = window.nocturneApp.nocturneEditor.get('primary');
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    editor.view.focus();
  });
  await waitForCaretAtEnd();
  await page.keyboard.insertText(' Новый текст.');
  await page.waitForFunction(() => window.nocturneApp.nocturneEditor.get('primary').getText().endsWith(' Новый текст.'));
  await canvas.waitFor({ state: 'visible' });
  await page.keyboard.press('Shift+ArrowLeft');
  await canvas.waitFor({ state: 'hidden' });
  await page.keyboard.press('ArrowRight');
  await canvas.waitFor({ state: 'visible' });
  assert.equal(await page.evaluate(() => {
    const { editor } = window.nocturneApp.nocturneEditor.instances.get('primary');
    return editor.commands.undo() && !editor.getText().endsWith(' Новый текст.')
      && editor.commands.redo() && editor.getText().endsWith(' Новый текст.');
  }), true);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const switchFrame = await page.evaluate(async () => {
    const app = window.nocturneApp, original = app.state.activeDocId;
    const next = await app.createDoc(app.defaultFolderId(), 'Other canvas chapter', '', { open: false });
    app.selectDoc(next.id);
    const paper = document.querySelector('.primary-pane .page-sheet-bg');
    const stable = Number(getComputedStyle(paper).opacity);
    await new Promise(requestAnimationFrame);
    const ink = document.querySelector('.primary-pane .canvas-manuscript');
    const result = { stable, paper: Number(getComputedStyle(paper).opacity), ink: ink && !ink.hidden ? Number(getComputedStyle(ink).opacity) : null };
    app.selectDoc(original);
    return result;
  });
  assert.ok(switchFrame.stable === 1 && switchFrame.paper === 1 && switchFrame.ink > 0 && switchFrame.ink < .95, JSON.stringify(switchFrame));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await canvasMode(false);
  await canvas.waitFor({ state: 'detached' });
  return { ...pixels, clickInk, bufferedScroll, wheel, selectionFrames: sweep.length, fixedEdgeDrift: Math.max(...sweep.map(frame => Math.abs(frame.right - sweep[0].right))), switchFrame };
}

const docContent = {
  type: 'doc',
  content: [
    { type: 'heading', attrs: { level: 2, blockId: 'heading' }, content: [{ type: 'text', text: 'Ніч над містом' }] },
    { type: 'paragraph', attrs: { blockId: 'body' }, content: [{ type: 'text', text: 'Луна 🌙 светит.' }] },
    { type: 'paragraph', attrs: { blockId: 'notes' }, content: [{ type: 'text', text: 'Последний абзац.' }] },
  ],
};

async function waitForCaretAtEnd() {
  await page.waitForFunction(() => {
    const { view, state } = window.nocturneApp.nocturneEditor.get('primary');
    const selection = view.dom.ownerDocument.getSelection();
    const end = state.doc.content.size - 1;
    return view.hasFocus() && state.selection.from === end && view.dom.contains(selection?.anchorNode)
      && view.posAtDOM(selection.anchorNode, selection.anchorOffset) === end;
  }, null, { timeout: 5000 });
}

async function caretEvidence() {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  return page.evaluate(async () => {
    const app = window.nocturneApp;
    const { editor, pageShell } = app.nocturneEditor.instances.get('primary');
    const { configureWritingEngine } = await import('./src/editor/rust-writing-engine.js');
    const { paginationPluginKey } = await import('./src/editor/pagination-state.js');
    const settings = app.state.settings;
    const scroll = pageShell.closest('.editor-scroll-area');
    scroll.style.scrollBehavior = 'auto';
    Object.assign(settings, { fontFamily: 'Lora', fontSize: 16, lineHeight: 1.5, caretBreath: true, autoPaginate: true });
    editor.commands.setContent('<p>The first line stays still.</p><p></p><p>'
      + 'The next page should keep the writing caret beside the text. '.repeat(100) + '</p>');
    const element = document.getElementById('custom-caret');
    const results = {};
    const dimensions = () => {
      const rect = element.getBoundingClientRect();
      return { width: rect.width, height: rect.height, top: rect.top, bottom: rect.bottom, display: getComputedStyle(element).display };
    };
    const refresh = () => {
      app.nocturneEditor.flushVisualPages('primary');
      app.updateCustomCaret();
    };
    try {
      for (const mode of ['standard', 'rust', 'canvas']) {
        const rust = mode !== 'standard';
        Object.assign(settings, { experimentalRustWritingEngine: rust, experimentalCanvasManuscript: mode === 'canvas', caretStyle: 'line' });
        await configureWritingEngine(rust);
        app.applySettings();
        await document.fonts.ready;
        scroll.scrollTop = 0;
        editor.commands.setTextSelection(7);
        editor.view.focus();
        refresh();
        const line = dimensions();
        const textHeight = getSelection().getRangeAt(0).getBoundingClientRect().height;
        if (line.width !== 2 || line.height !== textHeight) throw Error(mode + ' line ' + JSON.stringify(line));
        const [breath, ...otherAnimations] = element.getAnimations();
        if (breath?.animationName !== 'caret-breath' || otherAnimations.length) {
          throw Error(mode + ' caret should have exactly one breathing animation');
        }
        breath.pause();
        const breathFrames = [0, .125, .25, .375, .5, .625, .75, .875].map(phase => {
          breath.currentTime = breath.effect.getTiming().duration * phase;
          const style = getComputedStyle(element);
          return { opacity: Number(style.opacity), glow: style.boxShadow };
        });
        breath.play();
        const opacity = breathFrames.map(frame => frame.opacity);
        if (opacity[0] !== 1 || Math.abs(opacity[4] - .45) > .01
          || opacity.slice(1, 5).some((value, index) => value >= opacity[index])
          || opacity.slice(5).some((value, index) => value <= opacity[index + 4])
          || new Set(breathFrames.slice(0, 5).map(frame => frame.glow)).size !== 5) {
          throw Error(mode + ' caret does not breathe continuously ' + JSON.stringify(breathFrames));
        }
        settings.caretBreath = false;
        app.applySettings();
        refresh();
        const [blink, ...otherBlinkAnimations] = element.getAnimations();
        if (blink?.animationName !== 'caret-blink' || otherBlinkAnimations.length || getComputedStyle(element).animationTimingFunction !== 'ease-in-out') {
          throw Error(mode + ' caret still blinks in steps when breathing is off');
        }
        settings.caretBreath = true;
        settings.caretStyle = 'underline';
        app.applySettings();
        refresh();
        const underline = dimensions();
        if (underline.width !== line.width || underline.height !== line.height || Math.abs(underline.top - line.top - 20) > .1) {
          throw Error(mode + ' underline ' + JSON.stringify(underline));
        }
        settings.caretStyle = 'block';
        app.applySettings();
        refresh();
        const block = dimensions();
        if (block.height !== line.height || block.width !== 10) throw Error(mode + ' block ' + JSON.stringify(block));
        settings.caretStyle = 'line';
        app.applySettings();
        refresh();
        const gap = paginationPluginKey.getState(editor.state).pageBreaks[0];
        if (!gap) throw Error(mode + ' did not produce a page break');
        editor.commands.setTextSelection(gap.pos);
        const next = editor.view.coordsAtPos(gap.pos, 1);
        scroll.scrollTop += next.top - scroll.getBoundingClientRect().top - 85;
        refresh();
        const pageEdge = dimensions();
        const viewport = scroll.getBoundingClientRect();
        if (pageEdge.height !== line.height || pageEdge.top < viewport.top || pageEdge.bottom > viewport.bottom) {
          throw Error(mode + ' caret disappeared at the visible page edge ' + JSON.stringify(pageEdge));
        }
        results[mode] = { line, breathFrames, underline, block, pageEdge };
      }
      return results;
    } finally {
      Object.assign(settings, { experimentalRustWritingEngine: false, experimentalCanvasManuscript: false, caretStyle: 'line' });
      await configureWritingEngine(false);
      app.applySettings();
      refresh();
    }
  });
}

async function operations() {
  await page.evaluate(content => {
    const editor = window.nocturneApp.nocturneEditor.get('primary');
    editor.commands.setContent(content);
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    editor.view.focus();
  }, docContent);
  await waitForCaretAtEnd();
  await page.keyboard.insertText(' Élan.');
  await waitForCaretAtEnd();
  await page.keyboard.press('Shift+Enter');
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await waitForCaretAtEnd();
  await page.keyboard.insertText('Мягкий перенос.');
  await waitForCaretAtEnd();
  await page.keyboard.press('Enter');
  await waitForCaretAtEnd();
  await page.keyboard.insertText('Новый абзац 🧩');
  await page.waitForFunction(() => window.nocturneApp.nocturneEditor.get('primary').getText().includes('Новый абзац 🧩'));
  const state = await page.evaluate(async () => {
    const app = window.nocturneApp;
    const editor = app.nocturneEditor.get('primary');
    const { closeHistory } = await import('./src/vendor/tiptap/nocturne-tiptap.bundle.js');
    const end = editor.state.doc.content.size - 1;
    editor.view.dispatch(closeHistory(editor.state.tr).setMeta('addToHistory', false));
    editor.commands.setTextSelection({ from: end - 'Новый абзац 🧩'.length, to: end });
    if (!editor.commands.toggleBold()) throw Error('Bold command failed');
    const formatted = editor.getHTML();
    if (!editor.commands.undo()) throw Error('Undo failed');
    const undone = editor.getHTML();
    if (!editor.commands.redo()) throw Error('Redo failed');
    editor.commands.setTextSelection(end);
    editor.view.dom.blur();
    await document.fonts.ready;
    const doc = structuredClone(editor.getJSON());
    const ids = new Set(doc.content.map(node => node.attrs?.blockId));
    if (ids.has(null) || ids.has(undefined) || ids.size !== doc.content.length) throw Error('Block IDs are missing or duplicated');
    for (const node of doc.content) delete node.attrs.blockId;
    const normalizedHtml = value => value.replace(/ data-block-id="[^"]*"/g, '');
    const style = getComputedStyle(editor.view.dom);
    return {
      doc, formatted: normalizedHtml(formatted), undone: normalizedHtml(undone),
      html: normalizedHtml(editor.getHTML()), selection: editor.state.selection.toJSON(),
      appearance: [style.fontFamily, style.fontSize, style.lineHeight, style.color],
    };
  });
  assert.match(state.formatted, /<strong>Новый абзац 🧩<\/strong>/u);
  assert.match(state.html, /<br>Мягкий перенос\./u);
  assert.doesNotMatch(state.undone, /<strong>/);
  return state;
}

async function layoutState() {
  return page.evaluate(async () => {
    const app = window.nocturneApp;
    const bridge = app.nocturneEditor;
    const { editor, pageShell } = bridge.instances.get('primary');
    const { paginationPluginKey } = await import('./src/editor/pagination-state.js');
    const { writingLayout } = await import('./src/editor/rust-writing-engine.js');
    const paragraph = 'Рукопись 🌙 continues. Український рядок із переносами. '.repeat(38);
    const plain = 'Nocturne prepares pages with matching line boundaries. '.repeat(42);
    const content = `<h2>Глава</h2><p>${plain}</p><p style="text-align: justify">${plain}</p>${Array.from({ length: 15 }, () => `<p><strong>Луна</strong><em> світить</em><br>${paragraph}</p>`).join('')}<p>${plain}</p>`;
    const snapshot = () => {
      const state = paginationPluginKey.getState(editor.state);
      return { breaks: state.pageBreaks, viewport: state.viewport, height: pageShell.style.minHeight };
    };
    editor.commands.setContent(content);
    app.state.settings.autoPaginate = true;
    app.applySettings();
    await document.fonts.ready;
    bridge.flushVisualPages('primary');
    const full = snapshot();
    const origin = editor.view.dom.getBoundingClientRect();
    const first = editor.state.doc.firstChild.nodeSize + 1;
    const coordinates = [first, first + editor.state.doc.child(1).nodeSize].flatMap(start =>
      Array.from({ length: 18 }, (_, index) => {
        const rect = editor.view.coordsAtPos(start + index * 31);
        return [rect.left - origin.left, rect.top - origin.top].map(value => Math.round(value * 64) / 64);
      }));
    if (writingLayout() && !editor.view.dom.querySelector('[data-rust-wrap-break]')) {
      throw Error('Rust wrapping did not render an explicit line break');
    }
    if (writingLayout()) {
      if (!editor.view.dom.querySelector('[data-rust-wrap="soft"] wbr')) throw Error('Rust wrapping did not produce soft boundaries for justified text');
      const scroll = pageShell.closest('.editor-scroll-area');
      const initialBehavior = scroll.style.scrollBehavior;
      const paragraphs = editor.view.dom.querySelectorAll(':scope > p');
      const waitForPaint = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      scroll.style.scrollBehavior = 'auto';
      scroll.scrollTop = scroll.scrollHeight;
      await waitForPaint();
      if (!paragraphs[paragraphs.length - 1].querySelector('[data-rust-wrap-break]')
        || paragraphs[0].querySelector('[data-rust-wrap-break]')) throw Error('Rust wrap window did not follow the viewport');
      scroll.scrollTop = 0;
      await waitForPaint();
      scroll.style.scrollBehavior = initialBehavior;
    }
    document.body.classList.add('resizing-workspace');
    bridge.beginWorkspaceResize();
    bridge.flushVisualPages('primary');
    const viewport = snapshot();
    document.body.classList.remove('resizing-workspace');
    bridge.endWorkspaceResize();
    app.state.settings.autoPaginate = false;
    app.applySettings();
    bridge.flushVisualPages('primary');
    return { full, viewport, coordinates };
  });
}

try {
  if (native) {
    const env = { ...process.env, NOCTURNE_TEST_PROFILE: await mkdtemp(resolve(output, 'profile-')) };
    delete env.NOCTURNE_DEV_URL;
    delete env.ELECTRON_DEV_URL;
    delete env.ELECTRON_RUN_AS_NODE;
    electron = await _electron.launch({ args: ['electron/main.cjs'], executablePath: resolve('node_modules/electron/dist/electron.exe'), env });
    page = await electron.firstWindow();
    await electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].maximize());
  } else {
    server = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, PORT: '5363' }, windowsHide: true, stdio: 'ignore' });
    for (let attempt = 0; ; attempt++) {
      try { if ((await fetch(url)).ok) break; } catch {}
      if (attempt >= 60) throw new Error('Development server did not start');
      await delay(100);
    }
    browser = await chromium.launch();
    page = await browser.newPage({ viewport: { width: 1440, height: 960 }, reducedMotion: 'reduce' });
  }

  const assets = [];
  page.on('request', request => { if (request.url().includes('writing-engine.wasm.mjs')) assets.push(request.url()); });
  if (!native) await page.goto(url);
  await chooseDefaultInterfaceLanguage(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.waitForFunction(() => window.nocturneApp.startupInteractionReady);
  const unattendedStartup = await page.evaluate(() => document.documentElement.matches('[data-skip-preloader][data-auto-language-english][data-skip-tutorial]'));
  if (native && !unattendedStartup) await page.locator('#whats-new-overlay [data-action="close-whats-new"]').click();
  assert.equal((await status(page)).enabled, false);
  assert.equal(assets.length, 0);
  const docId = await page.evaluate(async () => {
    const app = window.nocturneApp;
    Object.assign(app.state.settings, { automaticBackups: false, autoPaginate: false, writerSyntax: false, nightSkyEnabled: false });
    app.applySettings();
    await app.createDoc(app.defaultFolderId(), 'Writing engine parity', '');
    window.__writingEngineEditor = app.nocturneEditor.get('primary');
    return app.getFocusedDoc().id;
  });

  const baselineLayout = await layoutState();
  assert.ok(baselineLayout.full.breaks.length >= 10);
  assert.ok(baselineLayout.viewport.viewport);
  const wrappedParagraph = page.locator('.page-content-prosemirror[data-pane-id="primary"] > p').first();
  const standardWrapImage = await wrappedParagraph.screenshot({ animations: 'disabled', caret: 'hide', path: resolve(output, 'standard-wrap.png') });
  const baseline = await operations();
  const manuscript = page.locator('.page-content-prosemirror[data-pane-id="primary"]');
  // Playwright's caret option only hides the native caret. Custom caret geometry is tested separately.
  const manuscriptImage = name => manuscript.screenshot({ animations: 'disabled', caret: 'hide',
    style: '#custom-caret { visibility: hidden !important; }', path: resolve(output, name + '.png') });
  const baselineImage = await manuscriptImage('standard');
  await mode(true);
  const rustLayout = await layoutState();
  assert.deepEqual(rustLayout, baselineLayout);
  const rustWrapImage = await wrappedParagraph.screenshot({ animations: 'disabled', caret: 'hide', path: resolve(output, 'rust-wrap.png') });
  assert.ok(rustWrapImage.equals(standardWrapImage), 'Rendered line wrapping differs');
  const layout = await page.evaluate(async () => (await import('./src/editor/rust-writing-engine.js')).writingLayout().status());
  assert.ok(layout.pagePlans >= 2 && layout.lineGroups && layout.lineStarts && layout.viewportPlans);
  const candidate = await operations();
  const { inputCommands, history } = await page.evaluate(async () => {
    const engine = await import('./src/editor/rust-writing-engine.js');
    return { inputCommands: engine.writingCommandStatus(), history: engine.writingHistoryStatus() };
  });
  assert.ok(inputCommands.split && inputCommands.addMark, JSON.stringify(inputCommands));
  assert.ok(history.recorded && history.replayed >= 2 && history.mapped && history.transactions, JSON.stringify(history));
  const rustImage = await manuscriptImage('rust');
  assert.deepEqual(candidate, baseline);
  assert.ok(rustImage.equals(baselineImage), 'Manuscript screenshots differ');
  const after = await status(page);
  assert.ok(after.applied >= 7, JSON.stringify(after));
  assert.equal(after.fallbacks, 0);

  const bookmark = await page.evaluate(async () => {
    const editor = window.nocturneApp.nocturneEditor.get('primary');
    const { anchorAt, editorIndex, makeBookmark } = await import('./src/features/bookmark-model.js');
    const { bookmarkPluginKey, bookmarkTransaction } = await import('./src/editor/bookmark-plugin.js');
    const { closeHistory } = await import('./src/vendor/tiptap/nocturne-tiptap.bundle.js');
    const { doc } = editor.state;
    const start = doc.content.size - doc.lastChild.nodeSize + 1;
    const anchor = anchorAt(editorIndex(doc), start + 1, start + 4, 'range', (from, to) => doc.textBetween(from, to));
    editor.view.dispatch(bookmarkTransaction(editor, [makeBookmark(anchor)]));
    editor.view.dispatch(closeHistory(editor.state.tr).insertText('X', start));
    const shifted = bookmarkPluginKey.getState(editor.state)[0].parts[0].anchor.from;
    return { from: anchor.from, shifted };
  });
  assert.equal(bookmark.shifted, bookmark.from + 1);
  await mode(false);
  const undoneAndRedone = await page.evaluate(async () => {
    const editor = window.nocturneApp.nocturneEditor.get('primary');
    const { bookmarkPluginKey } = await import('./src/editor/bookmark-plugin.js');
    const position = () => bookmarkPluginKey.getState(editor.state)[0].parts[0].anchor.from;
    if (!editor.commands.undo()) throw Error('Undo after disabling Rust failed');
    const undone = position();
    if (!editor.commands.redo()) throw Error('Redo after disabling Rust failed');
    return [undone, position()];
  });
  assert.deepEqual(undoneAndRedone, [bookmark.from, bookmark.shifted]);
  await mode(true);

  const { saved, projected, reference } = await page.evaluate(async () => {
    const app = window.nocturneApp;
    const editor = app.nocturneEditor.get('primary');
    if (editor !== window.__writingEngineEditor) throw Error('Switch replaced the open editor');
    const { ensureTiptapBlockIds, tiptapJsonToLegacyAst } = await import('./src/editor/document-adapter.js');
    const { buildSummary, countWords, docText } = await import('./src/core/utils.js');
    const pmJson = ensureTiptapBlockIds(editor.getJSON());
    const ast = tiptapJsonToLegacyAst(pmJson);
    const id = app.getFocusedDoc().id;
    await app.saveDocById(id, { silent: true });
    const doc = app.getFocusedDoc();
    return {
      saved: doc.pmJson,
      projected: { ast: doc.ast, summary: doc.summary, words: app.nocturneEditor.projectedWordCount('primary', doc) },
      reference: { pmJson, ast, summary: doc.description || buildSummary(ast), words: countWords(docText(ast)) },
    };
  });
  assert.deepEqual({ pmJson: saved, ...projected }, reference);
  await page.reload();
  await page.waitForFunction(() => window.nocturneApp?.startupInteractionReady);
  assert.equal((await status(page)).enabled, true);
  const reopened = await page.evaluate(async id => (await window.nocturneApp.db.get('docs', id)).pmJson, docId);
  assert.deepEqual(reopened, saved);
  const canvas = await canvasEvidence();
  await mode(false);
  assert.equal((await status(page)).enabled, false);
  const caret = await caretEvidence();
  results.push({ status: 'PASS', name: 'Opt-in, editing, wrapping, pagination, caret, history and matching pixels', rustSteps: after.applied, layout, inputCommands, history, canvas, caret });
  console.log(`PASS ${native ? 'Electron' : 'browser'}: ${after.applied} Rust edits, identical manuscript screenshots, bookmarks and persisted documents`);
} catch (error) {
  results.push({ status: 'FAIL', name: 'Writing engine parity', error: error.stack });
  await page?.screenshot({ path: resolve(output, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  await electron?.close();
  server?.kill();
  await writeFile(resolve(output, 'results.json'), JSON.stringify(results, null, 2));
}
