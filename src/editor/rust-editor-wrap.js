import { Decoration } from '../vendor/tiptap/nocturne-tiptap.bundle.js';

let cache = new WeakMap();
const sharedPlans = new Map();
const calibratedStyles = new Set();
let sharedUnits = 0;
let measureCanvas, activeFont;
let fontRevision = 0;
if (typeof document !== 'undefined') {
  document.fonts?.addEventListener('loadingdone', () => {
    cache = new WeakMap();
    sharedPlans.clear();
    calibratedStyles.clear();
    sharedUnits = 0;
    fontRevision++;
  });
}

export function wrapFontRevision() { return fontRevision; }

function remember(node, signature, plan, key) {
  let entries = cache.get(node);
  if (!entries) cache.set(node, entries = new Map());
  entries.set(signature, plan);
  if (entries.size > 4) entries.delete(entries.keys().next().value);
  if (!key || sharedPlans.has(key)) return;
  sharedPlans.set(key, plan);
  sharedUnits += key.length;
  while (sharedUnits > 200_000 || sharedPlans.size > 512) {
    const oldest = sharedPlans.keys().next().value;
    sharedPlans.delete(oldest);
    sharedUnits -= oldest.length;
  }
}

function textParts(element) {
  const parts = [], hardBreaks = new Set();
  let offset = 0;
  const scan = node => {
    if (node.nodeType === Node.TEXT_NODE) {
      parts.push({ node, start: offset, end: offset + node.length });
      offset += node.length;
    } else if (node.nodeName === 'BR') {
      if (!node.classList.contains('ProseMirror-trailingBreak') && !node.hasAttribute('data-rust-wrap-break')) hardBreaks.add(++offset);
    } else {
      for (const child of node.childNodes) scan(child);
    }
  };
  scan(element);
  return { parts, hardBreaks, length: offset };
}

function metrics(style) {
  return {
    font: `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`,
    kerning: style.fontKerning,
    letters: style.letterSpacing === 'normal' ? '0px' : style.letterSpacing,
    words: style.wordSpacing === 'normal' ? '0px' : style.wordSpacing,
    direction: style.direction,
  };
}

function measureRuns(element, text, elementStyle, parts) {
  const context = (measureCanvas ??= element.ownerDocument.createElement('canvas')).getContext('2d');
  if (!context) return null;
  const runs = [];
  for (const { node, start, end } of parts) {
    const style = node.parentElement === element ? elementStyle : getComputedStyle(node.parentElement);
    if (style.textTransform !== 'none' || style.fontVariantCaps !== 'normal') return null;
    const font = metrics(style), key = Object.values(font).join('|');
    const last = runs.at(-1);
    if (last?.key === key && last.to === start) last.to = end;
    else runs.push({ from: start, to: end, font, key });
  }
  return {
    signature: runs.map(run => `${run.from}:${run.to}:${run.key}`).join('~'),
    singleFont: runs.length === 1 ? runs[0].key : null,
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
          context.direction = font.direction;
          activeFont = run.key;
        }
        width += context.measureText(text.slice(Math.max(start, run.from), Math.min(end, run.to))).width;
      }
      return width;
    },
  };
}

function marker(doc, soft = false) {
  const boundary = doc.createElement(soft ? 'wbr' : 'br');
  boundary.dataset.rustWrapBreak = '';
  boundary.setAttribute('aria-hidden', 'true');
  return boundary;
}

