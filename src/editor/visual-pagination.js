import { planPageBreaks } from './page-break-compute.js';
import { writingLayout } from './rust-writing-engine.js';
import { rustParagraphWrap, validateWraps, wrapDecorations, wrapFontRevision } from './rust-editor-wrap.js';
import { Decoration, DecorationSet } from '../vendor/tiptap/nocturne-tiptap.bundle.js';
import { paginationPluginKey, PAGE_GAP, PAGE_RATIO } from './pagination-state.js';
import { beginViewportPagination, calculateViewportPagination, clearViewportPagination, normalizePaginationCopy, viewportPaginationActive } from './viewport-pagination.js';

const measurementCache = new WeakMap();
const measuredPlans = new WeakMap();
const wrapWindows = new WeakMap();
const wrapFrames = new WeakMap();

function updatePaperSheets(container, count, { pageHeight, gap, pageStyle, motion } = {}) {
  const sheets = [...container.querySelectorAll('.page-sheet-bg')];
  const animate = motion?.run && !motion.reduce();
  const scroll = container.closest('.editor-scroll-area'), viewport = animate ? scroll?.getBoundingClientRect() : null;
  const origin = animate && viewport ? container.getBoundingClientRect().top : 0;
  const oldStride = parseFloat(container.style.getPropertyValue('--paper-stride')) || pageHeight + gap;
  const stride = pageHeight ? pageHeight + gap : oldStride, overscan = Math.max(oldStride, stride);
  const visible = index => !viewport || [oldStride, stride].some(step => {
    const top = origin + index * step; return top + overscan >= viewport.top - overscan && top <= viewport.bottom + overscan;
  });
  const opacity = new Map(animate ? sheets.flatMap((sheet, index) => {
    const exiting = sheet.classList.contains('motion-sheet-exiting');
    return visible(index) && ((index >= count && !exiting) || (index < count && exiting)) ? [[sheet, getComputedStyle(sheet).opacity]] : [];
  }) : []);
  if (pageStyle) {
    const values = { '--paper-height': `${pageHeight}px`, '--paper-stride': `${pageHeight + gap}px`, '--paper-width': pageStyle.width, '--paper-radius': pageStyle.borderRadius || '4px', '--paper-shadow': pageStyle.boxShadow || 'var(--shadow-float)' };
    for (const [property, value] of Object.entries(values)) if (container.style.getPropertyValue(property) !== value) container.style.setProperty(property, value);
  }
  for (let index = 0; index < Math.max(sheets.length, count); index++) {
    let sheet = sheets[index];
    if (index >= count) {
      if (sheet.classList.contains('motion-sheet-exiting')) continue;
      sheet.classList.add('motion-sheet-exiting');
      const generation = sheet.__paperGeneration = (sheet.__paperGeneration || 0) + 1;
      const finish = () => { if (generation === sheet.__paperGeneration && sheet.classList.contains('motion-sheet-exiting')) sheet.remove(); };
      if (animate && visible(index)) motion.run(sheet, [{ opacity: opacity.get(sheet) }, { opacity: 0 }], { channel: 'paper', duration: 180, startFromCurrent: false }).finished.then(completed => { if (completed) finish(); });
      else finish();
      continue;
    }
    const reviving = sheet?.classList.contains('motion-sheet-exiting'), appearing = !sheet || reviving;
    if (!sheet) {
      sheet = document.createElement('div'); sheet.className = 'page-sheet-bg';
      const number = document.createElement('div'); number.className = 'page-number-bg'; number.textContent = String(index + 1);
      sheet.append(number); container.append(sheet);
    }
    sheet.__paperGeneration = (sheet.__paperGeneration || 0) + 1;
    if (sheet.classList.contains('motion-sheet-exiting')) sheet.classList.remove('motion-sheet-exiting');
    if (sheet.style.getPropertyValue('--paper-index') !== String(index)) sheet.style.setProperty('--paper-index', String(index));
    if (appearing && motion?.run && ((animate && visible(index)) || reviving)) motion.run(sheet, [{ opacity: opacity.get(sheet) ?? (reviving ? 1 : 0) }, { opacity: 1 }], { channel: 'paper', duration: animate && visible(index) ? 240 : 0, startFromCurrent: false });
  }
}

