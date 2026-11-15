import { camera, screenToWorld, zoomAt } from './model.js';

export class WorkspaceCamera {
  constructor(value, { settings, reduced, frame, settled }) {
    this.current = camera(value); this.target = { ...this.current };
    Object.assign(this, { settings, reduced, frame, settled });
  }
  stop() { cancelAnimationFrame(this.raf); this.raf = null; this.anchor = null; this.target = { ...this.current }; }
  set(value, { save = false } = {}) { this.stop(); this.current = camera(value); this.target = { ...this.current }; this.frame(this.current); if (save) this.settled(this.current); }
  zoom(point, factor) {
    this.anchor = { point, world: screenToWorld(point, this.current) };
    this.target = zoomAt(this.current, point, this.target.zoom * factor); this.mode = 'zoom'; this.start();
  }
  pan(dx, dy) { this.anchor = null; this.target.x += dx; this.target.y += dy; this.mode = 'pan'; this.start(); }
  to(value) { this.anchor = null; this.target = camera(value); this.mode = 'zoom'; this.start(); }
  start() {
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
      if (finished) { this.current = { ...this.target }; this.anchor = null; }
      this.frame(this.current);
      if (finished) this.settled(this.current); else this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }
  flush() { this.stop(); this.settled(this.current); }
}

export class MagneticAxis {
  constructor() { this.anchor = null; this.offset = 0; }
  update(value, candidates, zoom, dt = 16.67) {
    const acquire = 7 / zoom, release = 13 / zoom;
    if (this.anchor !== null && Math.abs(value - this.anchor) > release) this.anchor = null;
    if (this.anchor === null) {
      const candidate = candidates.reduce((best, next) => Math.abs(next - value) < Math.abs(best - value) ? next : best, Infinity);
      if (Math.abs(candidate - value) <= acquire) this.anchor = candidate;
    }
    const target = this.anchor === null ? 0 : this.anchor - value;
    this.offset += (target - this.offset) * (1 - Math.exp(-Math.min(48, dt) / 34));
    return value + this.offset;
  }
  reset() { this.anchor = null; this.offset = 0; }
}
