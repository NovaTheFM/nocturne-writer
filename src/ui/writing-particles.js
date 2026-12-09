import { visualFrames } from '../core/visual-frames.js';
import { createInkParticleWave, inkParticleTargets, inkParticleVariation, paintInkParticle } from './ink-particles.js';

const assemblyDuration = 220;
const shatterDuration = 320;
const spacing = 18;
const density = 2;
const glyphLimit = 16;
const segmenter = typeof Intl.Segmenter === 'function' && new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const glyphs = new Map();
const active = new Set();
const shatters = new Set();
const inkGroups = new Map();
let pending = [];
let staged = [];
let mask, sketch, frame, seed = 0;
let inkSheet, nextInkGroup = 0;

function inkHighlight(color) {
  if (inkGroups.has(color)) return inkGroups.get(color).highlight;
  if (!inkSheet) {
    const style = document.createElement('style');
    document.head.append(style);
    inkSheet = style.sheet;
    if (!inkSheet) { style.remove(); return null; }
  }
  if (inkGroups.size >= glyphLimit) {
    const previous = [...inkGroups].find(([, group]) => !group.highlight.size);
    if (!previous) return null;
    const [previousColor, { name }] = previous;
    const index = [...inkSheet.cssRules].findIndex(rule => rule.selectorText === `::highlight(${name})`);
    if (index >= 0) inkSheet.deleteRule(index);
    CSS.highlights.delete(name);
    inkGroups.delete(previousColor);
  }
  const name = `nocturne-writing-ink-${++nextInkGroup}`;
  const highlight = new Highlight();
  highlight.priority = 10;
  inkSheet.insertRule(`::highlight(${name}) { color: color-mix(in srgb, ${color} var(--writing-ink-opacity, 76%), transparent); }`);
  CSS.highlights.set(name, highlight);
  inkGroups.set(color, { name, highlight });
  return highlight;
}

export function writingInkNodes() {
  let nodes;
  for (const { highlight } of inkGroups.values()) {
    for (const range of highlight) (nodes ??= new Set()).add(range.startContainer);
  }
  return nodes;
}

function sampleGlyph(character, font, rect) {
  const key = JSON.stringify([character, font, rect.width, rect.height]);
  if (glyphs.has(key)) return glyphs.get(key);
  mask ??= document.createElement('canvas');
  sketch ??= mask.getContext('2d', { willReadFrequently: true });
  if (!sketch) return null;

  sketch.font = font;
  const metrics = sketch.measureText(character);
  const width = Math.ceil(Math.max(rect.width, metrics.width, metrics.actualBoundingBoxRight) + 2 * spacing);
  const height = Math.ceil(rect.height + 2 * spacing);
  if (width > 192 || height > 192) return null;
  const { fontBoundingBoxAscent: ascent, fontBoundingBoxDescent: descent } = metrics;
  const baseline = spacing + (Number.isFinite(ascent + descent) ? (rect.height + ascent - descent) / 2 : rect.height * .8);
  mask.width = width * density;
  mask.height = height * density;
  sketch.setTransform(density, 0, 0, density, 0, 0);
  sketch.font = font;
  sketch.fillText(character, spacing, baseline);
  const { data } = sketch.getImageData(0, 0, mask.width, mask.height);
  const points = inkParticleTargets(data, mask.width, mask.height).map(([x, y]) => ({
    x: x / density, y: y / density,
    fraction: Math.max(0, Math.min(1, (x / density - spacing) / rect.width)),
  }));
  if (!points.length) return null;
  if (glyphs.size >= 96) glyphs.delete(glyphs.keys().next().value);
  const glyph = { width, height, baseline, points };
  glyphs.set(key, glyph);
  return glyph;
}

function pageOrigin(shell) {
  const { left, top, width } = shell.getBoundingClientRect();
  return { left: left + shell.clientLeft, top: top + shell.clientTop, width };
}

