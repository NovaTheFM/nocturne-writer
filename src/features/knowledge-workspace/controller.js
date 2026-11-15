import { t } from '../../core/i18n.js';
import { escapeHtml as esc } from '../../core/utils.js';
import { CanvasHistory, ancestors, canTransform, canReparent, WORKSPACE_PREFIX, remapWorkspaceReferences } from './model.js';
import { insertionIndex, isFreeGroup, orderedChildren, placeInContainer } from './layout.js';
import { WorkspaceRepository } from './storage.js';
import { WorkspaceEntities } from './entities.js';
import { KnowledgeCanvas } from './canvas.js';
import { WorkspaceWindows } from './windows.js';

export class KnowledgeWorkspaceController {
  constructor(app) {
    this.app = app; this.views = new Map(); this.histories = new Map(); this.statuses = new Map(); this.entities = new WorkspaceEntities(app); this.windows = new WorkspaceWindows(this);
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
        if (button.hasAttribute('data-kw-new')) void this.create();
        else if (button.hasAttribute('data-kw-open')) void this.openBoard(button.dataset.kwOpen, button.dataset.kwPane);
        else { const box = button.getBoundingClientRect(); this.boardMenu(button.dataset.kwManage, box.left, box.bottom, button); }
      } else if (this.menuElement && !this.menuElement.contains(event.target) && !this.menuAnchor?.contains(event.target)) this.closeMenu();
    }, true);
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
  managerMarkup() { queueMicrotask(() => this.mountAll()); return `<section class="kw-manager" data-kw-manager><header><div><small>${esc(t('База знаний'))}</small><h1>${esc(t('Рабочие области'))}</h1><p>${esc(t('Свободное пространство для материалов, планов и идей.'))}</p></div><button class="pill-btn ai-btn" data-kw-new><i class="bx bx-plus"></i>${esc(t('Создать область'))}</button></header><label class="kw-manager-search"><i class="bx bx-search"></i><input type="search" class="form-control" data-kw-manager-search placeholder="${esc(t('Найти рабочую область'))}"></label><div class="kw-board-list"></div></section>`; }

  mountAll() {
    for (const [root, view] of this.views) if (!root.isConnected) { view.destroy(); this.views.delete(root); }
    for (const root of document.querySelectorAll('[data-knowledge-workspace]')) {
      if (this.views.has(root)) { this.views.get(root).schedule(); continue; }
      const board = this.repository.get(root.dataset.knowledgeWorkspace);
      if (board) this.views.set(root, new KnowledgeCanvas(this, root, board));
      else root.innerHTML = `<div class="kw-empty"><i class="bx bx-lock"></i><h2>${esc(t('Рабочая область недоступна'))}</h2><p>${esc(t('Она удалена или защищена мастер-паролем.'))}</p><button class="pill-btn" data-kw-new>${esc(t('Создать область'))}</button></div>`;
    }
    for (const manager of document.querySelectorAll('[data-kw-manager]')) {
      if (!manager.__bound) {
        manager.__bound = true; const search = manager.querySelector('[data-kw-manager-search]'); search.addEventListener('input', () => this.renderManager(manager, search.value));
      }
      this.renderManager(manager, manager.querySelector('input')?.value || '');
    }
    this.syncShell();
  }

  syncShell() {
    document.body.classList.toggle('kw-active', [...this.views.keys()].some(root => root.isConnected));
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

  async exit(view) {
    const paneId = view.root.closest('.workspace-pane')?.dataset.paneId || 'primary';
    await this.leavePane(paneId);
    const split = this.app.state.workspace.mode === 'split';
    this.app.openInPane(paneId, split ? { type: 'kb-tab', kbTab: 'workspaces' } : { type: null }, { workspaceFlushed: true });
    this.syncShell();
    if (!split) { if (this.app.isMobileLayout()) { this.app.state.mobile.kbTab = 'workspaces'; this.app.switchMobileTab('lore'); } else this.app.openKb('workspaces'); }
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
    const boards = this.repository.list().filter(board => !board.locked && board.title.toLocaleLowerCase().includes(query.toLocaleLowerCase()));
    list.innerHTML = boards.map(board => `<article class="kw-board-card"><button class="kw-board-open" data-kw-open="${esc(board.id)}"><span class="kw-board-preview"><i class="bx bx-shape-circle"></i>${board.nodes.slice(0, 5).map((node, index) => `<span style="--preview-index:${index}" class="kw-preview-${esc(node.kind)}"></span>`).join('')}</span><strong>${esc(board.title)}</strong><small>${board.nodes.length} · ${esc(t('Объекты'))}</small></button><button class="btn-icon" data-kw-manage="${esc(board.id)}" title="${esc(t('Действия рабочей области'))}"><i class="bx bx-dots-horizontal-rounded"></i></button></article>`).join('') || `<div class="kw-manager-empty"><i class="bx bx-shape-circle"></i><h2>${esc(t(query ? 'Совпадений нет' : 'Создайте первую рабочую область'))}</h2><p>${esc(t('Материалы сохраняют связь с оригиналами. Их можно свободно собирать на холсте.'))}</p></div>`;
  }

  async create(paneId) {
    const title = await this.prompt(t('Новая рабочая область'), t('Название'), t('Рабочая область'));
    if (!title) return;
    try { const board = await this.repository.create(title); await this.openBoard(board.id, paneId); }
    catch (error) { this.app.toast(error.message); }
  }

  async openBoard(id, paneId) {
    const board = this.repository.get(id); if (!board) return;
    paneId = ['primary', 'secondary'].includes(paneId) ? paneId : ['primary', 'secondary'].includes(this.app.state.workspace.focusedPaneId) ? this.app.state.workspace.focusedPaneId : 'primary';
    try {
      await this.leavePane(paneId);
      const doc = this.app.getDocForPane(paneId); if (doc && !await this.app.saveDocById(doc.id, { silent: true })) throw new Error(t('Сначала сохраните открытый документ.'));
      if (paneId === 'secondary') this.app.state.workspace.mode = 'split';
      this.app.closeOverlay(document.getElementById('kb-modal'));
      if (this.app.isMobileLayout()) this.app.closeMobileToEditor();
      this.app.openInPane(paneId, { type: 'knowledge-workspace', boardId: id }, { workspaceFlushed: true }); this.mountAll();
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
      { label: 'Переименовать', icon: 'bx-rename', run: async () => { const title = await this.prompt(t('Переименовать рабочую область'), t('Название'), board.title); if (title) { board.title = title; this.repository.changed(id); this.refresh(id); this.mountAll(); } } },
      { label: 'Дублировать', icon: 'bx-copy-alt', run: async () => { await this.repository.flush(id); await this.repository.create(`${board.title} · ${t('Копия')}`, board); this.mountAll(); } },
      { label: 'Удалить рабочую область', icon: 'bx-trash', danger: true, run: async () => {
        if (!await this.app.confirmDialog({ title: t('Удалить рабочую область?'), message: t('Будет удалена композиция. Исходные материалы сохранятся.'), confirmText: t('Удалить') })) return;
        for (const view of this.views.values()) if (view.board.id === id) await this.windows.flushView(view);
        await this.repository.delete(id);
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
    const element = document.createElement('div'); element.className = 'kw-context-menu popover-surface'; element.setAttribute('role', 'menu');
    element.innerHTML = actions.map((action, index) => `<button type="button" role="${action.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}" ${action.checked === undefined ? '' : `aria-checked="${action.checked}"`} data-kw-menu-index="${index}" class="floating-menu-item ${action.danger ? 'danger' : ''}" ${action.disabled ? 'disabled' : ''}><i class="bx ${action.checked ? 'bx-check' : action.icon || 'bx-minus'}" aria-hidden="true"></i><span>${esc(t(action.label))}</span></button>`).join('');
    if (!element.isConnected) document.body.append(element); this.menuElement = element; this.menuAnchor = anchor; this.menuPoint = { x, y }; this.positionMenu();
    element.onclick = async event => {
      const button = event.target.closest('[data-kw-menu-index]'); if (!button || button.disabled) return;
      event.stopPropagation(); const action = actions[Number(button.dataset.kwMenuIndex)]; this.closeMenu();
      try { await action.run(); } catch (error) { this.app.toast(error.message); }
    };
    element.onkeydown = event => {
      const buttons = [...element.querySelectorAll('button:not(:disabled)')], current = buttons.indexOf(document.activeElement);
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); buttons[(current + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus(); }
    };
    const style = getComputedStyle(element);
    this.app.runMotion(element, [{ opacity: 0, transform: 'translateY(var(--menu-offset-y, -6px)) scale(.97)' }, { opacity: 1, transform: 'translateY(0) scale(1)' }], { channel: 'kw-menu', duration: parseFloat(style.getPropertyValue('--menu-enter-duration')) || 240, easing: style.getPropertyValue('--menu-enter-easing').trim() || 'cubic-bezier(.22,1,.36,1)' }); element.querySelector('button:not(:disabled)')?.focus({ preventScroll: true });
  }
  positionMenu() {
    const element = this.menuElement; if (!element) return;
    if (this.menuAnchor && !this.menuAnchor.isConnected) { this.closeMenu(); return; }
    const anchor = this.menuAnchor?.getBoundingClientRect(), box = element.getBoundingClientRect();
    const x = anchor ? anchor.left : this.menuPoint.x, below = anchor ? anchor.bottom + 6 : this.menuPoint.y;
    const top = below + box.height <= innerHeight - 8 ? below : anchor && anchor.top > box.height + 8 ? anchor.top - box.height - 6 : innerHeight - box.height - 8;
    element.style.left = `${Math.max(8, Math.min(innerWidth - box.width - 8, x))}px`; element.style.top = `${Math.max(8, top)}px`;
    element.style.transformOrigin = top >= below ? 'center top' : 'center bottom'; element.style.setProperty('--menu-offset-y', top >= below ? '-6px' : '6px');
  }
  closeMenu() {
    const element = this.menuElement; if (!element) return; this.menuElement = null; this.menuAnchor = null; element.inert = true; element.style.pointerEvents = 'none';
    const style = getComputedStyle(element), animation = this.app.runMotion(element, [{ opacity: 1, transform: 'translateY(0) scale(1)' }, { opacity: 0, transform: 'translateY(var(--menu-offset-y, -6px)) scale(.97)' }], { channel: 'kw-menu', duration: parseFloat(style.getPropertyValue('--menu-exit-duration')) || 150, easing: style.getPropertyValue('--menu-exit-easing').trim() || 'ease' });
    animation.finished.finally(() => element.remove());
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
      const index = parent && orderedChildren(view.board, parent.id).findIndex(item => item.id === node.id), target = closed ? view.elements.get(parent.id)?.querySelector(`[data-kw-mini="${CSS.escape(node.id)}"]`) : element;
      view.motion.flight(node.id, external.overlay || source, from, closed ? view.miniRect(parent, index < 4 ? index : 3) : view.screenRect(view.rects.get(node.id)), { target, receive: closed, adopt: !!external.overlay });
    } else if (external.cancelled && view && from) {
      event.item.classList.remove('sortable-ghost', 'sortable-chosen');
      view.motion.flight('external-cancel', external.overlay || event.item, from, event.item.getBoundingClientRect(), { target: event.item, adopt: !!external.overlay });
    }
    this.clearDrop();
    // A drop in another panel has no native click to consume Sortable's fallback guard.
    queueMicrotask(() => {
      const sink = document.createElement('span'); sink.hidden = true; this.dragClickSink = sink; document.body.append(sink);
      sink.addEventListener('click', click => click.stopImmediatePropagation()); sink.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); sink.remove(); this.dragClickSink = null;
    });
    return true;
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