export function updateActivePageHighlight(editor, pageShell, measuredIndex) {
  if (!editor || editor.isDestroyed || !pageShell) return;
  const viewport = paginationPluginKey.getState(editor.state)?.viewport;
  if (viewport && (editor.state.selection.head < viewport.from || editor.state.selection.head > viewport.to)) return;
  const sheets = [...pageShell.querySelectorAll('.page-sheet-bg:not(.motion-sheet-exiting)')];
  if (!sheets.length) return;
  try {
    let page = measuredIndex;
    if (page === undefined) {
      const shell = pageShell.getBoundingClientRect();
      const y = editor.view.coordsAtPos(editor.state.selection.head).top - shell.top;
      page = Math.floor(y / (Math.round(shell.width * PAGE_RATIO) + PAGE_GAP));
    }
    const index = Math.max(0, Math.min(sheets.length - 1, page));
    const active = sheets[index];
    for (const sheet of pageShell.querySelectorAll('.page-sheet-bg.active:not(.motion-sheet-exiting)')) if (sheet !== active) sheet.classList.remove('active');
    if (!active.classList.contains('active')) active.classList.add('active');
  } catch { /* A composition can briefly leave the DOM selection ahead of the model. */ }
}

function blockLines(element, node, pos, origin) {
  let lines = [];
  const layout = writingLayout(), range = document.createRange();
  let offset = 0;
  const add = (from, rect) => {
    if (!rect.height) return;
    const last = lines.at(-1), top = rect.top - origin, bottom = rect.bottom - origin;
    if (!layout && last && top < last.bottom - 2 && bottom > last.top + 2) { last.top = Math.min(last.top, top); last.bottom = Math.max(last.bottom, bottom); }
    else lines.push({ pos: from, top, bottom, type: 'inline' });
  };
  function scan(dom) {
    if (dom.nodeType === Node.TEXT_NODE) {
      const length = dom.length, startPos = pos + 1 + offset;
      range.selectNodeContents(dom);
      let measuredBottoms;
      for (const rect of range.getClientRects()) {
        add(() => {
          const bottomAt = middle => {
            measuredBottoms ??= new Map();
            let bottom = measuredBottoms.get(middle);
            if (bottom === undefined) {
              range.setStart(dom, middle); range.setEnd(dom, Math.min(length, middle + 1));
              bottom = range.getBoundingClientRect().bottom;
              measuredBottoms.set(middle, bottom);
            }
            return bottom;
          };
          if (layout) return startPos + layout.lineStart(length, rect.top, bottomAt);
          let left = 0, right = length;
          while (left < right) {
            const middle = Math.floor((left + right) / 2);
            const bottom = bottomAt(middle);
            if (bottom <= rect.top + 2) left = middle + 1;
            else right = middle;
          }
          return startPos + left;
        }, rect);
      }
      offset += length;
    } else if (dom.nodeName === 'BR') {
      if (dom.hasAttribute('data-rust-wrap-break')) return;
      range.selectNode(dom);
      add(pos + 1 + offset, range.getBoundingClientRect());
      if (!dom.classList.contains('ProseMirror-trailingBreak')) offset++;
    } else for (const child of dom.childNodes) scan(child);
  }
  scan(element);
  if (layout && lines.some((line, index) => index > 0
    && line.top < lines[index - 1].bottom - 2 && line.bottom > lines[index - 1].top + 2)) lines = layout.merge(lines);
  if (!lines.length) {
    const rect = element.getBoundingClientRect();
    const height = Math.min(rect.height, parseFloat(getComputedStyle(element).lineHeight) || rect.height);
    lines.push({ pos: node.isTextblock ? pos + 1 : pos, top: rect.top - origin, bottom: rect.top - origin + height, type: node.isTextblock ? 'inline' : 'block', marginTop: parseFloat(getComputedStyle(element).marginTop) || 0 });
  }
  return lines;
}