function glyphStyle(node) {
  const style = getComputedStyle(node.parentElement);
  const font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  const themeAccent = style.getPropertyValue('--accent').trim() || '#d8bdff';
  const tint = `color-mix(in srgb, ${themeAccent} 55%, ${style.color})`;
  return { font, accent: CSS.supports('color', tint) ? tint : themeAccent, ink: style.color };
}

function createOverlay(glyph) {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (!context) return null;
  const ratio = Math.min(window.devicePixelRatio || 1, density);
  canvas.width = Math.ceil(glyph.width * ratio);
  canvas.height = Math.ceil(glyph.height * ratio);
  canvas.style.width = `${glyph.width}px`;
  canvas.style.height = `${glyph.height}px`;
  canvas.className = 'writing-particle-letter';
  canvas.setAttribute('aria-hidden', 'true');
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  return { canvas, context };
}

function place(letter, rect, page) {
  const left = `${rect.left - page.left - spacing}px`;
  const top = `${rect.top - page.top - spacing}px`;
  if (letter.canvas.style.left !== left) letter.canvas.style.left = left;
  if (letter.canvas.style.top !== top) letter.canvas.style.top = top;
}

function release(letter) {
  letter.highlight.delete(letter.rasterRange);
  letter.canvas?.remove();
  active.delete(letter);
  letter.onFinish?.();
}

function removeShatter(shatter) {
  shatter.canvas.remove();
  shatters.delete(shatter);
}

function paintShatters(time) {
  for (const shatter of shatters) {
    const { canvas, context, glyph, dots, accent, startTime } = shatter;
    const progress = Math.max(0, (time - startTime) / shatterDuration);
    if (progress >= 1 || !canvas.isConnected || context.isContextLost?.()) {
      removeShatter(shatter);
      continue;
    }
    const travel = 1 - (1 - progress) ** 1.6;
    const opacity = (1 - progress) ** 1.65;
    const fall = 8 * progress * progress;
    context.clearRect(0, 0, glyph.width, glyph.height);
    context.fillStyle = accent;
    for (const dot of dots) {
      context.globalAlpha = dot.brightness * opacity;
      context.beginPath();
      context.arc(dot.x + dot.dx * travel, dot.y + dot.dy * travel + fall, dot.radius * (1 - .4 * progress), 0, Math.PI * 2);
      context.fill();
    }
  }
}

function prepareAssembly(letter, rect) {
  const { font, accent, ink } = glyphStyle(letter.node);
  const glyph = sampleGlyph(letter.character, font, rect);
  if (!glyph) return null;
  if (!glyph.stencil) {
    const stencil = document.createElement('canvas');
    stencil.width = glyph.width * density;
    stencil.height = glyph.height * density;
    const context = stencil.getContext('2d');
    if (!context) return null;
    context.scale(density, density);
    context.font = font;
    context.fillText(letter.character, spacing, glyph.baseline);
    glyph.stencil = stencil;
  }
  const overlay = createOverlay(glyph);
  if (!overlay) return null;
  const wave = createInkParticleWave(glyph.points, 0, letter.seed).map(dot => ({
    ...dot, drift: dot.drift * .44, lift: dot.lift * .47, curve: dot.curve * .52,
  }));
  return Object.assign(letter, overlay, { glyph, wave, accent, ink });
}

function paintAssembly({ context, glyph, wave, ink, accent }, progress) {
  const time = progress * 2.38;
  context.clearRect(0, 0, glyph.width, glyph.height);
  context.fillStyle = ink;
  let deposited = false;
  for (const dot of wave) {
    const contact = Math.max(0, Math.min(1, (time - dot.start - dot.span * .82) / .33));
    dot.settled = contact * contact * (3 - 2 * contact);
    if (!dot.settled) continue;
    deposited = true;
    context.globalAlpha = dot.settled * .89;
    context.beginPath();
    context.arc(dot.x, dot.y, .7 + 2.45 * dot.settled, 0, Math.PI * 2);
    context.fill();
  }
  // Only the contacted parts of the glyph gain ink as the particles settle.
  if (deposited) {
    context.globalAlpha = 1;
    context.globalCompositeOperation = 'destination-in';
    context.drawImage(glyph.stencil, 0, 0, glyph.width, glyph.height);
    context.globalCompositeOperation = 'source-over';
  }
  context.fillStyle = accent;
  for (const dot of wave) paintInkParticle(context, dot, time, 1 - dot.settled);
}

