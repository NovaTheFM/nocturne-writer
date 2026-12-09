import binary from './knowledge-divider-geometry.wasm.mjs';

const GEOMETRY_STRIDE = 5;
const MOTION_STRIDE = 13;
const SKIP = 0, CARD = 1, DIVIDER = 2, BARRIER = 3;
let engine;

const isPlaying = animation => animation && animation.playState !== 'idle' && animation.playState !== 'finished';

export function knowledgeDividerGeometry() {
  if (engine === undefined) {
    try {
      const bytes = Uint8Array.from(atob(binary), char => char.charCodeAt(0));
      engine = new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports;
    } catch {
      engine = null;
    }
  }
  return engine;
}

export function dividerInsertion(engine, zone, dragged, y) {
  const rows = zone.children;
  const length = rows.length;
  const pointer = engine.divider_input(length);
  const data = new Float64Array(engine.memory.buffer, pointer, length * GEOMETRY_STRIDE);
  let draggedIndex = length;
  for (let index = 0; index < length; index++) {
    const row = rows[index];
    const offset = index * GEOMETRY_STRIDE;
    if (row === dragged) draggedIndex = index;
    if (row === dragged || row.classList.contains('hidden')) {
      data[offset] = SKIP;
      continue;
    }
    const divider = row.hasAttribute('data-kb-divider-id');
    if ((!divider && !row.hasAttribute('data-lore-id')) || row.classList.contains('note-card-completed')) {
      data[offset] = BARRIER;
      continue;
    }
    const rect = row.getBoundingClientRect();
    data[offset] = divider ? DIVIDER : CARD;
    data[offset + 1] = rect.top;
    data[offset + 2] = rect.bottom;
    data[offset + 3] = rect.height;
    data[offset + 4] = divider ? 0 : row.offsetTop;
  }
  return rows.item(engine.divider_insert(length, draggedIndex, y));
}

function hasIntegerTranslation(element) {
  const style = getComputedStyle(element);
  if (style.scale !== 'none' || style.rotate !== 'none' || style.translate !== 'none' ||
      style.perspective !== 'none' || (style.zoom !== '1' && style.zoom !== 'normal')) return false;
  if (style.transform === 'none') return true;
  const matrix = new DOMMatrixReadOnly(style.transform);
  return matrix.is2D && matrix.a === 1 && matrix.b === 0 && matrix.c === 0 && matrix.d === 1 &&
    Number.isInteger(matrix.e) && Number.isInteger(matrix.f);
}

export function dividerMotionPlan(engine, zone, dragged, before) {
  const rows = [...zone.children].filter(row => row !== dragged);
  const pointer = engine.divider_input(rows.length);
  let data = new Float64Array(engine.memory.buffer, pointer, rows.length * MOTION_STRIDE);
  const hovered = zone.querySelector(':scope > :hover');
  const capture = (row, offset) => {
    const rect = row.getBoundingClientRect();
    data[offset] = rect.left;
    data[offset + 1] = rect.top;
    data[offset + 2] = rect.width;
    data[offset + 3] = rect.height;
  };
  const captureOffsets = (index, column) => {
    const offset = index * MOTION_STRIDE + column;
    data[offset] = rows[index].offsetLeft;
    data[offset + 1] = rows[index].offsetTop;
  };
  rows.forEach((row, index) => {
    const offset = index * MOTION_STRIDE;
    capture(row, offset);
    const moving = row.__layoutTransitions != null || isPlaying(row._activeNocturneAnim) ||
      isPlaying(row.__kbEntranceAnimation) || row.__nocturneMotions?.size;
    data[offset + 12] = moving ? 2 : Number(row === hovered);
  });

  // Measure the actual CSS grid in the proposed order, then restore it for FLIP's first frame.
  const originalNext = dragged.nextElementSibling;
  let indices, simple;
  zone.insertBefore(dragged, before);
  try {
    rows.forEach((row, index) => capture(row, index * MOTION_STRIDE + 6));
    const result = engine.divider_moving(rows.length);
    const memory = engine.memory.buffer;
    indices = new Uint32Array(memory, engine.divider_indices(), result >>> 1);
    simple = Boolean(result & 1);
    if (simple) {
      data = new Float64Array(memory, pointer, rows.length * MOTION_STRIDE);
      for (const index of indices) captureOffsets(index, 10);
    }
  } finally {
    zone.insertBefore(dragged, originalNext);
  }
  if (simple) {
    for (const index of indices) captureOffsets(index, 4);
    simple = Boolean(engine.divider_same_translation(indices.length));
  }
  const targets = Array.from(indices, index => rows[index]);
  simple &&= targets.every(row => hasIntegerTranslation(row) &&
    !row.getAnimations().some(animation => animation.transitionProperty === 'transform'));
  for (let element = zone; simple && element; element = element.parentElement) {
    simple = hasIntegerTranslation(element);
  }
  return { targets, simple };
}
