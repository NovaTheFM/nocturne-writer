import { visualFrames } from '../../core/visual-frames.js';
import { camera, screenToWorld, zoomAt } from './model.js';

export class WorkspaceCamera {
  constructor(value, { settings, reduced, frame, settled }) {
    this.current = camera(value); this.target = { ...this.current };
    Object.assign(this, { settings, reduced, frame, settled });
  }
  stop() { visualFrames.cancel(this.raf); this.raf = null; this.moving = false; this.anchor = null; this.target = { ...this.current }; }
  set(value, { save = false } = {}) { this.stop(); this.current = camera(value); this.target = { ...this.current }; this.frame(this.current); if (save) this.settled(this.current); }
  zoom(point, factor) {
    this.anchor = { point, world: screenToWorld(point, this.current) };
    this.target = zoomAt(this.current, point, this.target.zoom * factor); this.mode = 'zoom'; this.start();
  }
  pan(dx, dy) { this.anchor = null; this.target.x += dx; this.target.y += dy; this.mode = 'pan'; this.start(); }
  to(value) { this.anchor = null; this.target = camera(value); this.mode = 'zoom'; this.start(); }
  reframe(dx, dy) {
    for (const view of [this.current, this.target]) { view.x += dx; view.y += dy; }
    if (this.anchor) { this.anchor.point.x += dx; this.anchor.point.y += dy; }
    this.frame(this.current);
  }
  start() {
    this.moving = true;
    if (this.raf) return;
    this.previous = performance.now();
    const tick = now => {
      this.raf = null;
      const settings = this.settings(), duration = this.reduced() ? 0 : Number(settings[this.mode === 'zoom' ? 'workspaceZoomSmoothness' : 'workspacePanSmoothness']) || 0;
      const dt = Math.min(48, now - this.previous); this.previous = now;
      const alpha = duration ? 1 - Math.exp(-dt / Math.max(8, duration / 3)) : 1;
      for (const key of ['x', 'y', 'zoom']) this.current[key] += (this.target[key] - this.current[key]) * alpha;
      if (this.anchor) {
        this.current.x = this.anchor.point.x - this.anchor.world.x * this.current.zoom;
        this.current.y = this.anchor.point.y - this.anchor.world.y * this.current.zoom;
      }
      const finished = Math.abs(this.target.zoom - this.current.zoom) < .00004 && Math.hypot(this.target.x - this.current.x, this.target.y - this.current.y) < .08;
      if (finished) { this.current = { ...this.target }; this.anchor = null; this.moving = false; }
      this.frame(this.current);
      if (finished) this.settled(this.current); else this.raf = visualFrames.request(tick);
    };
    this.raf = visualFrames.request(tick);
  }
  flush() { this.stop(); this.settled(this.current); }
}

export class MagneticAxis {
  constructor({ acquire = 6, release = 11 } = {}) { this.acquire = acquire; this.release = release; this.reset(); }
  resolve(value, candidates, zoom) {
    if (!candidates.length) { this.reset(); return null; }
    const acquire = this.acquire / zoom, release = this.release / zoom;
    const targets = candidates.map(candidate => typeof candidate === 'number' ? { value: candidate, key: String(candidate), priority: 0 } : candidate);
    const retained = targets.find(candidate => candidate.key === this.key);
    const candidate = targets.filter(item => Math.abs(item.value - value) <= (item.spacing ? item.spacing / 2 : acquire)).sort((a, b) => (a.priority || 0) - (b.priority || 0) || Math.abs(a.value - value) - Math.abs(b.value - value))[0];
    if (retained) this.anchor = retained.value;
    if (!retained || Math.abs(value - this.anchor) > (retained.spacing ? retained.spacing / 2 + 2 / zoom : release) || candidate && retained.spacing && !candidate.spacing) { this.anchor = null; this.key = null; }
    if (this.anchor === null) {
      if (candidate) { this.anchor = candidate.value; this.key = candidate.key; }
    }
    return this.anchor;
  }
  update(value, candidates, zoom, dt = 16.67) {
    this.resolve(value, candidates, zoom);
    const target = this.anchor === null ? 0 : this.anchor - value;
    this.offset += (target - this.offset) * (1 - Math.exp(-Math.min(48, dt) / 30)); this.pending = Math.abs(target - this.offset) > .025;
    return value + this.offset;
  }
  reset() { this.anchor = null; this.key = null; this.offset = 0; this.pending = false; }
}

export class ResizeMagnetAxis {
  constructor() { this.reset(); }
  reset() { this.anchor = null; this.key = null; this.display = null; this.offset = 0; this.pending = false; this.phase = 'free'; this.blocked = new Set(); }
  update(value, candidates, zoom, dt = 16.67) {
    if (!candidates.length) { this.reset(); this.display = value; return value; }
    const targets = candidates.map(item => typeof item === 'number' ? { key: String(item), value: item, priority: 0 } : item), enter = item => item.spacing ? item.spacing / 2 : 7 / zoom, leave = item => item.spacing ? item.spacing / 2 + 4 / zoom : 15 / zoom;
    for (const key of this.blocked) { const item = targets.find(item => item.key === key); if (!item || Math.abs(item.value - value) > leave(item)) this.blocked.delete(key); }
    if (this.key !== null) {
      const retained = targets.find(item => item.key === this.key);
      if (!retained || Math.abs(value - retained.value) > leave(retained)) {
        this.blocked.add(this.key); this.offset = (this.display ?? value) - value; this.key = null; this.anchor = null; this.phase = 'releasing';
        this.pending = Math.abs(this.offset) * zoom > .02; return this.display = value + this.offset;
      }
      this.anchor = retained.value;
    } else {
      const candidate = targets.filter(item => !this.blocked.has(item.key) && Math.abs(item.value - value) <= enter(item)).sort((a, b) => (a.priority || 0) - (b.priority || 0) || Math.abs(a.value - value) - Math.abs(b.value - value))[0];
      if (candidate) { this.key = candidate.key; this.anchor = candidate.value; this.display = value + this.offset; this.phase = 'capturing'; }
    }
    const alpha = 1 - Math.exp(-Math.min(48, dt) / 24);
    if (this.key !== null) {
      this.display += (this.anchor - this.display) * alpha;
      this.pending = Math.abs(this.anchor - this.display) * zoom > .02;
      if (!this.pending) { this.display = this.anchor; this.phase = 'held'; }
    } else {
      this.offset *= 1 - alpha; this.pending = Math.abs(this.offset) * zoom > .02;
      if (!this.pending) { this.offset = 0; this.phase = 'free'; }
      this.display = value + this.offset;
    }
    return this.display;
  }
}

