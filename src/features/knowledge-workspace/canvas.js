import { t } from '../../core/i18n.js';
import { escapeHtml as esc } from '../../core/utils.js';
import { camera, screenToWorld, zoomAt, fitCamera, createNode, nodeStates, ancestors, descendants, isPinned, canTransform, selectionRoots, bounds, expandGroups, moveNodes, reparentNodes, resizeNode, duplicateNodes, removeNodes } from './model.js';

const button = (action, icon, title, text = '') => `<button type="button" class="${text ? 'pill-btn' : 'btn-icon'}" data-kw-action="${action}" title="${esc(t(title))}" aria-label="${esc(t(title))}"><i class="bx ${icon}"></i>${text ? `<span>${esc(t(text))}</span>` : ''}</button>`;
const inputTarget = target => target.closest('input, textarea, select, [contenteditable="true"], .knowledge-window');

export class KnowledgeCanvas {
  constructor(controller, root, board) {
    this.controller = controller; this.app = controller.app; this.root = root; this.board = board;
    this.selection = new Set(); this.history = controller.historyFor(board.id); this.elements = new Map(); this.abort = new AbortController(); this.pointers = new Map();
    root.tabIndex = 0; root.setAttribute('aria-label', t('Рабочая область'));
    root.innerHTML = `<div class="kw-topbar"><div class="kw-navigation">${button('manager', 'bx-grid-alt', 'Рабочие области')}<nav class="kw-breadcrumbs" aria-label="${esc(t('Папки'))}"></nav></div><div class="kw-top-actions">${button('add', 'bx-plus', 'Добавить материал', 'Добавить')}${button('create', 'bx-shape-square', 'Создать на холсте')}${button('area-menu', 'bx-dots-horizontal-rounded', 'Действия рабочей области')}</div></div>
      <div class="kw-viewport" tabindex="0" aria-label="${esc(t('Холст'))}"><div class="kw-world"></div><div class="kw-marquee" hidden></div><div class="kw-empty"><i class="bx bx-shape-circle"></i><h2>${esc(t('Место для ваших идей'))}</h2><p>${esc(t('Добавляйте материалы, собирайте их в группы и находите новые связи.'))}</p>${button('add', 'bx-plus', 'Добавить материал', 'Добавить материал')}<small>${esc(t('Пробел + перетаскивание — камера · Ctrl + колесо — масштаб'))}</small></div><div class="kw-drop-hint">${esc(t('Добавить ссылку на материал'))}</div></div>
      <div class="kw-bottom"><div class="kw-status" role="status" aria-live="polite"></div><div class="kw-camera-tools">${button('undo', 'bx-undo', 'Отменить действие')}${button('redo', 'bx-redo', 'Повторить действие')}<span class="kw-tool-divider"></span>${button('grid', 'bx-dots-horizontal', 'Точечная сетка')}${button('snap', 'bx-magnet', 'Привязка к сетке')}<span class="kw-tool-divider"></span>${button('zoom-out', 'bx-minus', 'Уменьшить масштаб')}<button class="kw-zoom" data-kw-action="reset-zoom" title="100%">100%</button>${button('zoom-in', 'bx-plus', 'Увеличить масштаб')}${button('fit', 'bx-focus', 'Показать всё')}${button('search', 'bx-search', 'Найти объект')}</div></div><div class="kw-window-layer"></div>`;
    this.viewport = root.querySelector('.kw-viewport'); this.world = root.querySelector('.kw-world'); this.marquee = root.querySelector('.kw-marquee');
    const options = { signal: this.abort.signal };
    root.addEventListener('click', event => this.click(event), options);
    root.addEventListener('dblclick', event => this.doubleClick(event), options);
    root.addEventListener('contextmenu', event => this.contextMenu(event), options);
    root.addEventListener('keydown', event => this.keydown(event), options);
    root.addEventListener('keyup', event => { if (event.code === 'Space') { this.space = false; root.classList.remove('kw-hand'); event.preventDefault(); } }, options);
    this.viewport.addEventListener('pointerdown', event => this.pointerDown(event), options);
    this.viewport.addEventListener('pointermove', event => this.pointerMove(event), options);
    this.viewport.addEventListener('pointerup', event => this.pointerUp(event), options);
    this.viewport.addEventListener('pointercancel', () => this.cancelGesture(), options);
    this.viewport.addEventListener('lostpointercapture', () => { if (this.gesture) this.cancelGesture(); }, options);
    this.viewport.addEventListener('wheel', event => this.wheel(event), { ...options, passive: false });
    root.addEventListener('blur', event => { if (!root.contains(event.relatedTarget)) { this.space = false; root.classList.remove('kw-hand'); } }, { ...options, capture: true });
    this.resize = new ResizeObserver(() => { this.schedule(); this.controller.windows.reflow(this); }); this.resize.observe(this.viewport);
    this.render(); controller.windows.restore(this);
  }