function prepareTrial(element, width, offsets, soft) {
  const clone = element.cloneNode(true);
  clone.dataset.rustWrap = soft ? 'soft' : '';
  // Out-of-flow probes can be measured together without reflowing the measured manuscript.
  Object.assign(clone.style, { position: 'absolute', left: '0', top: '0', width, margin: '0' });
  if (soft) {
    const text = clone.textContent;
    clone.replaceChildren();
    let start = 0;
    for (const end of [...offsets, text.length]) {
      if (start) clone.append(marker(clone.ownerDocument, true));
      const run = clone.ownerDocument.createElement('span');
      run.dataset.rustWrapRun = '';
      run.textContent = text.slice(start, end);
      clone.append(run);
      start = end;
    }
    return clone;
  }
  const { parts } = textParts(clone);
  let index = parts.length - 1;
  for (const offset of offsets.slice().reverse()) {
    while (index > 0 && parts[index].start >= offset) index--;
    const part = parts[index];
    if (!part || offset <= part.start || offset > part.end) return null;
    const next = part.node.splitText(offset - part.start);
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

function inkBounds(element) {
  const { parts } = textParts(element);
  const range = element.ownerDocument.createRange(), box = element.getBoundingClientRect(), bounds = [];
  for (const { node } of parts) {
    range.selectNodeContents(node);
    for (const rect of range.getClientRects()) {
      if (!rect.height) continue;
      bounds.push([rect.top - box.top, rect.left - box.left, rect.right - box.left]);
    }
  }
  return bounds.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
}

function justificationSamples(text, offsets) {
  const samples = [];
  let start = 0;
  for (const end of [...offsets, text.length]) {
    const glyphs = [];
    for (let offset = start; offset < end; offset++) {
      if (text[offset] !== ' ') glyphs.push(offset);
    }
    for (const index of [0, Math.floor(glyphs.length / 2), glyphs.length - 1]) {
      if (glyphs[index] !== undefined) samples.push(glyphs[index]);
    }
    start = end;
  }
  return samples;
}

function sampleGlyphs(element, samples) {
  const { parts } = textParts(element);
  const range = element.ownerDocument.createRange(), box = element.getBoundingClientRect();
  let part = 0;
  return samples.map(offset => {
    while (part + 1 < parts.length && parts[part].end <= offset) part++;
    const { node, start } = parts[part];
    range.setStart(node, offset - start);
    range.setEnd(node, offset - start + 1);
    const rect = range.getBoundingClientRect();
    return [rect.top - box.top, rect.left - box.left, rect.right - box.left];
  });
}

export function rustParagraphWrap(layout, block, lines, origin, pass) {
  const { element, node, pos } = block;
  if (!node.isTextblock || lines.length < 2 || document.fonts?.status === 'loading') return null;
  const { parts, hardBreaks, length } = textParts(element);
  const nativeText = node.textContent;
  const text = hardBreaks.size ? node.textBetween(0, node.content.size, null, '\n') : nativeText;
  if (nativeText !== element.textContent || length !== text.length || length !== node.content.size || /[\r\t\u00ad]/.test(text)) return null;
  if (hardBreaks.size && [...hardBreaks].some(offset => text[offset - 1] !== '\n')) return null;
  const style = getComputedStyle(element);
  const soft = style.textAlign === 'justify';
  if (style.whiteSpace !== 'pre-wrap' || style.hyphens === 'auto'
    || style.writingMode !== 'horizontal-tb' || (!soft && !['start', 'end', 'left', 'right', 'center'].includes(style.textAlign))) return null;
  const oneText = element.childNodes.length === 1 && element.firstChild.nodeType === Node.TEXT_NODE;
  const basicText = /^[\u0020-\u007e\u0400-\u04ff]+$/u.test(text);
  if (soft && (!oneText || !basicText || style.direction !== 'ltr' || / {2}/.test(text))) return null;
  const width = parseFloat(style.width) - (style.boxSizing === 'border-box'
    ? parseFloat(style.paddingLeft) + parseFloat(style.paddingRight) + parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth)
    : 0);
  if (!(width > 0)) return null;
  const indent = parseFloat(style.textIndent) || 0;
  const measure = measureRuns(element, text, style, parts);
  if (!measure) return null;
  const typography = [indent, style.overflowWrap, style.wordBreak, style.lineHeight, style.fontStretch,
    style.fontFeatureSettings, style.fontVariationSettings, style.textAlign, style.direction, style.hyphens].join('|');
  const signature = [measure.signature, width, typography].join('|');
  const simple = oneText && style.direction === 'ltr' && ['start', 'left'].includes(style.textAlign) && measure.singleFont && basicText;
  const key = (simple || soft) && text.length <= 16000 ? `${signature}\n${text}` : null;
  let plan = cache.get(node)?.get(signature) ?? (key ? (sharedPlans.get(key) ?? pass.pending.get(key)) : null);
  const extent = { pos, end: pos + node.nodeSize, top: lines[0].top, bottom: lines.at(-1).bottom };
  if (plan) return plan.offsets?.length && plan.lineCount === lines.length ? { ...extent, plan } : null;

  const emergency = style.overflowWrap !== 'normal' || style.wordBreak === 'break-all' || style.wordBreak === 'break-word';
  const boundaries = layout.wrap(text, width, indent, emergency, measure.width);
  if (!matchesNativeOffsets(element, lines, boundaries, origin, pos + 1)) {
    remember(node, signature, { offsets: null }, key);
    return null;
  }
  const offsets = boundaries.filter(offset => !hardBreaks.has(offset));
  if (!offsets.length) {
    remember(node, signature, { offsets: null }, key);
    return null;
  }
  plan = { offsets, lineCount: lines.length, soft };
  const wrap = { ...extent, plan };
  const calibration = simple && offsets.every(offset => text[offset - 1] === ' ' && text[offset] !== ' ')
    ? `${measure.singleFont}|${typography}` : null;
  if (calibration && calibratedStyles.has(calibration)) {
    remember(node, signature, plan, key);
    return wrap;
  }
  const clone = prepareTrial(element, style.width, offsets, soft);
  if (!clone) return null;
  if (key) pass.pending.set(key, plan);
  const samples = soft ? justificationSamples(text, offsets) : null;
  pass.probes.push({
    element, clone, node, lines, wrap, signature, key, calibration,
    samples, ink: simple ? null : samples ? sampleGlyphs(element, samples) : inkBounds(element),
    delta: lines[0].top + origin - element.getBoundingClientRect().top,
  });
  return wrap;
}

export function validateWraps(probes, scan) {
  if (!probes.length) return;
  try {
    for (const { element, clone } of probes) element.after(clone);
    for (const { clone, node, lines, wrap, signature, key, calibration, delta, ink, samples } of probes) {
      const candidate = scan(clone, node, wrap.pos, clone.getBoundingClientRect().top);
      let matches = candidate.length === lines.length && candidate.every((line, index) => {
        const original = lines[index];
        return Math.abs(line.top - (original.top - lines[0].top + delta)) < .02
          && Math.abs((line.bottom - line.top) - (original.bottom - original.top)) < .02;
      });
      if (matches && ink) {
        const trialInk = samples ? sampleGlyphs(clone, samples) : inkBounds(clone);
        matches = trialInk.length === ink.length && trialInk.every((rect, index) =>
          rect.every((distance, axis) => Math.abs(distance - ink[index][axis]) < .02));
      }
      if (!matches) wrap.plan.offsets = null;
      else if (calibration) {
        if (calibratedStyles.size >= 64) calibratedStyles.delete(calibratedStyles.values().next().value);
        calibratedStyles.add(calibration);
      }
      remember(node, signature, wrap.plan, key);
    }
  } finally {
    for (const { clone } of probes) clone.remove();
  }
}

export function wrapDecorations(wraps, pageBreaks) {
  if (!wraps.length) return [];
  const starts = new Set(pageBreaks.map(item => item.pos));
  return wraps.flatMap(({ pos, end, plan }) => {
    const offsets = plan.offsets.map(offset => pos + 1 + offset);
    const decorations = [Decoration.node(pos, end, { 'data-rust-wrap': plan.soft ? 'soft' : '' }, { rustWrap: true })];
    if (plan.soft) {
      let start = pos + 1;
      for (const until of [...offsets, end - 1]) {
        decorations.push(Decoration.inline(start, until, { nodeName: 'span', 'data-rust-wrap-run': '' }, { rustWrap: true }));
        start = until;
      }
    }
    for (const at of offsets) {
      if (starts.has(at)) continue;
      decorations.push(Decoration.widget(at, view => marker(view.dom.ownerDocument, plan.soft), {
        key: `rust-wrap-${plan.soft ? 'soft-' : ''}${at}`, side: -1, ignoreSelection: true, rustWrap: true,
      }));
    }
    return decorations;
  });
}
