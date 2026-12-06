import { KnowledgeCanvas } from '/src/features/knowledge-workspace/canvas.js';
import { ancestors, fitCamera, screenToWorld } from '/src/features/knowledge-workspace/model.js';
import { CONTAINER_HEADER, CONTAINER_BORDER, CONTAINER_GAP, CONTAINER_PADDING } from '/src/features/knowledge-workspace/layout.js';
import { WORKSPACE_MOTION } from '/src/features/knowledge-workspace/motion.js';

const svgNS = 'http://www.w3.org/2000/svg';
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const canvas = KnowledgeCanvas.prototype;

function intercept(object, method, after) {
  const original = object[method];
  object[method] = function (...args) {
    const result = original.apply(this, args);
    after.call(this, ...args);
    return result;
  };
}

function toolbarButton(view, key, text, icon) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'btn-icon';
  button.dataset.reviewAction = key;
  button.title = text;
  button.setAttribute('aria-label', text);
  const glyph = document.createElement('i');
  glyph.className = `bx ${icon}`;
  glyph.setAttribute('aria-hidden', 'true');
  button.append(glyph);
  view.root.querySelector('.kw-camera-tools').append(button);
  return button;
}

function focusSearch() {
  canvas.focusObject = async function (id, { expand = false } = {}) {
    const node = this.board.nodes.find(item => item.id === id);
    if (!node || !this.root.isConnected) return;
    this.cancelGesture();
    const request = this.revealRequest = {};
    const folders = ancestors(this.board, id).filter(parent => parent.kind === 'folder');
    const before = this.motion.capture(this.elements);
    this.root.focus({ preventScroll: true });
    this.selection = new Set([id]);
    if (expand && folders.some(folder => !folder.expanded)) {
      for (const folder of folders) folder.expanded = true;
      this.changed();
    }
    this.render();

    const scrolls = [];
    for (const folder of folders) {
      const geometry = this.rects.get(folder.id);
      const target = this.rects.get(id);
      if (!geometry?.scrollable || !target) continue;
      const start = this.scrollOffsets.get(folder.id)?.y || 0;
      const innerHeight = geometry.height - CONTAINER_HEADER - 2 * CONTAINER_BORDER;
      const itemY = target.worldY - geometry.worldY - CONTAINER_HEADER - CONTAINER_BORDER;
      if (itemY >= CONTAINER_GAP && itemY + target.height <= innerHeight - CONTAINER_PADDING) continue;
      const maxOffset = Math.max(0, geometry.contentHeight + CONTAINER_GAP + CONTAINER_PADDING - innerHeight);
      const end = clamp(start + itemY - Math.max(CONTAINER_GAP, (innerHeight - target.height) / 2), 0, maxOffset);
      scrolls.push({ id: folder.id, start, end });
      this.scrollOffsets.set(folder.id, { x: 0, y: end });
      this.render();
    }
    const final = this.rects.get(id);
    if (!final) return;
    const width = this.viewport.clientWidth;
    const height = this.viewport.clientHeight;
    const zoom = Math.min(this.view.zoom, fitCamera([{ x: final.worldX, y: final.worldY, width: final.width, height: final.height }], width, height).zoom);
    const target = { x: width / 2 - (final.worldX + final.width / 2) * zoom, y: height / 2 - (final.worldY + final.height / 2) * zoom, zoom };
    const duration = this.app.shouldReduceSurfaceMotion() ? 0 : WORKSPACE_MOTION.container;
    for (const scroll of scrolls) this.scrollOffsets.set(scroll.id, { x: 0, y: scroll.start });
    this.render();
    this.motion.layout(before, this.elements, { duration });
    this.camera.to(target);
    await new Promise(resolve => {
      const start = performance.now();
      const tick = now => {
        if (this.revealRequest !== request || this.abort.signal.aborted) return resolve();
        const fraction = duration ? clamp((now - start) / duration, 0, 1) : 1;
        const eased = 1 - (1 - fraction) ** 3;
        for (const scroll of scrolls) {
          const y = scroll.start + (scroll.end - scroll.start) * eased;
          this.scrollOffsets.set(scroll.id, { x: 0, y });
        }
        if (scrolls.length) this.render();
        if (fraction < 1) requestAnimationFrame(tick);
        else resolve();
      };
      requestAnimationFrame(tick);
    });
    if (this.revealRequest !== request || this.abort.signal.aborted) return;
    for (const scroll of scrolls) this.board.folderViews[scroll.id] = { x: 0, y: scroll.end };
    if (scrolls.length) this.controller.repository.changed(this.board.id);
    this.pendingFocus = id;
    this.render();
    const object = this.elements.get(id);
    if (object) this.app.runMotion(object, [{ outline: '3px solid var(--accent)', outlineOffset: '4px' }, { outline: '3px solid transparent', outlineOffset: '8px' }], { channel: 'review-search-result', duration: 760 });
    this.root.querySelector('.review-path')?.remove();
    const path = document.createElement('div');
    path.className = 'review-path';
    path.textContent = [...folders.slice().reverse().map(folder => folder.title), this.controller.entities.resolve(node.ref)?.title || node.title || node.text].join(' › ');
    this.root.append(path);
    this.app.runMotion(path, [{ opacity: 0, translate: '-50% 5px' }, { opacity: 1, translate: '-50% 0' }], { channel: 'review-path', duration: 180 });
    setTimeout(() => {
      if (!path.isConnected) return;
      this.app.runMotion(path, [{ opacity: 1 }, { opacity: 0 }], { channel: 'review-path', duration: 180 }).finished.then(() => path.remove());
    }, 2800);
  };
}

