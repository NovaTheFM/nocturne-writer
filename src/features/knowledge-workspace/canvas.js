import { visualFrames } from '../../core/visual-frames.js';
import { canvasVisibility } from '../../core/compute.js';
import { t } from '../../core/i18n.js';
import { escapeHtml as esc } from '../../core/utils.js';
import { camera, screenToWorld, zoomAt, fitCamera, createNode, ancestors, indexNodes, nodeStates, isPinned, canTransform, canArrange, selectionRoots, removeNodes } from './model.js';
import { WorkspaceCamera, MagneticAxis, ResizeMagnetAxis, PositionMagnet, geometryTargets } from './camera.js';
import { containerLayout, orderedChildren, isContainer, isExpanded, isFreeGroup, insertionIndex, placeInContainer, CONTAINER_PADDING, CONTAINER_HEADER, CONTAINER_GAP, CONTAINER_BORDER } from './layout.js';
import { WorkspaceMotion, WORKSPACE_MOTION, resizeHandles, smoothScroll, cancelSmoothScroll } from './motion.js';
import { CanvasActions } from './actions.js';

const button = (action, icon, title, text = '', className = '') => `<button type="button" class="${className || (text ? 'pill-btn' : 'btn-icon')}" data-kw-action="${action}" title="${esc(t(title))}" aria-label="${esc(t(title))}"><i class="bx ${icon}" aria-hidden="true"></i>${text ? `<span>${esc(t(text))}</span>` : ''}</button>`;
const inputTarget = target => target.closest('input, textarea, select, [contenteditable="true"], .knowledge-window');

