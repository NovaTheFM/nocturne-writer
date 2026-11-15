import { t } from '../../core/i18n.js';
import { escapeHtml as esc } from '../../core/utils.js';
import { CanvasHistory, ancestors, canTransform, canReparent, WORKSPACE_PREFIX, remapWorkspaceReferences } from './model.js';
import { containerLayout, insertionIndex, isFreeGroup, orderedChildren, placeInContainer } from './layout.js';
import { WorkspaceRepository } from './storage.js';
import { WorkspaceEntities } from './entities.js';
import { KnowledgeCanvas } from './canvas.js';
import { WorkspaceWindows } from './windows.js';
import { WORKSPACE_MOTION } from './motion.js';

export class KnowledgeWorkspaceController {
  constructor(app) {
    this.app = app; this.views = new Map(); this.histories = new Map(); this.statuses = new Map(); this.deletingBoards = new Map(); this.entities = new WorkspaceEntities(app); this.windows = new WorkspaceWindows(this);
    this.repository = new WorkspaceRepository(app.db, {
      onStatus: (id, state, error) => { this.statuses.set(id, { state, error }); for (const view of this.views.values()) if (view.board.id === id) view.status(); },
      onConflict: async board => { await app.databaseSync?.captureRecordConflict('settings', board); },
    });
  }