function hierarchy() {
  intercept(canvas, 'updateElement', function (element, node) {
    if (node.kind !== 'folder') return;
    const header = element.querySelector('.kw-container-head');
    let count = header.querySelector('.review-count');
    if (!count) {
      count = document.createElement('span');
      count.className = 'review-count';
      header.insertBefore(count, header.querySelector('.kw-container-pin'));
    }
    const total = this.board.nodes.filter(child => child.parentId === node.id).length;
    count.hidden = !!node.expanded || !total;
    count.textContent = String(total);
    count.title = `Объектов в папке: ${total}`;
  });
}

function dropFeedback() {
  intercept(canvas, 'render', function () {
    const preview = this.gesture?.preview || this.externalPreview;
    const target = preview && this.rects.get(preview.parentId);
    const slot = target?.children.find(child => child.id === '__slot:0');
    let indicator = this.world.querySelector('.review-drop-line');
    if (!indicator) {
      indicator = document.createElement('div');
      indicator.className = 'review-drop-line';
      indicator.setAttribute('aria-hidden', 'true');
      this.world.append(indicator);
    }
    indicator.classList.toggle('review-tracking', !!slot && indicator.classList.contains('review-visible'));
    indicator.classList.toggle('review-visible', !!slot);
    if (slot) {
      indicator.style.transform = `translate(${slot.worldX}px, ${slot.worldY - 7}px)`;
      indicator.style.width = `${slot.width}px`;
    }
  });
}

function zoomDetails() {
  intercept(canvas, 'applyCamera', function (view) {
    const step = this.board.gridSize * view.zoom;
    const mix = clamp((15 - step) / 6, 0, 1);
    this.viewport.style.setProperty('--review-grid-small', `${step}px`);
    this.viewport.style.setProperty('--review-grid-large', `${step * 4}px`);
    this.viewport.style.setProperty('--review-grid-mix', mix);
    this.root.style.setProperty('--review-details', clamp((view.zoom - .32) / .36, 0, 1));
    const overview = clamp((.56 - view.zoom) / .18, 0, 1);
    this.root.style.setProperty('--review-overview', overview);
    this.root.toggleAttribute('data-review-overview', overview > 0);
    let labels = this.viewport.querySelector('.review-overview-labels');
    if (!labels) {
      labels = document.createElement('div');
      labels.className = 'review-overview-labels';
      labels.setAttribute('aria-hidden', 'true');
      this.viewport.append(labels);
    }
    const groups = overview ? this.board.nodes.filter(node => ['folder', 'group'].includes(node.kind) && !node.parentId) : [];
    while (labels.children.length > groups.length) labels.lastElementChild.remove();
    for (const [index, node] of groups.entries()) {
      const geometry = this.rects?.get(node.id);
      if (!geometry) continue;
      const label = labels.children[index] || labels.appendChild(document.createElement('span'));
      if (label.textContent !== node.title) label.textContent = node.title;
      label.style.transform = `translate(${geometry.worldX * view.zoom + view.x}px, ${geometry.worldY * view.zoom + view.y - 22}px)`;
    }
  });
}

