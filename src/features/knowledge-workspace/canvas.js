import { t } from '../../core/i18n.js';
import { escapeHtml as esc } from '../../core/utils.js';
import { camera, screenToWorld, zoomAt, fitCamera, createNode, ancestors, isPinned, canTransform, selectionRoots } from './model.js';
import { WorkspaceCamera, MagneticAxis } from './camera.js';
import { containerLayout, orderedChildren, isContainer, isExpanded, insertionIndex, placeInContainer } from './layout.js';
import { WorkspaceMotion, resizeHandles, smoothScroll, cancelSmoothScroll } from './motion.js';
import { CanvasActions } from './actions.js';

const button = (action, icon, title, text = '') => `<button type="button" class="${text ? 'pill-btn' : 'btn-icon'}" data-kw-action="${action}" title="${esc(t(title))}" aria-label="${esc(t(title))}"><i class="bx ${icon}"></i>${text ? `<span>${esc(t(text))}</span>` : ''}</button>`;
const inputTarget = target => target.closest('input, textarea, select, [contenteditable="true"], .knowledge-window');

export class KnowledgeCanvas extends CanvasActions {
  constructor(controller, root, board) {
    super(); Object.assign(this, { controller, app: controller.app, root, board });
    this.selection = new Set(); this.history = controller.historyFor(board.id); this.elements = new Map(); this.overrides = new Map(); this.scrollOffsets = new Map(); this.autoExpanded = new Set(); this.measureCache = new Map();
    this.abort = new AbortController(); this.pointers = new Map(); this.motion = new WorkspaceMotion(this.app);
    root.tabIndex = 0; root.setAttribute('aria-label', t('Рабочая область'));
    root.innerHTML = `<div class="kw-viewport" tabindex="0" aria-label="${esc(t('Холст'))}"><div class="kw-world"></div><div class="kw-marquee" hidden></div><div class="kw-guide kw-guide-x" hidden></div><div class="kw-guide kw-guide-y" hidden></div><div class="kw-empty"><i class="bx bx-shape-circle"></i><h2>${esc(t('Место для ваших идей'))}</h2><p>${esc(t('Добавляйте материалы, собирайте их в группы и находите новые связи.'))}</p>${button('add', 'bx-plus', 'Добавить материал', 'Добавить материал')}</div><div class="kw-drop-hint">${esc(t('Добавить ссылку на материал'))}</div></div>
      <div class="kw-topbar"><div class="kw-navigation">${button('exit', 'bx-arrow-back', 'Вернуться в базу знаний')}<button class="kw-board-switch" data-kw-action="manager"><span></span><i class="bx bx-chevron-down"></i></button></div><div class="kw-top-actions">${button('add', 'bx-plus', 'Добавить материал', 'Добавить')}${button('create', 'bx-shape-square', 'Создать на холсте')}${button('area-menu', 'bx-dots-horizontal-rounded', 'Действия рабочей области')}</div></div>
      <div class="kw-bottom"><div class="kw-status" role="status" aria-live="polite"></div><div class="kw-camera-tools">${button('undo', 'bx-undo', 'Отменить действие')}${button('redo', 'bx-redo', 'Повторить действие')}<span class="kw-tool-divider"></span>${button('grid', 'bx-dots-horizontal', 'Точечная сетка')}${button('snap', 'bx-magnet', 'Привязка к сетке')}<span class="kw-tool-divider"></span>${button('zoom-out', 'bx-minus', 'Уменьшить масштаб')}<button class="kw-zoom" data-kw-action="reset-zoom">100%</button>${button('zoom-in', 'bx-plus', 'Увеличить масштаб')}${button('fit', 'bx-focus', 'Показать всё')}${button('search', 'bx-search', 'Найти объект')}</div></div><div class="kw-window-layer"></div>`;
    this.viewport = root.querySelector('.kw-viewport'); this.world = root.querySelector('.kw-world'); this.marquee = root.querySelector('.kw-marquee');
    this.camera = new WorkspaceCamera(board.camera, { settings: () => this.app.state.settings, reduced: () => this.app.shouldReduceSurfaceMotion(), frame: value => this.applyCamera(value), settled: value => { this.board.camera = { ...value }; this.changed(); } });
    this.measurer = document.createElement('div'); this.measurer.className = 'kw-text-measure'; document.body.append(this.measurer);
    const options = { signal: this.abort.signal };
    for (const [event, method] of [['click', 'click'], ['contextmenu', 'contextMenu'], ['keydown', 'keydown']]) root.addEventListener(event, value => this[method](value), options);
    root.addEventListener('keyup', event => { if (event.code === 'Space') { this.space = false; root.classList.remove('kw-hand'); } }, options);
    for (const [event, method] of [['pointerdown', 'pointerDown'], ['pointermove', 'pointerMove'], ['pointerup', 'pointerUp']]) this.viewport.addEventListener(event, value => this[method](value), options);
    this.viewport.addEventListener('pointercancel', () => this.cancelGesture(), options);
    this.viewport.addEventListener('lostpointercapture', event => { if (this.gesture?.pointerId === event.pointerId) this.cancelGesture(); }, options);
    this.viewport.addEventListener('auxclick', event => { if (event.button === 1) event.preventDefault(); }, options);
    this.viewport.addEventListener('wheel', event => this.wheel(event), { ...options, passive: false });
    this.resize = new ResizeObserver(() => { this.schedule(); controller.windows.reflow(this); }); this.resize.observe(this.viewport);
    document.fonts.addEventListener('loadingdone', () => { this.measureCache.clear(); this.schedule(); }, options);
    document.fonts.ready.then(() => { if (root.isConnected) { this.measureCache.clear(); this.render(); } });
    this.render(); controller.windows.restore(this);
  }
  get view() { return this.camera.current; }
  set view(value) { this.camera.set(value); this.board.camera = camera(value); }
  point(event) { const rect = this.viewport.getBoundingClientRect(); return { x: event.clientX - rect.left, y: event.clientY - rect.top }; }
  worldPoint(event) { return screenToWorld(this.point(event), this.view); }
  currentNodes() { return this.board.nodes.filter(node => this.rects?.has(node.id)); }
  changed() { this.controller.repository.changed(this.board.id); this.controller.refresh(this.board.id, this); }
  transact(operation, { containerId = null, origins = new Map() } = {}) {
    const before = this.motion.capture(this.elements), snapshot = this.history.snapshot(this.board); operation();
    const retained = new Set(this.board.nodes.map(node => node.id)), removed = snapshot.filter(node => !retained.has(node.id)), removing = new Set(removed.map(node => node.id));
    if (!this.app.shouldReduceSurfaceMotion()) for (const node of removed) {
      if (removing.has(node.parentId)) continue;
      const element = this.elements.get(node.id), rect = before.get(node.id); if (!element || !rect?.width) continue;
      const proxy = element.cloneNode(true), point = this.worldPoint({ clientX: rect.left, clientY: rect.top });
      proxy.removeAttribute('data-kw-node'); proxy.removeAttribute('tabindex'); proxy.classList.add('kw-fold-ghost'); proxy.setAttribute('aria-hidden', 'true');
      Object.assign(proxy.style, { transform: `translate3d(${point.x}px,${point.y}px,0)`, width: `${rect.width / this.view.zoom}px`, height: `${rect.height / this.view.zoom}px`, zIndex: '9000' }); this.world.append(proxy);
      const animation = proxy.animate([{ opacity: 1, scale: 1 }, { opacity: 0, scale: .96 }], { duration: 150, easing: 'cubic-bezier(.4,0,1,1)' }); animation.finished.catch(() => {}).finally(() => proxy.remove());
    }
    if (this.history.record(snapshot, this.board)) this.changed();
    this.render(); this.motion.layout(before, this.elements, { containerId, origins });
  }
  schedule() { if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = null; this.render(); }); }
  textSize(node, available = null) {
    const style = ['heading', 'caption'].includes(node.textStyle) ? node.textStyle : 'body', width = Math.min(available || Infinity, node.wrapWidth || 420), key = `${style}\0${width}\0${node.text}\0${this.app.state.settings.uiFontFamily}`;
    if (this.measureCache.has(key)) return this.measureCache.get(key);
    this.measurer.className = `kw-text-measure kw-text-${style}`; this.measurer.style.maxWidth = `${width}px`; this.measurer.textContent = node.text || t('Текст');
    const box = this.measurer.getBoundingClientRect(), size = { width: Math.max(24, Math.ceil(box.width) + 6), height: Math.max(22, Math.ceil(box.height) + 6) };
    if (this.measureCache.size > 400) this.measureCache.clear(); this.measureCache.set(key, size); return size;
  }
  applyCamera(view) {
    this.root.dataset.zoom = String(view.zoom); this.world.style.transform = `translate3d(${view.x}px,${view.y}px,0) scale(${view.zoom})`;
    let size = this.board.gridSize * view.zoom; while (size < 12) size *= 4;
    for (const [key, value] of [['size', size], ['x', view.x], ['y', view.y]]) this.viewport.style.setProperty(`--kw-grid-${key}`, `${value}px`);
    this.root.querySelector('.kw-zoom').textContent = `${Math.round(view.zoom * 100)}%`;
    if (!this.gesture && performance.now() - (this.lastCull || 0) > 70) this.schedule();
  }
  render() {
    this.lastCull = performance.now();
    this.rects = containerLayout(this.board, { textSize: (node, width) => this.textSize(node, width), overrides: this.overrides, preview: this.gesture?.preview || this.externalPreview, moving: new Set(this.gesture?.moving || []), autoExpanded: this.autoExpanded, scroll: this.scrollOffsets });
    this.applyCamera(this.view); this.viewport.classList.toggle('kw-grid-visible', this.board.grid);
    const byId = new Map(this.board.nodes.map(node => [node.id, node])), visible = new Set(), zoom = this.view.zoom;
    for (const [id, geometry] of this.rects) {
      if (id === '__slot') continue;
      const node = byId.get(id); if (!node) continue;
      const x = geometry.worldX * zoom + this.view.x, y = geometry.worldY * zoom + this.view.y;
      if (x > this.viewport.clientWidth + 260 || y > this.viewport.clientHeight + 260 || x + geometry.width * zoom < -260 || y + geometry.height * zoom < -260 || geometry.parentId && !visible.has(geometry.parentId)) continue;
      visible.add(id); let element = this.elements.get(id);
      if (!element) { element = this.createElement(node); this.elements.set(id, element); }
      element.hidden = false;
      const parent = geometry.parentId ? this.elements.get(geometry.parentId)?.querySelector('.kw-container-content') : this.world;
      if (parent && element.parentElement !== parent) parent.append(element);
      this.updateElement(element, node, geometry);
    }
    for (const [id, element] of this.elements) if (!visible.has(id) && !element.contains(document.activeElement)) {
      const folded = ancestors(this.board, id).some(parent => parent.kind === 'folder' && !isExpanded(parent, this.autoExpanded));
      if (folded && element.isConnected) { element.hidden = true; continue; }
      this.motion.cancel(element); element.remove(); this.elements.delete(id);
    }
    this.renderSlot(); this.root.querySelector('.kw-empty').hidden = this.board.nodes.length > 0; this.root.querySelector('.kw-board-switch span').textContent = this.board.title;
    for (const key of ['grid', 'snap']) this.root.querySelector(`[data-kw-action="${key}"]`).setAttribute('aria-pressed', String(this.board[key]));
    this.root.querySelector('[data-kw-action="undo"]').disabled = !this.history.undoStack.length; this.root.querySelector('[data-kw-action="redo"]').disabled = !this.history.redoStack.length; this.status();
  }
  createElement(node) {
    const element = document.createElement('article'); element.dataset.kwNode = node.id; element.tabIndex = 0;
    if (isContainer(node)) {
      element.innerHTML = `<header class="kw-container-head"><i class="bx ${node.kind === 'folder' ? 'bx-folder' : 'bx-collection'}"></i><div><strong></strong><small></small></div><span class="kw-container-pin"></span>${node.kind === 'folder' ? button('collapse-folder', 'bx-collapse-alt', 'Свернуть папку') : ''}${button('node-menu', 'bx-dots-horizontal-rounded', 'Действия объекта')}</header><div class="kw-folder-preview"></div><div class="kw-folder-caption"><strong></strong><small></small></div><div class="kw-container-scroll"><div class="kw-container-content"></div></div>${resizeHandles()}`;
      const scroll = element.querySelector('.kw-container-scroll'); scroll.addEventListener('scroll', () => { this.scrollOffsets.set(node.id, { x: scroll.scrollLeft, y: scroll.scrollTop }); this.schedule(); }, { passive: true });
      scroll.addEventListener('wheel', event => smoothScroll(event, scroll, this.app), { passive: false });
      scroll.addEventListener('pointerdown', () => cancelSmoothScroll(scroll), { passive: true });
    } else if (node.kind === 'text') {
      element.innerHTML = `<div class="kw-text-content" contenteditable="false" role="textbox" aria-label="${esc(t('Текст на холсте'))}"></div>${resizeHandles()}`;
      element.addEventListener('input', event => this.textInput(node.id, event)); element.addEventListener('paste', event => { if (event.target.isContentEditable) { event.preventDefault(); document.execCommand('insertText', false, event.clipboardData.getData('text/plain')); } });
    } else element.innerHTML = `<header class="kw-card-top"><span class="kw-type-icon"><i></i></span><small></small><span class="kw-card-pin"></span>${button('node-menu', 'bx-dots-horizontal-rounded', 'Действия объекта')}</header><h3></h3><p></p><footer></footer>${resizeHandles()}`;
    return element;
  }
  updateElement(element, node, geometry) {
    const pinned = isPinned(this.board, node.id), moving = this.gesture?.moving?.includes(node.id), selected = this.selection.has(node.id);
    element.className = `kw-node kw-${node.kind}${selected ? ' kw-selected' : ''}${pinned ? ' kw-pinned' : ''}${moving ? ' kw-dragging' : ''}${geometry.expanded ? ' kw-expanded' : ''}${(this.gesture?.preview || this.externalPreview)?.parentId === node.id ? ' kw-drop-target' : ''}`;
    element.style.transform = `translate3d(${geometry.x}px,${geometry.y}px,0)`; element.style.width = `${geometry.width}px`; element.style.height = `${geometry.height}px`; element.style.setProperty('--kw-radius', `${Math.min(isContainer(node) ? 22 : 16, geometry.width / 5, geometry.height / 5)}px`);
    element.style.zIndex = String(moving ? 10000 : 100 + (node.z || 1)); element.setAttribute('aria-selected', String(selected));
    element.toggleAttribute('data-kw-contained', !!geometry.parentId);
    element.toggleAttribute('data-kw-transform-locked', !canTransform(this.board, node.id));
    if (isContainer(node)) {
      const children = orderedChildren(this.board, node.id), count = `${children.length} · ${t('Объекты')}`;
      element.querySelector('.kw-container-head strong').textContent = node.title; element.querySelector('.kw-container-head small').textContent = node.text || count;
      element.querySelector('.kw-container-pin').innerHTML = pinned || !canTransform(this.board, node.id) ? '<i class="bx bx-pin"></i>' : '';
      element.querySelector('.kw-folder-caption strong').textContent = node.title; element.querySelector('.kw-folder-caption small').textContent = count;
      const preview = element.querySelector('.kw-folder-preview'), html = children.slice(0, 4).map(child => { const value = child.ref ? this.controller.entities.resolve(child.ref) : null; return `<div class="kw-mini-card" data-kw-mini="${esc(child.id)}"><i class="bx ${value?.icon || (child.kind === 'folder' ? 'bx-folder' : child.kind === 'text' ? 'bx-text' : 'bx-collection')}"></i><strong>${esc(value?.title || child.title || child.text || t('Текст'))}</strong><span></span><span></span></div>`; }).join('') || '<i class="bx bx-folder-open kw-folder-empty-icon"></i>';
      if (preview.__html !== html) { preview.innerHTML = html; preview.__html = html; }
      element.querySelector('.kw-container-content').style.height = `${geometry.contentHeight}px`;
    } else if (node.kind === 'text') {
      const content = element.querySelector('.kw-text-content'); content.className = `kw-text-content kw-text-${['heading', 'caption'].includes(node.textStyle) ? node.textStyle : 'body'}`;
      if (!content.isContentEditable && content.textContent !== node.text) content.textContent = node.text || t('Текст'); content.style.maxWidth = `${Math.max(24, geometry.width - 6)}px`; element.setAttribute('aria-label', node.text || t('Текст'));
    } else {
      const value = this.controller.entities.resolve(node.ref), title = value?.title || t('Материал недоступен');
      element.querySelector('.kw-type-icon i').className = `bx ${value?.icon || 'bx-link'}`; element.querySelector('.kw-card-top small').textContent = value?.label || t('Ссылка'); element.querySelector('.kw-card-pin').innerHTML = pinned ? '<i class="bx bx-pin"></i>' : '';
      element.querySelector('h3').textContent = title; element.querySelector('p').textContent = (value?.preview || t('Открыть материал')).slice(0, 300); element.querySelector('footer').textContent = node.ref?.worldId ? this.controller.entities.world(node.ref.worldId)?.title || '' : ''; element.setAttribute('aria-label', title);
    }
  }
  renderSlot() {
    let slot = this.root.querySelector('.kw-insertion-slot'); const geometry = this.rects.get('__slot'); if (!geometry) { slot?.remove(); return; }
    if (!slot) { slot = document.createElement('div'); slot.className = 'kw-insertion-slot'; }
    const parent = this.elements.get(geometry.parentId)?.querySelector('.kw-container-content'); if (parent && slot.parentElement !== parent) parent.append(slot);
    Object.assign(slot.style, { transform: `translate3d(${geometry.x}px,${geometry.y}px,0)`, width: `${geometry.width}px`, height: `${geometry.height}px` });
  }
  status() {
    const status = this.controller.statuses.get(this.board.id), element = this.root.querySelector('.kw-status'), label = status?.state === 'error' ? t('Не сохранено — повторить') : this.controller.repository.dirty(this.board.id) || this.camera.raf ? t('Сохраняем…') : t('Сохранено');
    const html = `<button data-kw-action="retry" class="kw-save ${status?.state === 'error' ? 'kw-save-error' : ''}" title="${esc(status?.error?.message || label)}"><i class="bx ${status?.state === 'error' ? 'bx-error-circle' : 'bx-check-circle'}"></i>${esc(label)}</button>${this.selection.size ? `<span>${this.selection.size} · ${esc(t('Выбрано'))}</span>` : ''}`; if (element.innerHTML !== html) element.innerHTML = html;
  }
  click(event) { if (event.target.closest('.knowledge-window')) return; const anchor = event.target.closest('[data-kw-action]'); if (anchor) { event.stopPropagation(); void this.action(anchor.dataset.kwAction, event, anchor); } else if (Date.now() < (this.suppressClick || 0)) event.stopPropagation(); }
  async action(action, event, anchor) {
    if (action === 'exit') await this.controller.exit(this);
    else if (action === 'manager') this.controller.openManager(this, anchor);
    else if (action === 'add') this.controller.chooseMaterial(this);
    else if (action === 'create' || action === 'node-menu') { const rect = anchor.getBoundingClientRect(); this.contextMenuAt(rect.left, rect.bottom + 6, action === 'create' ? [] : [anchor.closest('[data-kw-node]').dataset.kwNode], anchor); }
    else if (action === 'collapse-folder') this.toggleFolder(this.board.nodes.find(node => node.id === anchor.closest('[data-kw-node]').dataset.kwNode));
    else if (action === 'area-menu') { const rect = anchor.getBoundingClientRect(); this.controller.areaMenu(this, rect.left, rect.bottom + 6, anchor); }
    else if (action === 'grid' || action === 'snap') { this.board[action] = !this.board[action]; this.changed(); this.render(); }
    else if (action === 'fit') this.fit();
    else if (['zoom-in', 'zoom-out', 'reset-zoom'].includes(action)) this.camera.zoom({ x: this.viewport.clientWidth / 2, y: this.viewport.clientHeight / 2 }, action === 'reset-zoom' ? 1 / this.camera.target.zoom : action === 'zoom-in' ? 1.2 : 1 / 1.2);
    else if (action === 'undo' || action === 'redo') { const before = this.motion.capture(this.elements); if (this.history[action](this.board)) { this.changed(); this.render(); this.motion.layout(before, this.elements); } }
    else if (action === 'search') this.controller.findObject(this);
    else if (action === 'retry') { try { await this.controller.retrySave(this); } catch (error) { this.app.toast(error.message); } }
  }
  fit(nodes = this.board.nodes.filter(node => !node.parentId)) { this.camera.to(fitCamera(nodes.map(node => { const rect = this.rects.get(node.id); return rect ? { x: rect.worldX, y: rect.worldY, width: rect.width, height: rect.height } : node; }), this.viewport.clientWidth, this.viewport.clientHeight)); }
  revealNode(id) {
    const rect = this.rects.get(id); if (!rect) return;
    const x = rect.worldX * this.view.zoom + this.view.x, y = rect.worldY * this.view.zoom + this.view.y, right = x + rect.width * this.view.zoom, bottom = y + rect.height * this.view.zoom;
    const dx = x < 30 ? 30 - x : right > this.viewport.clientWidth - 30 ? this.viewport.clientWidth - 30 - right : 0, dy = y < 80 ? 80 - y : bottom > this.viewport.clientHeight - 80 ? this.viewport.clientHeight - 80 - bottom : 0;
    if (dx || dy) this.camera.to({ ...this.view, x: this.view.x + dx, y: this.view.y + dy });
  }
  openFolder(id) { const node = this.board.nodes.find(node => node.id === id); if (node?.kind === 'folder') this.toggleFolder(node, true); }
  toggleFolder(node, expanded = !node.expanded) {
    const origins = new Map(), proxies = [];
    this.elements.get(node.id)?.querySelectorAll('[data-kw-mini]').forEach(mini => origins.set(mini.dataset.kwMini, mini.getBoundingClientRect()));
    if (!expanded && !this.app.shouldReduceSurfaceMotion()) for (const child of orderedChildren(this.board, node.id).slice(0, 4)) {
      const element = this.elements.get(child.id); if (!element || element.hidden) continue;
      const rect = element.getBoundingClientRect(), point = this.worldPoint({ clientX: rect.left, clientY: rect.top }), proxy = element.cloneNode(true);
      proxy.removeAttribute('data-kw-node'); proxy.removeAttribute('tabindex'); proxy.classList.add('kw-fold-ghost'); proxy.setAttribute('aria-hidden', 'true');
      Object.assign(proxy.style, { width: `${rect.width / this.view.zoom}px`, height: `${rect.height / this.view.zoom}px`, transform: `translate3d(${point.x}px,${point.y}px,0)`, transformOrigin: '0 0', zIndex: '9000' });
      this.world.append(proxy); proxies.push({ proxy, rect, point });
    }
    this.transact(() => { node.expanded = expanded; }, { containerId: node.id, origins });
    const folder = this.rects.get(node.id);
    proxies.forEach(({ proxy, rect, point }, index) => {
      const width = (folder.width - 40) / 2, height = 45, x = folder.worldX + 16 + index % 2 * (width + 8), y = folder.worldY + 16 + Math.floor(index / 2) * 53;
      const animation = proxy.animate([{ translate: '0 0', scale: '1 1', opacity: 1 }, { translate: `${x - point.x}px ${y - point.y}px`, scale: `${width * this.view.zoom / rect.width} ${height * this.view.zoom / rect.height}`, opacity: 0 }], { duration: 300, easing: 'cubic-bezier(.16,1,.3,1)' }); animation.finished.catch(() => {}).finally(() => proxy.remove());
    });
  }
  addNode(kind, values = {}, point, container = null) {
    const position = point || screenToWorld({ x: this.viewport.clientWidth / 2 - 100, y: this.viewport.clientHeight / 2 - 60 }, this.view), node = createNode(kind, { ...position, parentId: null, ...(kind === 'folder' ? { width: 208, height: 180, expanded: false, expandedWidth: 620 } : {}), z: Math.max(0, ...this.board.nodes.map(item => item.z || 0)) + 1, ...values });
    this.transact(() => { this.board.nodes.push(node); if (container) placeInContainer(this.board, [node.id], container.parentId, container.index); this.selection = new Set([node.id]); }); return node;
  }
  editText(node, explicit = false) {
    if (!explicit && (isPinned(this.board, node.id) || ancestors(this.board, node.id).some(parent => !canTransform(this.board, parent.id)))) return; const content = this.elements.get(node.id)?.querySelector('.kw-text-content'); if (!content) return;
    this.textBefore = this.history.snapshot(this.board); content.textContent = node.text; content.contentEditable = 'true'; content.focus();
    const range = document.createRange(); range.selectNodeContents(content); range.collapse(false); const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range);
    content.addEventListener('blur', () => { content.contentEditable = 'false'; if (this.textBefore) this.history.record(this.textBefore, this.board); this.textBefore = null; this.changed(); this.render(); }, { once: true });
  }
  textInput(id, event) { const node = this.board.nodes.find(node => node.id === id), content = event.target.closest('.kw-text-content'); if (!node || !content?.isContentEditable) return; node.text = content.innerText; Object.assign(node, this.textSize(node)); this.changed(); this.schedule(); event.stopPropagation(); }
  wheel(event) {
    if (event.target.closest('.kw-container-scroll') || inputTarget(event.target)) return; event.preventDefault(); if (this.gesture) return;
    const settings = this.app.state.settings, unit = event.deltaMode === 1 ? 20 : event.deltaMode === 2 ? this.viewport.clientHeight : 1;
    if (settings.workspaceControlProfile !== 'classic' || event.ctrlKey || event.metaKey) this.camera.zoom(this.point(event), Math.exp(-event.deltaY * unit * .0018 * (settings.workspaceZoomSpeed || 100) / 100));
    else { const speed = (settings.workspacePanSpeed || 100) / 100; this.camera.pan(-(event.shiftKey && !event.deltaX ? event.deltaY : event.deltaX) * unit * speed, -(event.shiftKey && !event.deltaX ? 0 : event.deltaY) * unit * speed); }
  }
  pointerDown(event) {
    if (event.button === 2 || event.button !== 1 && (inputTarget(event.target) || event.target.closest('button'))) return;
    const insideScroll = event.target.closest('.kw-container-scroll'), closestNode = event.target.closest('[data-kw-node]');
    if (event.button !== 1 && insideScroll && closestNode === insideScroll.closest('[data-kw-node]')) return;
    this.controller.closeMenu(); this.root.focus({ preventScroll: true }); if (this.camera.raf) this.camera.flush(); else this.camera.stop(); this.pointers.set(event.pointerId, this.point(event));
    const paneId = this.root.closest('.workspace-pane')?.dataset.paneId; if (paneId && this.app.state.workspace.focusedPaneId !== paneId) this.app.setFocusedPane(paneId);
    const entry = this.controller.repository.entries.get(this.board.id); if (entry) entry.interacting = true;
    if (event.pointerType === 'touch' && this.pointers.size === 2) { this.cancelGesture(false); const [a, b] = [...this.pointers.values()]; this.gesture = { type: 'pinch', camera: { ...this.view }, distance: Math.hypot(a.x - b.x, a.y - b.y), center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } }; this.viewport.setPointerCapture(event.pointerId); event.preventDefault(); return; }
    if (this.pointers.size > 1) return;
    const node = this.board.nodes.find(node => node.id === event.target.closest('[data-kw-node]')?.dataset.kwNode), type = event.button === 1 || this.space || !node && event.pointerType === 'touch' ? 'pan' : !node ? 'select' : event.target.closest('[data-kw-resize]') ? 'resize' : 'move', modified = event.ctrlKey || event.metaKey || event.shiftKey;
    if (node && type !== 'pan') { if (modified) { if (this.selection.has(node.id)) this.selection.delete(node.id); else this.selection.add(node.id); } else if (!this.selection.has(node.id)) this.selection = new Set([node.id]); } else if (type === 'select' && !modified) this.selection.clear();
    this.gesture = { type, pointerId: event.pointerId, nodeId: node?.id, edge: event.target.closest('[data-kw-resize]')?.dataset.kwResize, start: this.point(event), world: this.worldPoint(event), camera: { ...this.view }, modified, before: this.history.snapshot(this.board), selectionBefore: new Set(this.selection), moved: false, touchScroll: event.pointerType === 'touch' && !!insideScroll, started: performance.now(), base: new Map(), moving: [], snapX: new MagneticAxis(), snapY: new MagneticAxis(), lastTime: performance.now() };
    for (const root of selectionRoots(this.board, [...this.selection])) { const element = this.elements.get(root.id), rect = element?.getBoundingClientRect(); if (rect) { const origin = this.worldPoint({ clientX: rect.left, clientY: rect.top }); this.gesture.base.set(root.id, { x: origin.x, y: origin.y, width: rect.width / this.view.zoom, height: rect.height / this.view.zoom }); } }
    this.viewport.setPointerCapture(event.pointerId); event.preventDefault(); this.render();
    if (event.pointerType === 'touch' && node) this.longPress = setTimeout(() => { if (!this.gesture?.moved) { this.cancelGesture(); this.contextMenuAt(event.clientX, event.clientY, [node.id]); } }, 520);
  }
  pointerMove(event) {
    if (this.pointers.has(event.pointerId)) this.pointers.set(event.pointerId, this.point(event)); const gesture = this.gesture; if (!gesture) return; gesture.input = { clientX: event.clientX, clientY: event.clientY, altKey: event.altKey };
    if (gesture.type === 'pinch') { if (this.pointers.size < 2) return; const [a, b] = [...this.pointers.values()], center = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, next = zoomAt(gesture.camera, gesture.center, gesture.camera.zoom * Math.hypot(a.x - b.x, a.y - b.y) / Math.max(1, gesture.distance)); this.camera.set({ ...next, x: next.x + center.x - gesture.center.x, y: next.y + center.y - gesture.center.y }); gesture.moved = true; return; }
    const point = this.point(event); if (!gesture.moved && Math.hypot(point.x - gesture.start.x, point.y - gesture.start.y) < 4) return; clearTimeout(this.longPress);
    if (gesture.touchScroll && performance.now() - gesture.started < 190) return;
    if (!gesture.moved) { gesture.moved = true; if (gesture.type === 'move') gesture.moving = selectionRoots(this.board, [...this.selection]).filter(node => canTransform(this.board, node.id) && ancestors(this.board, node.id).every(parent => canTransform(this.board, parent.id))).map(node => node.id); for (const id of gesture.moving) { const element = this.elements.get(id), base = this.gesture.base.get(id); this.motion.cancel(element); element.style.transformOrigin = `${gesture.world.x - base.x}px ${gesture.world.y - base.y}px`; } }
    if (!this.interactionRaf) this.interactionRaf = requestAnimationFrame(now => { this.interactionRaf = null; this.updateInteraction(now); });
  }
  updateInteraction(now) {
    const gesture = this.gesture; if (!gesture?.input) return; const point = this.point(gesture.input), world = this.worldPoint(gesture.input), dx = point.x - gesture.start.x, dy = point.y - gesture.start.y, dt = now - gesture.lastTime; gesture.lastTime = now;
    if (gesture.type === 'pan') { const speed = (this.app.state.settings.workspacePanSpeed || 100) / 100; this.camera.set({ ...gesture.camera, x: gesture.camera.x + dx * speed, y: gesture.camera.y + dy * speed }); return; }
    if (gesture.type === 'select') { const box = { x: Math.min(point.x, gesture.start.x), y: Math.min(point.y, gesture.start.y), width: Math.abs(dx), height: Math.abs(dy) }; Object.assign(this.marquee.style, { left: `${box.x}px`, top: `${box.y}px`, width: `${box.width}px`, height: `${box.height}px` }); this.marquee.hidden = false; this.selection = new Set(gesture.selectionBefore); for (const [id, rect] of this.rects) if (id !== '__slot') { const x = rect.worldX * this.view.zoom + this.view.x, y = rect.worldY * this.view.zoom + this.view.y; if (x < box.x + box.width && x + rect.width * this.view.zoom > box.x && y < box.y + box.height && y + rect.height * this.view.zoom > box.y) this.selection.add(id); } this.render(); return; }
    const node = this.board.nodes.find(node => node.id === gesture.nodeId), base = gesture.base.get(gesture.nodeId); if (!node || !base) return;
    if (!canTransform(this.board, node.id) || !ancestors(this.board, node.id).every(parent => canTransform(this.board, parent.id))) { if (!gesture.blockNotified) { gesture.blockNotified = true; this.app.toast(t('Сначала открепите объект или содержимое контейнера.')); } return; }
    if (gesture.type === 'resize') {
      const wx = world.x - gesture.world.x, wy = world.y - gesture.world.y, edge = gesture.edge; let width = base.width + (edge.includes('e') ? wx : edge.includes('w') ? -wx : 0), height = base.height + (edge.includes('s') ? wy : edge.includes('n') ? -wy : 0);
      if (this.board.snap && !gesture.input.altKey) { if (/[ew]/.test(edge)) width = gesture.snapX.update(width, [Math.round(width / this.board.gridSize) * this.board.gridSize], this.view.zoom, dt); if (/[ns]/.test(edge)) height = gesture.snapY.update(height, [Math.round(height / this.board.gridSize) * this.board.gridSize], this.view.zoom, dt); }
      width = Math.max(node.kind === 'text' ? 32 : isContainer(node) ? 320 : 180, width); height = Math.max(node.kind === 'text' ? 22 : isContainer(node) ? 190 : 120, height);
      const before = this.motion.capture(this.elements), columns = this.rects.get(node.id)?.columns;
      this.overrides.set(node.id, { x: edge.includes('w') ? base.x + base.width - width : base.x, y: edge.includes('n') ? base.y + base.height - height : base.y, width, height: isContainer(node) && !node.manualHeight && !/[ns]/.test(edge) ? undefined : height });
      this.render(); if (columns !== this.rects.get(node.id)?.columns) this.motion.layout(before, new Map([...this.elements].filter(([id]) => id !== node.id))); return;
    }
    let moveX = world.x - gesture.world.x, moveY = world.y - gesture.world.y;
    if (this.board.snap && !gesture.input.altKey) { const x = base.x + moveX, y = base.y + moveY, xs = [Math.round(x / this.board.gridSize) * this.board.gridSize], ys = [Math.round(y / this.board.gridSize) * this.board.gridSize]; for (const [id, rect] of this.rects) if (id !== '__slot' && !gesture.moving.includes(id) && !ancestors(this.board, id).some(parent => gesture.moving.includes(parent.id))) { xs.push(rect.worldX, rect.worldX + rect.width - base.width, rect.worldX + rect.width / 2 - base.width / 2); ys.push(rect.worldY, rect.worldY + rect.height - base.height); } moveX = gesture.snapX.update(x, xs, this.view.zoom, dt) - base.x; moveY = gesture.snapY.update(y, ys, this.view.zoom, dt) - base.y; } else { gesture.snapX.reset(); gesture.snapY.reset(); }
    for (const id of gesture.moving) { const origin = gesture.base.get(id); if (origin) this.overrides.set(id, { x: origin.x + moveX, y: origin.y + moveY, width: origin.width, height: origin.height }); }
    const target = this.dropTarget(gesture.input, gesture.moving);
    const insertionRects = target ? containerLayout(this.board, { textSize: (node, width) => this.textSize(node, width), overrides: this.overrides, moving: new Set(gesture.moving), autoExpanded: this.autoExpanded, scroll: this.scrollOffsets }) : null;
    const preview = target ? { parentId: target.id, index: insertionIndex(insertionRects, this.board, target.id, world, new Set(gesture.moving)) } : null, changed = JSON.stringify(preview) !== JSON.stringify(gesture.preview), before = changed ? this.motion.capture(this.elements) : null;
    gesture.preview = preview; this.render(); if (before) this.motion.layout(before, new Map([...this.elements].filter(([id]) => !gesture.moving.includes(id))));
    if (target?.kind === 'folder' && !isExpanded(target, this.autoExpanded)) { if (this.hoverFolder !== target.id) { clearTimeout(this.hoverTimer); this.hoverFolder = target.id; this.hoverTimer = setTimeout(() => { if (this.gesture?.preview?.parentId === target.id) { const before = this.motion.capture(this.elements); this.autoExpanded.add(target.id); this.render(); this.motion.layout(before, this.elements, { containerId: target.id }); } }, 650); } } else { clearTimeout(this.hoverTimer); this.hoverFolder = null; }
    for (const [key, axis] of [['x', gesture.snapX], ['y', gesture.snapY]]) { const guide = this.root.querySelector(`.kw-guide-${key}`); guide.hidden = axis.anchor === null; if (axis.anchor !== null) guide.style[key === 'x' ? 'left' : 'top'] = `${axis.anchor * this.view.zoom + this.view[key]}px`; } this.startAutoPan();
  }
  dropTarget(event, excluded = []) { const skip = new Set(excluded), point = this.worldPoint(event); return this.board.nodes.filter(node => { const rect = this.rects.get(node.id); return isContainer(node) && rect && !skip.has(node.id) && !ancestors(this.board, node.id).some(parent => skip.has(parent.id)) && canTransform(this.board, node.id) && point.x >= rect.worldX && point.x <= rect.worldX + rect.width && point.y >= rect.worldY && point.y <= rect.worldY + rect.height; }).sort((a, b) => this.rects.get(b.id).depth - this.rects.get(a.id).depth || (b.z || 0) - (a.z || 0))[0]; }
  startAutoPan() {
    if (this.autoPanRaf) return; let previous = performance.now();
    const tick = now => { this.autoPanRaf = null; const gesture = this.gesture; if (gesture?.type !== 'move' || !gesture.moving.length || !gesture.input) return; const point = this.point(gesture.input), velocity = (value, size) => value < 30 ? Math.min(12, (30 - value) * .2) : value > size - 30 ? -Math.min(12, (value - size + 30) * .2) : 0, dx = velocity(point.x, this.viewport.clientWidth), dy = velocity(point.y, this.viewport.clientHeight); if (!dx && !dy) return; const step = Math.min(2, (now - previous) / 16.67); previous = now; this.autoPanRaf = -1; this.camera.set({ ...this.view, x: this.view.x + dx * step, y: this.view.y + dy * step }); this.updateInteraction(now); this.autoPanRaf = requestAnimationFrame(tick); }; this.autoPanRaf = requestAnimationFrame(tick);
  }
  pointerUp(event) {
    clearTimeout(this.longPress); clearTimeout(this.hoverTimer); cancelAnimationFrame(this.autoPanRaf); this.autoPanRaf = null; const gesture = this.gesture; this.pointers.delete(event.pointerId); if (!gesture) return;
    if (gesture.type === 'pinch') { this.gesture = null; const entry = this.controller.repository.entries.get(this.board.id); if (entry) entry.interacting = false; this.camera.flush(); this.suppressClick = Date.now() + 300; return; }
    if (this.interactionRaf) { cancelAnimationFrame(this.interactionRaf); this.interactionRaf = null; this.updateInteraction(performance.now()); cancelAnimationFrame(this.autoPanRaf); this.autoPanRaf = null; }
    const before = this.motion.capture(this.elements);
    if (gesture.moved && this.board.snap && !gesture.input?.altKey) this.settleSnapping(gesture);
    if (gesture.moved && gesture.type === 'move') { for (const id of gesture.moving) { const node = this.board.nodes.find(node => node.id === id), geometry = this.overrides.get(id); if (node && geometry && !gesture.preview) { node.parentId = null; node.x = geometry.x; node.y = geometry.y; } } if (gesture.preview) { placeInContainer(this.board, gesture.moving, gesture.preview.parentId, gesture.preview.index); const parent = this.board.nodes.find(node => node.id === gesture.preview.parentId); if (this.autoExpanded.has(parent?.id)) parent.expanded = true; } }
    else if (gesture.moved && gesture.type === 'resize') {
      const node = this.board.nodes.find(node => node.id === gesture.nodeId), geometry = this.overrides.get(gesture.nodeId);
      if (node && geometry) {
        const height = geometry.height ?? this.rects.get(node.id).height;
        if (!node.parentId) { node.x = geometry.x; node.y = geometry.y; }
        if (node.kind === 'folder' && node.expanded) { node.expandedWidth = geometry.width; node.expandedHeight = height; } else { node.width = geometry.width; node.height = height; }
        if (isContainer(node) && /[ns]/.test(gesture.edge)) { node.manualHeight = true; node.expandedHeight = height; }
        if (node.kind === 'text') node.wrapWidth = Math.max(24, geometry.width - 6);
      }
    }
    this.gesture = null; this.overrides.clear(); this.autoExpanded.clear(); this.marquee.hidden = true; this.root.querySelectorAll('.kw-guide').forEach(guide => { guide.hidden = true; });
    const entry = this.controller.repository.entries.get(this.board.id); if (entry) entry.interacting = false;
    if (gesture.moved) { if (['move', 'resize'].includes(gesture.type) && this.history.record(gesture.before, this.board)) this.changed(); this.camera.flush(); this.suppressClick = Date.now() + 250; }
    if (this.viewport.hasPointerCapture(event.pointerId)) this.viewport.releasePointerCapture(event.pointerId); this.render(); if (gesture.moved) this.motion.layout(before, this.elements);
    if (!gesture.moved && !gesture.modified && gesture.type === 'move') { const node = this.board.nodes.find(node => node.id === gesture.nodeId); this.suppressClick = Date.now() + 250; if (node?.kind === 'reference') void this.controller.windows.open(this, node); else if (node?.kind === 'folder') this.toggleFolder(node); else if (node?.kind === 'text' && this.lastTap?.id === node.id && Date.now() - this.lastTap.time < 400) this.editText(node); this.lastTap = { id: node?.id, time: Date.now() }; }
  }
  settleSnapping(gesture) {
    const geometry = this.overrides.get(gesture.nodeId); if (!geometry) return;
    if (gesture.type === 'move' && !gesture.preview) {
      const dx = gesture.snapX.anchor === null ? 0 : gesture.snapX.anchor - geometry.x, dy = gesture.snapY.anchor === null ? 0 : gesture.snapY.anchor - geometry.y;
      for (const rect of this.overrides.values()) { rect.x += dx; rect.y += dy; }
    } else if (gesture.type === 'resize') {
      const node = this.board.nodes.find(node => node.id === gesture.nodeId), minWidth = node.kind === 'text' ? 32 : isContainer(node) ? 320 : 180, minHeight = node.kind === 'text' ? 22 : isContainer(node) ? 190 : 120;
      const width = Math.max(minWidth, /[ew]/.test(gesture.edge) ? gesture.snapX.anchor ?? geometry.width : geometry.width), height = geometry.height === undefined ? undefined : Math.max(minHeight, /[ns]/.test(gesture.edge) ? gesture.snapY.anchor ?? geometry.height : geometry.height);
      if (gesture.edge.includes('w')) geometry.x += geometry.width - width;
      if (gesture.edge.includes('n')) geometry.y += geometry.height - height;
      geometry.width = width; geometry.height = height;
    }
  }
  cancelGesture(clearPointers = true) { clearTimeout(this.longPress); clearTimeout(this.hoverTimer); cancelAnimationFrame(this.interactionRaf); cancelAnimationFrame(this.autoPanRaf); this.interactionRaf = null; this.autoPanRaf = null; const before = this.motion.capture(this.elements), gesture = this.gesture; this.gesture = null; this.overrides.clear(); this.autoExpanded.clear(); this.marquee.hidden = true; const entry = this.controller.repository.entries.get(this.board.id); if (entry && clearPointers) entry.interacting = false; if (clearPointers) this.pointers.clear(); this.root.querySelectorAll('.kw-guide').forEach(guide => { guide.hidden = true; }); this.suppressClick = Date.now() + 200; if (gesture) { this.render(); this.motion.layout(before, this.elements); } }
  contextMenu(event) { if (event.target.closest('.knowledge-window')) return; event.preventDefault(); event.stopPropagation(); const id = event.target.closest('[data-kw-node]')?.dataset.kwNode; this.contextMenuAt(event.clientX, event.clientY, id ? this.selection.has(id) ? [...this.selection] : [id] : []); }
  destroy({ save = true } = {}) { this.cancelGesture(); this.camera.stop(); this.abort.abort(); this.resize.disconnect(); cancelAnimationFrame(this.raf); this.motion.destroy(); this.measurer.remove(); this.controller.windows.detach(this, { save }); }
}