export class PositionMagnet {
  constructor() { this.x = new MagneticAxis({ acquire: 12, release: 20 }); this.y = new MagneticAxis({ acquire: 12, release: 20 }); this.reset(); }
  reset() { this.x.reset(); this.y.reset(); this.confirmation = null; this.input = null; }
  update(freePosition, dragPosition, pointerPosition, targets, zoom, now) {
    const x = this.x.resolve(freePosition.x, targets.x, zoom), y = this.y.resolve(freePosition.y, targets.y, zoom);
    const key = [this.x.key, this.y.key].filter(Boolean).join('/');
    const candidate = key ? Object.freeze({ ...dragPosition, x: x ?? dragPosition.x, y: y ?? dragPosition.y }) : null;
    const speed = this.input ? Math.hypot(pointerPosition.x - this.input.x, pointerPosition.y - this.input.y) / Math.max(8, now - this.input.time) : Infinity;
    this.input = { ...pointerPosition, time: now };
    if (!candidate || Math.hypot(candidate.x - dragPosition.x, candidate.y - dragPosition.y) * zoom < .5) { this.confirmation = null; return { candidate, preview: null, pending: false }; }
    if (this.confirmation?.key !== key || speed > .55 || Math.hypot(pointerPosition.x - this.confirmation.pointer.x, pointerPosition.y - this.confirmation.pointer.y) > 7) this.confirmation = { key, since: now, pointer: { ...pointerPosition } };
    if (now - this.confirmation.since < 100) return { candidate, preview: null, pending: true };
    this.confirmation.preview ||= candidate;
    return { candidate, preview: this.confirmation.preview, pending: false };
  }
}

export function geometryTargets(rects, geometry, { align, magnet, gridSize, excluded = new Set(), parentId = null, resize = false, edge = '', gridOrigin = { x: 0, y: 0 }, nearby = false, zoom = 1 }) {
  const x = [], y = [], add = (list, value, key, priority = 0, spacing = null) => { if (Number.isFinite(value)) list.push({ value, key, priority, spacing }); };
  const origin = resize ? { x: 0, y: 0 } : gridOrigin, rawX = (resize ? geometry.width : geometry.x) - origin.x, rawY = (resize ? geometry.height : geometry.y) - origin.y;
  if (align) for (const offset of [-1, 0, 1]) {
    const column = Math.round(rawX / gridSize) + offset, row = Math.round(rawY / gridSize) + offset;
    add(x, origin.x + column * gridSize, `grid-x:${column}`, 1, gridSize); add(y, origin.y + row * gridSize, `grid-y:${row}`, 1, gridSize);
  }
  if (magnet) for (const [id, rect] of rects) {
    if (excluded.has(id) || id.startsWith('__slot') || rect.parentId !== parentId) continue;
    if (resize) {
      add(x, rect.width, `${id}:width`); add(y, rect.height, `${id}:height`);
      if (edge.includes('e')) add(x, rect.worldX + rect.width - geometry.x, `${id}:right`);
      if (edge.includes('w')) add(x, geometry.x + geometry.width - rect.worldX, `${id}:left`);
      if (edge.includes('s')) add(y, rect.worldY + rect.height - geometry.y, `${id}:bottom`);
      if (edge.includes('n')) add(y, geometry.y + geometry.height - rect.worldY, `${id}:top`);
    } else {
      const gapX = Math.max(0, rect.worldX - geometry.x - geometry.width, geometry.x - rect.worldX - rect.width), gapY = Math.max(0, rect.worldY - geometry.y - geometry.height, geometry.y - rect.worldY - rect.height);
      const rangeX = Math.min(240, Math.max(112, Math.min(rect.width, geometry.width) * zoom / 2)), rangeY = Math.min(240, Math.max(112, Math.min(rect.height, geometry.height) * zoom / 2));
      if (!nearby || gapY * zoom <= rangeY) for (const [label, value] of [['left', rect.worldX], ['right', rect.worldX + rect.width - geometry.width], ['center', rect.worldX + (rect.width - geometry.width) / 2], ['after', rect.worldX + rect.width + 24], ['before', rect.worldX - geometry.width - 24]]) add(x, value, `${id}:${label}`);
      if (!nearby || gapX * zoom <= rangeX) for (const [label, value] of [['top', rect.worldY], ['bottom', rect.worldY + rect.height - geometry.height], ['middle', rect.worldY + (rect.height - geometry.height) / 2], ['below', rect.worldY + rect.height + 24], ['above', rect.worldY - geometry.height - 24]]) add(y, value, `${id}:${label}`);
    }
  }
  return { x, y };
}