export class KnowledgeCanvas extends CanvasActions {
  constructor(controller, root, board) {
    super(); Object.assign(this, { controller, app: controller.app, root, board });
    this.selection = new Set(); this.history = controller.historyFor(board.id); this.elements = new Map(); this.overrides = new Map(); this.restoreScrollOffsets(); this.scrollTargets = new WeakMap(); this.measureCache = new Map(); this.deleting = new Set();
    this.abort = new AbortController(); this.pointers = new Map(); this.motion = new WorkspaceMotion(this.app);
    root.tabIndex = 0; root.setAttribute('aria-label', t('Рабочая область'));
    root.innerHTML = `<div class="kw-viewport" tabindex="0" aria-label="${esc(t('Холст'))}"><div class="kw-world"></div><div class="kw-marquee" hidden></div><div class="kw-empty"><i class="bx bx-shape-circle"></i><h2>${esc(t('Место для ваших идей'))}</h2><p>${esc(t('Добавляйте материалы, собирайте их в группы и находите новые связи.'))}</p>${button('add', 'bx-plus', 'Добавить материал', 'Добавить материал')}</div></div>
      <div class="kw-topbar"><div class="kw-navigation">${button('exit', 'bx-arrow-back', 'Вернуться в базу знаний')}<button type="button" class="kw-board-switch" data-kw-action="manager" aria-haspopup="dialog"><span></span><i class="bx bx-chevron-down" aria-hidden="true"></i></button></div><div class="kw-top-actions" role="group" aria-label="${esc(t('Действия рабочей области'))}">${button('add', 'bx-plus', 'Добавить материал', 'Добавить')}${button('create', 'bx-shape-square', 'Создать на холсте')}${button('search', 'bx-search', 'Найти объект')}${button('area-menu', 'bx-dots-horizontal-rounded', 'Действия рабочей области')}</div></div>
      <div class="kw-bottom"><div class="kw-status" role="status" aria-live="polite"></div><div class="kw-camera-tools" role="group" aria-label="${esc(t('Управление холстом'))}">${button('undo', 'bx-undo', 'Отменить действие')}${button('redo', 'bx-redo', 'Повторить действие')}<span class="kw-tool-divider" aria-hidden="true"></span>${button('grid', 'bx-dots-horizontal', 'Точечная сетка')}${button('align', 'bx-grid', 'Выравнивание')}${button('magnet', 'bx-magnet', 'Магнит')}<span class="kw-tool-divider" aria-hidden="true"></span>${button('zoom-out', 'bx-minus', 'Уменьшить масштаб')}<button type="button" class="kw-zoom" data-kw-action="reset-zoom" title="${esc(t('Сбросить масштаб'))}">100%</button>${button('zoom-in', 'bx-plus', 'Увеличить масштаб')}${button('fit', 'bx-target-lock', 'Показать всё')}</div></div><div class="kw-window-layer"></div>`;
    this.viewport = root.querySelector('.kw-viewport'); this.world = root.querySelector('.kw-world'); this.marquee = root.querySelector('.kw-marquee');
    this.camera = new WorkspaceCamera(board.camera, {
      settings: () => this.app.state.settings, reduced: () => this.app.shouldReduceSurfaceMotion(),
      frame: value => this.applyCamera(value),
      settled: value => {
        if (Object.keys(value).some(key => value[key] !== this.board.camera[key])) {
          this.board.camera = { ...value };
          this.controller.repository.changed(this.board.id);
        }
        this.interaction(false, this.camera);
        this.scheduleCull();
      },
    });
    this.measurer = document.createElement('div'); this.measurer.className = 'kw-text-measure'; document.body.append(this.measurer);
    const options = { signal: this.abort.signal };
    for (const [event, method] of [['click', 'click'], ['contextmenu', 'contextMenu'], ['keydown', 'keydown']]) root.addEventListener(event, value => this[method](value), options);
    root.addEventListener('focusin', event => {
      const id = event.target.dataset.kwNode;
      if (id && !this.selection.has(id)) {
        this.selection = new Set([id]);
        this.render();
      }
    }, options);
    const releaseHand = () => { this.space = false; root.classList.remove('kw-hand'); };
    document.addEventListener('keyup', event => { if (event.code === 'Space') releaseHand(); }, options);
    window.addEventListener('blur', () => { releaseHand(); this.cancelGesture(); }, options);
    for (const [event, method] of [['pointerdown', 'pointerDown'], ['pointermove', 'pointerMove'], ['pointerup', 'pointerUp']]) this.viewport.addEventListener(event, value => this[method](value), options);
    this.viewport.addEventListener('pointercancel', event => { if (this.pointers.has(event.pointerId)) this.cancelGesture(); }, options);
    this.viewport.addEventListener('lostpointercapture', event => { if (this.gesture?.pointerId === event.pointerId) this.cancelGesture(); }, options);
    this.viewport.addEventListener('auxclick', event => { if (event.button === 1) event.preventDefault(); }, options);
    this.viewport.addEventListener('wheel', event => this.wheel(event), { ...options, passive: false });
    this.viewportSize = { width: this.viewport.clientWidth, height: this.viewport.clientHeight };
    this.resize = new ResizeObserver(() => {
      const width = this.viewport.clientWidth, height = this.viewport.clientHeight;
      if (width && height) {
        const previous = this.viewportSize;
        this.viewportSize = { width, height };
        if (!this.gesture && previous.width && previous.height && (width !== previous.width || height !== previous.height)) {
          this.camera.reframe((width - previous.width) / 2, (height - previous.height) / 2);
        }
      }
      this.schedule();
      controller.windows.reflow(this);
    });
    this.resize.observe(this.viewport);
    document.fonts.addEventListener('loadingdone', () => { this.measureCache.clear(); this.schedule(); }, options);
    document.fonts.ready.then(() => { if (!this.abort.signal.aborted && root.isConnected) { this.measureCache.clear(); this.render(); } });
    this.render(); controller.windows.restore(this);
  }
  get view() { return this.camera.current; }
  set view(value) { this.camera.set(value); this.board.camera = camera(value); }
  point(event) { const rect = this.viewport.getBoundingClientRect(); return { x: event.clientX - rect.left, y: event.clientY - rect.top }; }
  worldPoint(event) { return screenToWorld(this.point(event), this.view); }
  insertionPoint() { return screenToWorld({ x: this.viewport.clientWidth / 2 - 100, y: this.viewport.clientHeight / 2 - 60 }, this.view); }
  currentNodes() { return this.board.nodes.filter(node => this.rects?.has(node.id) && !this.rects.get(node.id).miniature); }
  interaction(active, owner = this) {
    if (this.controller.repository.setInteracting(this.board.id, owner, active)) void this.controller.reload().catch(error => this.app.toast(error.message));
  }
  restoreScrollOffsets() {
    this.scrollOffsets = new Map(this.board.nodes.flatMap(node => {
      const offset = this.board.folderViews?.[node.id];
      return node.kind === 'folder' && Number.isFinite(offset?.y) ? [[node.id, { x: 0, y: Math.max(0, offset.y) }]] : [];
    }));
  }
  changed() { this.controller.repository.changed(this.board.id); this.controller.refresh(this.board.id, this); }
  transact(operation, { containerId = null, origins = new Map() } = {}) {
    const before = this.motion.capture(this.elements), snapshot = this.history.snapshot(this.board); operation();
    if (this.history.record(snapshot, this.board)) this.changed();
    this.render(); this.motion.layout(before, this.elements, { containerId, origins });
    const previousIds = new Set(snapshot.map(node => node.id));
    for (const node of this.board.nodes) if (!previousIds.has(node.id)) { const element = this.elements.get(node.id); if (element && !origins.has(node.id)) this.motion.enter(element); }
  }
  schedule() { this.layoutPending = true; this.scheduleCull(); }
  scheduleCull() {
    if (!this.raf && !this.abort.signal.aborted) this.raf = visualFrames.request(() => {
      this.raf = null;
      if (this.layoutPending) this.render();
      else if (!this.exiting) this.renderVisible({ reuse: true });
    });
  }
  textSize(node, available = null) {
    const style = ['heading', 'caption'].includes(node.textStyle) ? node.textStyle : 'body', fixed = Number.isFinite(node.wrapWidth) && node.wrapWidth > 0, width = Math.max(24, Math.min(available || Infinity, fixed ? node.wrapWidth : 420)), fontSize = Number.isFinite(node.fontSize) ? Math.max(8, Math.min(128, node.fontSize)) : null, key = `${style}\0${width}\0${fixed}\0${fontSize}\0${node.textHeight || 0}\0${node.text}\0${this.app.state.settings.uiFontFamily}`;
    if (this.measureCache.has(key)) return this.measureCache.get(key);
    this.measurer.className = `kw-text-measure kw-text-${style}`; Object.assign(this.measurer.style, { width: fixed ? `${width}px` : 'max-content', maxWidth: `${width}px`, fontSize: fontSize ? `${fontSize}px` : '' }); this.measurer.textContent = node.text || t('Текст');
    const box = this.measurer.getBoundingClientRect(), minHeight = Math.max(22, box.height + 6), size = { width: Math.max(24, box.width + 6), height: Math.max(minHeight, node.textHeight || 0), minHeight };
    const capacity = Math.max(400, this.board.nodes.length * 3);
    if (this.measureCache.size >= capacity) this.measureCache.delete(this.measureCache.keys().next().value);
    this.measureCache.set(key, size);
    return size;
  }
  applyCamera(view) {
    this.freezeHover(!!this.camera.moving || ['pan', 'pinch'].includes(this.gesture?.type));
    const key = `${view.x},${view.y},${view.zoom},${this.board.gridSize}`;
    if (this.cameraStyle === key) return;
    this.cameraStyle = key;
    if (this.camera.moving) this.interaction(true, this.camera);
    this.root.dataset.zoom = String(view.zoom); this.world.style.transform = `translate(${view.x}px,${view.y}px) scale(${view.zoom})`;
    let size = this.board.gridSize * view.zoom; while (size < 12) size *= 4;
    for (const [key, value] of [['size', size], ['x', view.x], ['y', view.y]]) this.viewport.style.setProperty(`--kw-grid-${key}`, `${value}px`);
    this.root.querySelector('.kw-zoom').textContent = `${Math.round(view.zoom * 100)}%`;
    if ((!this.gesture || ['pan', 'pinch'].includes(this.gesture.type)) && performance.now() - (this.lastCull || 0) > 35) this.scheduleCull();
  }
  freezeHover(moving) {
    if (moving === !!this.frozenHover) return;
    if (moving) {
      this.frozenHover = [...this.root.querySelectorAll('.kw-object-surface, .lore-card-actions, .lore-card-actions button, .lore-card-actions i')];
      for (const element of this.frozenHover) { const style = getComputedStyle(element); element.style.setProperty('--kw-frozen-transform', style.transform); element.style.setProperty('--kw-frozen-opacity', style.opacity); }
      this.root.classList.add('kw-camera-moving');
    } else { this.root.classList.remove('kw-camera-moving'); for (const element of this.frozenHover || []) { element.style.removeProperty('--kw-frozen-transform'); element.style.removeProperty('--kw-frozen-opacity'); } this.frozenHover = null; }
  }
  render() {
    if (this.exiting) return;
    this.layoutPending = false;
    this.byId = indexNodes(this.board);
    this.nodeStates = nodeStates(this.board);
    this.rects = this.layout({ states: this.nodeStates });
    this.applyCamera(this.view); this.viewport.classList.toggle('kw-grid-visible', this.board.grid);
    this.selection = new Set([...this.selection].filter(id => this.byId.has(id)));
    this.renderVisible();
    this.root.querySelector('.kw-empty').hidden = this.board.nodes.length > 0; this.root.querySelector('.kw-board-switch span').textContent = this.board.title;
    for (const key of ['grid', 'align', 'magnet']) this.root.querySelector(`[data-kw-action="${key}"]`).setAttribute('aria-pressed', String(this.board[key]));
    this.root.querySelector('[data-kw-action="undo"]').disabled = !this.history.undoStack.length; this.root.querySelector('[data-kw-action="redo"]').disabled = !this.history.redoStack.length; this.status();
  }
  renderVisible({ reuse = false } = {}) {
    this.lastCull = performance.now();
    const visible = new Set(), folders = [], zoom = this.view.zoom, width = this.viewport.clientWidth, height = this.viewport.clientHeight;
    const mask = canvasVisibility(this.rects, this.view, width, height);
    let index = 0;
    for (const [id, geometry] of this.rects) {
      if (mask?.[index++] === 0) continue;
      const node = this.byId.get(id); if (!node) continue;
      if (geometry.miniHidden && !this.elements.has(id)) continue;
      if (!mask) {
        const x = geometry.worldX * zoom + this.view.x, y = geometry.worldY * zoom + this.view.y;
        if (x > width + 260 || y > height + 260 || x + geometry.width * zoom < -260 || y + geometry.height * zoom < -260) continue;
      }
      if (geometry.parentId && !visible.has(geometry.parentId)) continue;
      visible.add(id); let element = this.elements.get(id);
      if (reuse && element && !element.hidden) continue;
      if (!element) { element = this.createElement(node); this.elements.set(id, element); }
      element.hidden = false;
      const parent = geometry.parentId ? this.elements.get(geometry.parentId)?.querySelector('.kw-container-content') : this.world;
      if (parent && element.parentElement !== parent) parent.append(element);
      this.updateElement(element, node, geometry);
      if (geometry.scrollable) folders.push([id, element.querySelector('.kw-container-scroll')]);
    }
    for (const [id, element] of this.elements) if (!visible.has(id) && !element.contains(document.activeElement)) {
      if (this.nodeStates.get(id)?.folded && element.isConnected) { element.hidden = true; continue; }
      this.motion.cancel(element); element.remove(); this.elements.delete(id);
    }
    for (const [id, scroll] of folders) {
      const offset = this.scrollOffsets.get(id)?.y || 0;
      if (Math.abs(scroll.scrollTop - offset) > 1) {
        this.scrollTargets.set(scroll, offset);
        scroll.scrollTo({ top: offset, behavior: 'instant' });
      }
    }
    if (this.pendingFocus && !this.camera.moving) {
      const target = this.elements.get(this.pendingFocus);
      if (target && !target.inert) { this.pendingFocus = null; target.focus({ preventScroll: true }); }
    }
  }
  layout({ preview = this.gesture?.preview || this.externalPreview, overrides = this.overrides, states } = {}) {
    const rects = containerLayout(this.board, { textSize: (node, width) => this.textSize(node, width), overrides, preview, moving: new Set(this.gesture?.moving || []), scroll: this.scrollOffsets, titleFor: node => this.controller.entities.resolve(node.ref)?.title || node.title || node.text || '', states });
    if (this.gesture?.type === 'move') for (const id of this.gesture.moving) {
      const source = this.gesture.targets.get(id), position = rects.get(id); if (!source?.children.length || !position) continue;
      const dx = position.worldX - source.worldX, dy = position.worldY - source.worldY;
      const freeze = geometry => { const copy = { ...geometry, worldX: geometry.worldX + dx, worldY: geometry.worldY + dy, children: geometry.children.map(freeze) }; rects.set(copy.id, copy); return copy; };
      Object.assign(position, { width: source.width, height: source.height, contentWidth: source.contentWidth, contentHeight: source.contentHeight, children: source.children.map(freeze) });
    }
    return rects;
  }
  createElement(node) {
    const element = document.createElement('article'); element.dataset.kwNode = node.id; element.tabIndex = 0;
    if (isContainer(node)) {
      element.innerHTML = `<div class="kw-presence"><div class="kw-object-surface kw-container-surface"><header class="kw-container-head"><i class="bx ${node.kind === 'folder' ? 'bx-folder' : 'bx-collection'}"></i><div><strong></strong><small></small></div><span class="kw-container-pin"></span>${node.kind === 'folder' ? button('collapse-folder', 'bx-collapse-alt', 'Свернуть папку') : ''}${button('node-menu', 'bx-dots-horizontal-rounded', 'Действия объекта')}</header><div class="kw-folder-preview"></div><div class="kw-container-scroll"><div class="kw-container-content"></div></div></div></div>${resizeHandles()}`;
      const scroll = element.querySelector('.kw-container-scroll');
      scroll.addEventListener('scroll', () => {
        if (!element.hasAttribute('data-kw-scrollable')) return;
        if (this.scrollTargets.has(scroll)) {
          const target = this.scrollTargets.get(scroll);
          if (Math.abs(scroll.scrollTop - target) <= 1) this.scrollTargets.delete(scroll);
          return;
        }
        this.setFolderScroll(node.id, scroll.scrollTop);
      }, { passive: true });
      scroll.addEventListener('wheel', event => {
        if (element.hasAttribute('data-kw-scrollable') && !event.ctrlKey && !event.metaKey) {
          this.scrollTargets.delete(scroll);
          smoothScroll(event, scroll, this.app);
        }
      }, { passive: false });
      scroll.addEventListener('pointerdown', () => {
        this.scrollTargets.delete(scroll);
        cancelSmoothScroll(scroll);
      }, { passive: true });
    } else if (node.kind === 'text') {
      element.innerHTML = `<div class="kw-presence"><i class="bx bx-text kw-text-symbol" aria-hidden="true"></i><div class="kw-text-content" contenteditable="false" role="textbox" aria-label="${esc(t('Текст на холсте'))}"></div></div>${resizeHandles()}`;
      element.addEventListener('input', event => this.textInput(node.id, event)); element.addEventListener('paste', event => { if (event.target.isContentEditable) { event.preventDefault(); document.execCommand('insertText', false, event.clipboardData.getData('text/plain')); } });
    } else element.innerHTML = `<div class="kw-presence"><div class="kw-object-surface"></div></div>${resizeHandles()}`;
    return element;
  }
  updateElement(element, node, geometry) {
    const { pinned, canTransform: transformable } = this.nodeStates.get(node.id);
    const moving = this.gesture?.moving?.includes(node.id), selected = this.selection.has(node.id);
    const pressed = this.gesture?.type === 'move' && selected && transformable;
    element.className = `kw-node kw-${node.kind}${selected ? ' kw-selected' : ''}${pinned ? ' kw-pinned' : ''}${pressed ? ' kw-pressed' : ''}${moving ? ' kw-dragging' : ''}${this.deleting.has(node.id) ? ' kw-deleting' : ''}${geometry.expanded ? ' kw-expanded' : ''}${(this.gesture?.preview || this.externalPreview)?.parentId === node.id ? ' kw-drop-target' : ''}`;
    element.style.transform = `translate(${geometry.x}px,${geometry.y}px) scale(${geometry.displayScale || 1})`; element.style.width = `${geometry.width}px`; element.style.height = `${geometry.height}px`; element.style.setProperty('--kw-radius', `${Math.min(20, geometry.width / 5, geometry.height / 5)}px`);
    element.style.setProperty('--kw-content-width', `${geometry.sourceWidth || geometry.width}px`);
    element.toggleAttribute('data-kw-miniature', !!geometry.miniature); if (geometry.miniature) element.dataset.kwMini = node.id; else delete element.dataset.kwMini;
    element.inert = !!geometry.miniature;
    if (geometry.miniature) {
      const sourceRadius = node.kind === 'text' ? 3 : node.kind === 'reference' ? parseFloat(getComputedStyle(this.root).getPropertyValue(node.ref?.type === 'locations' || node.ref?.type === 'timeline' ? '--radius-md' : '--radius-lg')) || 20 : 20;
      element.style.setProperty('--kw-compact-radius', `${sourceRadius * geometry.width / geometry.sourceWidth}px`);
    }
    element.style.opacity = geometry.miniHidden ? '0' : '1';
    element.style.zIndex = String(moving || pressed ? 10000 : 100 + (node.z || 1));
    element.toggleAttribute('data-kw-contained', !!geometry.parentId);
    element.toggleAttribute('data-kw-transform-locked', !transformable);
    const parent = this.byId.get(node.parentId);
    element.toggleAttribute('data-kw-resize-disabled', !!parent && (parent.kind === 'folder' || parent.allowChildResize === false || !!geometry.separator));
    element.toggleAttribute('data-kw-ordered-child', !!parent && !isFreeGroup(parent));
    element.toggleAttribute('data-kw-separator', !!geometry.separator);
    if (isContainer(node)) {
      element.querySelector('.kw-container-head strong').textContent = node.title; element.querySelector('.kw-container-head small').textContent = node.text || '';
      element.setAttribute('aria-label', node.title);
      const pin = element.querySelector('.kw-container-pin'); pin.hidden = transformable;
      if (!pin.firstChild) pin.innerHTML = '<i class="bx bx-pin" aria-hidden="true"></i>';
      const preview = element.querySelector('.kw-folder-preview'), html = geometry.children.some(child => this.byId.get(child.id)?.kind !== 'text') ? '' : '<i class="bx bx-folder-open kw-folder-empty-icon" aria-hidden="true"></i>';
      if (preview.__html !== html) { preview.innerHTML = html; preview.__html = html; }
      element.querySelector('.kw-container-content').style.height = `${geometry.contentHeight}px`;
      element.querySelector('.kw-container-content').style.width = `${geometry.contentWidth}px`;
      element.dataset.layoutMode = isFreeGroup(node) ? 'free' : 'ordered';
      element.toggleAttribute('data-kw-scrollable', !!geometry.scrollable);
    } else if (node.kind === 'text') {
      const content = element.querySelector('.kw-text-content'); content.className = `kw-text-content kw-text-${['heading', 'caption'].includes(node.textStyle) ? node.textStyle : 'body'}`;
      if (!content.isContentEditable && content.textContent !== node.text) content.textContent = node.text || t('Текст');
      Object.assign(content.style, { maxWidth: 'none', fontSize: Number.isFinite(node.fontSize) ? `${node.fontSize}px` : '', textAlign: node.textAlign === 'center' ? 'center' : 'left' }); element.setAttribute('aria-label', node.text || t('Текст'));
    } else {
      const title = this.controller.entities.resolve(node.ref)?.title || t('Материал недоступен');
      const html = this.controller.entities.cardMarkup(node.ref, `<div class="lore-card-actions">${button('node-menu', 'bx-dots-horizontal-rounded', 'Действия объекта', '', 'note-actions-trigger')}</div>${pinned ? '<span class="kw-native-pin"><i class="bx bx-pin"></i></span>' : ''}`);
      if (element.__cardHtml !== html) {
        const template = document.createElement('template'); template.innerHTML = html;
        const rendered = template.content.firstElementChild, surface = element.querySelector('.kw-object-surface');
        const sameType = ['loc-card', 'timeline-item', 'knowledge-document-card'].every(kind => surface.classList.contains(kind) === rendered.classList.contains(kind)) && !!element.__cardHtml;
        surface.className = `${rendered.className} kw-object-surface`;
        if (!sameType) surface.innerHTML = rendered.innerHTML;
        else {
          for (const selector of ['h3', 'p', 'footer', '.kw-document-head', '.timeline-date', '.timeline-event-associations', '.subtimeline-count']) {
            const current = surface.querySelector(selector), next = rendered.querySelector(selector);
            if (current && next && current.innerHTML !== next.innerHTML) { current.innerHTML = next.innerHTML; current.className = next.className; }
            else if (current && !next) current.remove();
            else if (next && !current) (surface.querySelector('.timeline-content') || surface).append(next);
          }
          for (const selector of ['.char-img', '.loc-img']) { const current = surface.querySelector(selector), next = rendered.querySelector(selector); if (current && next && current.innerHTML !== next.innerHTML) current.innerHTML = next.innerHTML; }
          const pin = surface.querySelector('.kw-native-pin'); if (pinned && !pin) surface.append(rendered.querySelector('.kw-native-pin')); else if (!pinned) pin?.remove();
        }
        element.__cardHtml = html;
      }
      element.setAttribute('aria-label', title);
    }
  }
  status() {
    const status = this.controller.statuses.get(this.board.id), element = this.root.querySelector('.kw-status');
    const saving = this.controller.repository.dirty(this.board.id) || this.camera.moving || this.deleting.size;
    const label = saving ? t('Сохраняем…') : t('Сохранено');
    const state = status?.state === 'error'
      ? `<button type="button" data-kw-action="retry" class="kw-save kw-save-error" title="${esc(status.error?.message || '')}"><i class="bx bx-error-circle" aria-hidden="true"></i>${esc(t('Не сохранено — повторить'))}</button>`
      : `<span class="kw-save"><i class="bx ${saving ? 'bx-time-five' : 'bx-check-circle'}" aria-hidden="true"></i>${esc(label)}</span>`;
    const html = state + (this.selection.size ? `<span>${esc(t('Выбрано'))} ${this.selection.size}</span>` : '');
    if (element.innerHTML !== html) element.innerHTML = html;
  }
  click(event) { if (event.target.closest('.knowledge-window')) return; const anchor = event.target.closest('[data-kw-action]'); if (anchor) { event.stopPropagation(); void this.action(anchor.dataset.kwAction, event, anchor).catch(error => this.app.toast(error.message)); } else if (event.target.closest('[data-kw-node]') || Date.now() < (this.suppressClick || 0)) event.stopPropagation(); }
  async action(action, event, anchor) {
    if (action === 'exit') await this.controller.exit(this);
    else if (action === 'manager') this.controller.openManager(this, anchor);
    else if (action === 'add') this.controller.chooseMaterial(this);
    else if (action === 'create' || action === 'node-menu') { const rect = anchor.getBoundingClientRect(), id = anchor.closest('[data-kw-node]')?.dataset.kwNode; this.contextMenuAt(rect.left, rect.bottom + 6, action === 'create' ? [] : this.selection.has(id) ? [...this.selection] : [id], anchor); }
    else if (action === 'collapse-folder') this.toggleFolder(this.board.nodes.find(node => node.id === anchor.closest('[data-kw-node]').dataset.kwNode));
    else if (action === 'area-menu') { const rect = anchor.getBoundingClientRect(); this.controller.areaMenu(this, rect.left, rect.bottom + 6, anchor); }
    else if (['grid', 'align', 'magnet'].includes(action)) {
      this.board[action] = !this.board[action];
      if (action === 'align') for (const axis of ['gridX', 'gridY', 'sizeX', 'sizeY']) this.gesture?.[axis]?.reset();
      if (action === 'magnet') { this.gesture?.magnet.reset(); if (this.gesture) { this.gesture.magnetCandidate = null; this.gesture.magnetPreview = null; } visualFrames.cancel(this.magnetRaf); this.magnetRaf = null; this.clearPlacementPreview(); }
      this.changed(); this.render();
    }
    else if (action === 'fit') this.fit();
    else if (['zoom-in', 'zoom-out', 'reset-zoom'].includes(action)) this.camera.zoom({ x: this.viewport.clientWidth / 2, y: this.viewport.clientHeight / 2 }, action === 'reset-zoom' ? 1 / this.camera.target.zoom : action === 'zoom-in' ? 1.2 : 1 / 1.2);
    else if (action === 'undo' || action === 'redo') { if (this.deletion) { if (action === 'undo') this.pendingUndo = true; return; } const before = this.motion.capture(this.elements); if (this.history[action](this.board)) { this.changed(); this.render(); this.motion.layout(before, this.elements); } }
    else if (action === 'search') this.controller.findObject(this);
    else if (action === 'retry') { try { await this.controller.retrySave(this); } catch (error) { this.app.toast(error.message); } }
  }
  fit(nodes = this.board.nodes.filter(node => !node.parentId)) { this.camera.to(fitCamera(nodes.map(node => { const rect = this.rects.get(node.id); return rect ? { x: rect.worldX, y: rect.worldY, width: rect.width, height: rect.height } : node; }), this.viewport.clientWidth, this.viewport.clientHeight)); }
  setFolderScroll(id, y) {
    if (Math.abs((this.scrollOffsets.get(id)?.y || 0) - y) <= .5) return false;
    const offset = { x: 0, y };
    this.scrollOffsets.set(id, offset);
    this.board.folderViews[id] = offset;
    this.controller.repository.changed(this.board.id);
    this.schedule();
    return true;
  }

