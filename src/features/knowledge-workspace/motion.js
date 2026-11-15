export const WORKSPACE_MOTION = Object.freeze({ response: 140, layout: 460, container: 360, easing: 'cubic-bezier(.16,1,.3,1)' });
export const resizeHandles = () => ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'].map(edge => `<span class="kw-resize-zone kw-resize-${edge}" data-kw-resize="${edge}"></span>`).join('');

export class WorkspaceMotion {
  constructor(app) { this.app = app; this.active = new Map(); this.flights = new Map(); }
  capture(elements) {
    return new Map([...elements].filter(([, element]) => element.isConnected).map(([id, element]) => [id, element.getBoundingClientRect()]));
  }
  cancel(element) { this.active.get(element)?.cancel(); this.active.delete(element); }
  layout(before, elements, { containerId = null, origins = new Map() } = {}) {
    for (const element of elements.values()) {
      this.cancel(element);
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
      const duration = id === containerId ? WORKSPACE_MOTION.container : WORKSPACE_MOTION.layout;
      const frames = [{ width: `${old.width / parentScale}px`, height: `${old.height / parentScale}px`, translate: `${dx}px ${dy}px` }, { width: `${rect.width / parentScale}px`, height: `${rect.height / parentScale}px`, translate: '0px 0px' }];
      const motion = this.app.runMotion(element, frames, { channel: 'workspace-layout', duration, easing: WORKSPACE_MOTION.easing });
      this.active.set(element, motion.animation);
      motion.finished.finally(() => { if (this.active.get(element) === motion.animation) this.active.delete(element); });
    }
  }
  enter(element) {
    const surface = element.querySelector(':scope > .kw-presence') || element;
    this.app.runMotion(surface, [{ opacity: 0, transform: 'translateY(6px) scale(.96)' }, { opacity: 1, transform: 'translateY(0) scale(1)' }], { channel: 'workspace-presence', duration: 240 });
  }
  flight(key, source, from, to, { target = null, receive = false, adopt = false } = {}) {
    const existing = this.flights.get(key);
    if (existing) { from = existing.element.getBoundingClientRect(); clearTimeout(existing.revealTimer); existing.revealMotion?.animation?.cancel(); existing.target?.removeAttribute('data-kw-flight-hidden'); existing.motion?.animation?.cancel(); }
    if (!source || !from?.width || !to?.width || this.app.shouldReduceSurfaceMotion()) { target?.removeAttribute('data-kw-flight-hidden'); existing?.element.remove(); this.flights.delete(key); return; }
    const element = existing?.element || (adopt ? source : source.cloneNode(true)), width = existing?.width || parseFloat(source.style.width) || source.offsetWidth || from.width, height = existing?.height || parseFloat(source.style.height) || source.offsetHeight || from.height;
    if (!existing) {
      element.removeAttribute('data-kw-node'); element.removeAttribute('tabindex'); element.classList.remove('kw-pressed', 'kw-dragging', 'kw-selected', 'knowledge-pressed', 'sortable-ghost', 'sortable-chosen', 'sortable-drag', 'sortable-fallback-drag'); element.classList.add('kw-flight');
      element.hidden = false; element.removeAttribute('data-kw-flight-hidden');
      element.querySelectorAll('[data-kw-node]').forEach(child => child.removeAttribute('data-kw-node'));
      element.inert = true; element.setAttribute('aria-hidden', 'true');
      Object.assign(element.style, { position: 'fixed', inset: '0 auto auto 0', width: `${width}px`, height: `${height}px`, transformOrigin: '0 0', translate: 'none', scale: 'none', transition: 'none', opacity: '1', zIndex: '800', pointerEvents: 'none', margin: '0' }); document.body.append(element);
    }
    target?.setAttribute('data-kw-flight-hidden', '');
    const matrix = rect => `translate(${rect.left}px,${rect.top}px) scale(${rect.width / width},${rect.height / height})`;
    element.style.transform = matrix(to);
    const handoff = adopt && !receive && target;
    const frames = [{ transform: matrix(from), opacity: 1, ...(handoff ? { easing: WORKSPACE_MOTION.easing } : {}) }, ...(handoff ? [{ transform: matrix(to), opacity: 1, offset: .7 }] : []), { transform: matrix(to), opacity: receive ? .15 : handoff ? 0 : 1 }];
    const motion = this.app.runMotion(element, frames, { channel: 'workspace-flight', duration: WORKSPACE_MOTION.container, easing: handoff ? 'linear' : WORKSPACE_MOTION.easing, startFromCurrent: false });
    const record = { element, width, height, motion, target }; this.flights.set(key, record);
    if (handoff) record.revealTimer = setTimeout(() => {
      if (this.flights.get(key) !== record || !target.isConnected) return;
      target.removeAttribute('data-kw-flight-hidden');
      record.revealMotion = this.app.runMotion(target.querySelector(':scope > .kw-presence') || target, [{ opacity: 0 }, { opacity: 1 }], { channel: 'workspace-handoff', duration: WORKSPACE_MOTION.container * .3 });
    }, WORKSPACE_MOTION.container * .7);
    motion.finished.then(() => {
      if (this.flights.get(key) !== record) return;
      clearTimeout(record.revealTimer);
      this.flights.delete(key); element.remove(); target?.removeAttribute('data-kw-flight-hidden');
      if (receive && target?.isConnected) this.app.runMotion(target, [{ transform: 'scale(.94)' }, { transform: 'scale(1.04)', offset: .55 }, { transform: 'scale(1)' }], { channel: 'workspace-receive', duration: 240 });
    });
  }
  destroy() { for (const animation of this.active.values()) animation?.cancel(); this.active.clear(); for (const record of this.flights.values()) { clearTimeout(record.revealTimer); record.revealMotion?.animation?.cancel(); record.motion?.animation?.cancel(); record.target?.removeAttribute('data-kw-flight-hidden'); record.element.remove(); } this.flights.clear(); }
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
