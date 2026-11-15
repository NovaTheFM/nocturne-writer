export const WORKSPACE_MOTION = Object.freeze({ response: 140, layout: 240, container: 330, easing: 'cubic-bezier(.16,1,.3,1)' });
export const resizeHandles = () => ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'].map(edge => `<span class="kw-resize-zone kw-resize-${edge}" data-kw-resize="${edge}"></span>`).join('');

export class WorkspaceMotion {
  constructor(app) { this.app = app; this.active = new Map(); }
  capture(elements) {
    return new Map([...elements].filter(([, element]) => element.isConnected).map(([id, element]) => [id, element.getBoundingClientRect()]));
  }
  cancel(element) { this.active.get(element)?.cancel(); this.active.delete(element); }
  layout(before, elements, { containerId = null, origins = new Map() } = {}) {
    for (const element of elements.values()) {
      this.cancel(element);
      if (!element.classList.contains('kw-dragging')) for (const animation of element.getAnimations()) if (animation.transitionProperty === 'scale') animation.cancel();
    }
    const after = this.capture(elements);
    for (const [id, rect] of after) {
      const element = elements.get(id), previous = before.get(id), old = previous?.width ? previous : origins.get(id);
      if (!old || !old.width || !rect.width) continue;
      this.cancel(element);
      if (this.app.shouldReduceSurfaceMotion()) continue;
      const parentScale = Number(element.closest('.knowledge-workspace')?.dataset.zoom || 1);
      const parentId = element.parentElement?.closest('[data-kw-node]')?.dataset.kwNode, parentOld = before.get(parentId), parentNew = after.get(parentId);
      const dx = (old.left - rect.left - (parentOld && parentNew ? parentOld.left - parentNew.left : 0)) / parentScale, dy = (old.top - rect.top - (parentOld && parentNew ? parentOld.top - parentNew.top : 0)) / parentScale;
      if (Math.abs(dx) + Math.abs(dy) + Math.abs(old.width - rect.width) + Math.abs(old.height - rect.height) < .5) continue;
      const container = element.classList.contains('kw-group') || element.classList.contains('kw-folder');
      const duration = id === containerId ? WORKSPACE_MOTION.container : WORKSPACE_MOTION.layout;
      const frames = container
        ? [{ width: `${old.width / parentScale}px`, height: `${old.height / parentScale}px`, translate: `${dx}px ${dy}px` }, { width: `${rect.width / parentScale}px`, height: `${rect.height / parentScale}px`, translate: '0px 0px' }]
        : [{ translate: `${dx}px ${dy}px`, scale: `${old.width / rect.width} ${old.height / rect.height}`, opacity: before.has(id) ? 1 : .4 }, { translate: '0px 0px', scale: '1 1', opacity: 1 }];
      const animation = element.animate(frames, { duration, easing: WORKSPACE_MOTION.easing }); this.active.set(element, animation);
      animation.finished.catch(() => {}).finally(() => { if (this.active.get(element) === animation) this.active.delete(element); });
    }
  }
  destroy() { for (const animation of this.active.values()) animation.cancel(); this.active.clear(); }
}

export function smoothScroll(event, element, app) {
  if (event.ctrlKey || event.metaKey || event.deltaMode === 0 && Math.abs(event.deltaY) < 45 && Math.abs(event.deltaX) < 45) { cancelSmoothScroll(element); return; }
  const duration = app.shouldReduceSurfaceMotion() ? 0 : app.state.settings.workspacePanSmoothness;
  if (!duration) return;
  event.preventDefault();
  const unit = event.deltaMode === 1 ? 20 : event.deltaMode === 2 ? element.clientHeight : 1;
  const state = element.__kwScroll || { target: element.scrollTop, previous: performance.now() };
  if (!state.raf) state.target = element.scrollTop;
  state.target = Math.max(0, Math.min(element.scrollHeight - element.clientHeight, state.target + event.deltaY * unit)); element.__kwScroll = state;
  if (state.raf) return;
  const tick = now => {
    state.raf = null; if (!element.isConnected) return;
    const alpha = 1 - Math.exp(-Math.min(48, now - state.previous) / Math.max(8, duration / 3)); state.previous = now;
    element.scrollTop += (state.target - element.scrollTop) * alpha;
    if (Math.abs(state.target - element.scrollTop) > .7) state.raf = requestAnimationFrame(tick); else element.scrollTop = state.target;
  };
  state.previous = performance.now(); state.raf = requestAnimationFrame(tick);
}

export function cancelSmoothScroll(element) {
  const state = element.__kwScroll; if (!state) return;
  cancelAnimationFrame(state.raf); state.raf = null; state.target = element.scrollTop;
}