  get view() { return this.board.folderId ? camera(this.board.folderViews[this.board.folderId]) : this.board.camera; }
  set view(value) { if (this.board.folderId) this.board.folderViews[this.board.folderId] = camera(value); else this.board.camera = camera(value); }
  point(event) { const box = this.viewport.getBoundingClientRect(); return { x: event.clientX - box.left, y: event.clientY - box.top }; }
  worldPoint(event) { return screenToWorld(this.point(event), this.view); }
  currentNodes(states = nodeStates(this.board)) { return this.board.nodes.filter(node => states.get(node.id).folderId === (this.board.folderId || null)); }
  changed() { this.controller.repository.changed(this.board.id); this.controller.refresh(this.board.id, this); }
  transact(operation) {
    const before = this.history.snapshot(this.board); operation(); expandGroups(this.board);
    if (this.history.record(before, this.board)) this.changed();
    this.render();
  }
  schedule() { if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = null; this.render(); }); }

  render() {
    this.nodeStates = nodeStates(this.board);
    const view = this.view, box = this.viewport.getBoundingClientRect();
    this.world.style.transform = `translate3d(${view.x}px,${view.y}px,0) scale(${view.zoom})`;
    let size = this.board.gridSize * view.zoom; while (size < 12) size *= 4;
    this.viewport.style.setProperty('--kw-grid-size', `${size}px`);
    this.viewport.style.setProperty('--kw-grid-x', `${view.x}px`); this.viewport.style.setProperty('--kw-grid-y', `${view.y}px`);
    this.viewport.classList.toggle('kw-grid-visible', this.board.grid);
    const visible = new Set(), nodes = this.currentNodes(this.nodeStates), margin = 280;
    for (const node of nodes) {
      if (node.x * view.zoom + view.x > box.width + margin || (node.x + node.width) * view.zoom + view.x < -margin || node.y * view.zoom + view.y > box.height + margin || (node.y + node.height) * view.zoom + view.y < -margin) continue;
      visible.add(node.id); let element = this.elements.get(node.id);
      if (!element) {
        element = document.createElement('article'); element.dataset.kwNode = node.id; element.tabIndex = 0;
        element.addEventListener('input', event => this.textInput(node.id, event));
        this.elements.set(node.id, element); this.world.append(element);
        this.app.runMotion(element, [{ opacity: 0, scale: '.97' }, { opacity: 1, scale: '1' }], { channel: 'kw-enter', duration: 190 });
      }
      this.renderNode(element, node);
    }
    for (const [id, element] of this.elements) if (!visible.has(id)) { element.remove(); this.elements.delete(id); }
    this.root.querySelector('.kw-empty').hidden = nodes.length > 0;
    this.root.querySelector('.kw-zoom').textContent = `${Math.round(view.zoom * 100)}%`;
    for (const action of ['grid', 'snap']) this.root.querySelector(`[data-kw-action="${action}"]`).setAttribute('aria-pressed', String(this.board[action]));
    this.root.querySelector('[data-kw-action="undo"]').disabled = !this.history.undoStack.length;
    this.root.querySelector('[data-kw-action="redo"]').disabled = !this.history.redoStack.length;
    this.renderBreadcrumbs(); this.status();
  }

  renderNode(element, node) {
    const resolved = node.ref ? this.controller.entities.resolve(node.ref) : null;
    const title = node.kind === 'reference' ? resolved?.title || t('Материал недоступен') : node.title;
    const locked = this.nodeStates.get(node.id).pinned, selected = this.selection.has(node.id);
    element.className = `kw-node kw-${node.kind}${locked ? ' kw-pinned' : ''}${selected ? ' kw-selected' : ''}${this.gesture?.moving?.includes(node.id) ? ' kw-dragging' : ''}${this.gesture?.targetId === node.id ? ' kw-drop-target' : ''}`;
    element.style.transform = `translate3d(${node.x}px,${node.y}px,0)`;
    element.style.width = `${node.width}px`; element.style.height = `${node.height}px`;
    element.style.zIndex = String(node.kind === 'group' ? this.nodeStates.get(node.id).depth : 100 + (node.z || 1));
    element.setAttribute('aria-label', `${title || t('Текст')}${locked ? ` · ${t('Закреплено')}` : ''}`); element.setAttribute('aria-selected', String(selected));
    const pin = locked ? '<i class="bx bx-pin kw-pin" aria-hidden="true"></i>' : '';
    let html;
    if (node.kind === 'group') html = `<header class="kw-group-head"><i class="bx bx-collection"></i><div><strong>${esc(title)}</strong>${node.text ? `<small>${esc(node.text)}</small>` : ''}</div>${pin}${button('node-menu', 'bx-dots-horizontal-rounded', 'Действия объекта')}</header><div class="kw-group-label">${esc(t('Группа'))}</div><span class="kw-resize" data-kw-resize aria-label="${esc(t('Изменить размер'))}"></span>`;
    else if (node.kind === 'text') html = `<div class="kw-text-handle"><i class="bx bx-text"></i>${pin}${button('node-menu', 'bx-dots-horizontal-rounded', 'Действия объекта')}</div><div class="kw-text-content kw-text-${esc(['body', 'heading', 'caption'].includes(node.textStyle) ? node.textStyle : 'body')}" contenteditable="false" role="textbox" aria-label="${esc(t('Текст на холсте'))}" data-placeholder="${esc(t('Дважды нажмите, чтобы написать'))}">${esc(node.text)}</div><span class="kw-resize" data-kw-resize></span>`;
    else {
      const icon = node.kind === 'folder' ? 'bx-folder' : resolved?.icon || 'bx-link';
      const label = node.kind === 'folder' ? `${descendants(this.board, node.id).length} · ${t('Объекты')}` : resolved?.label || t('Ссылка');
      const preview = node.kind === 'folder' ? this.board.nodes.filter(item => item.parentId === node.id).slice(0, 3).map(item => item.ref ? this.controller.entities.resolve(item.ref)?.title || t('Материал недоступен') : item.title || item.text).join(' · ') : resolved?.preview || t('Открыть материал');
      html = `<header class="kw-card-top"><span class="kw-type-icon"><i class="bx ${icon}"></i></span><small>${esc(label)}</small>${pin}${button('node-menu', 'bx-dots-horizontal-rounded', 'Действия объекта')}</header><h3>${esc(title || t('Без названия'))}</h3><p>${esc(preview.slice(0, 300))}</p>${node.ref?.worldId ? `<footer>${esc(this.controller.entities.world(node.ref.worldId)?.title || t('Произведение'))}</footer>` : ''}<span class="kw-resize" data-kw-resize></span>`;
    }
    if (element.__markup !== html && !element.contains(document.activeElement)) { element.innerHTML = html; element.__markup = html; }
  }

  renderBreadcrumbs() {
    const folder = this.board.nodes.find(node => node.id === this.board.folderId);
    const path = folder ? [...ancestors(this.board, folder.id).filter(item => item.kind === 'folder').reverse(), folder] : [];
    const html = `<button data-kw-folder="">${esc(this.board.title)}</button>${path.map(node => `<i class="bx bx-chevron-right"></i><button data-kw-folder="${esc(node.id)}">${esc(node.title)}</button>`).join('')}`;
    const nav = this.root.querySelector('.kw-breadcrumbs'); if (nav.innerHTML !== html) nav.innerHTML = html;
  }

  status() {
    const status = this.controller.statuses.get(this.board.id), element = this.root.querySelector('.kw-status');
    const label = status?.state === 'error' ? t('Не сохранено — повторить') : this.controller.repository.dirty(this.board.id) ? t('Сохраняем…') : t('Сохранено');
    const html = `<button data-kw-action="retry" class="kw-save ${status?.state === 'error' ? 'kw-save-error' : ''}" title="${esc(status?.error?.message || label)}"><i class="bx ${status?.state === 'error' ? 'bx-error-circle' : 'bx-check-circle'}"></i>${esc(label)}</button><span>${this.selection.size ? `${this.selection.size} · ${t('Выбрано')}` : `${this.currentNodes().length} · ${t('Объекты')}`}</span>`;
    if (element.innerHTML !== html) element.innerHTML = html;
  }

  async click(event) {
    if (event.target.closest('.knowledge-window')) return;
    const action = event.target.closest('[data-kw-action]')?.dataset.kwAction;
    const folder = event.target.closest('[data-kw-folder]');
    if (folder) { event.stopPropagation(); this.openFolder(folder.dataset.kwFolder || null); return; }
    if (action) { event.stopPropagation(); await this.action(action, event); return; }
    if (Date.now() < (this.suppressClick || 0)) { event.stopPropagation(); return; }
    const node = this.board.nodes.find(item => item.id === event.target.closest('[data-kw-node]')?.dataset.kwNode);
    if (node && !inputTarget(event.target)) {
      event.stopPropagation();
      if (event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (node.kind === 'reference') await this.controller.windows.open(this, node);
      if (node.kind === 'folder') this.openFolder(node.id);
    }
  }

  doubleClick(event) {
    if (event.target.closest('.knowledge-window')) return;
    const node = this.board.nodes.find(item => item.id === event.target.closest('[data-kw-node]')?.dataset.kwNode);
    if (node?.kind === 'text' && !isPinned(this.board, node.id)) { event.stopPropagation(); this.editText(node); }
  }

  async action(action, event) {
    if (action === 'manager') this.controller.openManager(this);
    else if (action === 'add') this.controller.chooseMaterial(this);
    else if (action === 'create') this.contextMenuAt(event.currentTarget?.getBoundingClientRect?.().left || this.viewport.getBoundingClientRect().left + 60, this.viewport.getBoundingClientRect().top + 60, []);
    else if (action === 'node-menu') { const node = event.target.closest('[data-kw-node]'); const box = event.target.getBoundingClientRect(); this.contextMenuAt(box.left, box.bottom, [node.dataset.kwNode]); }
    else if (action === 'area-menu') { const box = event.target.getBoundingClientRect(); this.controller.areaMenu(this, box.left, box.bottom); }
    else if (action === 'grid' || action === 'snap') { this.board[action] = !this.board[action]; this.changed(); this.render(); }
    else if (action === 'fit') this.fit();
    else if (action === 'zoom-in' || action === 'zoom-out' || action === 'reset-zoom') {
      this.view = zoomAt(this.view, { x: this.viewport.clientWidth / 2, y: this.viewport.clientHeight / 2 }, action === 'reset-zoom' ? 1 : this.view.zoom * (action === 'zoom-in' ? 1.2 : 1 / 1.2)); this.changed(); this.render();
    } else if (action === 'undo' || action === 'redo') { if (this.history[action](this.board)) { this.selection.clear(); this.changed(); this.render(); } }
    else if (action === 'search') this.controller.findObject(this);
    else if (action === 'retry') { try { await this.controller.retrySave(this); } catch (error) { this.app.toast(error.message); } }
  }

  fit(nodes = this.currentNodes()) {
    const target = fitCamera(nodes, this.viewport.clientWidth, this.viewport.clientHeight);
    cancelAnimationFrame(this.cameraRaf);
    if (this.app.shouldReduceSurfaceMotion()) { this.view = target; this.changed(); this.render(); return; }
    const from = { ...this.view }, start = performance.now();
    const frame = now => {
      const progress = Math.min(1, (now - start) / 230), ease = 1 - (1 - progress) ** 3;
      this.view = { x: from.x + (target.x - from.x) * ease, y: from.y + (target.y - from.y) * ease, zoom: from.zoom + (target.zoom - from.zoom) * ease }; this.render();
      if (progress < 1) this.cameraRaf = requestAnimationFrame(frame); else { this.cameraRaf = null; this.changed(); }
    };
    this.cameraRaf = requestAnimationFrame(frame);
  }
  openFolder(id) {
    this.cancelGesture(); this.board.folderId = id; this.selection.clear(); this.changed();
    this.app.runMotion(this.world, [{ opacity: .25 }, { opacity: 1 }], { channel: 'kw-folder', duration: 220 }); this.render();
  }

  addNode(kind, values = {}, point) {
    if (this.board.folderId && isPinned(this.board, this.board.folderId)) { this.app.toast(t('Сначала открепите папку.')); return; }
    const position = point || screenToWorld({ x: this.viewport.clientWidth / 2 - 130, y: this.viewport.clientHeight / 2 - 80 }, this.view);
    const node = createNode(kind, { ...position, parentId: this.board.folderId, z: Math.max(0, ...this.board.nodes.map(item => item.z || 0)) + 1, ...values });
    this.transact(() => { this.board.nodes.push(node); this.selection = new Set([node.id]); }); return node;
  }

  editText(node, explicit = false) {
    if (!explicit && isPinned(this.board, node.id)) return;
    this.render(); const content = this.elements.get(node.id)?.querySelector('.kw-text-content');
    if (!content) return;
    content.contentEditable = 'true'; this.textBefore = this.history.snapshot(this.board); content.focus();
    const range = document.createRange(); range.selectNodeContents(content); range.collapse(false); const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range);
    content.addEventListener('blur', () => { content.contentEditable = 'false'; this.history.record(this.textBefore, this.board); this.textBefore = null; this.changed(); this.render(); }, { once: true });
  }

  textInput(id, event) {
    const node = this.board.nodes.find(item => item.id === id), content = event.target.closest('.kw-text-content');
    if (!node || !content?.isContentEditable) return;
    node.text = content.innerText;
    node.height = Math.max(node.height, content.scrollHeight + 44);
    expandGroups(this.board); this.changed(); this.schedule(); event.stopPropagation();
  }

  wheel(event) {
    if (inputTarget(event.target)) return;
    event.preventDefault();
    if (this.gesture) return;
    cancelAnimationFrame(this.cameraRaf); this.cameraRaf = null;
    if (event.ctrlKey || event.metaKey) this.view = zoomAt(this.view, this.point(event), this.view.zoom * Math.exp(-event.deltaY * .002));
    else { const scale = event.deltaMode === 1 ? 24 : event.deltaMode === 2 ? this.viewport.clientHeight : 1; this.view = { ...this.view, x: this.view.x - (event.shiftKey && !event.deltaX ? event.deltaY : event.deltaX) * scale, y: this.view.y - (event.shiftKey && !event.deltaX ? 0 : event.deltaY) * scale }; }
    this.changed(); this.schedule();
  }

  pointerDown(event) {
    if (event.button === 2 || inputTarget(event.target) || event.target.closest('button')) return;
    cancelAnimationFrame(this.cameraRaf); this.cameraRaf = null;
    this.controller.closeMenu(); this.root.focus({ preventScroll: true }); this.pointers.set(event.pointerId, this.point(event));
    if (event.pointerType === 'touch' && this.pointers.size === 2) {
      this.cancelGesture(false); const [a, b] = [...this.pointers.values()];
      this.gesture = { type: 'pinch', view: { ...this.view }, distance: Math.hypot(a.x - b.x, a.y - b.y), center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
      this.viewport.setPointerCapture(event.pointerId); event.preventDefault(); return;
    }
    if (this.pointers.size > 1) return;
    const start = this.point(event), world = this.worldPoint(event), node = this.board.nodes.find(item => item.id === event.target.closest('[data-kw-node]')?.dataset.kwNode);
    const type = this.space || event.button === 1 || event.pointerType === 'touch' && !node ? 'pan' : !node ? 'select' : event.target.closest('[data-kw-resize]') ? 'resize' : 'move';
    if (node && type !== 'pan') {
      if (event.ctrlKey || event.metaKey || event.shiftKey) { if (this.selection.has(node.id)) this.selection.delete(node.id); else this.selection.add(node.id); }
      else if (!this.selection.has(node.id)) this.selection = new Set([node.id]);
    } else if (type === 'select' && !event.shiftKey) this.selection.clear();
    this.gesture = { type, start, world, nodeId: node?.id, modified: event.ctrlKey || event.metaKey || event.shiftKey, view: { ...this.view }, before: this.history.snapshot(this.board), selectionBefore: new Set(this.selection), moved: false, pointerId: event.pointerId };
    this.viewport.setPointerCapture(event.pointerId); event.preventDefault(); this.render();
    if (event.pointerType === 'touch' && node) this.longPress = setTimeout(() => { if (!this.gesture?.moved) { this.cancelGesture(); this.contextMenuAt(event.clientX, event.clientY, [node.id]); } }, 520);
  }

  pointerMove(event) {
    if (this.pointers.has(event.pointerId)) this.pointers.set(event.pointerId, this.point(event));
    const gesture = this.gesture; if (!gesture) return;
    gesture.lastPointer = { clientX: event.clientX, clientY: event.clientY, altKey: event.altKey };
    if (gesture.type === 'pinch') {
      if (this.pointers.size < 2) return;
      const [a, b] = [...this.pointers.values()], center = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const zoomed = zoomAt(gesture.view, gesture.center, gesture.view.zoom * Math.hypot(a.x - b.x, a.y - b.y) / Math.max(1, gesture.distance));
      this.view = { ...zoomed, x: zoomed.x + center.x - gesture.center.x, y: zoomed.y + center.y - gesture.center.y }; gesture.moved = true; this.schedule(); return;
    }
    const point = this.point(event), dx = point.x - gesture.start.x, dy = point.y - gesture.start.y;
    if (!gesture.moved && Math.hypot(dx, dy) < 4) return;
    gesture.moved = true; clearTimeout(this.longPress);
    if (gesture.type === 'pan') this.view = { ...gesture.view, x: gesture.view.x + dx, y: gesture.view.y + dy };
    else if (gesture.type === 'select') {
      const rectangle = { x: Math.min(point.x, gesture.start.x), y: Math.min(point.y, gesture.start.y), width: Math.abs(dx), height: Math.abs(dy) };
      Object.assign(this.marquee.style, { left: `${rectangle.x}px`, top: `${rectangle.y}px`, width: `${rectangle.width}px`, height: `${rectangle.height}px` }); this.marquee.hidden = false;
      this.selection = new Set(gesture.selectionBefore);
      for (const node of this.currentNodes()) {
        const x = node.x * this.view.zoom + this.view.x, y = node.y * this.view.zoom + this.view.y;
        if (x < rectangle.x + rectangle.width && x + node.width * this.view.zoom > rectangle.x && y < rectangle.y + rectangle.height && y + node.height * this.view.zoom > rectangle.y) this.selection.add(node.id);
      }
    } else {
      this.board.nodes = structuredClone(gesture.before);
      const worldPoint = this.worldPoint(event);
      let wx = worldPoint.x - gesture.world.x, wy = worldPoint.y - gesture.world.y;
      if (this.board.snap && !event.altKey) {
        const root = this.board.nodes.find(node => node.id === gesture.nodeId);
        if (root) { wx = Math.round((root.x + wx) / this.board.gridSize) * this.board.gridSize - root.x; wy = Math.round((root.y + wy) / this.board.gridSize) * this.board.gridSize - root.y; }
      }
      if (gesture.type === 'move') {
        gesture.moving = moveNodes(this.board, [...this.selection], wx, wy);
        const target = this.dropTarget(event, gesture.moving);
        gesture.targetId = target?.id || null;
        this.world.querySelectorAll('.kw-drop-target').forEach(element => element.classList.remove('kw-drop-target'));
        if (target) this.elements.get(target.id)?.classList.add('kw-drop-target');
        this.startAutoPan();
      } else if (gesture.type === 'resize') {
        const node = this.board.nodes.find(item => item.id === gesture.nodeId); if (node) resizeNode(this.board, node.id, node.width + wx, node.height + wy);
      }
    }
    this.schedule();
  }

  dropTarget(event, excluded = []) {
    const point = this.worldPoint(event), skip = new Set(excluded);
    return this.currentNodes().filter(node => ['folder', 'group'].includes(node.kind) && !skip.has(node.id) && !isPinned(this.board, node.id) && point.x >= node.x && point.x <= node.x + node.width && point.y >= node.y && point.y <= node.y + node.height).sort((a, b) => (a.kind === 'folder' ? -1 : 1) - (b.kind === 'folder' ? -1 : 1) || b.z - a.z)[0];
  }

  pointerUp(event) {
    cancelAnimationFrame(this.autoPanRaf); this.autoPanRaf = null;
    clearTimeout(this.longPress); this.pointers.delete(event.pointerId);
    const gesture = this.gesture; if (!gesture) return;
    if (gesture.type === 'pinch' && this.pointers.size) { this.gesture = null; this.changed(); this.suppressClick = Date.now() + 300; return; }
    if (gesture.type === 'move' && gesture.moved && gesture.moving?.length) {
      const roots = selectionRoots(this.board, [...this.selection]);
      if (gesture.targetId) reparentNodes(this.board, roots.map(node => node.id), gesture.targetId);
      else {
        const point = this.worldPoint(event);
        for (const node of roots) {
          const parent = this.board.nodes.find(item => item.id === node.parentId);
          if (parent?.kind === 'group' && !(point.x >= parent.x && point.x <= parent.x + parent.width && point.y >= parent.y && point.y <= parent.y + parent.height)) node.parentId = parent.parentId;
        }
      }
      expandGroups(this.board);
    }
    this.gesture = null; this.marquee.hidden = true;
    this.world.querySelectorAll('.kw-drop-target').forEach(element => element.classList.remove('kw-drop-target'));
    if (gesture.moved) {
      this.suppressClick = Date.now() + 250;
      if (['move', 'resize'].includes(gesture.type)) { if (this.history.record(gesture.before, this.board)) this.changed(); }
      else if (gesture.type === 'pan' || gesture.type === 'pinch') this.changed();
    }
    if (this.viewport.hasPointerCapture(event.pointerId)) this.viewport.releasePointerCapture(event.pointerId);
    this.render();
    if (!gesture.moved && !gesture.modified && gesture.type === 'move') {
      const node = this.board.nodes.find(item => item.id === gesture.nodeId);
      this.suppressClick = Date.now() + 250;
      if (node?.kind === 'reference') void this.controller.windows.open(this, node);
      else if (node?.kind === 'folder') this.openFolder(node.id);
      else if (node?.kind === 'text' && this.lastTap?.id === node.id && Date.now() - this.lastTap.time < 400) this.editText(node);
      this.lastTap = { id: node?.id, time: Date.now() };
    }
  }

  cancelGesture(clearPointers = true) {
    cancelAnimationFrame(this.autoPanRaf); this.autoPanRaf = null;
    clearTimeout(this.longPress); const gesture = this.gesture;
    if (gesture?.before && ['move', 'resize'].includes(gesture.type)) this.board.nodes = gesture.before;
    if (gesture?.view) this.view = gesture.view;
    this.gesture = null; this.marquee.hidden = true; this.suppressClick = Date.now() + 200;
    if (clearPointers) this.pointers.clear();
    this.world.querySelectorAll('.kw-drop-target').forEach(element => element.classList.remove('kw-drop-target')); this.schedule();
  }

  contextMenu(event) {
    if (event.target.closest('.knowledge-window')) return;
    event.preventDefault(); event.stopPropagation();
    const id = event.target.closest('[data-kw-node]')?.dataset.kwNode;
    this.contextMenuAt(event.clientX, event.clientY, id ? this.selection.has(id) ? [...this.selection] : [id] : []);
  }

  startAutoPan() {
    if (this.autoPanRaf) return;
    let previous = performance.now();
    const frame = now => {
      this.autoPanRaf = null;
      const gesture = this.gesture; if (gesture?.type !== 'move' || !gesture.moving?.length || !gesture.lastPointer) return;
      const point = this.point(gesture.lastPointer), width = this.viewport.clientWidth, height = this.viewport.clientHeight;
      const velocity = (position, size) => position < 40 ? Math.min(16, (40 - position) * .25) : position > size - 40 ? -Math.min(16, (position - size + 40) * .25) : 0;
      const dx = velocity(point.x, width), dy = velocity(point.y, height), step = Math.min(2, (now - previous) / 16.67); previous = now;
      if (!dx && !dy) return;
      this.autoPanRaf = -1;
      this.view = { ...this.view, x: this.view.x + dx * step, y: this.view.y + dy * step }; this.pointerMove(gesture.lastPointer);
      this.autoPanRaf = requestAnimationFrame(frame);
    };
    this.autoPanRaf = requestAnimationFrame(frame);
  }

  contextMenuAt(x, y, ids) {
    if (ids.length) this.selection = new Set(ids);
    const point = screenToWorld({ x: x - this.viewport.getBoundingClientRect().left, y: y - this.viewport.getBoundingClientRect().top }, this.view), nodes = this.board.nodes.filter(node => ids.includes(node.id));
    const one = nodes.length === 1 ? nodes[0] : null, actions = [];
    const add = (label, icon, run, disabled = false, danger = false) => actions.push({ label, icon, run, disabled, danger });
    if (!nodes.length) {
      add('Добавить материал', 'bx-link', () => this.controller.chooseMaterial(this, point));
      add('Новый документ', 'bx-file-blank', () => this.controller.createMaterial(this, 'docs', point));
      add('Новая запись', 'bx-note', () => this.controller.createMaterial(this, 'notes', point));
      for (const [kind, label, icon] of [['text', 'Текст на холсте', 'bx-text'], ['folder', 'Новая папка', 'bx-folder-plus'], ['group', 'Новая группа', 'bx-collection']]) add(label, icon, () => { const node = this.addNode(kind, {}, point); if (node?.kind === 'text') this.editText(node); });
      add('Вставить', 'bx-paste', () => this.paste(point), !this.controller.clipboard);
      add('Показать всё', 'bx-focus', () => this.fit());
    } else {
      if (one?.kind === 'reference') { add('Открыть', 'bx-show', () => this.controller.windows.open(this, one)); add('Редактировать', 'bx-edit', () => this.controller.windows.open(this, one, { edit: true })); }
      if (one?.kind === 'folder') add('Открыть папку', 'bx-folder-open', () => this.openFolder(one.id));
      if (one?.kind === 'text') add('Редактировать', 'bx-edit', () => this.editText(one, true));
      if (one) add('Переименовать', 'bx-rename', () => this.controller.renameNode(this, one));
      if (one?.kind === 'group') add('Описание группы', 'bx-align-left', () => this.controller.describeGroup(this, one));
      const inheritedPin = nodes.some(node => ancestors(this.board, node.id).some(parent => parent.pinned && !ids.includes(parent.id)));
      add(inheritedPin ? 'Закреплено в контейнере' : nodes.every(node => node.pinned) ? 'Открепить' : 'Закрепить', 'bx-pin', () => this.transact(() => {
        const pin = !nodes.every(node => node.pinned); nodes.forEach(node => { if (!ancestors(this.board, node.id).some(parent => parent.pinned && !ids.includes(parent.id))) node.pinned = pin; });
        this.controller.windows.enforcePins(this);
      }), inheritedPin);
      add('Дублировать представление', 'bx-copy-alt', () => this.transact(() => { this.selection = new Set(duplicateNodes(this.board, ids)); }));
      add('Копировать', 'bx-copy', () => this.copy());
      add('Переместить в папку', 'bx-folder', () => this.controller.chooseFolder(this, ids), nodes.some(node => !canTransform(this.board, node.id)));
      if (nodes.some(node => node.parentId)) add('Извлечь из контейнера', 'bx-log-out', () => this.transact(() => {
        for (const node of selectionRoots(this.board, ids)) {
          const parent = this.board.nodes.find(item => item.id === node.parentId);
          if (parent) reparentNodes(this.board, [node.id], parent.parentId, parent.kind === 'folder' ? { x: parent.x + parent.width + 40, y: parent.y } : null);
        }
      }), nodes.some(node => !canTransform(this.board, node.id)));
      if (nodes.length > 1) {
        add('Создать группу из выделенного', 'bx-collection', () => this.groupSelection(), nodes.some(node => !canTransform(this.board, node.id)));
        add('Выровнять по левому краю', 'bx-align-left', () => this.align('left'), nodes.some(node => !canTransform(this.board, node.id)));
        add('Выровнять по верхнему краю', 'bx-align-middle', () => this.align('top'), nodes.some(node => !canTransform(this.board, node.id)));
      }
      if (one && one.kind !== 'group') add('На передний план', 'bx-layer-plus', () => this.transact(() => { one.z = Math.max(...this.board.nodes.map(node => node.z || 0)) + 1; }));
      if (one?.kind === 'text') for (const [style, label] of [['heading', 'Крупный заголовок'], ['body', 'Обычный текст'], ['caption', 'Подпись']]) add(label, 'bx-font', () => this.transact(() => { one.textStyle = style; }));
      add('Удалить из рабочей области', 'bx-trash', () => this.transact(() => { removeNodes(this.board, ids, { explicit: true }); this.selection.clear(); }), false, true);
    }
    this.controller.menu(x, y, actions); this.render();
  }

  groupSelection() {
    const nodes = selectionRoots(this.board, [...this.selection]);
    if (!nodes.length || nodes.some(node => !canTransform(this.board, node.id))) return;
    const box = bounds(nodes), parentId = nodes.every(node => node.parentId === nodes[0].parentId) ? nodes[0].parentId : this.board.folderId;
    this.transact(() => { const group = createNode('group', { x: box.x - 24, y: box.y - 72, width: box.width + 48, height: box.height + 96, parentId }); this.board.nodes.push(group); nodes.forEach(node => { node.parentId = group.id; }); this.selection = new Set([group.id]); });
  }

  align(direction) {
    this.transact(() => {
      const nodes = selectionRoots(this.board, [...this.selection]); if (nodes.some(node => !canTransform(this.board, node.id))) return;
      const box = bounds(nodes); for (const node of nodes) moveNodes(this.board, [node.id], direction === 'left' ? box.x - node.x : 0, direction === 'top' ? box.y - node.y : 0);
    });
  }

  copy() {
    const ids = new Set(); for (const node of selectionRoots(this.board, [...this.selection])) for (const child of [node, ...descendants(this.board, node.id)]) ids.add(child.id);
    this.controller.clipboard = structuredClone(this.board.nodes.filter(node => ids.has(node.id)));
  }

  paste(point) {
    if (!this.controller.clipboard?.length || this.board.folderId && isPinned(this.board, this.board.folderId)) return;
    this.transact(() => {
      const temporary = { nodes: structuredClone(this.controller.clipboard) }, roots = selectionRoots(temporary, temporary.nodes.map(node => node.id));
      const cloned = duplicateNodes(temporary, roots.map(node => node.id), { parentId: this.board.folderId });
      const ids = new Set(temporary.nodes.filter(node => !this.controller.clipboard.some(original => original.id === node.id)).map(node => node.id));
      const pasted = temporary.nodes.filter(node => ids.has(node.id)); this.board.nodes.push(...pasted);
      if (point) { const box = bounds(pasted.filter(node => cloned.includes(node.id))); moveNodes(this.board, cloned, point.x - box.x, point.y - box.y); }
      this.selection = new Set(cloned);
    });
  }

  keydown(event) {
    if (inputTarget(event.target)) return;
    const modifier = event.ctrlKey || event.metaKey;
    let handled = true;
    if (event.code === 'Space') { this.space = true; this.root.classList.add('kw-hand'); }
    else if (event.key === 'Escape') { this.cancelGesture(); this.controller.closeMenu(); this.selection.clear(); this.render(); }
    else if (modifier && event.code === 'KeyZ') this.action(event.shiftKey ? 'redo' : 'undo', event);
    else if (modifier && event.code === 'KeyY') this.action('redo', event);
    else if (modifier && event.code === 'KeyA') { this.selection = new Set(this.currentNodes().map(node => node.id)); this.render(); }
    else if (modifier && event.code === 'KeyC') this.copy();
    else if (modifier && event.code === 'KeyV') this.paste();
    else if (modifier && event.code === 'KeyD') this.transact(() => { this.selection = new Set(duplicateNodes(this.board, [...this.selection])); });
    else if (modifier && event.code === 'KeyG') this.groupSelection();
    else if (modifier && event.code === 'KeyF') this.controller.findObject(this);
    else if (event.key === 'Delete' || event.key === 'Backspace') this.transact(() => { removeNodes(this.board, [...this.selection]); this.selection.clear(); });
    else if (event.key === 'Home') this.fit();
    else if (event.key === 'Enter' && this.selection.size === 1) {
      const node = this.board.nodes.find(item => item.id === [...this.selection][0]);
      if (node?.kind === 'folder') this.openFolder(node.id); else if (node?.kind === 'reference') this.controller.windows.open(this, node); else if (node?.kind === 'text') this.editText(node);
    } else if (event.key.startsWith('Arrow') && this.selection.size) {
      const step = event.shiftKey ? 24 : 1; this.transact(() => { moveNodes(this.board, [...this.selection], event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0, event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0); });
    } else handled = false;
    if (handled) { event.preventDefault(); event.stopPropagation(); }
  }

  destroy({ save = true } = {}) { this.cancelGesture(); this.abort.abort(); this.resize.disconnect(); cancelAnimationFrame(this.raf); cancelAnimationFrame(this.cameraRaf); this.controller.windows.detach(this, { save }); }
}
