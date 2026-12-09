import { visualFrames } from '../core/visual-frames.js';
import { writingInkNodes } from '../ui/writing-particles.js';
import { writingLayout } from './rust-writing-engine.js';

const INK = 'nocturne-canvas-ink';
const TEXT = /^[\u0020-\u007e\u0400-\u052f\u2010-\u203a]+$/u;
const OVERSCAN = 640;
const RASTER_PIXELS = 12_000_000;
const surfaces = new WeakMap();

function applyFont(context, style) {
  const noLigatures = style.fontFeatureSettings === '"liga" 0';
  if (style.direction !== 'ltr' || style.writingMode !== 'horizontal-tb' || style.textTransform !== 'none'
    || style.fontVariantCaps !== 'normal' || (style.fontFeatureSettings !== 'normal' && !noLigatures)
    || style.fontVariationSettings !== 'normal' || style.textShadow !== 'none'
    || !['normal', '100%'].includes(style.fontStretch)) return false;
  const letterSpacing = style.letterSpacing === 'normal' ? '0px' : style.letterSpacing;
  const wordSpacing = style.wordSpacing === 'normal' ? '0px' : style.wordSpacing;
  if ((letterSpacing !== '0px' && !('letterSpacing' in context))
    || (wordSpacing !== '0px' && !('wordSpacing' in context))
    || (noLigatures && !('textRendering' in context))) return false;
  context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  if ('textRendering' in context) context.textRendering = noLigatures ? 'optimizeSpeed' : style.textRendering;
  context.fontKerning = noLigatures && style.fontKerning === 'auto' ? 'normal' : style.fontKerning;
  if ('letterSpacing' in context) context.letterSpacing = letterSpacing;
  if ('wordSpacing' in context) context.wordSpacing = wordSpacing;
  context.direction = 'ltr';
  context.fillStyle = style.color;
  return true;
}

function lineOffsets(kernel, context, node, rects, style, range, first, last) {
  const value = node.data;
  const bottomAt = offset => {
    range.setStart(node, offset);
    range.setEnd(node, offset + 1);
    return range.getBoundingClientRect().bottom;
  };
  if (rects.length > 1 && value.length <= 16_000 && node.parentElement.childNodes.length === 1 && style.whiteSpace === 'pre-wrap'
    && ['left', 'start'].includes(style.textAlign) && !value.includes('  ')) {
    const width = parseFloat(style.width) - (style.boxSizing === 'border-box'
      ? parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)
        + parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth)
      : 0);
    const emergency = style.overflowWrap !== 'normal' || style.wordBreak !== 'normal';
    if (width > 0) {
      const offsets = [0, ...kernel.wrap(value, width, parseFloat(style.textIndent) || 0, emergency,
        (from, to) => context.measureText(value.slice(from, to)).width), value.length];
      if (offsets.length === rects.length + 1 && offsets.slice(Math.max(1, first), last + 1).every((offset, index) => {
        const rect = rects[Math.max(1, first) + index];
        if (!rect) return true;
        const threshold = rect.top + 2;
        return bottomAt(offset - 1) <= threshold && bottomAt(offset) > threshold;
      })) return index => offsets[index];
    }
  }
  return index => index === 0 ? 0 : index === rects.length ? value.length
    : kernel.lineStart(value.length, rects[index].top, bottomAt);
}

