import { visualFrames } from '../core/visual-frames.js';
import { createInkParticleWave, inkParticleTargets, inkParticleVariation, paintInkParticleWave } from './ink-particles.js';

const writingInkHighlight = 'nocturne-writing-particles';
const assemblyDuration = 156;
const revealStart = 26;
const shatterDuration = 320;
const spacing = 18;
const density = 2;
const glyphLimit = 16;
const segmenter = typeof Intl.Segmenter === 'function' && new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const glyphs = new Map();
const active = new Set();
const shatters = new Set();
let pending = [];
let mask, sketch, frame, seed = 0;

export function writingInkNodes() {
  const ranges = CSS.highlights.get(writingInkHighlight);
  return ranges?.size ? new Set([...ranges].map(range => range.startContainer)) : null;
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
  const overlay = createOverlay(glyph);
  if (!overlay) return null;
  overlay.context.font = font;
  const wave = createInkParticleWave(glyph.points, 0, letter.seed);
  const first = Math.min(...wave.map(dot => dot.start));
  for (const dot of wave) {
    dot.start = (dot.start - first) * .52 - .12;
    dot.span *= .73;
    dot.drift *= .44;
    dot.lift *= .47;
    dot.curve *= .52;
  }
  return Object.assign(letter, overlay, { glyph, wave, accent, ink });
}

function paintAssembly({ context, glyph, wave, ink, accent, character }, elapsed) {
  const reveal = Math.max(0, (elapsed - revealStart) / (assemblyDuration - revealStart));
  const solid = reveal * (3 - 2 * Math.sqrt(reveal));
  context.clearRect(0, 0, glyph.width, glyph.height);
  context.fillStyle = accent;
  paintInkParticleWave(context, wave, elapsed * 2.38 / assemblyDuration, 1 - solid);
  if (solid > 0) {
    context.globalAlpha = solid;
    context.fillStyle = ink;
    context.fillText(character, spacing, glyph.baseline);
  }
}

function paint(time) {
  frame = null;
  const ready = pending;
  pending = [];
  const draws = [];
  const pages = new Map();
  const expired = [];
  for (const letter of [...active, ...ready]) {
    const { node, character, start, end, shell, context } = letter;
    const elapsed = Math.max(0, time - letter.startTime);
    if (elapsed >= assemblyDuration || !shell.contains(node) || node.data.slice(start, end) !== character || context?.isContextLost?.()) {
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
    if (effect) draws.push({ letter: effect, rect, page, elapsed });
    else expired.push(letter);
  }
  expired.forEach(release);
  for (const { letter, rect, page, elapsed } of draws) {
    place(letter, rect, page);
    if (!active.has(letter)) {
      if (active.size >= glyphLimit) release(active.values().next().value);
      letter.shell.append(letter.canvas);
      active.add(letter);
    }
    paintAssembly(letter, elapsed);
  }
  paintShatters(time);
  if (active.size || shatters.size) frame = visualFrames.request(paint);
}

export function clearWritingParticles() {
  visualFrames.cancel(frame);
  frame = null;
  pending.forEach(release);
  pending.length = 0;
  active.forEach(release);
  shatters.forEach(removeShatter);
}

export function playWritingParticles(editable, text, onFinish) {
  if (!text || text.length > 96 || !text.trim() || !segmenter || !window.CSS?.highlights
    || !window.Highlight || !window.StaticRange) return false;
  const selection = document.getSelection();
  const node = selection?.anchorNode;
  if (!selection?.isCollapsed || node?.nodeType !== Node.TEXT_NODE || !editable.contains(node) || !node.parentElement.isContentEditable) return false;
  const end = selection.anchorOffset;
  const start = end - text.length;
  if (start < 0 || node.data.slice(start, end) !== text) return false;
  const shell = editable.closest('.visual-page-shell, .page');
  if (!shell) return false;
  const registered = CSS.highlights.get(writingInkHighlight);
  const highlight = registered ?? new Highlight();
  highlight.priority = 10;
  const now = performance.now();
  let added = 0;
  for (const { segment: character, index } of [...segmenter.segment(text)].slice(-6)) {
    if (!character.trim()) continue;
    const from = start + index;
    const to = from + character.length;
    if ([...active, ...pending].some(letter => letter.node === node && letter.start === from && letter.end === to)) continue;
    const rasterRange = new StaticRange({ startContainer: node, startOffset: from, endContainer: node, endOffset: to });
    highlight.add(rasterRange);
    pending.push({ node, start: from, end: to, character, shell, startTime: now + added * 6, seed: ++seed, highlight, rasterRange, onFinish });
    added++;
  }
  if (!added) return false;
  if (!registered) CSS.highlights.set(writingInkHighlight, highlight);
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