  async focusObject(id, { expand = false } = {}) {
    const node = this.board.nodes.find(item => item.id === id);
    if (!node || !this.root.isConnected) return;
    this.cancelGesture();
    const reveal = this.revealRequest = {};
    this.root.focus({ preventScroll: true });
    this.selection = new Set([id]);
    const parents = ancestors(this.board, id).filter(parent => parent.kind === 'folder');
    if (expand && parents.some(parent => !parent.expanded)) {
      const before = this.motion.capture(this.elements);
      for (const parent of parents) parent.expanded = true;
      this.changed();
      this.render();
      this.motion.layout(before, this.elements);
      const animations = parents.map(parent => this.motion.active.get(this.elements.get(parent.id))).filter(Boolean);
      await Promise.allSettled(animations.map(animation => animation.finished));
    }
    if (this.revealRequest !== reveal || this.abort.signal.aborted || this.board.nodes.find(item => item.id === id) !== node) return;
    for (const parent of parents) {
      const folder = this.rects.get(parent.id), target = this.rects.get(id);
      if (!folder?.scrollable || !target) continue;
      const contentTop = folder.worldY + CONTAINER_HEADER + CONTAINER_BORDER;
      const windowHeight = folder.height - CONTAINER_HEADER - 2 * CONTAINER_BORDER;
      const current = this.scrollOffsets.get(parent.id)?.y || 0;
      const position = target.worldY - contentTop;
      if (position >= CONTAINER_GAP && position + target.height <= windowHeight - CONTAINER_PADDING) continue;
      const max = Math.max(0, folder.contentHeight + CONTAINER_GAP + CONTAINER_PADDING - windowHeight);
      const offset = Math.max(0, Math.min(max, current + position - Math.max(CONTAINER_GAP, (windowHeight - target.height) / 2)));
      if (this.setFolderScroll(parent.id, offset)) this.render();
    }
    const rect = this.rects.get(id);
    if (!rect) return;
    const width = this.viewport.clientWidth, height = this.viewport.clientHeight;
    const box = { x: rect.worldX, y: rect.worldY, width: rect.width, height: rect.height };
    const zoom = Math.min(this.view.zoom, fitCamera([box], width, height).zoom);
    this.pendingFocus = id;
    this.camera.to({ x: width / 2 - (box.x + box.width / 2) * zoom, y: height / 2 - (box.y + box.height / 2) * zoom, zoom });
    this.render();
  }
  revealNode(id) {
    const rect = this.rects.get(id); if (!rect) return;
    const x = rect.worldX * this.view.zoom + this.view.x, y = rect.worldY * this.view.zoom + this.view.y, right = x + rect.width * this.view.zoom, bottom = y + rect.height * this.view.zoom;
    const dx = x < 30 ? 30 - x : right > this.viewport.clientWidth - 30 ? this.viewport.clientWidth - 30 - right : 0, dy = y < 80 ? 80 - y : bottom > this.viewport.clientHeight - 80 ? this.viewport.clientHeight - 80 - bottom : 0;
    if (dx || dy) this.camera.to({ ...this.view, x: this.view.x + dx, y: this.view.y + dy });
  }
  openFolder(id) { const node = this.board.nodes.find(node => node.id === id); if (node?.kind === 'folder') this.toggleFolder(node, true); }
  toggleFolder(node, expanded = !node.expanded) {
    if (!node || node.kind !== 'folder' || node.expanded === expanded) return;
    const before = this.motion.capture(this.elements), snapshot = this.history.snapshot(this.board);
    node.expanded = expanded; this.history.record(snapshot, this.board); this.changed(); this.render();
    this.motion.layout(before, this.elements, { containerId: node.id });
  }
  screenRect(geometry) {
    if (!geometry) return null;
    const viewport = this.viewport.getBoundingClientRect(), left = viewport.left + this.view.x + geometry.worldX * this.view.zoom, top = viewport.top + this.view.y + geometry.worldY * this.view.zoom;
    const scale = geometry.displayScale || 1;
    return { left, top, width: geometry.width * scale * this.view.zoom, height: geometry.height * scale * this.view.zoom, right: left + geometry.width * scale * this.view.zoom, bottom: top + geometry.height * scale * this.view.zoom };
  }
  miniRect(folder, nodeId) {
    const geometry = this.rects.get(folder.id); if (!geometry) return null;
    const previews = geometry.children.filter(child => !child.miniHidden), child = previews.find(child => child.id === nodeId) || previews.at(-1); if (child) return this.screenRect(this.rects.get(child.id));
    const index = 0;
    const width = (geometry.width - 54) / 2, height = (240 - CONTAINER_HEADER - CONTAINER_GAP - 34) / 2;
    return this.screenRect({ worldX: geometry.worldX + 21 + index % 2 * (width + 12), worldY: geometry.worldY + 1 + CONTAINER_HEADER + CONTAINER_GAP + Math.floor(index / 2) * (height + 12), width, height });
  }
  addNode(kind, values = {}, point, container = null) {
    const position = point || this.insertionPoint(), node = createNode(kind, { ...position, parentId: null, ...(kind === 'reference' ? this.controller.entities.cardSize(values.ref) : {}), ...(isContainer({ kind }) ? { title: t(kind === 'folder' ? 'Новая папка' : 'Новая группа'), layoutMode: 'ordered', allowChildResize: true, snapInside: false } : {}), ...(kind === 'folder' ? { width: 208, height: 240, expanded: false } : {}), z: Math.max(0, ...this.board.nodes.map(item => item.z || 0)) + 1, ...values });
    this.transact(() => { this.board.nodes.push(node); if (container) placeInContainer(this.board, [node.id], container.parentId, container.index); this.selection = new Set([node.id]); }); return node;
  }
  async deleteSelection(ids, explicit = false) {
    if (this.deletion) return this.deletion;
    const nodes = selectionRoots(this.board, ids).filter(node => explicit || canArrange(this.board, node.id));
    if (!nodes.length) return;
    this.deleting = new Set(nodes.map(node => node.id)); this.render();
    this.deletion = Promise.all(nodes.map(node => new Promise(resolve => {
      const element = this.elements.get(node.id)?.querySelector('.kw-presence');
      if (!element || this.app.shouldReduceSurfaceMotion()) resolve();
      else if (element.__nocturneMotions?.has('workspace-presence')) this.app.runMotion(element, [{ opacity: 1, transform: 'scale(1)' }, { opacity: 1, transform: 'scale(1)' }], { channel: 'workspace-presence', duration: 100 }).finished.then(() => this.app.animateShatter(element, resolve));
      else this.app.animateShatter(element, resolve);
    }))).then(() => {
      if (!this.abort.signal.aborted) this.transact(() => { removeNodes(this.board, nodes.map(node => node.id), { explicit }); this.selection.clear(); });
      this.deleting.clear(); this.deletion = null;
      if (this.pendingUndo) { this.pendingUndo = false; this.action('undo'); }
    });
    return this.deletion;
  }
  editText(node, explicit = false) {
    if (!explicit && (isPinned(this.board, node.id) || ancestors(this.board, node.id).some(parent => !canTransform(this.board, parent.id)))) return; const content = this.elements.get(node.id)?.querySelector('.kw-text-content'); if (!content || content.isContentEditable) return;
    const initialText = node.text;
    content.textContent = node.text; content.contentEditable = 'true'; content.focus();
    const range = document.createRange(); range.selectNodeContents(content); range.collapse(false); const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range);
    content.addEventListener('blur', () => {
      content.contentEditable = 'false';
      const before = this.history.snapshot(this.board), previous = before.find(item => item.id === node.id);
      if (previous) {
        previous.text = initialText;
        this.history.record(before, this.board);
      }
      this.render();
    }, { once: true, signal: this.abort.signal });
  }
  textInput(id, event) { const node = this.board.nodes.find(node => node.id === id), content = event.target.closest('.kw-text-content'); if (!node || !content?.isContentEditable) return; node.text = content.innerText; this.changed(); this.schedule(); event.stopPropagation(); }
  wheel(event) {
    const zoomModifier = event.ctrlKey || event.metaKey;
    const scrollsFolder = event.target.closest('.kw-container-scroll')?.closest('[data-kw-scrollable]');
    if ((!zoomModifier && scrollsFolder) || inputTarget(event.target)) return;
    event.preventDefault();
    if (this.gesture) return;
    this.pendingFocus = null; this.revealRequest = null;
    const settings = this.app.state.settings, unit = event.deltaMode === 1 ? 20 : event.deltaMode === 2 ? this.viewport.clientHeight : 1;
    if (settings.workspaceControlProfile !== 'classic' || zoomModifier) this.camera.zoom(this.point(event), Math.exp(-event.deltaY * unit * .0018 * (settings.workspaceZoomSpeed || 100) / 100));
    else { const speed = (settings.workspacePanSpeed || 100) / 100; this.camera.pan(-(event.shiftKey && !event.deltaX ? event.deltaY : event.deltaX) * unit * speed, -(event.shiftKey && !event.deltaX ? 0 : event.deltaY) * unit * speed); }
  }
  pointerDown(event) {
    if (event.button === 2 || event.button !== 1 && (inputTarget(event.target) || event.target.closest('button'))) return;
    if (event.target.closest('.kw-deleting')) return;
    const insideScroll = event.target.closest('.kw-container-scroll'), closestNode = event.target.closest('[data-kw-node]');
    if (event.button !== 1 && insideScroll && closestNode === insideScroll.closest('[data-kw-node]')) return;
    this.controller.closeMenu(); this.pendingFocus = null; this.revealRequest = null; this.root.focus({ preventScroll: true }); if (this.camera.raf) this.camera.flush(); else this.camera.stop(); this.pointers.set(event.pointerId, this.point(event));
    const paneId = this.root.closest('.workspace-pane')?.dataset.paneId; if (paneId && this.app.state.workspace.focusedPaneId !== paneId) this.app.setFocusedPane(paneId);
    this.interaction(true);
    if (event.pointerType === 'touch' && this.pointers.size === 2) { this.cancelGesture(false); const [a, b] = [...this.pointers.values()]; this.gesture = { type: 'pinch', camera: { ...this.view }, distance: Math.hypot(a.x - b.x, a.y - b.y), center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } }; this.viewport.setPointerCapture(event.pointerId); event.preventDefault(); return; }
    if (this.pointers.size > 1) return;
    const node = this.board.nodes.find(node => node.id === event.target.closest('[data-kw-node]')?.dataset.kwNode), type = event.button === 1 || this.space || !node && event.pointerType === 'touch' ? 'pan' : !node ? 'select' : event.target.closest('[data-kw-resize]') ? 'resize' : 'move', modified = event.ctrlKey || event.metaKey || event.shiftKey;
    if (node && type === 'resize') this.selection = new Set([node.id]);
    else if (node && type !== 'pan') { if (modified) { if (this.selection.has(node.id) && !event.shiftKey) this.selection.delete(node.id); else this.selection.add(node.id); } else if (!this.selection.has(node.id)) this.selection = new Set([node.id]); } else if (type === 'select' && !modified) this.selection.clear();
    this.gesture = { id: crypto.randomUUID(), type, pointerId: event.pointerId, nodeId: node?.id, edge: event.target.closest('[data-kw-resize]')?.dataset.kwResize, start: this.point(event), world: this.worldPoint(event), camera: { ...this.view }, modified, before: this.history.snapshot(this.board), selectionBefore: new Set(this.selection), moved: false, touchScroll: event.pointerType === 'touch' && !!insideScroll, started: performance.now(), base: new Map(), moving: [], gridX: new MagneticAxis(), gridY: new MagneticAxis(), sizeX: new ResizeMagnetAxis(), sizeY: new ResizeMagnetAxis(), magnet: new PositionMagnet(), lastTime: performance.now() };
    for (const root of selectionRoots(this.board, [...this.selection])) {
      const element = this.elements.get(root.id), rect = element?.getBoundingClientRect(), logical = this.rects.get(root.id);
      if (rect && logical) {
        const animated = this.motion.active.has(element), origin = animated ? this.worldPoint({ clientX: rect.left, clientY: rect.top }) : { x: logical.worldX, y: logical.worldY };
        const minimumWidth = isContainer(root) ? Math.max(280, ...logical.children.filter(child => !child.separator).map(child => child.width + (isFreeGroup(root) ? child.x : 0) + 2 * (CONTAINER_PADDING + CONTAINER_BORDER))) : root.kind === 'text' ? 32 : 160;
        this.gesture.base.set(root.id, { x: origin.x, y: origin.y, width: animated ? rect.width / this.view.zoom : logical.width, height: animated ? rect.height / this.view.zoom : logical.height, minimumWidth, parentId: root.parentId, separator: !!logical.separator });
      }
    }
    this.gesture.targets = new Map(this.rects);
    this.gesture.clickedId = node?.id;
    if (type === 'move' && node && !this.gesture.base.has(node.id)) this.gesture.nodeId = selectionRoots(this.board, [...this.selection]).find(root => ancestors(this.board, node.id).some(parent => parent.id === root.id))?.id || node.id;
    this.gesture.activeContainerId = this.board.nodes.find(node => node.id === this.gesture.nodeId)?.parentId || null;
    this.viewport.setPointerCapture(event.pointerId); event.preventDefault(); this.render();
    if (event.pointerType === 'touch' && node) this.longPress = setTimeout(() => { if (!this.gesture?.moved) { this.cancelGesture(); this.contextMenuAt(event.clientX, event.clientY, [node.id]); } }, 520);
  }
  pointerMove(event) {
    if (!this.pointers.has(event.pointerId)) return;
    this.pointers.set(event.pointerId, this.point(event));
    const gesture = this.gesture; if (!gesture || gesture.type !== 'pinch' && gesture.pointerId !== event.pointerId) return; gesture.input = { clientX: event.clientX, clientY: event.clientY, altKey: event.altKey };
    if (gesture.type === 'pinch') { if (this.pointers.size < 2) return; const [a, b] = [...this.pointers.values()], center = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, next = zoomAt(gesture.camera, gesture.center, gesture.camera.zoom * Math.hypot(a.x - b.x, a.y - b.y) / Math.max(1, gesture.distance)); this.camera.set({ ...next, x: next.x + center.x - gesture.center.x, y: next.y + center.y - gesture.center.y }); gesture.moved = true; return; }
    const point = this.point(event); if (!gesture.moved && Math.hypot(point.x - gesture.start.x, point.y - gesture.start.y) < 4) return; clearTimeout(this.longPress);
    if (gesture.touchScroll && performance.now() - gesture.started < 190) return;
    if (!gesture.moved) { gesture.moved = true; if (gesture.type === 'move') gesture.pendingMoving = selectionRoots(this.board, [...this.selection]).filter(node => canArrange(this.board, node.id)).map(node => node.id); }
    if (!this.interactionRaf) this.interactionRaf = visualFrames.request(now => { this.interactionRaf = null; this.updateInteraction(now); });
  }
  scheduleInteraction() {
    if (!this.interactionRaf && this.gesture?.moved) this.interactionRaf = visualFrames.request(now => { this.interactionRaf = null; this.updateInteraction(now); });
  }
  snapOptions(parent, event) {
    const free = isFreeGroup(parent), enabled = !event.altKey && (!parent || free);
    const parentRect = free && this.rects.get(parent.id), offset = parentRect && this.scrollOffsets.get(parent.id);
    return { align: enabled && (free ? parent.snapInside : this.board.align), magnet: enabled && this.board.magnet,
      gridSize: this.board.gridSize, parentId: parent?.id || null,
      gridOrigin: parentRect ? { x: parentRect.worldX + CONTAINER_BORDER + CONTAINER_PADDING - (offset?.x || 0), y: parentRect.worldY + CONTAINER_BORDER + CONTAINER_HEADER + CONTAINER_GAP - (offset?.y || 0) } : { x: 0, y: 0 } };
  }
  updateInteraction(now) {
    const gesture = this.gesture; if (!gesture?.input) return;
    if (gesture.pendingMoving) { gesture.layoutBefore = this.motion.capture(this.elements); gesture.moving = gesture.pendingMoving; gesture.pendingMoving = null; for (const id of gesture.moving) this.motion.cancel(this.elements.get(id)); }
    const point = this.point(gesture.input), world = this.worldPoint(gesture.input), dx = point.x - gesture.start.x, dy = point.y - gesture.start.y, dt = now - gesture.lastTime; gesture.lastTime = now;
    if (gesture.type === 'pan') {
      const speed = (this.app.state.settings.workspacePanSpeed || 100) / 100;
      this.camera.set({ ...gesture.camera, x: gesture.camera.x + dx * speed, y: gesture.camera.y + dy * speed }); return;
    }
    if (gesture.type === 'select') {
      const box = { x: Math.min(point.x, gesture.start.x), y: Math.min(point.y, gesture.start.y), width: Math.abs(dx), height: Math.abs(dy) };
      Object.assign(this.marquee.style, { left: `${box.x}px`, top: `${box.y}px`, width: `${box.width}px`, height: `${box.height}px` }); this.marquee.hidden = false;
      this.selection = new Set(gesture.selectionBefore);
      for (const [id, rect] of this.rects) if (!id.startsWith('__slot') && !rect.miniature) {
        const x = rect.worldX * this.view.zoom + this.view.x, y = rect.worldY * this.view.zoom + this.view.y;
        if (x < box.x + box.width && x + rect.width * this.view.zoom > box.x && y < box.y + box.height && y + rect.height * this.view.zoom > box.y) this.selection.add(id);
      }
      this.render(); return;
    }
    const node = this.board.nodes.find(node => node.id === gesture.nodeId), base = gesture.base.get(gesture.nodeId);
    if (!node || !base || !canArrange(this.board, node.id)) return;
    const parent = this.board.nodes.find(item => item.id === node.parentId);
    if (gesture.type === 'resize') {
      if (parent && (parent.kind === 'folder' || parent.allowChildResize === false || base.separator)) return;
      const wx = world.x - gesture.world.x, wy = world.y - gesture.world.y, edge = gesture.edge;
      let width = base.width + (edge.includes('e') ? wx : edge.includes('w') ? -wx : 0), height = base.height + (edge.includes('s') ? wy : edge.includes('n') ? -wy : 0);
      const options = this.snapOptions(parent, gesture.input); options.magnet = this.board.magnet && !gesture.input.altKey;
      const targets = geometryTargets(gesture.targets, { x: edge.includes('w') ? base.x + base.width - width : base.x, y: edge.includes('n') ? base.y + base.height - height : base.y, width, height }, { ...options, resize: true, edge, excluded: new Set([node.id]) });
      if (/[ew]/.test(edge)) width = gesture.sizeX.update(width, targets.x.filter(item => item.value >= base.minimumWidth), this.view.zoom, dt);
      width = Math.max(base.minimumWidth, width);
      const minimumHeight = isContainer(node) ? this.layout({ overrides: new Map(this.overrides).set(node.id, { width, height: 0 }) }).get(node.id).height : node.kind === 'text' ? 22 : node.ref?.type === 'docs' ? 40 : 100;
      if (/[ns]/.test(edge)) height = gesture.sizeY.update(height, targets.y.filter(item => item.value >= minimumHeight), this.view.zoom, dt);
      height = Math.max(minimumHeight, height);
      if (node.kind === 'text') { const minimum = this.textSize({ ...node, wrapWidth: Math.max(24, width - 6), textHeight: 0 }).minHeight; height = /[ns]/.test(edge) ? Math.max(height, minimum) : Math.max(minimum, node.textHeight || 0); }
      const before = this.motion.capture(this.elements), previous = this.rects, hierarchy = [node, ...ancestors(this.board, node.id)], direct = new Set(hierarchy.map(node => node.id));
      const heightOnly = !/[ns]/.test(edge) && isContainer(node) ? new Set(hierarchy.map(node => node.id)) : new Set();
      for (const id of direct) if (!heightOnly.has(id)) this.motion.cancel(this.elements.get(id));
      const geometry = { x: edge.includes('w') ? base.x + base.width - width : base.x, y: edge.includes('n') ? base.y + base.height - height : base.y, width, height: isContainer(node) && !/[ns]/.test(edge) ? undefined : height };
      if (isFreeGroup(parent)) { const local = this.localPosition(parent.id, geometry); geometry.localX = local.x; geometry.localY = local.y; }
      this.overrides.set(node.id, geometry);
      const constrained = this.layout().get(node.id);
      if (constrained && isContainer(node)) { geometry.width = constrained.width; if (geometry.height !== undefined) geometry.height = constrained.height; }
      this.render();
      const affected = new Map([...this.elements].filter(([id]) => {
        const from = previous.get(id), to = this.rects.get(id); if (!from || !to || direct.has(id) && !heightOnly.has(id)) return false;
        const parent = this.rects.get(to.parentId), visual = before.get(id), outside = parent && visual && (visual.left - visual.parentLeft) / visual.parentScale + visual.fullWidth > parent.contentWidth + .5;
        return outside || Math.abs(from.x - to.x) + Math.abs(from.y - to.y) + Math.abs(from.width - to.width) + Math.abs(from.height - to.height) > .1;
      }));
      if (affected.size) this.motion.layout(before, affected, { heightOnly, bounds: this.rects });
      this.clearPlacementPreview();
    } else {
      const target = this.dropTarget(gesture.input, gesture.moving, { rects: gesture.targets, previousId: gesture.activeContainerId, retainedBounds: gesture.dropBounds });
      gesture.activeContainerId = target?.id || null;
      gesture.phase = !target ? 'extracting' : target.id === parent?.id ? 'sorting-source' : 'over-target';
      let moveX = world.x - gesture.world.x, moveY = world.y - gesture.world.y;
      const excluded = new Set(this.board.nodes.filter(item => gesture.moving.includes(item.id) || ancestors(this.board, item.id).some(parent => gesture.moving.includes(parent.id))).map(item => item.id));
      const raw = { x: base.x + moveX, y: base.y + moveY, width: base.width, height: base.height };
      const options = this.snapOptions(target, gesture.input);
      const targets = geometryTargets(gesture.targets, raw, { ...options, magnet: false, excluded });
      moveX = gesture.gridX.update(raw.x, targets.x, this.view.zoom, dt) - base.x;
      moveY = gesture.gridY.update(raw.y, targets.y, this.view.zoom, dt) - base.y;
      gesture.pointerPosition = Object.freeze({ ...point }); gesture.freePosition = Object.freeze(raw);
      gesture.dragPosition = Object.freeze({ x: base.x + moveX, y: base.y + moveY, width: base.width, height: base.height });
      for (const id of gesture.moving) { const origin = gesture.base.get(id); if (origin) this.overrides.set(id, { x: origin.x + moveX, y: origin.y + moveY, width: origin.width, height: origin.height }); }
      const preview = target ? { parentId: target.id, index: insertionIndex(this.layout({ preview: null }), this.board, target.id, world, new Set(gesture.moving)), width: base.width, height: base.height, items: gesture.moving.map(id => { const rect = gesture.base.get(id), item = this.board.nodes.find(node => node.id === id); return { kind: item.kind === 'text' ? 'text' : 'slot', text: item.text, textStyle: item.textStyle, fontSize: item.fontSize, width: rect.width, height: rect.height }; }) } : null;
      if (preview && gesture.preview?.parentId === preview.parentId && preview.index !== gesture.preview.index && gesture.insertionPoint && Math.hypot(point.x - gesture.insertionPoint.x, point.y - gesture.insertionPoint.y) < 4) preview.index = gesture.preview.index;
      const signature = `${gesture.moving.join('/')}:${preview ? `${preview.parentId}:${preview.index}` : 'outside'}`, changed = signature !== gesture.layoutSignature, before = changed ? gesture.layoutBefore || this.motion.capture(this.elements) : null;
      gesture.layoutBefore = null;
      if (changed) { gesture.layoutSignature = signature; gesture.insertionPoint = { ...point }; }
      gesture.preview = preview; this.render();
      if (target) { const rect = this.rects.get(target.id), previous = gesture.dropBounds?.get(target.id); gesture.dropBounds ||= new Map(); gesture.dropBounds.set(target.id, { ...rect, width: Math.max(rect.width, previous?.width || 0), height: Math.max(rect.height, previous?.height || 0) }); }
      gesture.magnetTargets = geometryTargets(gesture.targets, raw, { ...options, align: false, excluded, nearby: true, zoom: this.view.zoom });
      this.updateMagnetPreview(now);
      if (before) this.motion.layout(before, new Map([...this.elements].filter(([id]) => !gesture.moving.includes(id))));
      this.startAutoPan();
    }
    if (gesture.gridX.pending || gesture.gridY.pending || gesture.sizeX.pending || gesture.sizeY.pending) this.scheduleInteraction();
  }
  updateMagnetPreview(now) {
    visualFrames.cancel(this.magnetRaf); this.magnetRaf = null;
    const gesture = this.gesture; if (gesture?.type !== 'move' || !gesture.dragPosition) return;
    const result = gesture.magnet.update(gesture.freePosition, gesture.dragPosition, gesture.pointerPosition, gesture.magnetTargets, this.view.zoom, now);
    gesture.magnetCandidate = result.candidate; gesture.magnetPreview = result.preview;
    this.updatePlacementPreview(result.preview);
    if (result.pending) this.magnetRaf = visualFrames.request(time => { this.magnetRaf = null; this.updateMagnetPreview(time); });
  }
  updatePlacementPreview(target) {
    if (!target) { this.clearPlacementPreview(); return; }
    const gesture = this.gesture, primary = this.overrides.get(gesture.nodeId);
    for (const id of gesture.type === 'resize' ? [gesture.nodeId] : gesture.moving) {
      const source = this.elements.get(id), raw = this.overrides.get(id); if (!source || !raw) continue;
      const geometry = gesture.type === 'resize' ? { ...target } : { ...raw, x: raw.x + target.x - primary.x, y: raw.y + target.y - primary.y };
      geometry.height ??= this.rects.get(id).height;
      const parentId = gesture.preview?.parentId, parent = this.board.nodes.find(node => node.id === parentId), layer = isFreeGroup(parent) && this.elements.get(parentId)?.querySelector('.kw-container-content');
      if (layer) Object.assign(geometry, this.localPosition(parentId, geometry));
      this.motion.proposal(id, source, geometry, layer || this.world);
    }
  }
  clearPlacementPreview(options) { this.motion.clearProposals(options); }
  dropTarget(event, excluded = [], { rects = this.rects, previousId = null, retainedBounds = null } = {}) {
    const skip = new Set(excluded), point = this.worldPoint(event);
    const eligible = node => {
      const rect = rects.get(node.id);
      if (!isContainer(node) || !rect || rect.miniature || skip.has(node.id) || !this.nodeStates.get(node.id)?.canTransform) return false;
      return !ancestors(this.board, node.id).some(parent => {
        const frame = rects.get(parent.id);
        return skip.has(parent.id) || frame?.scrollable && (point.y < frame.worldY + CONTAINER_HEADER || point.y > frame.worldY + frame.height);
      });
    };
    const inside = (node, padding = 0, rect = rects.get(node.id)) => point.x >= rect.worldX - padding && point.x <= rect.worldX + rect.width + padding && point.y >= rect.worldY - padding && point.y <= rect.worldY + rect.height + padding;
    const candidates = this.board.nodes.filter(node => eligible(node) && inside(node)).sort((a, b) => rects.get(b.id).depth - rects.get(a.id).depth || (b.z || 0) - (a.z || 0)), previous = this.board.nodes.find(node => node.id === previousId);
    const candidate = candidates[0], enteredOther = candidate && candidate.id !== previousId && !ancestors(this.board, previousId).some(node => node.id === candidate.id) && inside(candidate, -4 / this.view.zoom);
    if (previous && !enteredOther && eligible(previous) && inside(previous, 12 / this.view.zoom, retainedBounds?.get(previous.id) || rects.get(previous.id)) && (!candidate || rects.get(candidate.id).depth <= rects.get(previous.id).depth)) return previous;
    return candidates[0];
  }
  startAutoPan() {
    if (this.autoPanRaf) return;
    let previous = performance.now();
    const tick = now => {
      this.autoPanRaf = null; const gesture = this.gesture;
      if (gesture?.type !== 'move' || !gesture.moving.length || !gesture.input) return;
      const point = this.point(gesture.input), width = this.viewport.clientWidth, height = this.viewport.clientHeight;
      if (point.x < 0 || point.y < 0 || point.x > width || point.y > height) return;
      const velocity = (value, size) => value < 30 ? Math.min(12, (30 - value) * .2) : value > size - 30 ? -Math.min(12, (value - size + 30) * .2) : 0;
      const dx = velocity(point.x, width), dy = velocity(point.y, height); if (!dx && !dy) return;
      const step = Math.min(2, (now - previous) / 16.67); previous = now; this.autoPanRaf = -1;
      this.camera.set({ ...this.view, x: this.view.x + dx * step, y: this.view.y + dy * step }); this.updateInteraction(now); this.autoPanRaf = visualFrames.request(tick);
    };
    this.autoPanRaf = visualFrames.request(tick);
  }
  localPosition(parentId, geometry) {
    const parent = this.rects.get(parentId), offset = this.scrollOffsets.get(parentId);
    return { x: geometry.x - parent.worldX - CONTAINER_BORDER - CONTAINER_PADDING + (offset?.x || 0), y: geometry.y - parent.worldY - CONTAINER_BORDER - CONTAINER_HEADER - CONTAINER_GAP + (offset?.y || 0) };
  }
  pointerUp(event) {
    if (!this.pointers.delete(event.pointerId)) return;
    const gesture = this.gesture;
    if (!gesture || gesture.type !== 'pinch' && gesture.pointerId !== event.pointerId) return;
    clearTimeout(this.longPress); visualFrames.cancel(this.autoPanRaf); this.autoPanRaf = null;
    if (gesture.type === 'pinch') { this.gesture = null; this.camera.flush(); this.interaction(false); this.suppressClick = Date.now() + 300; return; }
    if (this.interactionRaf) { visualFrames.cancel(this.interactionRaf); this.interactionRaf = null; this.updateInteraction(performance.now()); visualFrames.cancel(this.interactionRaf); this.interactionRaf = null; visualFrames.cancel(this.autoPanRaf); this.autoPanRaf = null; }
    visualFrames.cancel(this.magnetRaf); this.magnetRaf = null;
    const before = this.motion.capture(this.elements), receiving = gesture.preview && this.board.nodes.find(node => node.id === gesture.preview.parentId);
    const closingDrop = receiving?.kind === 'folder' && !receiving.expanded, flightSources = new Map();
    const dropGeometry = gesture.type === 'move' ? this.dropGeometry(gesture) : this.overrides;
    if (gesture.moved && gesture.type === 'resize' && !gesture.input?.altKey) this.settleResize(gesture);
    if (gesture.moved && gesture.type === 'move') {
      if (closingDrop) for (const id of gesture.moving) {
        const element = this.elements.get(id); if (element) flightSources.set(id, { element, rect: (element.querySelector('.kw-object-surface') || element).getBoundingClientRect() });
      }
      if (gesture.preview) placeInContainer(this.board, gesture.moving, receiving.id, gesture.preview.index);
      for (const id of gesture.moving) {
        const node = this.board.nodes.find(node => node.id === id), geometry = dropGeometry.get(id); if (!node || !geometry) continue;
        if (!gesture.preview || isFreeGroup(receiving)) {
          if (!gesture.preview) node.parentId = null;
          Object.assign(node, gesture.preview ? this.localPosition(receiving.id, geometry) : { x: geometry.x, y: geometry.y });
          if (node.kind === 'reference' && gesture.base.get(id)?.parentId && gesture.base.get(id).parentId !== node.parentId) { node.width = geometry.width; node.height = geometry.height; node.userSize = true; }
        }
      }
    } else if (gesture.moved && gesture.type === 'resize') {
      const node = this.board.nodes.find(node => node.id === gesture.nodeId), geometry = this.overrides.get(gesture.nodeId);
      if (node && geometry) {
        const height = geometry.height ?? this.rects.get(node.id).height;
        if (!node.parentId) { node.x = geometry.x; node.y = geometry.y; }
        else if (isFreeGroup(this.board.nodes.find(parent => parent.id === node.parentId))) Object.assign(node, this.localPosition(node.parentId, geometry));
        if (node.kind === 'folder' && node.expanded) { node.expandedWidth = geometry.width; node.expandedHeight = height; node.manualWidth = true; }
        else { node.width = geometry.width; node.height = height; }
        node.userSize = true;
        if (isContainer(node) && /[ns]/.test(gesture.edge)) { node.manualHeight = true; node.expandedHeight = height; }
        if (node.kind === 'text') { if (/[ew]/.test(gesture.edge)) node.wrapWidth = Math.max(24, geometry.width - 6); if (/[ns]/.test(gesture.edge)) node.textHeight = height; }
      }
    }
    this.gesture = null; this.overrides.clear(); this.marquee.hidden = true;
    if (gesture.moved) { if (['move', 'resize'].includes(gesture.type) && this.history.record(gesture.before, this.board)) this.changed(); this.camera.flush(); this.suppressClick = Date.now() + 250; }
    this.interaction(false);
    if (this.viewport.hasPointerCapture(event.pointerId)) this.viewport.releasePointerCapture(event.pointerId);
    this.render();
    if (gesture.moved) {
      const resized = gesture.type === 'resize' && this.board.nodes.find(node => node.id === gesture.nodeId), heightOnly = resized && isContainer(resized) && !/[ns]/.test(gesture.edge) ? new Set([resized, ...ancestors(this.board, resized.id)].map(node => node.id)) : new Set();
      this.motion.layout(before, new Map([...this.elements].filter(([id]) => !flightSources.has(id))), { duration: gesture.type === 'move' ? WORKSPACE_MOTION.landing : WORKSPACE_MOTION.layout, heightOnly, bounds: resized ? this.rects : null });
    }
    if (closingDrop) for (const [id, source] of flightSources) {
      const miniature = !this.rects.get(id)?.miniHidden ? this.elements.get(id) : this.elements.get(receiving.id)?.querySelector('.kw-folder-preview');
      this.motion.flight(id, source.element, source.rect, this.miniRect(receiving, id), { target: miniature, receive: true });
    }
    this.clearPlacementPreview({ placed: gesture.moved && !!gesture.magnetPreview });
    if (!gesture.moved && !gesture.modified && gesture.type === 'move') {
      const node = this.board.nodes.find(node => node.id === gesture.clickedId); this.suppressClick = Date.now() + 250;
      if (node?.kind === 'reference') void this.controller.windows.open(this, node);
      else if (node?.kind === 'folder') this.toggleFolder(node);
      else if (node?.kind === 'text' && this.lastTap?.id === node.id && Date.now() - this.lastTap.time < 400) this.editText(node);
      this.lastTap = { id: node?.id, time: Date.now() };
    }
  }
  dropGeometry(gesture) {
    const primary = this.overrides.get(gesture.nodeId), result = new Map(this.overrides); if (!primary) return result;
    const allowed = !gesture.input?.altKey && (!gesture.preview || isFreeGroup(this.board.nodes.find(node => node.id === gesture.preview.parentId)));
    gesture.dropPosition = Object.freeze({ ...primary, x: allowed ? gesture.magnetPreview?.x ?? gesture.gridX.anchor ?? primary.x : primary.x, y: allowed ? gesture.magnetPreview?.y ?? gesture.gridY.anchor ?? primary.y : primary.y });
    const dx = gesture.dropPosition.x - primary.x, dy = gesture.dropPosition.y - primary.y;
    for (const [id, rect] of result) result.set(id, { ...rect, x: id === gesture.nodeId ? gesture.dropPosition.x : rect.x + dx, y: id === gesture.nodeId ? gesture.dropPosition.y : rect.y + dy });
    return result;
  }
  settleResize(gesture) {
    const geometry = this.overrides.get(gesture.nodeId); if (!geometry) return;
    if (gesture.type === 'resize') {
      const node = this.board.nodes.find(node => node.id === gesture.nodeId), minWidth = gesture.base.get(node.id).minimumWidth;
      const width = Math.max(minWidth, /[ew]/.test(gesture.edge) ? gesture.sizeX.anchor ?? geometry.width : geometry.width), minHeight = node.kind === 'text' ? this.textSize({ ...node, wrapWidth: Math.max(24, width - 6), textHeight: 0 }).minHeight : isContainer(node) ? this.layout({ overrides: new Map(this.overrides).set(node.id, { width, height: 0 }) }).get(node.id).height : node.ref?.type === 'docs' ? 40 : 100;
      const height = geometry.height === undefined ? undefined : Math.max(minHeight, /[ns]/.test(gesture.edge) ? gesture.sizeY.anchor ?? geometry.height : geometry.height);
      if (gesture.edge.includes('w')) geometry.x += geometry.width - width;
      if (gesture.edge.includes('n')) geometry.y += geometry.height - height;
      geometry.width = width; geometry.height = height;
    }
  }
  cancelGesture(clearPointers = true) {
    this.revealRequest = null;
    this.pendingFocus = null;
    visualFrames.cancel(this.magnetRaf); this.magnetRaf = null;
    clearTimeout(this.longPress); visualFrames.cancel(this.interactionRaf); visualFrames.cancel(this.autoPanRaf); this.interactionRaf = null; this.autoPanRaf = null;
    const gesture = this.gesture, before = gesture && this.motion.capture(this.elements); this.gesture = null; this.overrides.clear(); this.marquee.hidden = true;
    this.clearPlacementPreview();
    if (clearPointers) {
      for (const pointerId of this.pointers.keys()) if (this.viewport.hasPointerCapture(pointerId)) this.viewport.releasePointerCapture(pointerId);
      this.pointers.clear();
      this.interaction(false);
    }
    if (!gesture) return;
    if (gesture.type === 'pan' || gesture.type === 'pinch') this.camera.set(gesture.camera);
    this.suppressClick = Date.now() + 200;
    this.render();
    this.motion.layout(before, this.elements);
  }
  contextMenu(event) { if (event.target.closest('.knowledge-window')) return; event.preventDefault(); event.stopPropagation(); const id = event.target.closest('[data-kw-node]')?.dataset.kwNode; this.contextMenuAt(event.clientX, event.clientY, id && !this.selection.has(id) ? [id] : [...this.selection]); }
  destroy({ save = true } = {}) { this.cancelGesture(); this.clearPlacementPreview({ immediate: true }); this.camera.stop(); this.interaction(false, this.camera); this.abort.abort(); this.resize.disconnect(); visualFrames.cancel(this.raf); this.motion.destroy(); this.measurer.remove(); this.controller.windows.detach(this, { save }); }
}