function paint(time) {
  frame = null;
  const ready = staged;
  // Let the native letter paint before sampling its contour for the effect.
  staged = pending;
  pending = [];
  const draws = [];
  const pages = new Map();
  const expired = [];
  for (const letter of [...active, ...ready]) {
    const { node, character, start, end, shell, context } = letter;
    const progress = Math.max(0, (time - letter.startTime) / assemblyDuration);
    if (progress >= 1 || !shell.contains(node) || node.data.slice(start, end) !== character || context?.isContextLost?.()) {
      expired.push(letter);
      continue;
    }
    const range = letter.range ??= document.createRange();
    range.setStart(node, start);
    range.setEnd(node, end);
    if (!pages.has(shell)) pages.set(shell, pageOrigin(shell));
    const page = pages.get(shell);
    const rect = range.getBoundingClientRect();
    if (!rect.width || !rect.height || (!context && Math.abs(page.width - shell.offsetWidth) > 1)) {
      expired.push(letter);
      continue;
    }
    const effect = context ? letter : prepareAssembly(letter, rect);
    if (effect) draws.push({ letter: effect, rect, page, progress });
    else expired.push(letter);
  }
  expired.forEach(release);
  for (const { letter, rect, page, progress } of draws) {
    place(letter, rect, page);
    if (!active.has(letter)) {
      if (active.size >= glyphLimit) release(active.values().next().value);
      letter.shell.append(letter.canvas);
      active.add(letter);
    }
    paintAssembly(letter, progress);
  }
  paintShatters(time);
  if (staged.length || active.size || shatters.size) frame = visualFrames.request(paint);
}

export function clearWritingParticles() {
  visualFrames.cancel(frame);
  frame = null;
  pending.forEach(release);
  staged.forEach(release);
  pending.length = 0;
  staged.length = 0;
  active.forEach(release);
  shatters.forEach(removeShatter);
}

export function playWritingParticles(editable, text, onFinish) {
  if (!text || text.length > 96 || !text.trim() || !segmenter || !window.CSS?.highlights
    || !window.Highlight || !window.StaticRange || !CSS.supports('color', 'color-mix(in srgb, currentColor 76%, transparent)')) return false;
  const selection = document.getSelection();
  const node = selection?.anchorNode;
  if (!selection?.isCollapsed || node?.nodeType !== Node.TEXT_NODE || !editable.contains(node) || !node.parentElement.isContentEditable) return false;
  const end = selection.anchorOffset;
  const start = end - text.length;
  if (start < 0 || node.data.slice(start, end) !== text) return false;
  const shell = editable.closest('.visual-page-shell, .page');
  if (!shell) return false;
  const highlight = inkHighlight(getComputedStyle(node.parentElement).color);
  if (!highlight) return false;
  const now = performance.now();
  let added = false;
  for (const { segment: character, index } of [...segmenter.segment(text)].slice(-6)) {
    if (!character.trim()) continue;
    const from = start + index;
    const to = from + character.length;
    if ([...active, ...pending, ...staged].some(letter => letter.node === node && letter.start === from && letter.end === to)) continue;
    const rasterRange = new StaticRange({ startContainer: node, startOffset: from, endContainer: node, endOffset: to });
    highlight.add(rasterRange);
    pending.push({ node, start: from, end: to, character, shell, startTime: now, seed: ++seed, highlight, rasterRange, onFinish });
    added = true;
  }
  if (!added) return false;
  if (pending.length > glyphLimit) pending.splice(0, pending.length - glyphLimit).forEach(release);
  frame ??= visualFrames.request(paint);
  return true;
}