function blockRuns(kernel, context, element, { top, bottom, left, right }, range, assembling) {
  const document = element.ownerDocument, window = document.defaultView;
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const runs = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (assembling?.has(node)) return [];
    const value = node.data;
    if (!value.trim()) continue;
    if (!TEXT.test(value)) return [];
    const style = window.getComputedStyle(node.parentElement);
    if (style.textAlign === 'justify' || !applyFont(context, style)) return [];
    range.selectNodeContents(node);
    const rects = [];
    for (const rect of range.getClientRects()) {
      if (!rect.width || !rect.height) continue;
      const previous = rects.at(-1);
      // Chromium reports hanging end-of-line spaces as a separate rectangle.
      if (previous && rect.top === previous.top && rect.bottom === previous.bottom) {
        if (Math.abs(rect.left - previous.right) > .05) return [];
        previous.right = rect.right;
        previous.width = previous.right - previous.left;
      } else {
        rects.push({ left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, height: rect.height, width: rect.width });
      }
    }
    // Keep partially covered lines in the DOM if scrolling exposes them before the next paint.
    const first = rects.findIndex(rect => rect.top >= top);
    if (first < 0 || rects[first].bottom > bottom) continue;
    let last = first + 1;
    while (last < rects.length && rects[last].bottom <= bottom) last++;
    const offset = lineOffsets(kernel, context, node, rects, style, range, first, last);
    let start = offset(first);
    for (let index = first; index < last; index++) {
      const rect = rects[index];
      const end = offset(index + 1);
      const text = value.slice(start, end);
      if (rect.left >= left && rect.right <= right && text.trim()) {
        const metrics = context.measureText(text);
        const ascent = metrics.fontBoundingBoxAscent;
        if (!Number.isFinite(ascent) || Math.abs(rect.height - ascent - metrics.fontBoundingBoxDescent) > .5
          || Math.abs(rect.width - metrics.width) > .5) return [];
        runs.push({ node, style, start, end, text, x: rect.left - left, y: rect.top - top + ascent });
      }
      start = end;
    }
  }
  return runs;
}

class CanvasManuscript {
  constructor(view, pageShell) {
    this.view = view;
    this.pageShell = pageShell;
    this.document = view.dom.ownerDocument;
    this.window = this.document.defaultView;
    this.scroll = pageShell.closest('.editor-scroll-area');
    this.canvas = this.document.createElement('canvas');
    this.canvas.className = 'canvas-manuscript';
    this.canvas.setAttribute('aria-hidden', 'true');
    this.canvas.hidden = true;
    this.context = this.canvas.getContext('2d');
    this.ranges = [];
    this.onScroll = () => {
      if (this.selectionPointer != null || this.view.composing) return;
      if (!this.coversViewport()) this.schedule();
    };
    this.scroll?.addEventListener('scroll', this.onScroll, { passive: true });
    this.onPress = event => {
      if (event.button !== 0 || !event.isPrimary) return;
      this.selectionPointer = event.pointerId;
    };
    this.onRelease = event => {
      if (this.selectionPointer !== event.pointerId) return;
      this.selectionPointer = null;
      this.resume();
    };
    this.onSelection = () => {
      if (!view.hasFocus()) return;
      const selection = this.document.getSelection();
      if (selection?.isCollapsed) this.resume();
      else if (selection && !selection.isCollapsed && view.dom.contains(selection.anchorNode) && !this.canvas.hidden) this.clear();
    };
    this.onBlur = () => { this.selectionPointer = null; };
    view.dom.addEventListener('pointerdown', this.onPress, { capture: true, passive: true });
    this.document.addEventListener('pointerup', this.onRelease, { capture: true, passive: true });
    this.document.addEventListener('pointercancel', this.onRelease, { capture: true, passive: true });
    this.document.addEventListener('selectionchange', this.onSelection);
    this.window.addEventListener('blur', this.onBlur);
    this.onLoss = () => this.clear();
    this.onRestore = () => this.schedule();
    this.canvas.addEventListener('contextlost', this.onLoss);
    this.canvas.addEventListener('contextrestored', this.onRestore);
    this.document.fonts?.addEventListener('loading', this.onLoss);
  }

  schedule() {
    if (this.frame) return;
    this.frame = visualFrames.request(() => {
      this.frame = 0;
      this.paint();
    });
  }

  resume() {
    if (this.selectionPointer == null && !this.coversViewport()) this.schedule();
  }