function createMeasurement(view) {
  const copy = view.dom.cloneNode(true), wrapper = view.dom.parentElement.cloneNode(false), blocks = [];
  const mirrored = new WeakMap([[view.dom, copy]]), originalWalker = document.createTreeWalker(view.dom, NodeFilter.SHOW_ELEMENT), copyWalker = document.createTreeWalker(copy, NodeFilter.SHOW_ELEMENT);
  let element;
  while ((element = originalWalker.nextNode())) mirrored.set(element, copyWalker.nextNode());
  view.state.doc.descendants((node, pos) => {
    if (!node.isTextblock && !(node.isBlock && node.isAtom)) return;
    const original = view.nodeDOM(pos), element = original && mirrored.get(original);
    if (element?.nodeType === Node.ELEMENT_NODE) blocks.push({ element, node, pos });
    return false;
  });
  normalizePaginationCopy(copy, !!writingLayout());
  for (const element of copy.querySelectorAll('[style]')) if (element.style.textIndent === '0px' && view.dom.closest('.indent-paragraphs')) element.style.removeProperty('text-indent');
  return { copy, wrapper, blocks };
}

function getMeasurement(view, persistent, resizing) {
  // Pagination metadata changes every frame; only content and other decorations invalidate the hidden copy.
  const pluginStates = view.state.plugins.filter(plugin => plugin.key !== paginationPluginKey.key).map(plugin => plugin.getState(view.state));
  const appShell = view.dom.closest('.app-shell');
  const signature = [view.dom.className, view.dom.style.cssText, view.dom.parentElement.className, view.dom.parentElement.style.cssText, appShell?.className, appShell?.style.cssText, document.body.className].join('\n');
  let cached = measurementCache.get(view);
  if (cached && (cached.doc !== view.state.doc || cached.signature !== signature || cached.pluginStates.length !== pluginStates.length || cached.pluginStates.some((state, index) => state !== pluginStates[index]))) { clearMeasurement(view); cached = null; }
  if (cached) return cached;
  const measurement = createMeasurement(view);
  if (persistent) {
    const { wrapper, copy } = measurement;
    if (resizing) {
      wrapper.classList.remove('page-content'); wrapper.classList.add('pagination-measure');
      for (const element of [wrapper, copy, ...copy.querySelectorAll('[id], [data-block-id], [data-source-block-id], [data-doc-id], [data-pane-id]')]) {
        for (const attr of ['id', 'data-block-id', 'data-source-block-id', 'data-doc-id', 'data-pane-id']) element.removeAttribute(attr);
        element.classList.remove('active-block');
      }
    }
    copy.contentEditable = 'false';
    Object.assign(measurement, { doc: view.state.doc, signature, pluginStates });
    measurementCache.set(view, measurement);
  }
  return measurement;
}

function measureLines(view, pageShell, consume, editorWidth = view.dom.getBoundingClientRect().width, source, planWraps = true) {
  const resizing = document.body.classList.contains('resizing-workspace');
  const layout = !resizing && writingLayout();
  const measurement = source ?? getMeasurement(view, resizing || layout, resizing);
  const { copy, wrapper, blocks } = measurement, width = `${editorWidth}px`;
  Object.assign(copy.style, { minHeight: '0', height: 'auto' });
  Object.assign(wrapper.style, { position: 'fixed', left: '-100000px', top: '0', minHeight: '0', height: 'auto', margin: '0', padding: '0', visibility: 'hidden', pointerEvents: 'none', overflow: 'visible' });
  if (layout) wrapper.style.contain = 'layout';
  wrapper.setAttribute('aria-hidden', 'true'); wrapper.inert = true;
  if (copy.parentNode !== wrapper) wrapper.append(copy);
  const mount = () => {
    copy.style.width = wrapper.style.width = width;
    if (wrapper.parentNode !== pageShell) pageShell.append(wrapper);
  };
  mount();
  let complete = false;
  try {
    const origin = copy.getBoundingClientRect().top;
    const candidates = [];
    const lines = blocks.flatMap(block => {
      const found = blockLines(block.element, block.node, block.pos, origin);
      if (layout && planWraps && block.node.isTextblock && found.length > 1) candidates.push({
        ...block, lines: found, end: block.pos + block.node.nodeSize, top: found[0].top, bottom: found.at(-1).bottom,
      });
      return found;
    });
    const result = consume(lines, candidates.length ? {
      candidates,
      prepare({ first, last }) {
        const visible = candidates.slice(first, last);
        const missing = visible.filter(item => !Object.hasOwn(item, 'wrap'));
        if (missing.length) {
          const kernel = writingLayout();
          if (!kernel) return [];
          const detached = wrapper.parentNode !== pageShell;
          if (detached) mount();
          try {
            const top = detached ? copy.getBoundingClientRect().top : origin;
            const pass = { probes: [], pending: new Map() };
            const prepared = missing.map(item => rustParagraphWrap(kernel, item,
              item.lines ?? blockLines(item.element, item.node, item.pos, top), top, pass));
            validateWraps(pass.probes, blockLines);
            missing.forEach((item, index) => { item.wrap = prepared[index]; });
          } finally {
            if (detached) wrapper.remove();
          }
        }
        return visible.map(item => item.wrap).filter(wrap => wrap?.plan.offsets);
      },
    } : null);
    for (const item of candidates) item.lines = null;
    complete = true; return result;
  } finally {
    if (!resizing || !complete) wrapper.remove();
    if ((!layout && !resizing) || !complete) measurementCache.delete(view);
  }
}

