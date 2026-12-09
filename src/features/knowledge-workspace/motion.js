import { visualFrames } from '../../core/visual-frames.js';
import { KNOWLEDGE_CARD_MOTION } from '../../core/defaults.js';

export const WORKSPACE_MOTION = Object.freeze({ response: 140, layout: KNOWLEDGE_CARD_MOTION.shuffle, landing: KNOWLEDGE_CARD_MOTION.landing, container: 360, easing: KNOWLEDGE_CARD_MOTION.easing });
export const resizeHandles = () => ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'].map(edge => `<span class="kw-resize-zone kw-resize-${edge}" data-kw-resize="${edge}"></span>`).join('');
const visualParts = ['.char-img', '.loc-img', '.kw-document-head', '.timeline-track', '.kw-container-head'];

export class WorkspaceMotion {
  constructor(app) { this.app = app; this.active = new Map(); this.destinations = new WeakMap(); this.flights = new Map(); this.proposals = new Map(); }
  capture(elements) {
    return new Map([...elements].filter(([, element]) => element.isConnected && !element.hidden).map(([id, element]) => {
      const rect = element.getBoundingClientRect(), style = getComputedStyle(element);
      const parent = element.parentElement, parentRect = parent.getBoundingClientRect(), parentScale = parentRect.width / (parseFloat(getComputedStyle(parent).width) || parentRect.width || 1), scroll = parent.closest('.kw-container-scroll');
      const surface = element.querySelector('.kw-object-surface'), surfaceStyle = surface && getComputedStyle(surface);
      const parts = visualParts.map(selector => { const part = element.querySelector(selector), value = part && getComputedStyle(part); return [selector, value && { width: value.width, height: value.height }]; });
      return [id, { left: rect.left, top: rect.top, width: rect.width, height: rect.height, fullWidth: parseFloat(style.width), fullHeight: parseFloat(style.height), opacity: Number(style.opacity), miniature: element.hasAttribute('data-kw-miniature'), parentId: parent.closest('[data-kw-node]')?.dataset.kwNode || null, parentLeft: parentRect.left, parentTop: parentRect.top, parentScale, scrollX: scroll?.scrollLeft || 0, scrollY: scroll?.scrollTop || 0, parts, surface: surfaceStyle && { padding: surfaceStyle.padding, borderRadius: surfaceStyle.borderRadius } }];
    }));
  }
  cancel(element) { this.active.get(element)?.cancel(); this.active.delete(element); this.destinations.delete(element); }
  layout(before, elements, { containerId = null, origins = new Map(), duration: requestedDuration = null, heightOnly = new Set(), bounds = null } = {}) {
    const retained = new Set(), signature = (id, element) => heightOnly.has(id) ? `height:${element.style.height}` : `${element.style.transform}/${element.style.width}/${element.style.height}/${element.style.opacity}/${element.hasAttribute('data-kw-miniature')}`;
    for (const [id, element] of elements) {
      const previous = this.destinations.get(element);
      const old = before.get(id), geometry = bounds?.get(id), parent = bounds?.get(geometry?.parentId), parentOld = before.get(geometry?.parentId);
      const outside = parent && old && parentOld && (old.left - old.parentLeft) / old.parentScale + old.fullWidth > parent.contentWidth + .5;
      if (!outside && this.active.has(element) && previous?.parent === element.parentElement && previous.signature === signature(id, element)) { retained.add(element); continue; }
      this.cancel(element);
      for (const part of [element.querySelector('.kw-object-surface'), ...visualParts.map(selector => element.querySelector(selector))]) part?.__nocturneMotions?.get('workspace-folder-visual')?.animation?.cancel();
    }
    const after = this.capture(elements);
    for (const [id, rect] of after) {
      const element = elements.get(id), previous = before.get(id), old = previous?.width ? previous : origins.get(id);
      if (retained.has(element)) continue;
      if (!old || !old.width || !rect.width) continue;
      this.cancel(element);
      if (this.app.shouldReduceSurfaceMotion()) continue;
      const parentScale = rect.parentScale, matrix = new DOMMatrix(element.style.transform), sameParent = old.parentId === rect.parentId && old.parentScale;
      const parentOld = before.get(rect.parentId), parentNew = after.get(rect.parentId);
      let fromX = sameParent ? (old.left - old.parentLeft) / old.parentScale - old.scrollX + rect.scrollX : (old.left - rect.parentLeft - (parentOld && parentNew ? parentOld.left - parentNew.left : 0)) / parentScale;
      const fromY = sameParent ? (old.top - old.parentTop) / old.parentScale - old.scrollY + rect.scrollY : (old.top - rect.parentTop - (parentOld && parentNew ? parentOld.top - parentNew.top : 0)) / parentScale;
      const parentBounds = bounds?.get(rect.parentId);
      if (parentBounds) fromX = Math.max(0, Math.min(Math.max(0, parentBounds.contentWidth - rect.fullWidth), fromX));
      const dx = fromX - matrix.e, dy = fromY - matrix.f;
      if (Math.abs(dx) + Math.abs(dy) + Math.abs(old.width - rect.width) + Math.abs(old.height - rect.height) < .5) continue;
      const duration = requestedDuration ?? (containerId ? WORKSPACE_MOTION.container : WORKSPACE_MOTION.layout);
      if (old.miniature !== rect.miniature) {
        for (const [selector, from] of old.parts || []) {
          const part = element.querySelector(selector), to = new Map(rect.parts).get(selector);
          if (part && from && to) this.app.runMotion(part, [from, to], { channel: 'workspace-folder-visual', duration, easing: WORKSPACE_MOTION.easing });
        }
        const surface = element.querySelector('.kw-object-surface');
        if (surface && old.surface && rect.surface) this.app.runMotion(surface, [old.surface, rect.surface], { channel: 'workspace-folder-visual', duration, easing: WORKSPACE_MOTION.easing });
      }
      const oldScale = old.width / ((old.fullWidth || old.width / parentScale) * (sameParent ? old.parentScale : parentScale));
      const frames = heightOnly.has(id) ? [{ height: `${old.fullHeight}px` }, { height: `${rect.fullHeight}px` }] : [{ width: `${old.fullWidth || old.width / parentScale}px`, height: `${old.fullHeight || old.height / parentScale}px`, transform: `translate(${matrix.e + dx}px,${matrix.f + dy}px) scale(${oldScale})`, opacity: old.opacity ?? 1 }, { width: `${rect.fullWidth}px`, height: `${rect.fullHeight}px`, transform: element.style.transform, opacity: rect.opacity }];
      if (bounds?.get(id)?.separator) for (const frame of frames) delete frame.width;
      const motion = this.app.runMotion(element, frames, { channel: 'workspace-layout', duration, easing: WORKSPACE_MOTION.easing, startFromCurrent: false });
      this.active.set(element, motion.animation);
      this.destinations.set(element, { parent: element.parentElement, signature: signature(id, element) });
      motion.finished.finally(() => { if (this.active.get(element) === motion.animation) this.active.delete(element); });
    }
  }
  enter(element) {
    const surface = element.querySelector(':scope > .kw-presence') || element;
    this.app.runMotion(surface, [{ opacity: 0, transform: 'translateY(6px) scale(.96)' }, { opacity: 1, transform: 'translateY(0) scale(1)' }], { channel: 'workspace-presence', duration: 240 });
  }
  proposal(key, source, geometry, layer) {
    let record = this.proposals.get(key);
    if (!record) {
      const element = source.cloneNode(true); element.classList.remove('kw-selected', 'kw-pressed', 'kw-dragging'); element.classList.add('kw-placement-preview'); element.removeAttribute('data-kw-node'); element.removeAttribute('data-kw-mini'); element.removeAttribute('id'); element.inert = true; element.setAttribute('aria-hidden', 'true'); element.querySelectorAll('[data-kw-node], [id]').forEach(child => { child.removeAttribute('data-kw-node'); child.removeAttribute('id'); });
      Object.assign(element.style, { left: '0', top: '0', zIndex: '80' }); layer.append(element); record = { element, source }; this.proposals.set(key, record);
    }
    if (record.element.parentElement !== layer) {
      const box = record.element.getBoundingClientRect(), parent = layer.getBoundingClientRect(), scale = parent.width / (parseFloat(getComputedStyle(layer).width) || parent.width || 1);
      record.element.__nocturneMotions?.get('workspace-proposal')?.animation?.cancel(); layer.append(record.element); record.element.style.transform = `translate(${(box.left - parent.left) / scale}px,${(box.top - parent.top) / scale}px)`; record.signature = null;
    }
    const wasExiting = record.exit;
    if (wasExiting) {
      record.exit = null;
      record.source.removeAttribute('data-kw-opaque-release');
    }
    const element = record.element, current = getComputedStyle(element), before = { transform: current.transform, opacity: record.started ? current.opacity : 0, width: current.width, height: current.height };
    const transform = `translate(${geometry.x}px,${geometry.y}px)`, width = `${geometry.width}px`, height = `${geometry.height}px`, signature = `${transform}/${width}/${height}`;
    if (record.signature === signature && record.started && !wasExiting) return;
    if (!record.started) Object.assign(before, { transform, width, height });
    record.signature = signature; Object.assign(element.style, { transform, width, height, opacity: '.23' });
    this.app.runMotion(element, [before, { transform, opacity: .23, width, height }], { channel: 'workspace-proposal', duration: 240, fill: 'backwards', startFromCurrent: false });
    record.started = true;
  }
  clearProposals({ placed = false, immediate = false, keys = null } = {}) {
    for (const [key, record] of this.proposals) {
      if (keys && !keys.includes(key)) continue;
      const remove = () => {
        record.source.removeAttribute('data-kw-opaque-release');
        record.element.remove();
        this.proposals.delete(key);
      };
      if (immediate || this.app.shouldReduceSurfaceMotion()) { remove(); continue; }
      if (record.exit) continue;
      const exit = record.exit = {};
      const fade = () => {
        if (this.proposals.get(key) !== record || record.exit !== exit) return;
        const style = getComputedStyle(record.element);
        const frame = { transform: style.transform, width: style.width, height: style.height, opacity: style.opacity };
        this.app.runMotion(record.element, [frame, { ...frame, opacity: 0 }], {
          channel: 'workspace-proposal', duration: placed ? 110 : 160, fill: 'both', startFromCurrent: false,
        }).finished.then(() => {
          if (this.proposals.get(key) === record && record.exit === exit) remove();
        });
      };
      const landing = placed && (this.flights.get(key)?.motion.animation || this.active.get(record.source));
      if (placed) record.source.setAttribute('data-kw-opaque-release', '');
      if (landing) landing.finished.then(fade, fade);
      else fade();
    }
  }
  flight(key, source, from, to, { target = null, receive = false, adopt = false, opacity = 1 } = {}) {
    const existing = this.flights.get(key);
    if (existing) {
      from = existing.element.getBoundingClientRect();
      opacity = Number(getComputedStyle(existing.element).opacity);
      existing.target?.removeAttribute('data-kw-flight-hidden');
      existing.motion.animation?.cancel();
    }
    if (!source || !from?.width || !to?.width || this.app.shouldReduceSurfaceMotion()) { target?.removeAttribute('data-kw-flight-hidden'); existing?.element.remove(); this.flights.delete(key); return; }
    const element = existing?.element || (adopt ? source : source.cloneNode(true)), width = existing?.width || parseFloat(source.style.width) || source.offsetWidth || from.width, height = existing?.height || parseFloat(source.style.height) || source.offsetHeight || from.height;
    if (!existing) {
      element.removeAttribute('data-kw-node'); element.removeAttribute('tabindex'); element.classList.remove('kw-pressed', 'kw-dragging', 'kw-selected', 'knowledge-pressed', 'sortable-ghost', 'sortable-chosen', 'sortable-drag', 'sortable-fallback-drag'); element.classList.add('kw-flight');
      element.hidden = false; element.removeAttribute('data-kw-flight-hidden');
      element.querySelectorAll('[data-kw-node]').forEach(child => child.removeAttribute('data-kw-node'));
      element.inert = true; element.setAttribute('aria-hidden', 'true');
      Object.assign(element.style, { position: 'fixed', inset: '0 auto auto 0', width: `${width}px`, height: `${height}px`, transformOrigin: '0 0', translate: 'none', scale: 'none', transition: 'none', opacity, zIndex: '800', pointerEvents: 'none', margin: '0' }); document.body.append(element);
    }
    target?.setAttribute('data-kw-flight-hidden', '');
    const matrix = rect => `translate(${rect.left}px,${rect.top}px) scale(${rect.width / width},${rect.height / height})`;
    element.style.transform = matrix(to);
    element.style.opacity = opacity;
    const frames = [{ transform: matrix(from), opacity }, { transform: matrix(to), opacity: target ? opacity : 0 }];
    const motion = this.app.runMotion(element, frames, { channel: 'workspace-flight', duration: WORKSPACE_MOTION.container, easing: WORKSPACE_MOTION.easing, fill: 'both', startFromCurrent: false });
    const record = { element, width, height, motion, target }; this.flights.set(key, record);
    motion.finished.then(() => {
      if (this.flights.get(key) !== record) return;
      motion.animation?.cancel();
      target?.removeAttribute('data-kw-flight-hidden');
      if (receive && target?.isConnected) this.app.runMotion(target.querySelector(':scope > .kw-presence') || target, [{ transform: 'scale(1.02)' }, { transform: 'scale(1)' }], { channel: 'workspace-receive', duration: 200 });
      record.motion = this.app.runMotion(element, [{ opacity: target ? opacity : 0 }, { opacity: 0 }], { channel: 'workspace-flight', duration: 105, fill: 'both' });
      record.motion.finished.then(() => {
        if (this.flights.get(key) !== record) return;
        this.flights.delete(key);
        element.remove();
      });
    });
  }
  destroy() { this.clearProposals({ immediate: true }); for (const animation of this.active.values()) animation?.cancel(); this.active.clear(); for (const record of this.flights.values()) { record.motion.animation?.cancel(); record.target?.removeAttribute('data-kw-flight-hidden'); record.element.remove(); } this.flights.clear(); }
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
    if (Math.abs(state.target - element.scrollTop) > .7) state.raf = visualFrames.request(tick); else element.scrollTop = state.target;
  };
  state.previous = performance.now(); state.raf = visualFrames.request(tick);
}

export function cancelSmoothScroll(element) {
  const state = element.__kwScroll; if (!state) return;
  visualFrames.cancel(state.raf); state.raf = null; state.target = element.scrollTop;
}