  coversViewport() {
    const band = this.band;
    if (!band || this.view.state.doc !== this.doc || band.ratio !== (this.window.devicePixelRatio || 1)) return false;
    const scroll = this.scroll;
    if (scroll.scrollLeft !== band.scrollLeft || scroll.clientWidth !== band.clientWidth || scroll.clientHeight !== band.clientHeight) return false;
    const top = scroll.scrollTop;
    return Math.max(band.paperTop, top - band.guard) >= band.top
      && Math.min(band.paperBottom, top + band.viewportHeight + band.guard) <= band.bottom;
  }

  clear(hide = true) {
    const ink = this.window.CSS.highlights.get(INK);
    for (const range of this.ranges) ink?.delete(range);
    this.ranges.length = 0;
    if (hide) {
      this.band = null;
      this.canvas.hidden = true;
    }
  }

  hasTextOverlays() {
    for (const [name, ranges] of this.window.CSS.highlights) {
      if (name.startsWith('sentence-') || name.startsWith('search-hit') || name.startsWith('review-')) {
        for (const range of ranges) {
          if (this.view.dom.contains(range.startContainer)) return true;
        }
      }
    }
    return false;
  }

  updateTextOverlays() {
    const covered = this.hasTextOverlays();
    if (covered === this.coveredByTextOverlays) return;
    this.coveredByTextOverlays = covered;
    if (covered) this.clear();
    else this.schedule();
  }