function clearMeasurement(view) {
  measurementCache.get(view)?.wrapper.remove();
  measurementCache.delete(view);
}

function measuredPlan(view, pageShell, dimensions, calculate, live = false) {
  if (!writingLayout()) return calculate();
  if (document.body.classList.contains('resizing-workspace') || document.fonts?.status === 'loading') return calculate();
  const app = pageShell.closest('.app-shell');
  const parent = view.dom.parentElement;
  const signature = [wrapFontRevision(), document.documentElement.style.cssText, document.body.className,
    app?.className, app?.style.cssText, pageShell.className,
    parent.className, parent.style.cssText, view.dom.className, view.dom.style.cssText].join('\n');
  const states = view.state.plugins.filter(plugin => plugin.key !== paginationPluginKey.key)
    .map(plugin => plugin.getState(view.state));
  let entries = measuredPlans.get(view);
  if (!entries) measuredPlans.set(view, entries = []);
  let cached = entries.find(entry => entry.doc === view.state.doc && entry.signature === signature
    && entry.states.length === states.length && entry.states.every((state, index) => state === states[index]));
  let measurement;
  if (!cached) {
    if (!live) measurement = getMeasurement(view, true, false);
    const markup = measurement?.copy.innerHTML;
    cached = entries.find(entry => entry.signature === signature && entry.markup === markup && entry.doc.eq(view.state.doc));
    if (cached) entries.splice(entries.indexOf(cached), 1);
    else cached = { signature, markup, widths: new Map() };
    cached.doc = view.state.doc;
    cached.states = states;
    entries.unshift(cached);
    const limit = view.state.doc.content.size > 200_000 ? 1 : 3;
    if (entries.length > limit) entries.length = limit;
  }
  const key = dimensions.join('|');
  if (cached.widths.has(key)) return cached.widths.get(key);
  const plan = calculate(measurement);
  cached.widths.set(key, plan);
  if (cached.widths.size > 4) cached.widths.delete(cached.widths.keys().next().value);
  return plan;
}

function wrapViewport(view, editorBox = view.dom.getBoundingClientRect()) {
  const viewport = view.dom.closest('.editor-scroll-area')?.getBoundingClientRect();
  if (!viewport) return null;
  const overscan = Math.max(500, viewport.height * .65);
  return { top: viewport.top - editorBox.top - overscan, bottom: viewport.bottom - editorBox.top + overscan };
}

function wrapWindow(view, wraps, pageBreaks, viewport = wrapViewport(view)) {
  const layout = writingLayout();
  return layout && viewport
    ? layout.visibleWraps(wraps, pageBreaks, viewport.top, viewport.bottom)
    : { first: 0, last: wraps.length };
}

