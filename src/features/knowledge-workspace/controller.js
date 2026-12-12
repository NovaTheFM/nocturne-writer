import { t } from '../../core/i18n.js';
import { escapeHtml as esc } from '../../core/utils.js';
import { CanvasHistory, ancestors, canTransform, canReparent, WORKSPACE_PREFIX, remapWorkspaceReferences } from './model.js';
import { containerLayout, insertionIndex, isFreeGroup, orderedChildren, placeInContainer } from './layout.js';
import { WorkspaceRepository } from './storage.js';
import { WorkspaceEntities } from './entities.js';
import { enhance } from './studio.js';
import { enableExternalSnapping } from './snap.js';
import { KnowledgeCanvas } from './canvas.js';
import { WorkspaceWindows } from './windows.js';
import { WORKSPACE_MOTION } from './motion.js';

const workspaceEnterDuration = WORKSPACE_MOTION.landing;
const workspaceExitDuration = 240;
const workspaceExitEasing = 'cubic-bezier(.4,0,.6,1)';

export class KnowledgeWorkspaceController {
  constructor(app) {
    this.app = app; this.views = new Map(); this.histories = new Map(); this.statuses = new Map(); this.deletingBoards = new Map(); this.navigation = new Map(); this.entities = new WorkspaceEntities(app); this.windows = new WorkspaceWindows(this);
    this.repository = new WorkspaceRepository(app.db, {
      onStatus: (id, state, error) => { this.statuses.set(id, { state, error }); for (const view of this.views.values()) if (view.board.id === id) view.status(); },
      onConflict: async board => { await app.databaseSync?.captureRecordConflict('settings', board); },
    });
  }