function compactTools(view) {
  const button = toolbarButton(view, 'settings', 'Настройки холста', 'bx-slider-alt');
  button.setAttribute('aria-haspopup', 'menu');
  const items = [['grid', 'Точечная сетка', 'bx-dots-horizontal'], ['align', 'Выравнивание', 'bx-grid'], ['magnet', 'Магнит', 'bx-magnet']];
  button.addEventListener('click', event => {
    event.stopPropagation();
    const position = button.getBoundingClientRect();
    view.controller.menu(position.left, position.top - 6, items.map(([key, label, icon]) => ({
      label, icon, checked: view.board[key], run: () => view.action(key, null, button),
    })), { anchor: button, toggle: true });
  });
}

function minimap() {
  intercept(canvas, 'applyCamera', function (camera) { this.reviewMap?.frame(camera); });
}

function installMap(view) {
  const button = toolbarButton(view, 'minimap', 'Мини-карта', 'bx-map-alt');
  button.setAttribute('aria-expanded', 'false');
  const panel = document.createElement('section');
  panel.className = 'review-minimap';
  panel.hidden = true;
  panel.setAttribute('aria-label', 'Мини-карта');
  view.root.append(panel);
  let rect;
  function frame(camera) {
    if (!rect || panel.hidden) return;
    const topLeft = screenToWorld({ x: 0, y: 0 }, camera);
    rect.setAttribute('x', topLeft.x);
    rect.setAttribute('y', topLeft.y);
    rect.setAttribute('width', view.viewport.clientWidth / camera.zoom);
    rect.setAttribute('height', view.viewport.clientHeight / camera.zoom);
  }
  view.reviewMap = { frame };
  function center(x, y) {
    const zoom = Math.max(.85, view.view.zoom);
    view.camera.to({ x: view.viewport.clientWidth / 2 - x * zoom, y: view.viewport.clientHeight / 2 - y * zoom, zoom });
  }
  function open(visible) {
    panel.hidden = !visible;
    button.setAttribute('aria-expanded', String(visible));
    if (!visible) return;
    panel.innerHTML = view.controller.boardPreview(view.board);
    const svg = panel.querySelector('svg');
    if (!svg) return;
    svg.removeAttribute('aria-hidden');
    svg.setAttribute('aria-label', 'Группы на холсте');
    for (const [index, shape] of [...svg.children].entries()) {
      const node = view.board.nodes.filter(item => !item.parentId)[index];
      if (!node) continue;
      shape.setAttribute('tabindex', '0');
      shape.setAttribute('role', 'button');
      const title = node.title || node.text || view.controller.entities.resolve(node.ref)?.title || 'Объект';
      shape.setAttribute('aria-label', title);
      shape.addEventListener('keydown', event => {
        if (!['Enter', ' '].includes(event.key)) return;
        event.preventDefault();
        const box = shape.getBBox();
        center(box.x + box.width / 2, box.y + box.height / 2);
      });
    }
    svg.addEventListener('click', event => {
      const target = event.target;
      if (target.tagName === 'rect') {
        const box = target.getBBox();
        center(box.x + box.width / 2, box.y + box.height / 2);
      } else {
        const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(svg.getScreenCTM().inverse());
        center(point.x, point.y);
      }
    });
    rect = document.createElementNS(svgNS, 'rect');
    rect.classList.add('review-map-frame');
    rect.setAttribute('aria-hidden', 'true');
    svg.append(rect);
    frame(view.view);
    view.app.runMotion(panel, [{ opacity: 0, translate: '0 5px' }, { opacity: 1, translate: '0 0' }], { channel: 'review-minimap', duration: 180 });
  }
  button.addEventListener('click', event => {
    event.stopPropagation();
    open(panel.hidden);
  });
  panel.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    event.stopPropagation();
    open(false);
    button.focus();
  });
}