function setBreaks(view, pageBreaks, extra = [], viewport = null, wraps = null, window = null) {
  let visible = [];
  if (wraps) {
    const { first, last } = window ?? wrapWindow(view, wraps.candidates, pageBreaks);
    visible = wraps.prepare({ first, last });
    wrapWindows.set(view, { doc: view.state.doc, wraps, pageBreaks, extra, viewport, first, last });
  } else {
    wrapWindows.delete(view);
  }
  const current = paginationPluginKey.getState(view.state);
  const decorations = pageBreaks.map(item => {
    const attrs = { 'data-pagination-break': '', style: `--page-spacer-height:${item.height}px;` };
    const $pos = view.state.doc.resolve(item.pos);
    if (item.type === 'block') {
      attrs.class = 'pm-page-start-atom';
      attrs.style += `--page-original-margin:${item.marginTop || 0}px;`;
      return Decoration.node(item.pos, item.pos + $pos.nodeAfter.nodeSize, attrs);
    }
    if (!$pos.nodeAfter) {
      if ($pos.nodeBefore) {
        attrs.class = 'pm-page-end-empty';
        attrs.nodeName = 'span';
        return Decoration.inline(item.pos - $pos.nodeBefore.nodeSize, item.pos, attrs);
      }
      attrs.class = 'pm-page-start-empty';
      return Decoration.node($pos.before(), $pos.after(), attrs);
    }
    const next = $pos.nodeAfter;
    const length = next.isText ? String.fromCodePoint(next.text.codePointAt(0)).length : next.nodeSize;
    attrs.class = 'pm-page-start-inline';
    attrs.nodeName = 'span';
    return Decoration.inline(item.pos, item.pos + length, attrs);
  });
  const set = DecorationSet.create(view.state.doc, [...decorations, ...extra, ...wrapDecorations(visible, pageBreaks)]);
  if (current && current.decorations.eq(set) && current.pageBreaks.length === pageBreaks.length && current.pageBreaks.every((item, index) => item.pos === pageBreaks[index].pos && item.type === pageBreaks[index].type && Math.abs(item.height - pageBreaks[index].height) < .5)) return;
  view.dispatch(view.state.tr.setMeta(paginationPluginKey, { decorations: set, pageBreaks, viewport, rustWrapped: !!visible.length }).setMeta('addToHistory', false));
}

export function scheduleVisibleWraps(view) {
  if (!wrapWindows.has(view) || wrapFrames.has(view)) return;
  const frame = requestAnimationFrame(() => {
    wrapFrames.delete(view);
    const state = wrapWindows.get(view);
    if (view.isDestroyed || view.composing || !writingLayout() || !state || state.doc !== view.state.doc) return;
    const window = wrapWindow(view, state.wraps.candidates, state.pageBreaks);
    if (window.first === state.first && window.last === state.last) return;
    setBreaks(view, state.pageBreaks, state.extra, state.viewport, state.wraps, window);
  });
  wrapFrames.set(view, frame);
}

export function beginVisualResize(editor, pageShell) { if (editor && !editor.isDestroyed) beginViewportPagination(editor.view, pageShell); }

export function disposeVisualPagination(editor) {
  if (!editor || editor.isDestroyed) return;
  clearMeasurement(editor.view);
  measuredPlans.delete(editor.view);
  clearViewportPagination(editor.view);
  cancelAnimationFrame(wrapFrames.get(editor.view));
  wrapFrames.delete(editor.view);
  wrapWindows.delete(editor.view);
}

function pageGeometry(view, pageShell) {
  const editorBox = view.dom.getBoundingClientRect();
  const shellBox = pageShell.getBoundingClientRect();
  const computed = getComputedStyle(pageShell), pageHeight = Math.round(shellBox.width * PAGE_RATIO);
  const paddingTop = parseFloat(computed.paddingTop) || 0, paddingBottom = parseFloat(computed.paddingBottom) || 0;
  const pageStyle = { width: computed.width, borderRadius: computed.borderRadius, boxShadow: computed.boxShadow };
  const origin = editorBox.top - shellBox.top, stride = pageHeight + PAGE_GAP;
  return { editorBox, shellBox, pageHeight, paddingTop, paddingBottom, pageStyle, origin, stride };
}

function paperBackground(pageShell) {
  const existing = pageShell.querySelector('.page-sheets-bg');
  if (existing) return existing;
  const backgrounds = document.createElement('div');
  backgrounds.className = 'page-sheets-bg';
  backgrounds.setAttribute('aria-hidden', 'true');
  pageShell.prepend(backgrounds);
  return backgrounds;
}