  async init() {
    await this.repository.load();
    enableExternalSnapping(this);
    document.addEventListener('click', event => {
      if (event.target === this.dragClickSink) return;
      const button = event.target.closest('[data-kw-open], [data-kw-new], [data-kw-manage]');
      if (button) {
        event.preventDefault(); event.stopImmediatePropagation();
        if (Date.now() < (this.app.kbSuppressClickUntil || 0)) return;
        if (button.hasAttribute('data-kw-new')) void this.create(button.dataset.kwPane || this.paneFor(button));
        else if (button.hasAttribute('data-kw-open')) void this.openBoard(button.dataset.kwOpen, button.dataset.kwPane || this.paneFor(button));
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
    const search = esc(t('Найти рабочую область'));
    return `<section class="kb-section active kw-manager" id="kb-sec-workspaces" data-kw-manager><div class="kb-search-wrap"><i class="bx bx-search" aria-hidden="true"></i><input type="search" class="form-control kb-search-input" data-kw-manager-search value="${esc(query)}" aria-label="${search}" placeholder="${search}"></div><div class="kb-header"><h1>${esc(t('Рабочие области'))}</h1><div class="kb-header-actions"><button class="pill-btn ai-btn" data-kw-new><i class="bx bx-plus" aria-hidden="true"></i>${esc(t('Создать область'))}</button>${closeButton ? this.app.kbCloseButton() : ''}</div></div><div class="character-grid kw-board-list" data-dnd-zone="workspaces">${this.managerCards()}</div><div class="kw-manager-empty" role="status" hidden></div></section>`;
  }

  boardPreview(board) {
    const kinds = new Map(board.nodes.map(node => [node.id, node.kind]));
    const rects = [...containerLayout(board).values()].filter(rect => !rect.parentId).slice(0, 60);
    if (!rects.length) return '<i class="bx bx-shape-circle"></i>';
    const x = Math.min(...rects.map(rect => rect.worldX)), y = Math.min(...rects.map(rect => rect.worldY)), width = Math.max(...rects.map(rect => rect.worldX + rect.width)) - x, height = Math.max(...rects.map(rect => rect.worldY + rect.height)) - y, pad = Math.max(width, height) * .08;
    const visible = new Map(rects.map(rect => [rect.id, rect]));
    const center = rect => [rect.worldX + rect.width / 2, rect.worldY + rect.height / 2].join(' ');
    const lines = [];
    for (const node of board.nodes) {
      if (!visible.has(node.id)) continue;
      for (const link of node.links || []) {
        if (visible.has(link.to)) lines.push(`<path d="M${center(visible.get(node.id))} L${center(visible.get(link.to))}"/>`);
      }
    }
    return `<svg class="kw-board-map" viewBox="${x - pad} ${y - pad} ${width + 2 * pad} ${height + 2 * pad}" aria-hidden="true">${lines.join('')}${rects.map(rect => `<rect x="${rect.worldX}" y="${rect.worldY}" width="${rect.width}" height="${rect.height}" rx="${Math.min(18, rect.width / 8, rect.height / 8)}" class="kw-map-${esc(kinds.get(rect.id) || 'reference')}"></rect>`).join('')}</svg>`;
  }

  managerCards() {
    const boards = [...new Map([...this.repository.list().filter(board => !board.locked), ...this.deletingBoards.values()].map(board => [board.id, board])).values()].sort((a, b) => (a.managerOrder ?? 0) - (b.managerOrder ?? 0) || b.updatedAt - a.updatedAt);
    const actions = esc(t('Действия рабочей области'));
    return boards.map(board => this.app.knowledgeCard({ className: 'kw-board-card', attributes: `data-kw-open="${esc(board.id)}" data-kw-board="${esc(board.id)}" data-surface-key="workspace:${esc(board.id)}" role="button" tabindex="0" aria-label="${esc(board.title)}"`, actions: `<div class="lore-card-actions"><button class="note-actions-trigger" data-kw-manage="${esc(board.id)}" title="${actions}" aria-label="${actions}" aria-haspopup="menu"><i class="bx bx-dots-horizontal-rounded" aria-hidden="true"></i></button></div>`, visual: this.boardPreview(board), title: board.title, body: board.nodes.slice(0, 3).map(node => node.ref ? this.entities.resolve(node.ref)?.title : node.title || node.text).filter(Boolean).join(' · ') })).join('');
  }

  mountAll() {
    for (const [root, view] of this.views) if (!root.isConnected) { view.destroy(); this.views.delete(root); }
    this.syncShell();
    for (const root of document.querySelectorAll('[data-knowledge-workspace]')) {
      if (this.views.has(root)) continue;
      const board = this.repository.get(root.dataset.knowledgeWorkspace);
      if (board) {
        const view = new KnowledgeCanvas(this, root, board);
        this.views.set(root, view);
        view.studio = enhance(view);
      } else if (!root.firstChild) root.innerHTML = `<div class="kw-empty"><i class="bx bx-lock" aria-hidden="true"></i><h2>${esc(t('Рабочая область недоступна'))}</h2><p>${esc(t('Она удалена или защищена мастер-паролем.'))}</p><button class="pill-btn" data-kw-new>${esc(t('Создать область'))}</button></div>`;
    }
    this.app.setupKbDragDrop();
    for (const manager of document.querySelectorAll('[data-kw-manager]')) {
      if (!manager.__bound) {
        manager.__bound = true; const search = manager.querySelector('[data-kw-manager-search]'); search.addEventListener('input', () => { this.managerQuery = search.value; this.filterManager(manager); });
      }
      this.filterManager(manager);
    }
    this.syncShell();
  }

  syncShell() {
    document.body.classList.toggle('kw-active', !!document.querySelector('[data-knowledge-workspace]'));
    if (document.body.classList.contains('kw-active')) document.getElementById('app-shell')?.scrollTo({ left: 0, behavior: 'instant' });
    const immersive = this.app.state.workspace?.mode === 'single' && this.app.getPane('primary')?.type === 'knowledge-workspace';
    if (document.body.classList.contains('kw-immersive') === immersive) return;
    const before = new Map([...this.views.values()].map(view => [view, view.root.getBoundingClientRect()]));
    document.body.classList.toggle('kw-immersive', immersive);
    this.app.updateTitlebarLayout();
    this.windows.syncToolbar();
    for (const [view, old] of before) {
      if (!view.root.isConnected || this.app.shouldReduceSurfaceMotion()) continue;
      const next = view.root.getBoundingClientRect();
      this.app.runMotion(view.root, [{ translate: `${old.left - next.left}px ${old.top - next.top}px` }, { translate: '0px 0px' }], { channel: 'kw-shell', duration: 280 });
    }
    window.scrollTo({ left: 0, top: 0, behavior: 'instant' });
  }

  animateWorkspaceControls(root, entering) {
    for (const [selector, y] of [['.kw-topbar', -5], ['.kw-bottom', 5]]) {
      const control = root.querySelector(selector);
      const visible = { opacity: 1, transform: 'translateY(0)' };
      const recessed = { opacity: 0, transform: `translateY(${y}px)` };
      const frames = entering ? [recessed, { ...recessed, offset: .12 }, visible] : [visible, recessed];
      this.app.runMotion(control, frames, {
        channel: 'workspace-mode', duration: entering ? workspaceEnterDuration : workspaceExitDuration,
        easing: entering ? WORKSPACE_MOTION.easing : workspaceExitEasing,
      });
    }
  }

  closeLibrary() {
    const modal = document.querySelector('#kb-modal.active');
    if (!modal) return;
    modal.classList.add('kw-library-fade');
    this.app.closeOverlay(modal, { duration: workspaceEnterDuration });
    const fade = modal.getAnimations().find(animation => animation.transitionProperty === 'opacity');
    if (fade) fade.finished.catch(() => {}).then(() => modal.classList.remove('kw-library-fade'));
    else modal.classList.remove('kw-library-fade');
  }

  exit(view, { returnToLibrary = true } = {}) {
    if (this.exitPromise) return this.exitPromise;
    const operation = this.exitView(view, returnToLibrary); this.exitPromise = operation;
    const clear = () => { if (this.exitPromise === operation) this.exitPromise = null; }; operation.then(clear, clear); return operation;
  }

  async exitView(view, returnToLibrary) {
    const root = view.root, pane = root.closest('.workspace-pane');
    const paneId = pane?.dataset.paneId || 'primary';
    view.cancelGesture(); this.closeMenu(); await this.leavePane(paneId);
    if (this.views.get(root) !== view || !root.isConnected) return;
    const split = this.app.state.workspace.mode === 'split';
    const mobile = this.app.isMobileLayout();
    const modal = returnToLibrary && !split && !mobile ? document.getElementById('kb-modal') : null;
    let host, surface, manager, opacity;
    const cardIn = library => library?.querySelector(`[data-kw-board="${CSS.escape(view.board.id)}"]`);
    if (!this.app.shouldReduceSurfaceMotion() && this.app.isSurfaceVisible(root)) {
      const rect = root.getBoundingClientRect();
      opacity = Number(getComputedStyle(root).opacity);
      root.__nocturneMotions?.get('workspace-mode')?.animation.cancel();
      host = document.createElement('div');
      host.className = 'kw-mode-transition';
      host.setAttribute('aria-hidden', 'true');
      Object.assign(host.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
      view.exiting = true; root.inert = true; root.classList.replace('knowledge-workspace', 'kw-retained-workspace'); delete root.dataset.knowledgeWorkspace; this.views.delete(root);
      surface = document.createElement('div'); surface.className = 'kw-mode-surface';
      document.body.append(host); host.append(surface); surface.append(root);
    }
    try {
      this.app.openInPane(paneId, returnToLibrary && split ? { type: 'kb-tab', kbTab: 'workspaces' } : { type: null }, { workspaceFlushed: true });
      if (host) {
        pane?.__nocturneMotions?.get('view')?.animation.cancel();
        pane?.__exitGhost?.remove();
      }
      if (returnToLibrary) {
        if (modal) {
          modal.classList.add('kw-library-underlay');
          this.app.openKb('workspaces');
          modal.setAttribute('aria-hidden', 'false');
        } else if (!split && mobile) {
          this.app.state.mobile.kbTab = 'workspaces';
          this.app.switchMobileTab('lore');
        }
        manager = (split ? pane : modal || document.querySelector('#mobile-tab-surface.active[data-mobile-tab="lore"]'))?.querySelector('[data-kw-manager]');
        const card = cardIn(manager);
        if (card?.getClientRects().length) card.scrollIntoView({ block: 'nearest', behavior: 'instant' });
      }
      if (host) {
        this.animateWorkspaceControls(root, false);
        await this.app.runMotion(surface, [{ opacity }, { opacity: 0 }], {
          channel: 'workspace-mode', duration: workspaceExitDuration, easing: workspaceExitEasing,
        }).finished;
      }
    } finally {
      modal?.classList.remove('kw-library-underlay');
      if (host) { view.destroy({ save: false }); host.remove(); this.mountAll(); }
    }
    if (manager) {
      await new Promise(resolve => requestAnimationFrame(resolve));
      const card = cardIn(manager);
      const focus = this.app.isSurfaceVisible(card) ? card : manager.querySelector('[data-kw-manager-search]');
      if (this.app.isSurfaceVisible(focus)) focus.focus({ preventScroll: true });
    }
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

  renderManager(manager) {
    const list = manager.querySelector('.kw-board-list');
    const existing = new Set([...list.querySelectorAll('[data-kw-board]')].map(card => card.dataset.kwBoard));
    this.app.updateSurfaceHTML(list, this.managerCards());
    for (const card of list.querySelectorAll('[data-kw-board]')) if (!existing.has(card.dataset.kwBoard)) this.app.playKbCardEntrance(card, 0);
    this.filterManager(manager);
  }

  filterManager(manager) {
    const query = manager.querySelector('[data-kw-manager-search]').value.trim().toLocaleLowerCase();
    const list = manager.querySelector('.kw-board-list'), empty = manager.querySelector('.kw-manager-empty');
    let matches = 0;
    for (const card of list.querySelectorAll('[data-kw-board]')) {
      const visible = card.getAttribute('aria-label').toLocaleLowerCase().includes(query);
      card.classList.toggle('hidden', !visible);
      if (visible) matches++;
    }
    empty.hidden = matches > 0;
    if (!matches) {
      const markup = this.app.emptyStateMarkup('bx-shape-circle', t(query ? 'Совпадений нет' : 'Создайте первую рабочую область'), query ? '' : t('Материалы сохраняют связь с оригиналами. Их можно свободно собирать на холсте.'));
      if (empty.innerHTML !== markup) empty.innerHTML = markup;
    }
    if (list.__sortable && list.__sortable.option('disabled') !== !!query) list.__sortable.option('disabled', !!query);
  }

  refreshManagers() { for (const manager of document.querySelectorAll('[data-kw-manager]')) this.renderManager(manager); }

  paneFor(element) { return element.closest('.workspace-pane')?.dataset.paneId; }

  targetPane(paneId) {
    if (!this.canShowSplit()) return 'primary';
    if (paneId === 'primary' || paneId === 'secondary') return paneId;
    const focused = this.app.state.workspace.focusedPaneId, window = this.windows.records.get(focused);
    return (window ? this.paneFor(window.view.root) : focused) === 'secondary' ? 'secondary' : 'primary';
  }

  canShowSplit() { return !this.app.isMobileLayout() && window.matchMedia('(min-width: 1025px)').matches; }

  navigatePane(paneId, transition) {
    const previous = this.navigation.get(paneId);
    const current = () => this.navigation.get(paneId) === operation;
    const operation = (previous || Promise.resolve()).catch(() => {}).then(async () => {
      if (!current()) return;
      if (this.exitPromise) await this.exitPromise;
      if (!current()) return;
      await this.leavePane(paneId);
      if (current()) await transition(current);
    });
    this.navigation.set(paneId, operation);
    const clear = () => { if (current()) this.navigation.delete(paneId); };
    operation.then(clear, clear);
    return operation;
  }

  async create(paneId) {
    const title = await this.prompt(t('Новая рабочая область'), t('Название'), t('Рабочая область'));
    if (!title) return;
    try { const board = await this.repository.create(title); this.refreshManagers(); await this.openBoard(board.id, paneId); }
    catch (error) { this.app.toast(error.message); }
  }

  async openBoard(id, paneId) {
    if (!this.repository.get(id) || this.deletingBoards.has(id)) return;
    paneId = this.targetPane(paneId);
    try {
      await this.navigatePane(paneId, async current => {
        let existing = [...this.views.values()].find(view => view.board.id === id && view.root.isConnected);
        if (!existing) {
          const doc = this.app.getDocForPane(paneId);
          if (doc && !await this.app.saveDocById(doc.id, { silent: true })) throw new Error(t('Сначала сохраните открытый документ.'));
          if (!current() || !this.repository.get(id) || this.deletingBoards.has(id)) return;
          existing = [...this.views.values()].find(view => view.board.id === id && view.root.isConnected);
        }
        this.closeLibrary();
        if (this.app.isMobileLayout()) this.app.closeMobileToEditor();
        if (existing) {
          this.app.setFocusedPane(this.paneFor(existing.root) || paneId);
          existing.root.focus({ preventScroll: true });
          return;
        }
        if (paneId === 'secondary') this.app.state.workspace.mode = 'split';
        this.app.openInPane(paneId, { type: 'knowledge-workspace', boardId: id }, { workspaceFlushed: true });
        const view = [...this.views.values()].find(view => view.board.id === id);
        if (!view) return;
        view.root.focus({ preventScroll: true });
        this.app.runMotion(view.root, [{ opacity: .72 }, { opacity: 1 }], {
          channel: 'workspace-mode', duration: workspaceEnterDuration, easing: WORKSPACE_MOTION.easing,
        });
        this.animateWorkspaceControls(view.root, true);
      });
    } catch (error) { this.app.toast(error.message); }
  }

  openManager(view, anchor = null) {
    this.chooseWorkspace(this.paneFor(view.root), { activeId: view.board.id, anchor });
  }

  chooseWorkspace(paneId, { activeId, excludeId, anchor } = {}) {
    const items = this.repository.list().filter(board => !board.locked && board.id !== excludeId && !this.deletingBoards.has(board.id))
      .sort((a, b) => Number(b.id === activeId) - Number(a.id === activeId)).map(board => ({
      id: board.id, title: board.title, icon: 'bx-shape-circle', current: board.id === activeId,
      label: board.id === activeId ? t('Текущая область') : '',
    }));
    this.picker(t('Рабочие области'), items, item => this.openBoard(item.id, paneId), {
      placeholder: t('Найти рабочую область'), anchor,
      action: { label: t('Создать область'), run: () => this.create(paneId) },
    });
  }

  showLibrary() {
    if (this.app.isMobileLayout()) {
      this.app.state.activeLoreDetail = null;
      this.app.state.mobile.kbTab = 'workspaces';
      this.app.switchMobileTab('lore');
    } else this.app.openKb('workspaces');
  }

  boardMenu(id, x, y, anchor = null) {
    const board = this.repository.get(id); if (!board) return;
    this.menu(x, y, [
      { label: 'Открыть', icon: 'bx-folder-open', run: () => this.openBoard(id, anchor && this.paneFor(anchor)) },
      ...(this.canShowSplit() ? [{ label: 'Открыть справа', icon: 'bx-sidebar', run: () => this.openBoard(id, 'secondary') }] : []),
      { label: 'Переименовать', icon: 'bx-rename', run: () => this.renameBoard(id) },
      { label: 'Дублировать', icon: 'bx-copy-alt', run: async () => { await this.repository.flush(id); const current = this.repository.get(id); if (current) await this.repository.create(`${current.title} · ${t('Копия')}`, current); this.refreshManagers(); } },
      { label: 'Удалить рабочую область', icon: 'bx-trash', danger: true, run: () => this.deleteBoard(id) },
    ], { anchor, toggle: true });
  }

  async renameBoard(id) {
    const board = this.repository.get(id);
    if (!board) return;
    const title = await this.prompt(t('Переименовать рабочую область'), t('Название'), board.title);
    const current = this.repository.get(id);
    if (!title || !current || current.title === title || this.deletingBoards.has(id)) return;
    current.title = title;
    this.repository.changed(id);
    this.app.updateElectronTitlebarTitle();
    this.refresh(id);
    this.refreshManagers();
    await this.repository.flush(id);
  }

  async deleteBoard(id) {
    if (!await this.app.confirmDialog({ title: t('Удалить рабочую область?'), message: t('Будет удалена композиция. Исходные материалы сохранятся.'), confirmText: t('Удалить') })) return;
    const board = this.repository.get(id);
    if (!board || this.deletingBoards.has(id)) return;
    this.deletingBoards.set(id, board);
    const views = [...this.views.values()].filter(view => view.board.id === id);
    const cards = [...document.querySelectorAll('[data-kw-board]')].filter(card => card.dataset.kwBoard === id);
    for (const card of cards) card.inert = true;
    for (const view of views) view.root.inert = true;
    try {
      for (const view of views) await this.leavePane(this.paneFor(view.root));
      await this.repository.delete(id);
      this.histories.delete(id);
      this.statuses.delete(id);
      for (const view of views) if (this.views.get(view.root) === view) {
        view.destroy({ save: false });
        this.views.delete(view.root);
      }
      let panesChanged = false;
      for (const pane of Object.values(this.app.state.workspace.panes)) if (pane.boardId === id) {
        Object.assign(pane, this.app.emptyPaneDescriptor(pane.id));
        panesChanged = true;
      }
      if (panesChanged) {
        this.app.persistWorkspaceState();
        this.app.renderWorkspace();
      }
      if (!this.app.shouldReduceSurfaceMotion()) await Promise.all(cards.filter(card => card.isConnected).map(card => new Promise(resolve => this.app.animateShatter(card, resolve))));
    } finally {
      this.deletingBoards.delete(id);
      for (const card of cards) card.inert = false;
      for (const view of views) view.root.inert = false;
      this.refreshManagers();
    }
  }

  areaMenu(view, x, y, anchor = null) {
    const ownPane = view.root.closest('.workspace-pane')?.dataset.paneId, other = ownPane === 'secondary' ? 'primary' : 'secondary';
    this.menu(x, y, [
      { label: 'Переименовать рабочую область', icon: 'bx-rename', run: () => this.renameBoard(view.board.id) },
      ...(this.canShowSplit() ? [
        { label: 'База знаний рядом', icon: 'bx-sidebar', run: () => this.openKnowledgeNextTo(other, 'characters') },
        { label: 'Записи рядом', icon: 'bx-note', run: () => this.openKnowledgeNextTo(other, 'notes') },
        { label: 'Другая рабочая область рядом', icon: 'bx-collection', run: () => this.chooseWorkspace(other, { excludeId: view.board.id }) },
      ] : []),
      { label: 'Плотность сетки', icon: 'bx-dots-horizontal', run: async () => { const value = await this.prompt(t('Плотность сетки'), t('Шаг от 12 до 96'), String(view.board.gridSize)); const size = Number(value); if (value && Number.isFinite(size)) { view.board.gridSize = Math.max(12, Math.min(96, size)); view.changed(); view.render(); } } },
      { label: 'Управление рабочей областью', icon: 'bx-mouse', run: () => this.app.openSettingsTab('workspace-controls') },
      { label: 'Закрыть рабочую область', icon: 'bx-x', run: () => this.exit(view, { returnToLibrary: false }) },
    ], { anchor, toggle: true });
  }

  openKnowledgeNextTo(paneId, kbTab) {
    return this.navigatePane(paneId, () => {
      this.app.state.workspace.mode = 'split';
      this.app.openInPane(paneId, { type: 'kb-tab', kbTab }, { workspaceFlushed: true });
    });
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
    try {
      if (node.ref) await this.entities.rename(node.ref, title);
      else if (view.root.isConnected) view.transact(() => {
        const current = view.board.nodes.find(item => item.id === node.id);
        if (current) current.title = title;
      });
      this.refresh();
    }
    catch (error) { this.app.toast(error.message); }
  }
  async describeGroup(view, node) {
    const text = await this.prompt(t('Описание группы'), t('Краткое пояснение'), node.text || '', true);
    const current = view.board.nodes.find(item => item.id === node.id);
    if (text !== null && current && view.root.isConnected) view.transact(() => { current.text = text; });
  }

  chooseMaterial(view, point) {
    const items = this.entities.catalog();
    let next = point || view.insertionPoint();
    this.picker(t('Добавить материал'), items, item => {
      if (!view.root.isConnected) return;
      view.addNode('reference', { ref: structuredClone(item.ref) }, next);
      next = { x: next.x + 28, y: next.y + 28 };
    }, { keepOpen: true, description: t('Выберите материал из любого произведения') });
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
    if (!view.root.isConnected || view.abort.signal.aborted) return;
    const node = view.addNode('reference', { ref }, point); if (node) await this.windows.open(view, node, { edit: true });
  }
  findObject(view) {
    const byId = new Map(view.board.nodes.map(node => [node.id, node])), paths = new Map();
    const pathFor = id => {
      if (!id) return '';
      if (!paths.has(id)) {
        const node = byId.get(id);
        paths.set(id, node ? [pathFor(node.parentId), node.title].filter(Boolean).join(' / ') : '');
      }
      return paths.get(id);
    };
    const items = view.board.nodes.map(node => {
      const source = this.entities.resolve(node.ref);
      const type = node.kind === 'folder' ? t('Папка') : node.kind === 'group' ? t('Группа') : node.kind === 'text' ? t('Текст') : source?.label;
      return { id: node.id, title: source?.title || (node.ref ? t('Материал недоступен') : node.title || node.text || t('Текст')), label: [type, pathFor(node.parentId)].filter(Boolean).join(' · '), icon: source?.icon || (node.kind === 'folder' ? 'bx-folder' : node.kind === 'group' ? 'bx-collection' : 'bx-text') };
    });
    this.picker(t('Найти объект'), items, item => view.focusObject(item.id, { expand: true }));
  }
  chooseFolder(view, ids) {
    const items = [{ id: null, title: t('Корень рабочей области'), icon: 'bx-home', label: '' }, ...view.board.nodes.filter(node => node.kind === 'folder' && canTransform(view.board, node.id) && ids.every(id => canReparent(view.board, id, node.id))).map(node => ({ id: node.id, title: node.title, label: t('Папка'), icon: 'bx-folder' }))];
    this.picker(t('Переместить в папку'), items, item => { if (!item.id) view.extract(ids); else view.transact(() => { placeInContainer(view.board, ids, item.id); view.selection.clear(); }); });
  }

  prompt(title, label, value, multiline = false) {
    return new Promise(resolve => {
      const overlay = document.getElementById('form-overlay');
      this.app.presentFormModal(`<form class="form-modal kw-prompt" role="dialog" aria-modal="true" aria-label="${esc(title)}"><div class="modal-head-row"><h2>${esc(title)}</h2><button type="button" class="btn-icon" data-kw-cancel aria-label="${esc(t('Закрыть'))}"><i class="bx bx-x" aria-hidden="true"></i></button></div><label>${esc(label)}${multiline ? `<textarea class="form-control" name="value" rows="4">${esc(value)}</textarea>` : `<input class="form-control" name="value" value="${esc(value)}" required maxlength="400">`}</label><div class="form-actions"><button type="button" class="pill-btn" data-kw-cancel>${esc(t('Отмена'))}</button><button type="submit" class="pill-btn ai-btn">${esc(t('Готово'))}</button></div></form>`);
      const form = overlay.querySelector('.kw-prompt');
      const finish = value => { observer.disconnect(); this.app.closeOverlay(overlay); resolve(value); };
      const observer = this.watchDialog(overlay, form, () => resolve(null));
      form.onsubmit = event => { event.preventDefault(); const value = form.elements.value.value.trim(); if (multiline || value) finish(value); };
      form.querySelectorAll('[data-kw-cancel]').forEach(button => { button.onclick = () => finish(null); });
      requestAnimationFrame(() => { if (form.isConnected && overlay.classList.contains('active')) { form.elements.value.focus(); form.elements.value.select(); } });
    });
  }

  watchDialog(overlay, panel, onClose) {
    const observer = new MutationObserver(() => {
      if (panel.isConnected && overlay.classList.contains('active')) return;
      observer.disconnect();
      onClose();
    });
    observer.observe(overlay, { attributes: true, attributeFilter: ['class'], childList: true, subtree: true });
    return observer;
  }

  picker(title, items, onSelect, { keepOpen = false, description, placeholder = t('Поиск по названию и типу'), anchor = document.activeElement, action } = {}) {
    const overlay = document.getElementById('form-overlay');
    this.app.presentFormModal(`<section class="form-modal kw-picker" role="dialog" aria-modal="true" aria-label="${esc(title)}"><div class="modal-head-row"><div><h2>${esc(title)}</h2>${description ? `<small>${esc(description)}</small>` : ''}</div><button type="button" class="btn-icon" data-kw-picker-close aria-label="${esc(t('Закрыть'))}"><i class="bx bx-x" aria-hidden="true"></i></button></div><div class="kw-picker-search"><i class="bx bx-search" aria-hidden="true"></i><input class="form-control" data-kw-picker-search type="search" aria-label="${esc(placeholder)}" placeholder="${esc(placeholder)}"></div><div class="kw-picker-list"></div>${action ? `<footer><button type="button" class="pill-btn" data-kw-picker-action><i class="bx bx-plus" aria-hidden="true"></i>${esc(action.label)}</button></footer>` : ''}${keepOpen ? '<p class="kw-picker-feedback" role="status"></p>' : ''}</section>`);
    const panel = overlay.querySelector('.kw-picker'), list = panel.querySelector('.kw-picker-list'), input = panel.querySelector('[data-kw-picker-search]');
    const rows = items.map((item, index) => {
      const subtitle = [item.label, item.ref?.worldId && this.entities.world(item.ref.worldId)?.title].filter(Boolean).join(' · ');
      return { index, subtitle, search: `${item.title} ${subtitle}`.toLocaleLowerCase() };
    });
    let selected = false;
    if (anchor?.matches('button')) anchor.setAttribute('aria-expanded', 'true');
    this.watchDialog(overlay, panel, () => {
      anchor?.removeAttribute('aria-expanded');
      if (!selected && (!overlay.classList.contains('active') || panel.isConnected) && anchor?.isConnected) anchor.focus({ preventScroll: true });
    });
    const render = () => {
      const terms = input.value.trim().toLocaleLowerCase().split(/\s+/);
      list.innerHTML = rows.filter(row => terms.every(term => row.search.includes(term))).map(({ index, subtitle }) => {
        const item = items[index];
        return `<button type="button" class="kw-material-row" data-kw-pick="${index}"${item.current ? ' aria-current="true"' : ''}><i class="bx ${esc(item.icon || 'bx-link')}" aria-hidden="true"></i><span><strong>${esc(item.title)}</strong>${subtitle ? `<small>${esc(subtitle)}</small>` : ''}</span><i class="bx ${item.current ? 'bx-check' : keepOpen ? 'bx-plus' : 'bx-chevron-right'}" aria-hidden="true"></i></button>`;
      }).join('') || `<p class="kw-picker-empty" role="status">${esc(t('Совпадений нет'))}</p>`;
      list.scrollTop = 0;
    };
    input.oninput = render; render();
    panel.querySelector('[data-kw-picker-close]').onclick = () => this.app.closeOverlay(overlay);
    if (action) panel.querySelector('[data-kw-picker-action]').onclick = () => { selected = true; action.run(); };
    panel.onkeydown = event => {
      if (event.isComposing || ![input, ...list.children].includes(event.target)) return;
      const buttons = [...list.querySelectorAll('[data-kw-pick]')], index = buttons.indexOf(event.target);
      if (event.key === 'ArrowDown') (buttons[index + 1] || (index < 0 ? input : buttons[index])).focus();
      else if (event.key === 'ArrowUp' && event.target !== input) (buttons[index - 1] || input).focus();
      else if (event.key === 'Enter' && event.target === input) buttons[0]?.click();
      else return;
      event.preventDefault();
      event.stopPropagation();
    };
    list.onclick = async event => {
      const button = event.target.closest('[data-kw-pick]'); if (!button) return;
      const item = items[Number(button.dataset.kwPick)];
      if (!keepOpen) {
        if (selected) return;
        selected = true;
        this.app.closeOverlay(overlay);
      }
      try { await onSelect(item); if (keepOpen && panel.isConnected) panel.querySelector('.kw-picker-feedback').textContent = `${t('Добавлено')} · ${item.title}`; }
      catch (error) { this.app.toast(error.message); }
    };
    requestAnimationFrame(() => { if (input.isConnected && overlay.classList.contains('active')) input.focus(); });
  }

  menu(x, y, actions, { anchor = null, toggle = false } = {}) {
    if (toggle && anchor && this.menuElement && this.menuAnchor === anchor) { this.closeMenu(); return; }
    this.closeMenu(); this.app.closeAllFloatingMenus();
    const element = document.createElement('div'); element.className = 'kw-context-menu dropdown-menu popover-surface portal-floating-menu library-menu note-actions-menu'; element.setAttribute('role', 'menu'); element.dataset.floatingMenu = 'knowledgeActions';
    const origin = anchor || document.activeElement, window = origin?.closest?.('.knowledge-window');
    this.menuReturnFocus = anchor || window?.querySelector('.ProseMirror, [contenteditable="true"]') || origin;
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
    const hit = document.elementFromPoint(event.clientX, event.clientY);
    for (const view of this.views.values()) {
      const box = view.viewport.getBoundingClientRect();
      if (view.viewport.contains(hit) && event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom && ![...this.windows.records.values()].some(record => record.view === view && (() => { const box = record.element.getBoundingClientRect(); return event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom; })())) {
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
    if (overlay) {
      this.external.overlay = overlay;
      this.external.visualRect = overlay.getBoundingClientRect();
      this.external.opacity = Number(getComputedStyle(overlay).opacity);
    }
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
      view.motion.flight(node.id, external.overlay || source, from, closed ? view.miniRect(parent, node.id) : view.screenRect(view.rects.get(node.id)), { target, receive: closed, adopt: !!external.overlay, opacity: external.opacity });
    } else if (external.cancelled && view && from) {
      event.item.classList.remove('sortable-ghost', 'sortable-chosen');
      view.motion.flight('external-cancel', external.overlay || event.item, from, event.item.getBoundingClientRect(), { target: event.item, adopt: !!external.overlay, opacity: external.opacity });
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
        const paneId = this.paneFor(view.root);
        if (!paneId) return;
        view.root.inert = true;
        try {
          view.cancelGesture();
          view.camera.flush();
          const recovered = await this.repository.recover(view.board.id, `${view.board.title} · ${t('Восстановленная версия')}`);
          if (!recovered) return;
          this.app.openInPane(paneId, { type: 'knowledge-workspace', boardId: recovered.id }, { workspaceFlushed: true });
          await this.reload();
        } finally { view.root.inert = false; }
      } },
      { label: 'Открыть разные версии', icon: 'bx-git-compare', run: () => this.app.openSyncConflicts() },
    ]);
  }

  async leavePane(paneId) {
    for (const view of this.views.values()) if (this.paneFor(view.root) === paneId) {
      view.cancelGesture();
      if (view.root.contains(document.activeElement) && document.activeElement.matches('.kw-text-content')) document.activeElement.blur();
      await view.deletion;
      await this.windows.flushView(view);
      view.camera.flush();
      await this.repository.flush(view.board.id);
    }
  }

  async prepareReset() {
    await this.flush();
    for (const [root, view] of this.views) { view.destroy({ save: false }); root.replaceChildren(); }
    this.views.clear(); this.histories.clear(); this.statuses.clear(); this.clipboard = null;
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
      this.views.clear(); this.histories.clear(); this.statuses.clear(); this.clipboard = null;
    }
    const before = new Map([...this.histories.keys()].map(id => [id, this.repository.get(id)]));
    await this.repository.load({ reset });
    for (const [id, previous] of before) {
      const record = this.repository.get(id);
      if (!record) {
        this.histories.delete(id);
        this.statuses.delete(id);
      } else if (record !== previous && JSON.stringify(record.nodes) !== JSON.stringify(previous?.nodes)) this.histories.get(id)?.clear();
    }
    for (const view of this.views.values()) {
      const record = this.repository.get(view.board.id);
      if (record && record !== view.board) {
        view.board = record;
        view.restoreScrollOffsets();
        view.camera.set(record.camera);
        view.schedule();
      } else if (!record) {
        this.histories.delete(view.board.id);
        view.destroy();
        this.views.delete(view.root);
        view.root.replaceChildren();
      }
    }
    this.mountAll(); this.refresh(); this.refreshManagers();
  }
}
