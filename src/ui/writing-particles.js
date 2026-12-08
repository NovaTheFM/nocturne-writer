import { visualFrames } from '../core/visual-frames.js';
import { createInkParticleWave, inkParticleTargets, paintInkParticleWave } from './ink-particles.js';

export const writingParticlesHighlight = 'nocturne-writing-particles';

const duration = 320;
const spacing = 18;
const density = 2;
const glyphLimit = 16;
const segmenter = typeof Intl.Segmenter === 'function' && new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const glyphs = new Map();
const active = new Set();
let mask, sketch, frame, seed = 0;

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

function place(letter, rect, page) {
  const left = `${rect.left - page.left - spacing}px`;
  const top = `${rect.top - page.top - spacing}px`;
  if (letter.canvas.style.left !== left) letter.canvas.style.left = left;
  if (letter.canvas.style.top !== top) letter.canvas.style.top = top;
}

function release(letter) {
  letter.highlight.delete(letter.hidden);
  letter.canvas.remove();
  active.delete(letter);
  letter.onFinish?.();
}

function paint(time) {
  frame = null;
  const draws = [];
  const pages = new Map();
  const expired = [];
  for (const letter of active) {
    const { node, character, start, end, shell, context, range } = letter;
    const progress = (time - letter.startTime) / duration;
    if (progress >= 1 || !shell.contains(node) || node.data.slice(start, end) !== character || context.isContextLost?.()) {
      expired.push(letter);
      continue;
    }
    if (progress <= 0) continue;
    range.setStart(node, start);
    range.setEnd(node, end);
    if (!pages.has(shell)) pages.set(shell, pageOrigin(shell));
    draws.push({ letter, rect: range.getBoundingClientRect(), page: pages.get(shell), progress });
  }
  expired.forEach(release);
  for (const { letter, rect, page, progress } of draws) {
    if (!rect.width || !rect.height) { release(letter); continue; }
    place(letter, rect, page);
    const { context, glyph } = letter;
    const reveal = Math.max(0, (progress - .52) / .48);
    const solid = reveal * reveal * (3 - 2 * reveal);
    context.clearRect(0, 0, glyph.width, glyph.height);
    context.fillStyle = letter.accent;
    paintInkParticleWave(context, letter.wave, progress * 2.38, 1 - solid);
    context.globalAlpha = solid;
    context.fillStyle = letter.color;
    context.fillText(letter.character, spacing, glyph.baseline);
  }
  if (active.size) frame = visualFrames.request(paint);
}

export function clearWritingParticles() {
  visualFrames.cancel(frame);
  frame = null;
  active.forEach(release);
}

export function playWritingParticles(editable, text, onFinish) {
  if (!text || text.length > 96 || !text.trim() || !segmenter || !window.CSS?.highlights || !window.Highlight || !window.StaticRange) return false;
  const selection = document.getSelection();
  const node = selection?.anchorNode;
  if (!selection?.isCollapsed || node?.nodeType !== Node.TEXT_NODE || !editable.contains(node) || !node.parentElement.isContentEditable) return false;
  const end = selection.anchorOffset;
  const start = end - text.length;
  if (start < 0 || node.data.slice(start, end) !== text) return false;
  const shell = editable.closest('.visual-page-shell, .page');
  if (!shell) return false;
  const page = pageOrigin(shell);
  if (Math.abs(page.width - shell.offsetWidth) > 1) return false;
  const style = getComputedStyle(node.parentElement);
  const font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  const themeAccent = style.getPropertyValue('--accent').trim() || '#d8bdff';
  const tint = `color-mix(in srgb, ${themeAccent} 55%, ${style.color})`;
  const accent = CSS.supports('color', tint) ? tint : themeAccent;
  const registeredHighlight = CSS.highlights.get(writingParticlesHighlight);
  const highlight = registeredHighlight ?? new Highlight();
  highlight.priority = 10;
  const now = performance.now();
  let added = 0;
  for (const { segment: character, index } of [...segmenter.segment(text)].slice(-6)) {
    if (!character.trim()) continue;
    const from = start + index;
    const to = from + character.length;
    if ([...active].some(letter => letter.node === node && letter.start === from && letter.end === to)) continue;
    const range = document.createRange();
    range.setStart(node, from);
    range.setEnd(node, to);
    const rect = range.getBoundingClientRect();
    if (!rect.width || !rect.height) continue;
    const glyph = sampleGlyph(character, font, rect);
    if (!glyph) continue;
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    if (!context) continue;
    const ratio = Math.min(window.devicePixelRatio || 1, density);
    canvas.width = Math.ceil(glyph.width * ratio);
    canvas.height = Math.ceil(glyph.height * ratio);
    canvas.style.width = `${glyph.width}px`;
    canvas.style.height = `${glyph.height}px`;
    canvas.className = 'writing-particle-letter';
    canvas.setAttribute('aria-hidden', 'true');
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.font = font;
    const wave = createInkParticleWave(glyph.points, 0, ++seed).map(dot => ({
      ...dot, drift: dot.drift * .44, lift: dot.lift * .47, curve: dot.curve * .52,
    }));
    const hidden = new StaticRange({ startContainer: node, startOffset: from, endContainer: node, endOffset: to });
    const letter = { node, start: from, end: to, character, shell, range, canvas, context, glyph, wave, hidden,
      highlight, accent, color: style.color, startTime: now + added * 22, onFinish };
    if (active.size >= glyphLimit) release(active.values().next().value);
    place(letter, rect, page);
    shell.append(canvas);
    highlight.add(hidden);
    active.add(letter);
    added++;
  }
  if (!added) return false;
  if (!registeredHighlight) CSS.highlights.set(writingParticlesHighlight, highlight);
  frame ??= visualFrames.request(paint);
  return true;
}