function transitions(app) {
  const controller = app.knowledgeWorkspace;
  const openBoard = controller.openBoard.bind(controller);
  const runMotion = app.runMotion.bind(app);
  let origin;
  controller.openBoard = async (id, pane) => {
    const kb = document.getElementById('kb-modal');
    const thumbnail = kb?.querySelector(`[data-kw-board="${CSS.escape(id)}"] .char-img`);
    if (!kb?.classList.contains('active') || !thumbnail?.getClientRects().length) return openBoard(id, pane);
    const snapshot = kb.cloneNode(true);
    snapshot.removeAttribute('id');
    snapshot.querySelectorAll('[id], [data-kw-manager]').forEach(element => {
      element.removeAttribute('id');
      element.removeAttribute('data-kw-manager');
    });
    snapshot.classList.add('review-manager-backdrop');
    snapshot.inert = true;
    snapshot.setAttribute('aria-hidden', 'true');
    const request = { id, bounds: thumbnail.getBoundingClientRect(), snapshot };
    origin = request;
    try { await openBoard(id, pane); }
    finally { if (origin === request) origin = null; }
  };
  app.runMotion = (element, frames, options) => {
    if (options?.channel !== 'workspace-mode' || app.shouldReduceSurfaceMotion()) return runMotion(element, frames, options);
    const root = element.matches('.kw-world') ? element.closest('.knowledge-workspace') : null;
    if (origin && root?.dataset.knowledgeWorkspace === origin.id) {
      const { snapshot, bounds } = origin;
      const area = root.getBoundingClientRect();
      const sx = bounds.width / area.width;
      const sy = bounds.height / area.height;
      const enterFrom = `translate(${bounds.left - area.left}px,${bounds.top - area.top}px) scale(${sx},${sy})`;
      document.body.append(snapshot);
      root.classList.add('review-opening');
      const motion = runMotion(root, [
        { transform: enterFrom, borderRadius: `${20 / sx}px / ${20 / sy}px` },
        { transform: 'none', borderRadius: '0px' },
      ], { ...options, duration: 420, easing: WORKSPACE_MOTION.easing });
      for (const tools of root.querySelectorAll('.kw-topbar, .kw-bottom')) runMotion(tools, [{ opacity: 0 }, { opacity: 0, offset: .3 }, { opacity: 1 }], { channel: 'review-open-tools', duration: 420 });
      motion.finished.finally(() => {
        snapshot.remove();
        root.classList.remove('review-opening');
      });
      return motion;
    }
    if (element.matches('.kw-mode-surface') && frames.length === 3) {
      return runMotion(element, [
        { ...frames[0], easing: WORKSPACE_MOTION.easing },
        { ...frames[1], offset: .94 },
        frames[2],
      ], { ...options, duration: 420 });
    }
    return runMotion(element, frames, options);
  };
}

export function install(app, scene) {
  document.body.dataset.reviewImprovement = scene;
  const style = document.createElement('link');
  style.rel = 'stylesheet';
  style.href = '/__review/improvements.css';
  document.head.append(style);
  if (scene === 'search') focusSearch();
  if (scene === 'hierarchy') hierarchy();
  if (scene === 'drag') dropFeedback();
  if (scene === 'zoom') zoomDetails();
  if (scene === 'minimap') minimap();
  if (scene === 'transition') transitions(app);
  return view => {
    if (scene === 'split') compactTools(view);
    if (scene === 'minimap') installMap(view);
  };
}
