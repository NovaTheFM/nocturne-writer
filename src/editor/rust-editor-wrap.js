import { Decoration } from '../vendor/tiptap/nocturne-tiptap.bundle.js';

let cache = new WeakMap();
let measureCanvas;
if (typeof document !== 'undefined') {
  document.fonts?.addEventListener('loadingdone', () => { cache = new WeakMap(); });
}

function textNodes(element) {
  const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const nodes = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node);
  return nodes;
}

function metrics(style) {
  return {
    font: `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`,
    kerning: style.fontKerning,
    letters: style.letterSpacing === 'normal' ? '0px' : style.letterSpacing,
    words: style.wordSpacing === 'normal' ? '0px' : style.wordSpacing,
  };
}

function measureRuns(element, text) {
  const context = (measureCanvas ??= element.ownerDocument.createElement('canvas')).getContext('2d');
  if (!context) return null;
  const runs = [];
  let activeFont;
  let from = 0;
  for (const node of textNodes(element)) {
    const style = getComputedStyle(node.parentElement);
    if (style.textTransform !== 'none' || style.fontVariantCaps !== 'normal' || style.direction !== 'ltr') return null;
    const font = metrics(style), key = Object.values(font).join('|');
    const last = runs.at(-1);
    if (last?.key === key) last.to += node.length;
    else runs.push({ from, to: from + node.length, font, key });
    from += node.length;
  }
  return {
    signature: runs.map(run => `${run.from}:${run.to}:${run.key}`).join('~'),
    width(start, end) {
      let width = 0;
      for (const run of runs) {
        if (run.from >= end) break;
        if (run.to <= start) continue;
        if (activeFont !== run.key) {
          const { font } = run;
          context.font = font.font;
          context.fontKerning = font.kerning;
          context.letterSpacing = font.letters;
          context.wordSpacing = font.words;
          activeFont = run.key;
        }
        width += context.measureText(text.slice(Math.max(start, run.from), Math.min(end, run.to))).width;
      }
      return width;
    },
  };
}

function marker(doc) {
  const br = doc.createElement('br');
  br.dataset.rustWrapBreak = '';
  br.setAttribute('aria-hidden', 'true');
  return br;
}

function prepareTrial(element, width, offsets) {
  const clone = element.cloneNode(true);
  clone.dataset.rustWrap = '';
  // Out-of-flow probes can be measured together without reflowing the measured manuscript.
  Object.assign(clone.style, { position: 'absolute', left: '0', top: '0', width, margin: '0' });
  const parts = [];
  let start = 0;
  for (const text of textNodes(clone)) {
    parts.push({ text, start, end: start + text.length });
    start += text.length;
  }
  let index = parts.length - 1;
  for (const offset of offsets.slice().reverse()) {
    while (index > 0 && parts[index].start >= offset) index--;
    const part = parts[index];
    if (!part || offset <= part.start || offset > part.end) return null;
    const next = part.text.splitText(offset - part.start);
    next.before(marker(element.ownerDocument));
  }
  return clone;
}

function matchesNativeOffsets(element, lines, offsets, origin, start) {
  if (offsets.length !== lines.length - 1) return false;
  const text = element.firstChild;
  if (text?.nodeType !== Node.TEXT_NODE || text.nextSibling) {
    return offsets.every((offset, index) => {
      const line = lines[index + 1];
      return offset === (typeof line.pos === 'function' ? line.pos() : line.pos) - start;
    });
  }
  const range = element.ownerDocument.createRange();
  const bottom = offset => {
    range.setStart(text, offset);
    range.setEnd(text, offset + 1);
    return range.getBoundingClientRect().bottom - origin;
  };
  // Verify the boundary directly instead of searching the whole line again.
  return offsets.every((offset, index) => {
    const threshold = lines[index + 1].top + 2;
    return bottom(offset) > threshold && bottom(offset - 1) <= threshold;
  });
}

export function rustParagraphWrap(layout, block, lines, origin, probes) {
  const { element, node, pos } = block;
  if (!node.isTextblock || lines.length < 2 || document.fonts?.status === 'loading') return null;
  const text = node.textContent;
  if (text !== element.textContent || text.length !== node.content.size || /[\r\n\t]/.test(text)) return null;
  const style = getComputedStyle(element);
  if (style.whiteSpace !== 'pre-wrap' || style.direction !== 'ltr' || style.hyphens === 'auto'
    || style.writingMode !== 'horizontal-tb' || !['start', 'left'].includes(style.textAlign)) return null;
  const width = parseFloat(style.width) - (style.boxSizing === 'border-box'
    ? parseFloat(style.paddingLeft) + parseFloat(style.paddingRight) + parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth)
    : 0);
  if (!(width > 0)) return null;
  const indent = parseFloat(style.textIndent) || 0;
  const measure = measureRuns(element, text);
  if (!measure) return null;
  const signature = [measure.signature, width, indent, style.overflowWrap, style.wordBreak, style.lineHeight].join('|');
  let cached = cache.get(node);
  if (cached?.signature !== signature) {
    const emergency = style.overflowWrap !== 'normal' || style.wordBreak === 'break-all' || style.wordBreak === 'break-word';
    const offsets = layout.wrap(text, width, indent, emergency, measure.width);
    const matches = matchesNativeOffsets(element, lines, offsets, origin, pos + 1);
    const clone = matches && prepareTrial(element, style.width, offsets);
    if (clone) {
      const wrap = { pos, end: pos + node.nodeSize, offsets };
      probes.push({
        element, clone, node, lines, wrap, signature,
        delta: lines[0].top + origin - element.getBoundingClientRect().top,
      });
      return wrap;
    }
    cached = { signature, offsets: null };
    cache.set(node, cached);
  }
  return cached.offsets ? { pos, end: pos + node.nodeSize, offsets: cached.offsets } : null;
}

export function validateWraps(probes, scan) {
  if (!probes.length) return;
  try {
    for (const { element, clone } of probes) element.after(clone);
    for (const { clone, node, lines, wrap, signature, delta } of probes) {
      const candidate = scan(clone, node, wrap.pos, clone.getBoundingClientRect().top);
      const matches = candidate.length === lines.length && candidate.every((line, index) => {
        const original = lines[index];
        return Math.abs(line.top - (original.top - lines[0].top + delta)) < .02
          && Math.abs((line.bottom - line.top) - (original.bottom - original.top)) < .02;
      });
      if (!matches) wrap.offsets = null;
      cache.set(node, { signature, offsets: wrap.offsets });
    }
  } finally {
    for (const { clone } of probes) clone.remove();
  }
}

export function wrapDecorations(wraps, pageBreaks) {
  if (!wraps.length) return [];
  const starts = new Set(pageBreaks.map(item => item.pos));
  return wraps.flatMap(({ pos, end, offsets }) => [
    Decoration.node(pos, end, { 'data-rust-wrap': '' }, { rustWrap: true }),
    ...offsets.map(offset => pos + 1 + offset).filter(at => !starts.has(at)).map(at =>
      Decoration.widget(at, view => marker(view.dom.ownerDocument), { key: `rust-wrap-${at}`, side: -1, ignoreSelection: true, rustWrap: true })),
  ]);
}