  async init() {
    await this.repository.load();
    document.addEventListener('click', event => {
      if (event.target === this.dragClickSink) return;
      const button = event.target.closest('[data-kw-open], [data-kw-new], [data-kw-manage]');
      if (button) {
        event.preventDefault(); event.stopImmediatePropagation();
        if (Date.now() < (this.app.kbSuppressClickUntil || 0)) return;
        if (button.hasAttribute('data-kw-new')) void this.create();
        else if (button.hasAttribute('data-kw-open')) void this.openBoard(button.dataset.kwOpen, button.dataset.kwPane);
        else { const box = button.getBoundingClientRect(); this.boardMenu(button.dataset.kwManage, box.left, box.bottom, button); }
      } else if (this.menuElement && !this.menuElement.contains(event.target) && !this.menuAnchor?.contains(event.target)) this.closeMenu();
    }, true);
    document.addEventListener('keydown', event => {
      const card = event.target.closest('.kw-board-card');
      if (card === event.target && ['Enter', ' '].includes(event.key)) { event.preventDefault(); card.click(); }
    });
    document.addEventListener('pointermove', event => this.trackExternal(event), { passive: true });
    document.addEventListener('pointerdown', event => {
      if (event.button !== 0 || event.target.closest('.knowledge-workspace, button, input, textarea, a')) return;
      const card = event.target.closest('.char-card, .loc-card, .timeline-item, .doc-item[data-doc-id]'); if (!card) return;
      this.sourcePress = { card, rect: card.getBoundingClientRect(), point: { clientX: event.clientX, clientY: event.clientY } };
      this.pressedSource = card; card.classList.add('knowledge-pressed');
    }, true);
    const releaseSource = () => { this.captureExternalOverlay(); this.pressedSource?.classList.remove('knowledge-pressed'); this.pressedSource = null; };
    document.addEventListener('pointerup', releaseSource, true); document.addEventListener('pointercancel', releaseSource, true);
    document.addEventListener('touchmove', event => { if (event.touches[0]) this.trackExternal(event.touches[0]); }, { passive: true });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && this.external) { this.external.cancelled = true; this.clearDrop(); event.preventDefault(); }
      if (this.menuElement && event.key === 'Escape') { this.closeMenu(); event.stopImmediatePropagation(); }
    }, true);
    window.addEventListener('resize', () => this.positionMenu());
    document.addEventListener('scroll', () => this.positionMenu(), { capture: true, passive: true });
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') void this.flush().catch(() => {}); });
    window.addEventListener('beforeunload', event => {
      if (this.repository.hasPending() || [...this.views.values()].some(view => view.camera.raf || view.deletion) || [...this.windows.records.values()].some(record => record.pending || record.doc && this.app.state.saveStatusByDoc[record.doc.id]?.state !== 'saved')) {
        void this.flush().catch(() => {}); event.preventDefault(); event.returnValue = '';
      }
    });
  }

  historyFor(id) { if (!this.histories.has(id)) this.histories.set(id, new CanvasHistory()); return this.histories.get(id); }
  markup(id) { return `<div class="knowledge-workspace" data-knowledge-workspace="${esc(id || '')}"></div>`; }
  managerMarkup({ closeButton = false } = {}) {
    queueMicrotask(() => this.mountAll());
    const query = this.managerQuery || '';
    return `<section class="kb-section active kw-manager" id="kb-sec-workspaces" data-kw-manager><div class="kb-search-wrap"><i class="bx bx-search"></i><input type="search" class="form-control kb-search-input" data-kw-manager-search value="${esc(query)}" placeholder="${esc(t('Найти рабочую область'))}"></div><div class="kb-header"><h1>${esc(t('Рабочие области'))}</h1><div class="kb-header-actions"><button class="pill-btn ai-btn" data-kw-new><i class="bx bx-plus"></i>${esc(t('Создать область'))}</button>${closeButton ? this.app.kbCloseButton() : ''}</div></div><div class="character-grid kw-board-list" data-dnd-zone="workspaces">${this.managerCards(query)}</div></section>`;
  }

  boardPreview(board) {
    const rects = [...containerLayout(board).values()].filter(rect => !rect.parentId).slice(0, 60);
    if (!rects.length) return '<i class="bx bx-shape-circle"></i>';
    const x = Math.min(...rects.map(rect => rect.worldX)), y = Math.min(...rects.map(rect => rect.worldY)), width = Math.max(...rects.map(rect => rect.worldX + rect.width)) - x, height = Math.max(...rects.map(rect => rect.worldY + rect.height)) - y, pad = Math.max(width, height) * .08;
    return `<svg class="kw-board-map" viewBox="${x - pad} ${y - pad} ${width + 2 * pad} ${height + 2 * pad}" aria-hidden="true">${rects.map(rect => `<rect x="${rect.worldX}" y="${rect.worldY}" width="${rect.width}" height="${rect.height}" rx="${Math.min(18, rect.width / 8, rect.height / 8)}" class="kw-map-${esc(board.nodes.find(node => node.id === rect.id)?.kind || 'reference')}"></rect>`).join('')}</svg>`;
  }

  managerCards(query = '') {
    const boards = [...new Map([...this.repository.list().filter(board => !board.locked), ...this.deletingBoards.values()].map(board => [board.id, board])).values()].sort((a, b) => (a.managerOrder ?? 0) - (b.managerOrder ?? 0) || b.updatedAt - a.updatedAt), search = query.trim().toLocaleLowerCase();
    const cards = boards.map(board => this.app.knowledgeCard({ className: `kw-board-card${board.title.toLocaleLowerCase().includes(search) ? '' : ' hidden'}`, attributes: `data-kw-open="${esc(board.id)}" data-kw-board="${esc(board.id)}" data-surface-key="workspace:${esc(board.id)}" role="button" tabindex="0" aria-label="${esc(board.title)}"`, actions: `<div class="lore-card-actions"><button class="note-actions-trigger" data-kw-manage="${esc(board.id)}" title="${esc(t('Действия рабочей области'))}" aria-label="${esc(t('Действия рабочей области'))}"><i class="bx bx-dots-horizontal-rounded"></i></button></div>`, visual: this.boardPreview(board), title: board.title, body: board.nodes.slice(0, 3).map(node => node.ref ? this.entities.resolve(node.ref)?.title : node.title || node.text).filter(Boolean).join(' · ') })).join('');
    return cards + (boards.some(board => board.title.toLocaleLowerCase().includes(search)) ? '' : this.app.emptyStateMarkup('bx-shape-circle', t(search ? 'Совпадений нет' : 'Создайте первую рабочую область'), search ? '' : t('Материалы сохраняют связь с оригиналами. Их можно свободно собирать на холсте.')));
  }

  mountAll() {
    for (const [root, view] of this.views) if (!root.isConnected) { view.destroy(); this.views.delete(root); }
    this.syncShell();
    for (const root of document.querySelectorAll('[data-knowledge-workspace]')) {
      if (this.views.has(root)) { this.views.get(root).schedule(); continue; }
      const board = this.repository.get(root.dataset.knowledgeWorkspace);
      if (board) this.views.set(root, new KnowledgeCanvas(this, root, board));
      else root.innerHTML = `<div class="kw-empty"><i class="bx bx-lock"></i><h2>${esc(t('Рабочая область недоступна'))}</h2><p>${esc(t('Она удалена или защищена мастер-паролем.'))}</p><button class="pill-btn" data-kw-new>${esc(t('Создать область'))}</button></div>`;
    }
    for (const manager of document.querySelectorAll('[data-kw-manager]')) {
      if (!manager.__bound) {
        manager.__bound = true; const search = manager.querySelector('[data-kw-manager-search]'); search.addEventListener('input', () => { this.managerQuery = search.value; this.renderManager(manager, search.value); });
      }
      this.renderManager(manager, manager.querySelector('input')?.value || '');
    }
    this.app.setupKbDragDrop();
    this.syncShell();
  }

  syncShell() {
    document.body.classList.toggle('kw-active', !!document.querySelector('[data-knowledge-workspace]'));
    if (document.body.classList.contains('kw-active')) { const shell = document.getElementById('app-shell'); if (shell) shell.scrollLeft = 0; }
    const immersive = this.app.state.workspace?.mode === 'single' && this.app.getPane('primary')?.type === 'knowledge-workspace';
    if (document.body.classList.contains('kw-immersive') === immersive) return;
    const before = new Map([...this.views.values()].map(view => [view, view.root.getBoundingClientRect()]));
    document.body.classList.toggle('kw-immersive', immersive);
    this.windows.syncToolbar();
    for (const [view, old] of before) {
      if (!view.root.isConnected || this.app.shouldReduceSurfaceMotion()) continue;
      const next = view.root.getBoundingClientRect();
      this.app.runMotion(view.root, [{ translate: `${old.left - next.left}px ${old.top - next.top}px` }, { translate: '0px 0px' }], { channel: 'kw-shell', duration: 280 });
    }
    window.scrollTo(0, 0);
  }

  exit(view) {
    if (this.exitPromise) return this.exitPromise;
    const operation = this.exitView(view); this.exitPromise = operation;
    const clear = () => { if (this.exitPromise === operation) this.exitPromise = null; }; operation.then(clear, clear); return operation;
  }

  async exitView(view) {
    const paneId = view.root.closest('.workspace-pane')?.dataset.paneId || 'primary';
    view.cancelGesture(); this.closeMenu(); await this.leavePane(paneId);
    const root = view.root, rect = root.getBoundingClientRect(), host = document.createElement('div'); host.className = 'kw-mode-transition';
    Object.assign(host.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
    view.exiting = true; root.inert = true; root.classList.replace('knowledge-workspace', 'kw-retained-workspace'); delete root.dataset.knowledgeWorkspace; this.views.delete(root);
    const surface = document.createElement('div'); surface.className = 'kw-mode-surface';
    document.body.append(host); host.append(surface); surface.append(root);
    const split = this.app.state.workspace.mode === 'split';
    try {
      this.app.openInPane(paneId, split ? { type: 'kb-tab', kbTab: 'workspaces' } : { type: null }, { workspaceFlushed: true }); this.syncShell();
      if (!split) {
        if (this.app.isMobileLayout()) { this.app.state.mobile.kbTab = 'workspaces'; this.app.switchMobileTab('lore'); }
        else {
          this.app.openKb('workspaces'); const modal = document.getElementById('kb-modal');
          modal.getAnimations().forEach(animation => animation.finish());
        }
      }
      await new Promise(resolve => requestAnimationFrame(resolve));
      const card = document.querySelector(`[data-kw-manager] [data-kw-board="${CSS.escape(view.board.id)}"]`);
      if (card?.getClientRects().length) {
        card.scrollIntoView({ block: 'nearest', behavior: 'instant' }); this.app.cancelElementAnimations(card);
        const target = card.querySelector('.char-img').getBoundingClientRect(), scale = Math.min(target.width / rect.width, target.height / rect.height);
        const x = target.left + (target.width - rect.width * scale) / 2 - rect.left, y = target.top + (target.height - rect.height * scale) / 2 - rect.top;
        const transform = `translate(${x}px,${y}px) scale(${scale})`, borderRadius = `${20 / scale}px ${20 / scale}px 0 0`;
        for (const chrome of root.querySelectorAll(':scope > .kw-topbar, :scope > .kw-bottom')) this.app.runMotion(chrome, [{ opacity: 1 }, { opacity: 0 }], { channel: 'workspace-mode', duration: 100 });
        await this.app.runMotion(surface, [{ opacity: 1, transform: 'none', borderRadius: '0px', easing: WORKSPACE_MOTION.easing }, { opacity: 1, transform, borderRadius, offset: .82 }, { opacity: 0, transform, borderRadius }], { channel: 'workspace-mode', duration: WORKSPACE_MOTION.container, easing: 'linear', startFromCurrent: false }).finished;
      } else await this.app.runMotion(surface, [{ opacity: 1, transform: 'translateY(0)' }, { opacity: 0, transform: 'translateY(-8px)' }], { channel: 'workspace-mode', duration: WORKSPACE_MOTION.landing, startFromCurrent: false }).finished;
    } finally { view.destroy({ save: false }); host.remove(); this.mountAll(); }
    document.querySelector(`[data-kw-manager] [data-kw-board="${CSS.escape(view.board.id)}"]`)?.focus({ preventScroll: true });
  }

  handleBack() {
    if (!document.body.classList.contains('kw-active')) return false;
    if (this.menuElement) { this.closeMenu(); return true; }
    const record = [...this.windows.records.values()].sort((a, b) => Number(b.element.style.zIndex) - Number(a.element.style.zIndex))[0];
    if (record) { void this.windows.close(record); return true; }
    const view = [...this.views.values()].find(view => view.root.isConnected && view.root.getBoundingClientRect().width > 0);
    if (!view) return false;
    const folder = [...view.board.nodes].reverse().find(node => node.kind === 'folder' && node.expanded && view.elements.has(node.id));
    if (folder) view.toggleFolder(folder, false); else void this.exit(view).catch(error => this.app.toast(error.message));
    return true;
  }

  renderManager(manager, query = '') {
    const list = manager.querySelector('.kw-board-list');
    const existing = new Set([...list.querySelectorAll('[data-kw-board]')].map(card => card.dataset.kwBoard));
    this.app.updateSurfaceHTML(list, this.managerCards(query));
    for (const card of list.querySelectorAll('[data-kw-board]')) if (!existing.has(card.dataset.kwBoard)) this.app.playKbCardEntrance(card, 0);
    list.__sortable?.option('disabled', !!query.trim());
  }

  refreshManagers() { for (const manager of document.querySelectorAll('[data-kw-manager]')) this.renderManager(manager, manager.querySelector('input')?.value || ''); }

  async create(paneId) {
    const title = await this.prompt(t('Новая рабочая область'), t('Название'), t('Рабочая область'));
    if (!title) return;
    try { const board = await this.repository.create(title); this.refreshManagers(); await this.openBoard(board.id, paneId); }
    catch (error) { this.app.toast(error.message); }
  }

  async openBoard(id, paneId) {
    const board = this.repository.get(id); if (!board) return;
    paneId = ['primary', 'secondary'].includes(paneId) ? paneId : ['primary', 'secondary'].includes(this.app.state.workspace.focusedPaneId) ? this.app.state.workspace.focusedPaneId : 'primary';
    try {
      if (this.exitPromise) await this.exitPromise;
      await this.leavePane(paneId);
      const doc = this.app.getDocForPane(paneId); if (doc && !await this.app.saveDocById(doc.id, { silent: true })) throw new Error(t('Сначала сохраните открытый документ.'));
      if (paneId === 'secondary') this.app.state.workspace.mode = 'split';
      const fromManager = document.getElementById('kb-modal')?.classList.contains('active'); this.app.closeOverlay(document.getElementById('kb-modal'));
      if (this.app.isMobileLayout()) this.app.closeMobileToEditor();
      this.app.openInPane(paneId, { type: 'knowledge-workspace', boardId: id }, { workspaceFlushed: true }); this.mountAll();
      const view = [...this.views.values()].find(view => view.board.id === id && view.root.closest('.workspace-pane')?.dataset.paneId === paneId);
      if (view && !fromManager) this.app.runMotion(view.root, [{ opacity: 0 }, { opacity: 1 }], { channel: 'workspace-mode', duration: 280 });
    } catch (error) { this.app.toast(error.message); }
  }

  openManager(view, anchor = null) {
    const x = view.root.getBoundingClientRect().left + 16, y = view.root.getBoundingClientRect().top + 48;
    const paneId = view.root.closest('.workspace-pane')?.dataset.paneId;
    this.menu(x, y, [{ label: 'Создать область', icon: 'bx-plus', run: () => this.create(paneId) }, ...this.repository.list().filter(board => !board.locked).map(board => ({ label: board.title, icon: 'bx-shape-circle', run: () => this.openBoard(board.id, paneId) }))], { anchor, toggle: true });
  }

  boardMenu(id, x, y, anchor = null) {
    const board = this.repository.get(id); if (!board) return;
    this.menu(x, y, [
      { label: 'Открыть', icon: 'bx-folder-open', run: () => this.openBoard(id) },
      { label: 'Открыть справа', icon: 'bx-sidebar', run: () => this.openBoard(id, 'secondary') },
      { label: 'Переименовать', icon: 'bx-rename', run: async () => { const title = await this.prompt(t('Переименовать рабочую область'), t('Название'), board.title); if (title) { board.title = title; this.repository.changed(id); await this.repository.flush(id); this.refresh(id); this.refreshManagers(); } } },
      { label: 'Дублировать', icon: 'bx-copy-alt', run: async () => { await this.repository.flush(id); await this.repository.create(`${board.title} · ${t('Копия')}`, board); this.mountAll(); } },
      { label: 'Удалить рабочую область', icon: 'bx-trash', danger: true, run: async () => {
        if (!await this.app.confirmDialog({ title: t('Удалить рабочую область?'), message: t('Будет удалена композиция. Исходные материалы сохранятся.'), confirmText: t('Удалить') })) return;
        for (const view of this.views.values()) if (view.board.id === id) await this.windows.flushView(view);
        this.deletingBoards.set(id, structuredClone(board));
        try { await this.repository.delete(id); } catch (error) { this.deletingBoards.delete(id); throw error; }
        const cards = [...document.querySelectorAll('[data-kw-board]')].filter(card => card.dataset.kwBoard === id);
        cards.forEach(card => { card.inert = true; });
        await Promise.all(cards.map(card => new Promise(resolve => this.app.animateShatter(card, resolve))));
        this.deletingBoards.delete(id); this.refreshManagers();
        for (const pane of Object.values(this.app.state.workspace.panes)) if (pane.boardId === id) Object.assign(pane, this.app.emptyPaneDescriptor(pane.id));
        this.app.persistWorkspaceState(); this.app.renderWorkspace(); this.mountAll();
      } },
    ], { anchor, toggle: true });
  }

  areaMenu(view, x, y, anchor = null) {
    const ownPane = view.root.closest('.workspace-pane')?.dataset.paneId, other = ownPane === 'secondary' ? 'primary' : 'secondary';
    this.menu(x, y, [
      { label: 'Переименовать рабочую область', icon: 'bx-rename', run: async () => { const title = await this.prompt(t('Название рабочей области'), t('Название'), view.board.title); if (title) { view.board.title = title; view.changed(); view.render(); } } },
      { label: 'База знаний рядом', icon: 'bx-sidebar', run: () => { this.app.state.workspace.mode = 'split'; this.app.openInPane(other, { type: 'kb-tab', kbTab: 'characters' }); this.mountAll(); } },
      { label: 'Записи рядом', icon: 'bx-note', run: () => { this.app.state.workspace.mode = 'split'; this.app.openInPane(other, { type: 'kb-tab', kbTab: 'notes' }); this.mountAll(); } },
      { label: 'Другая рабочая область рядом', icon: 'bx-collection', run: () => this.menu(x, y, [{ label: 'Создать область', icon: 'bx-plus', run: () => this.create(other) }, ...this.repository.list().filter(board => !board.locked && board.id !== view.board.id).map(board => ({ label: board.title, icon: 'bx-shape-circle', run: () => this.openBoard(board.id, other) }))]) },
      { label: 'Плотность сетки', icon: 'bx-dots-horizontal', run: async () => { const value = await this.prompt(t('Плотность сетки'), t('Шаг от 12 до 96'), String(view.board.gridSize)); const size = Number(value); if (value && Number.isFinite(size)) { view.board.gridSize = Math.max(12, Math.min(96, size)); view.changed(); view.render(); } } },
      { label: 'Управление рабочей областью', icon: 'bx-mouse', run: () => this.app.openSettingsTab('workspace-controls') },
      { label: 'Закрыть рабочую область', icon: 'bx-x', run: async () => { await this.windows.flushView(view); await this.repository.flush(view.board.id); this.app.openInPane(ownPane || 'primary', { type: null }); this.mountAll(); } },
    ], { anchor, toggle: true });
  }

  refresh(id, except) {
    for (const view of this.views.values()) if ((!id || view.board.id === id) && view !== except && !view.gesture) view.schedule();
    for (const record of this.windows.records.values()) {
      const title = this.entities.resolve(record.ref)?.title; if (title) record.element.querySelector('.kw-window-header strong').textContent = title;
    }
  }

  async renameNode(view, node) {
    const resolved = node.ref && this.entities.resolve(node.ref), title = await this.prompt(t('Переименовать'), t('Название'), resolved?.title || node.title || '');
    if (!title) return;
    try { if (node.ref) await this.entities.rename(node.ref, title); else view.transact(() => { node.title = title; }); this.refresh(); view.render(); }
    catch (error) { this.app.toast(error.message); }
  }
  async describeGroup(view, node) { const text = await this.prompt(t('Описание группы'), t('Краткое пояснение'), node.text || '', true); if (text !== null) view.transact(() => { node.text = text; }); }

  chooseMaterial(view, point) {
    const items = this.entities.catalog();
    this.picker(t('Добавить материал'), items, item => {
      const node = view.addNode('reference', { ref: structuredClone(item.ref) }, point); if (point) point = { x: point.x + 28, y: point.y + 28 }; return node;
    }, { keepOpen: true });
  }

  async createMaterial(view, type, point) {
    const title = await this.prompt(t(type === 'docs' ? 'Новый документ' : 'Новая запись'), t('Название'), '');
    if (!title) return;
    const worldId = this.app.state.activeLoreId || 'world'; let ref;
    if (type === 'docs') {
      const doc = await this.app.createDoc(this.app.defaultFolderId(), { title, loreId: worldId }, '', { open: false }); ref = { type, id: doc.id, worldId };
    } else {
      const world = this.entities.world(worldId), baseline = structuredClone(this.app.loreById.get(worldId));
      const note = this.app.normalizeNote({ id: crypto.randomUUID(), title, body: '', createdAt: Date.now(), updatedAt: Date.now() });
      world.notes.push(note); await this.app.saveLoreWorld(world, worldId, {}, baseline); ref = { type, id: note.id, worldId };
    }
    const node = view.addNode('reference', { ref }, point); if (node) await this.windows.open(view, node, { edit: true });
  }
  findObject(view) {
    const items = view.board.nodes.map(node => ({ node, title: node.ref ? this.entities.resolve(node.ref)?.title || t('Материал недоступен') : node.title || node.text || t('Текст'), label: node.kind === 'folder' ? t('Папка') : node.kind === 'group' ? t('Группа') : node.kind === 'text' ? t('Текст') : this.entities.resolve(node.ref)?.label || '', icon: node.kind === 'folder' ? 'bx-folder' : 'bx-search' }));
    this.picker(t('Найти объект'), items, item => { for (const parent of ancestors(view.board, item.node.id)) if (parent.kind === 'folder') parent.expanded = true; view.render(); view.selection = new Set([item.node.id]); view.fit([item.node]); });
  }
  chooseFolder(view, ids) {
    const items = [{ id: null, title: t('Корень рабочей области'), icon: 'bx-home', label: '' }, ...view.board.nodes.filter(node => node.kind === 'folder' && canTransform(view.board, node.id) && ids.every(id => canReparent(view.board, id, node.id))).map(node => ({ id: node.id, title: node.title, label: t('Папка'), icon: 'bx-folder' }))];
    this.picker(t('Переместить в папку'), items, item => { if (!item.id) view.extract(ids); else view.transact(() => { placeInContainer(view.board, ids, item.id); view.selection.clear(); }); });
  }

  prompt(title, label, value, multiline = false) {
    return new Promise(resolve => {
      const overlay = document.getElementById('form-overlay');
      this.app.presentFormModal(`<form class="form-modal kw-prompt"><div class="modal-head-row"><h2>${esc(title)}</h2><button type="button" class="btn-icon" data-kw-cancel aria-label="${esc(t('Закрыть'))}"><i class="bx bx-x"></i></button></div><label>${esc(label)}${multiline ? `<textarea class="form-control" name="value" rows="4">${esc(value)}</textarea>` : `<input class="form-control" name="value" value="${esc(value)}" required maxlength="400">`}</label><div class="form-actions"><button type="button" class="pill-btn" data-kw-cancel>${esc(t('Отмена'))}</button><button type="submit" class="pill-btn ai-btn">${esc(t('Готово'))}</button></div></form>`);
      const finish = value => { observer.disconnect(); this.app.closeOverlay(overlay); resolve(value); };
      const observer = new MutationObserver(() => { if (!overlay.classList.contains('active') && !overlay.classList.contains('motion-exiting')) { observer.disconnect(); resolve(null); } }); observer.observe(overlay, { attributes: true, attributeFilter: ['class'] });
      overlay.querySelector('form').onsubmit = event => { event.preventDefault(); const value = event.target.elements.value.value.trim(); if (multiline || value) finish(value); };
      overlay.querySelectorAll('[data-kw-cancel]').forEach(button => { button.onclick = () => finish(null); });
      requestAnimationFrame(() => { const input = overlay.querySelector('[name="value"]'); input.focus(); input.select(); });
    });
  }

  picker(title, items, onSelect, { keepOpen = false } = {}) {
    const overlay = document.getElementById('form-overlay');
    this.app.presentFormModal(`<section class="form-modal kw-picker"><div class="modal-head-row"><div><h2>${esc(title)}</h2><small>${esc(t('Выберите материал из любого произведения'))}</small></div><button class="btn-icon" data-kw-picker-close aria-label="${esc(t('Закрыть'))}"><i class="bx bx-x"></i></button></div><input class="form-control" data-kw-picker-search type="search" placeholder="${esc(t('Поиск по названию и типу'))}"><div class="kw-picker-list"></div><p class="kw-picker-feedback" role="status"></p></section>`);
    const list = overlay.querySelector('.kw-picker-list'), input = overlay.querySelector('[data-kw-picker-search]');
    const render = () => {
      const query = input.value.toLocaleLowerCase();
      list.innerHTML = items.map((item, index) => ({ ...item, index })).filter(item => `${item.title} ${item.label} ${item.ref?.worldId ? this.entities.world(item.ref.worldId)?.title : ''}`.toLocaleLowerCase().includes(query)).map(item => `<button class="kw-material-row" data-kw-pick="${item.index}"><i class="bx ${item.icon || 'bx-link'}"></i><span><strong>${esc(item.title)}</strong><small>${esc([item.label, item.ref?.worldId && this.entities.world(item.ref.worldId)?.title].filter(Boolean).join(' · '))}</small></span><i class="bx bx-plus"></i></button>`).join('') || `<p>${esc(t('Совпадений нет'))}</p>`;
    };
    input.oninput = render; render();
    overlay.querySelector('[data-kw-picker-close]').onclick = () => this.app.closeOverlay(overlay);
    list.onclick = async event => {
      const button = event.target.closest('[data-kw-pick]'); if (!button) return;
      const item = items[Number(button.dataset.kwPick)];
      if (!keepOpen) this.app.closeOverlay(overlay);
      try { await onSelect(item); if (keepOpen) overlay.querySelector('.kw-picker-feedback').textContent = `${t('Добавлено')}: ${item.title}`; }
      catch (error) { this.app.toast(error.message); }
    };
    requestAnimationFrame(() => input.focus());
  }

  menu(x, y, actions, { anchor = null, toggle = false } = {}) {
    if (toggle && anchor && this.menuElement && this.menuAnchor === anchor) { this.closeMenu(); return; }
    this.closeMenu(); this.app.closeAllFloatingMenus();
    const element = document.createElement('div'); element.className = 'kw-context-menu dropdown-menu popover-surface portal-floating-menu library-menu note-actions-menu'; element.setAttribute('role', 'menu'); element.dataset.floatingMenu = 'knowledgeActions';
    const origin = anchor || document.activeElement, window = origin?.closest?.('.knowledge-window');
    this.menuReturnFocus = window?.querySelector('.ProseMirror, [contenteditable="true"]') || origin?.closest?.('.knowledge-workspace') || origin;
    element.innerHTML = this.app.floatingActionItems(actions.map((action, index) => ({ ...action, label: t(action.label), attributes: `data-kw-menu-index="${index}"` })));
    document.getElementById('floating-menu-portal').append(element); this.menuElement = element; this.menuAnchor = anchor;
    this.menuVirtualAnchor = { getBoundingClientRect: () => ({ left: x, right: x, top: y, bottom: y, width: 0, height: 0 }) }; this.positionMenu();
    element.onclick = async event => {
      const button = event.target.closest('[data-kw-menu-index]'); if (!button || button.disabled) return;
      event.stopPropagation(); const action = actions[Number(button.dataset.kwMenuIndex)]; this.closeMenu();
      try { await action.run(); } catch (error) { this.app.toast(error.message); }
    };
    this.app.openFloatingMenu('knowledgeActions');
  }
  positionMenu() {
    const element = this.menuElement; if (!element) return;
    if (this.menuAnchor && !this.menuAnchor.isConnected) { this.closeMenu(); return; }
    this.app.positionFloatingToolbarMenu('knowledgeActions');
  }
  closeMenu() {
    if (this.menuElement) this.app.closeFloatingMenu('knowledgeActions');
  }
  menuClosed(element) {
    if (this.menuElement === element) { const restore = this.menuReturnFocus; if (element.contains(document.activeElement)) restore?.focus?.({ preventScroll: true }); this.menuElement = null; this.menuAnchor = null; this.menuVirtualAnchor = null; this.menuReturnFocus = null; }
    element.inert = true; setTimeout(() => element.remove(), this.app.shouldReduceSurfaceMotion() ? 0 : 180);
  }

  beginExternal(ref, event) {
    const source = event?.item, press = this.sourcePress?.card === source ? this.sourcePress : null, rect = press?.rect || source?.getBoundingClientRect(), pointer = press?.point || event?.originalEvent?.touches?.[0] || event?.originalEvent || this.lastPointer;
    const grip = rect ? { x: Math.max(0, Math.min(1, ((pointer?.clientX ?? rect.left + rect.width / 2) - rect.left) / rect.width)), y: Math.max(0, Math.min(1, ((pointer?.clientY ?? rect.top + rect.height / 2) - rect.top) / rect.height)) } : { x: .5, y: .5 };
    source?.classList.remove('knowledge-pressed'); this.external = { ref, source, rect, grip, cancelled: false };
  }
  trackExternal(event) {
    this.lastPointer = { clientX: event.clientX, clientY: event.clientY };
    if (!this.external) return;
    this.external.point = { clientX: event.clientX, clientY: event.clientY };
    this.captureExternalOverlay();
    for (const view of this.views.values()) view.root.classList.remove('kw-external-drop');
    if (this.external.cancelled) return;
    for (const view of this.views.values()) {
      const box = view.viewport.getBoundingClientRect();
      if (event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom && ![...this.windows.records.values()].some(record => record.view === view && (() => { const box = record.element.getBoundingClientRect(); return event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom; })())) {
        view.root.classList.add('kw-external-drop'); this.external.view = view;
        for (const other of this.views.values()) if (other !== view) this.previewExternal(other, null);
        this.previewExternal(view, this.external.point); return;
      }
    }
    this.external.view = null;
    for (const view of this.views.values()) this.previewExternal(view, null);
  }
  captureExternalOverlay() {
    if (!this.external) return;
    const overlay = document.querySelector('.sortable-fallback-drag, body > .sortable-drag');
    if (overlay) { this.external.overlay = overlay; this.external.visualRect = overlay.getBoundingClientRect(); }
  }
  previewExternal(view, point) {
    const target = point && view.dropTarget(point), rects = target && view.layout({ preview: null }), size = this.external && this.entities.cardSize(this.external.ref);
    const preview = target ? { parentId: target.id, index: insertionIndex(rects, view.board, target.id, view.worldPoint(point)), ...size } : null;
    if (JSON.stringify(preview) !== JSON.stringify(view.externalPreview || null)) {
      const before = view.motion.capture(view.elements); view.externalPreview = preview; view.render(); view.motion.layout(before, view.elements);
    }
  }
  clearDrop() {
    for (const view of this.views.values()) {
      view.root.classList.remove('kw-external-drop');
      if (!view.externalPreview) continue;
      const before = view.motion.capture(view.elements); view.externalPreview = null; view.render(); view.motion.layout(before, view.elements);
    }
  }
  finishExternal(event) {
    const external = this.external; if (!external) return false;
    const container = external.view?.externalPreview;
    this.external = null;
    if (!external.view && !external.cancelled) { this.clearDrop(); return false; }
    const siblings = [...event.from.children].filter(child => child !== event.item && !child.classList.contains('sortable-ghost'));
    event.from.insertBefore(event.item, siblings[event.oldIndex] || null);
    this.app.docPaneDropState = null; document.body.classList.remove('doc-pane-drop-active'); document.querySelectorAll('.workspace-pane').forEach(element => element.classList.remove('drop-available', 'drop-hover'));
    const view = external.view || [...this.views.values()][0], size = external.rect;
    const from = external.visualRect || (size && external.point ? { left: external.point.clientX - external.grip.x * size.width, top: external.point.clientY - external.grip.y * size.height, width: size.width, height: size.height } : null);
    if (!external.cancelled && view && external.point) {
      view.externalPreview = null;
      const dimensions = this.entities.cardSize(external.ref), point = view.worldPoint(external.point), position = { x: point.x - external.grip.x * dimensions.width, y: point.y - external.grip.y * dimensions.height };
      const node = view.addNode('reference', { ref: external.ref }, position, container), parent = container && view.board.nodes.find(item => item.id === container.parentId);
      if (isFreeGroup(parent)) { Object.assign(node, view.localPosition(parent.id, position)); view.changed(); view.render(); }
      const element = view.elements.get(node.id), closed = parent?.kind === 'folder' && !parent.expanded;
      let source = element;
      if (!source) { source = document.createElement('div'); source.className = 'kw-node kw-reference'; source.style.width = `${dimensions.width}px`; source.style.height = `${dimensions.height}px`; source.innerHTML = `<div class="kw-presence">${this.entities.cardMarkup(node.ref)}</div>`; }
      element?.querySelector('.kw-presence')?.__nocturneMotions?.get('workspace-presence')?.animation?.cancel();
      const target = closed && view.rects.get(node.id)?.miniHidden ? view.elements.get(parent.id)?.querySelector('.kw-folder-preview') : element;
      view.motion.flight(node.id, external.overlay || source, from, closed ? view.miniRect(parent, node.id) : view.screenRect(view.rects.get(node.id)), { target, receive: closed, adopt: !!external.overlay });
    } else if (external.cancelled && view && from) {
      event.item.classList.remove('sortable-ghost', 'sortable-chosen');
      view.motion.flight('external-cancel', external.overlay || event.item, from, event.item.getBoundingClientRect(), { target: event.item, adopt: !!external.overlay });
    }
    this.clearDrop();
    // A drop in another panel has no native click to consume Sortable's fallback guard.
    this.consumeDragClick();
    return true;
  }

  consumeDragClick() {
    queueMicrotask(() => {
      const sink = document.createElement('span'); sink.hidden = true; this.dragClickSink = sink; document.body.append(sink);
      sink.addEventListener('click', click => click.stopImmediatePropagation()); sink.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); sink.remove(); this.dragClickSink = null;
    });
  }

  async flush() { for (const view of this.views.values()) { await view.deletion; if (view.camera.raf) view.camera.flush(); } await this.windows.flushAll(); await this.repository.flushAll(); }

  async retrySave(view) {
    const status = this.statuses.get(view.board.id);
    if (status?.error?.code !== 'SYNC_RETRY') { await this.repository.flush(view.board.id); return; }
    const box = view.root.querySelector('.kw-status').getBoundingClientRect();
    this.menu(box.left, box.top - 110, [
      { label: 'Сохранить мою композицию отдельно', icon: 'bx-copy-alt', run: async () => {
        await this.windows.flushView(view);
        const recovered = await this.repository.create(`${view.board.title} · ${t('Восстановленная версия')}`, view.board), paneId = view.root.closest('.workspace-pane').dataset.paneId;
        await this.repository.reloadRecord(view.board.id); this.windows.detach(view, { save: false });
        this.app.openInPane(paneId, { type: 'knowledge-workspace', boardId: recovered.id }, { workspaceFlushed: true }); this.mountAll();
      } },
      { label: 'Открыть разные версии', icon: 'bx-git-compare', run: () => this.app.openSyncConflicts() },
    ]);
  }

  async leavePane(paneId) {
    for (const view of this.views.values()) if (view.root.closest('.workspace-pane')?.dataset.paneId === paneId) { await view.deletion; view.camera.flush(); await this.windows.flushView(view); await this.repository.flush(view.board.id); }
  }

  async prepareReset() {
    await this.flush();
    for (const [root, view] of this.views) { view.destroy({ save: false }); root.replaceChildren(); }
    this.views.clear(); this.histories.clear();
  }

  async importRecords(records, idMap, mappings) {
    const imported = [];
    for (const raw of records || []) {
      if (!raw.id?.startsWith(WORKSPACE_PREFIX)) continue;
      const board = await this.app.db.decodeRecord('settings', raw);
      if (board.locked) throw new Error(t('Введите мастер-пароль резервной копии перед объединением.'));
      imported.push(remapWorkspaceReferences(board, idMap, mappings));
    }
    return imported;
  }

  async reload({ reset = false } = {}) {
    if (reset) {
      for (const [root, view] of this.views) { view.destroy({ save: false }); root.replaceChildren(); }
      this.views.clear(); this.histories.clear();
    }
    await this.repository.load({ reset });
    for (const view of this.views.values()) {
      const record = this.repository.get(view.board.id);
      if (record) { view.board = record; view.schedule(); }
      else { view.destroy(); this.views.delete(view.root); view.root.replaceChildren(); }
    }
    this.mountAll(); this.refresh();
  }
}