function startShatter(shell, page, letters) {
  const startTime = performance.now();
  for (const { character, rect, font, accent, node, before } of letters) {
    if (node.isConnected && node.data === before) continue;
    const glyph = sampleGlyph(character, font, rect);
    if (!glyph) continue;
    const overlay = createOverlay(glyph);
    if (!overlay) continue;
    const centerX = spacing + rect.width / 2;
    const centerY = spacing + rect.height / 2;
    const first = ++seed;
    const dots = glyph.points.map((point, index) => {
      const id = first + index;
      const angle = Math.atan2(point.y - centerY, point.x - centerX) + (inkParticleVariation(id, 63) - .5) * 1.8;
      const speed = 4 + inkParticleVariation(id, 64) * 8;
      return { x: point.x, y: point.y, dx: Math.cos(angle) * speed, dy: Math.sin(angle) * speed - 2,
        radius: .45 + inkParticleVariation(id, 65) * .46, brightness: .52 + inkParticleVariation(id, 66) * .41 };
    });
    const shatter = { ...overlay, glyph, dots, accent, startTime };
    shatter.canvas.classList.add('writing-particle-shatter');
    place(shatter, rect, page);
    if (shatters.size >= glyphLimit) removeShatter(shatters.values().next().value);
    shell.append(shatter.canvas);
    shatters.add(shatter);
  }
  if (shatters.size) frame ??= visualFrames.request(paint);
}

export function captureWritingShatter(editable, targetRange, backward) {
  const selection = document.getSelection();
  const source = targetRange ?? (selection?.rangeCount ? selection.getRangeAt(0) : null);
  if (!segmenter || !source || !editable.contains(source.startContainer) || !editable.contains(source.endContainer)) return;
  const shell = editable.closest('.visual-page-shell, .page');
  if (!shell) return;
  const page = pageOrigin(shell);
  if (Math.abs(page.width - shell.offsetWidth) > 1) return;

  const range = document.createRange();
  range.setStart(source.startContainer, source.startOffset);
  range.setEnd(source.endContainer, source.endOffset);
  if (range.collapsed) {
    const node = range.startContainer;
    if (node.nodeType !== Node.TEXT_NODE) return;
    const offset = range.startOffset;
    const adjacent = segmenter.segment(node.data).containing(backward ? offset - 1 : offset);
    if (!adjacent) return;
    range.setStart(node, backward ? adjacent.index : offset);
    range.setEnd(node, backward ? offset : adjacent.index + adjacent.segment.length);
  }

  const walker = document.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_TEXT);
  const first = range.startContainer;
  walker.currentNode = first.childNodes[range.startOffset] ?? first;
  const glyphRange = document.createRange();
  const letters = [];
  const viewport = shell.closest('.editor-scroll-area')?.getBoundingClientRect();
  let visited = 0;
  for (let node = walker.currentNode.nodeType === Node.TEXT_NODE ? walker.currentNode : walker.nextNode();
    node && letters.length < glyphLimit && visited < 64; node = walker.nextNode(), visited++) {
    if (!range.intersectsNode(node)) continue;
    const before = node.data;
    const start = node === range.startContainer ? range.startOffset : 0;
    const end = node === range.endContainer ? range.endOffset : before.length;
    const { font, accent } = glyphStyle(node);
    for (const { segment: character, index } of segmenter.segment(before.slice(start, Math.min(end, start + 128)))) {
      if (!character.trim()) continue;
      glyphRange.setStart(node, start + index);
      glyphRange.setEnd(node, start + index + character.length);
      const rect = glyphRange.getBoundingClientRect();
      if (!rect.width || !rect.height || (viewport && (rect.bottom <= viewport.top || rect.top >= viewport.bottom))) continue;
      letters.push({ character, rect, font, accent, node, before });
      if (letters.length === glyphLimit) break;
    }
  }
  if (letters.length) return () => { if (editable.isConnected) startShatter(shell, page, letters); };
}