export function paintInitialPaper(editor, pageShell) {
  const { editorBox, pageHeight, pageStyle } = pageGeometry(editor.view, pageShell);
  if (!editorBox.width) return;
  const backgrounds = paperBackground(pageShell);
  backgrounds.dataset.initialPaper = '';
  pageShell.style.minHeight = `${pageHeight}px`;
  updatePaperSheets(backgrounds, 1, { pageHeight, gap: PAGE_GAP, pageStyle });
  const number = pageShell.querySelector('.page-number');
  if (number) number.style.display = 'none';
  updateActivePageHighlight(editor, pageShell);
}

function measureCanvasPages(view, pageShell) {
  const { doc } = view.state;
  if ((view.hasFocus() && !view.state.selection.empty)
    || paginationPluginKey.getState(view.state)?.viewport || view.dom.childElementCount !== doc.childCount
    || doc.content.content.some(node => node.type.name !== 'paragraph' || node.childCount !== 1
      || !node.firstChild.isText || node.firstChild.marks.length)
    || view.dom.querySelector('p[data-rust-wrap], p :not([data-pagination-break])')) return null;
  const scroll = pageShell.closest('.editor-scroll-area');
  const previousAnchor = scroll?.style.overflowAnchor;
  const previousPriority = scroll?.style.getPropertyPriority('overflow-anchor');
  if (scroll) scroll.style.overflowAnchor = 'none';
  view.dom.setAttribute('data-canvas-measuring', '');
  try {
    const geometry = pageGeometry(view, pageShell);
    const { editorBox, shellBox, pageHeight, stride, origin, paddingTop, paddingBottom } = geometry;
    if (!editorBox.width) return null;
    const full = measuredPlan(view, pageShell, ['canvas-live', editorBox.width, origin, stride, paddingTop, paddingBottom], () => {
      const lines = [];
      doc.forEach((node, pos, index) => {
        for (const line of blockLines(view.dom.children[index], node, pos, editorBox.top)) lines.push(line);
      });
      return planPageBreaks(lines, origin, 0, { stride, pageHeight, paddingTop, paddingBottom }, { includeMargin: true });
    }, true);
    const { $head } = view.state.selection;
    let firstSheet = false;
    if ($head?.depth === 1 && $head.after() <= (full.breaks[0]?.pos ?? Infinity)) {
      try {
        const y = view.coordsAtPos($head.pos).top - shellBox.top;
        firstSheet = y >= 0 && y < pageHeight;
      } catch { /* The final page highlight resolves the live selection again. */ }
    }
    return { geometry, full, firstSheet };
  } finally {
    view.dom.removeAttribute('data-canvas-measuring');
    if (scroll) scroll.style.setProperty('overflow-anchor', previousAnchor, previousPriority);
  }
}