  paint() {
    const { context, canvas, pageShell, document, view, scroll, window } = this;
    const kernel = writingLayout();
    const selection = document.getSelection();
    this.coveredByTextOverlays = this.hasTextOverlays();
    if (!kernel || !context || context.isContextLost?.() || !scroll || !pageShell.isConnected
      || view.isDestroyed || view.composing || document.fonts?.status === 'loading'
      || (view.hasFocus() && (!view.state.selection.empty || selection && !selection.isCollapsed && view.dom.contains(selection.anchorNode)))
      || this.coveredByTextOverlays || view.dom.closest('.sentence-focus-on, .lens-dialogues, .lens-descriptions')
      || document.body.classList.contains('resizing-workspace')
      || window.matchMedia('(forced-colors: active), print').matches) {
      this.clear();
      return;
    }

    const paper = pageShell.getBoundingClientRect(), viewport = scroll.getBoundingClientRect();
    const editor = view.dom.getBoundingClientRect(), ratio = window.devicePixelRatio || 1;
    const left = Math.ceil(Math.max(paper.left, viewport.left) * ratio) / ratio;
    const right = Math.min(paper.right, viewport.right);
    const visibleTop = Math.max(paper.top, viewport.top), visibleBottom = Math.min(paper.bottom, viewport.bottom);
    // CSS transforms can change the relationship between the page and canvas pixel grid.
    if (right <= left || visibleBottom <= visibleTop || !editor.width || Math.abs(paper.width - pageShell.offsetWidth) > 1) {
      this.clear();
      return;
    }
    const width = Math.ceil((right - left) * ratio);
    const available = Math.floor(RASTER_PIXELS / width) / ratio - (visibleBottom - visibleTop) - 2 / ratio;
    const overscan = Math.max(0, Math.min(OVERSCAN, available / 2));
    const top = Math.floor(Math.max(paper.top, viewport.top - overscan) * ratio) / ratio;
    const bottom = Math.min(paper.bottom, viewport.bottom + overscan);
    const height = Math.ceil((bottom - top) * ratio);
    const region = { top, bottom, left, right };
    // Use coordinates in the scrollable content so the bitmap can move with the paper.
    const origin = scroll.scrollTop - viewport.top;
    const band = {
      ratio, top: top + origin, bottom: bottom + origin, paperTop: paper.top + origin, paperBottom: paper.bottom + origin,
      viewportHeight: viewport.height, guard: Math.min(80, overscan / 3),
      scrollLeft: scroll.scrollLeft, clientWidth: scroll.clientWidth, clientHeight: scroll.clientHeight,
    };
    if (width * height > RASTER_PIXELS) {
      this.clear();
      this.band = band;
      return;
    }

    if (this.doc !== view.state.doc) {
      this.doc = view.state.doc;
      this.blocks = [];
      this.doc.descendants((node, pos) => {
        if (!node.isTextblock) return;
        this.blocks.push(pos);
        return false;
      });
    }
    const bounds = index => view.nodeDOM(this.blocks[index])?.getBoundingClientRect?.();
    let first = 0, last = this.blocks.length;
    while (first < last) {
      const middle = (first + last) >>> 1;
      if ((bounds(middle)?.bottom ?? -Infinity) <= top) first = middle + 1;
      else last = middle;
    }
    const range = document.createRange(), runs = [];
    const assembling = writingInkNodes();
    for (let index = first; index < this.blocks.length; index++) {
      const element = view.nodeDOM(this.blocks[index]);
      if (!(element instanceof window.HTMLElement)) continue;
      const box = element.getBoundingClientRect();
      if (box.top >= bottom) break;
      if (box.bottom > top && box.top < bottom && window.getComputedStyle(element).opacity === '1') {
        runs.push(...blockRuns(kernel, context, element, region, range, assembling));
      }
    }

    if (!runs.length) {
      this.clear();
      this.band = band;
      return;
    }
    const localLeft = left - paper.left - pageShell.clientLeft;
    const localTop = top - paper.top - pageShell.clientTop;
    this.clear(false);
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    Object.assign(canvas.style, {
      left: `${localLeft}px`,
      top: `${localTop}px`,
      width: `${width / ratio}px`,
      height: `${height / ratio}px`,
    });
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width / ratio, height / ratio);
    if (canvas.parentNode !== pageShell) pageShell.append(canvas);
    const ink = window.CSS.highlights.get(INK) ?? new window.Highlight();
    let previousStyle;
    for (const { node, style, start, end, text, x, y } of runs) {
      if (style !== previousStyle) {
        applyFont(context, style);
        previousStyle = style;
      }
      context.fillText(text, x, y);
      const hidden = document.createRange();
      hidden.setStart(node, start);
      hidden.setEnd(node, end);
      this.ranges.push(hidden);
      ink.add(hidden);
    }
    window.CSS.highlights.set(INK, ink);
    canvas.hidden = false;
    this.band = band;
  }

  destroy() {
    this.clear();
    visualFrames.cancel(this.frame);
    this.scroll?.removeEventListener('scroll', this.onScroll);
    this.view.dom.removeEventListener('pointerdown', this.onPress, true);
    this.document.removeEventListener('pointerup', this.onRelease, true);
    this.document.removeEventListener('pointercancel', this.onRelease, true);
    this.document.removeEventListener('selectionchange', this.onSelection);
    this.window.removeEventListener('blur', this.onBlur);
    this.document.fonts?.removeEventListener('loading', this.onLoss);
    this.canvas.remove();
  }
}

export function canvasManuscriptAvailable(view) {
  const window = view.dom.ownerDocument.defaultView;
  return !!(window.CSS?.highlights && window.Highlight);
}

export function refreshCanvasManuscript(view, pageShell, enabled) {
  const current = surfaces.get(view);
  if (!enabled || !writingLayout()) {
    current?.destroy();
    surfaces.delete(view);
    return;
  }
  if (!canvasManuscriptAvailable(view)) return;
  const surface = current ?? new CanvasManuscript(view, pageShell);
  surfaces.set(view, surface);
  surface.paint();
}

export function suspendCanvasManuscript(view) {
  surfaces.get(view)?.clear();
}

export function resumeCanvasManuscript(view) {
  surfaces.get(view)?.resume();
}

export function scheduleCanvasManuscript(view) {
  surfaces.get(view)?.schedule();
}

export function syncCanvasTextOverlays(view) {
  surfaces.get(view)?.updateTextOverlays();
}