export function calculateVisualPages({ editor, pageShell, overlay, flexible = false, motion, canvas = false }) {
  if (!editor || editor.isDestroyed || !pageShell?.isConnected) return [];
  const view = editor.view;
  if (view.composing) return [];
  const resizing = document.body.classList.contains('resizing-workspace');
  const live = canvas && !flexible && !resizing ? measureCanvasPages(view, pageShell) : null;
  const { editorBox, shellBox, pageHeight, paddingTop, paddingBottom, pageStyle, origin, stride } =
    live?.geometry ?? pageGeometry(view, pageShell);
  if (!editorBox.width) return [];
  const backgrounds = pageShell.querySelector('.page-sheets-bg');
  const number = pageShell.querySelector('.page-number');
  if (flexible) {
    const wraps = canvas ? null : measuredPlan(view, pageShell, ['flexible', editorBox.width],
      measurement => writingLayout() ? measureLines(view, pageShell, (_, planned) => {
        if (planned) planned.prepare(wrapWindow(view, planned.candidates, []));
        return planned;
      }, editorBox.width, measurement) : null);
    if (!writingLayout()) clearMeasurement(view);
    clearViewportPagination(view);
    setBreaks(view, [], [], null, wraps); pageShell.style.minHeight = '';
    if (backgrounds) updatePaperSheets(backgrounds, 0, { motion });
    if (number) { number.textContent = '1'; number.style.display = 'block'; }
    if (overlay) overlay.style.height = '0px';
    return [{ page: 1, y: 0 }];
  }
  const rust = !resizing && writingLayout();
  const previous = paginationPluginKey.getState(view.state);
  const viewportBounds = rust && !canvas ? wrapViewport(view, editorBox) : null;
  let beforeFirstBreak;
  if (rust && !live && !previous?.viewport) {
    const { $head } = view.state.selection;
    if ($head?.depth === 1 && $head.parent.type.name === 'paragraph'
      && $head.after() <= (previous?.pageBreaks[0]?.pos ?? Infinity)) {
      try {
        const y = view.coordsAtPos($head.pos).top - shellBox.top;
        // Decorations after the cursor paragraph cannot move its caret to a different sheet.
        if (y >= 0 && y < pageHeight) beforeFirstBreak = $head.after();
      } catch { /* Fall back to the current DOM after pagination. */ }
    }
  }
  const partial = resizing ? calculateViewportPagination(view, pageShell, { pageHeight, paddingTop, paddingBottom }, blockLines) : null;
  let anchor;
  if (!partial && paginationPluginKey.getState(view.state)?.viewport) {
    const scroll = pageShell.closest('.editor-scroll-area'), bounds = scroll.getBoundingClientRect();
    const point = view.posAtCoords({ left: view.dom.getBoundingClientRect().left + 12, top: bounds.top + 15 });
    const viewport = paginationPluginKey.getState(view.state).viewport;
    if (point && point.pos >= viewport.from && point.pos <= viewport.to) anchor = { scroll, pos: point.pos, top: view.coordsAtPos(point.pos).top };
  }
  if (!resizing) clearViewportPagination(view);
  let window;
  const full = partial ? null : live?.full ?? measuredPlan(view, pageShell, [canvas ? 'canvas' : 'paper', editorBox.width, origin, stride, pageHeight, paddingTop, paddingBottom],
    measurement => measureLines(view, pageShell, (lines, wraps) => {
      const plan = planPageBreaks(lines, origin, 0, { stride, pageHeight, paddingTop, paddingBottom }, { includeMargin: true });
      if (wraps) {
        window = wrapWindow(view, wraps.candidates, plan.breaks, viewportBounds);
        wraps.prepare(window);
      }
      return { ...plan, wraps };
    }, editorBox.width, measurement, !canvas));
  if (full?.wraps && !window) {
    window = wrapWindow(view, full.wraps.candidates, full.breaks, viewportBounds);
    full.wraps.prepare(window);
  }
  const paper = backgrounds || paperBackground(pageShell);
  const count = partial ? partial.count : full.page + 1;
  pageShell.style.minHeight = `${count * pageHeight + (count - 1) * PAGE_GAP}px`;
  const initial = !backgrounds || paper.hasAttribute('data-initial-paper');
  updatePaperSheets(paper, count, { pageHeight, gap: PAGE_GAP, pageStyle, motion: initial ? null : motion });
  paper.removeAttribute('data-initial-paper');
  setBreaks(view, partial ? partial.pageBreaks : full.breaks, partial?.decorations, partial?.viewport, full?.wraps, window);
  if (anchor) {
    const behavior = anchor.scroll.style.scrollBehavior; anchor.scroll.style.scrollBehavior = 'auto';
    anchor.scroll.scrollTop += view.coordsAtPos(anchor.pos).top - anchor.top;
    anchor.scroll.style.scrollBehavior = behavior;
  }
  const firstSheet = live?.firstSheet || (full && beforeFirstBreak !== undefined && beforeFirstBreak <= (full.breaks[0]?.pos ?? Infinity));
  updateActivePageHighlight(editor, pageShell, firstSheet ? 0 : undefined);
  if (number) number.style.display = 'none';
  if (overlay) overlay.style.height = '0px';
  if (resizing && !partial && !viewportPaginationActive(view)) {
    beginViewportPagination(view, pageShell);
    if (viewportPaginationActive(view)) return calculateVisualPages({ editor, pageShell, overlay, flexible, motion });
  }
  return Array.from({ length: count }, (_, index) => ({ page: index + 1, y: index * stride }));
}
