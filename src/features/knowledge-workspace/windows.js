import { visualFrames } from '../../core/visual-frames.js';
import { t } from '../../core/i18n.js';
import { escapeHtml as esc } from '../../core/utils.js';
import { isPinned, newId } from './model.js';
import { referenceKey } from './entities.js';
import { resizeHandles, smoothScroll, cancelSmoothScroll } from './motion.js';
import { ResizeMagnetAxis, geometryTargets } from './camera.js';
import { textToLegacyAst, plainTextFromTiptapJson } from '../../editor/document-adapter.js';

const commandButtons = [['bold', 'bx-bold', 'Жирный'], ['italic', 'bx-italic', 'Курсив'], ['underline', 'bx-underline', 'Подчёркнутый'], ['strike', 'bx-strikethrough', 'Зачёркнутый'], ['heading', 'bx-heading', 'Заголовок'], ['quote', 'bxs-quote-alt-left', 'Цитата'], ['left', 'bx-align-left', 'По левому краю'], ['center', 'bx-align-middle', 'По центру'], ['justify', 'bx-align-justify', 'По ширине'], ['undo', 'bx-undo', 'Отменить'], ['redo', 'bx-redo', 'Повторить']];

export class WorkspaceWindows {
  constructor(controller) { this.controller = controller; this.app = controller.app; this.records = new Map(); this.panes = new Map(); this.opening = new Map(); this.z = 20; }
  documentForId(id) { return [...this.records.values()].find(record => record.doc?.id === id)?.doc || null; }

  async open(view, node, { edit = false, restoring = null } = {}) {
    if (!node.ref || !view.root.isConnected || view.abort.signal.aborted) return null;
    if (node.ref?.type === 'bookmark') {
      const record = await this.open(view, { ...node, ref: node.ref.owner }, { edit });
      if (record?.pane) this.app.activateBookmark(record.pane.id, node.ref.id);
      return record;
    }
    const key = referenceKey(node.ref), existing = [...this.records.values()].find(record => record.key === key);
    if (existing) { if (existing.closing) this.reopen(existing); if (edit) this.enableEditing(existing); this.focus(existing); return existing; }
    const pending = this.opening.get(key);
    if (pending) {
      const record = await pending.operation;
      if (record && edit) this.enableEditing(record);
      return record;
    }
    const operation = this.create(view, node, { edit, restoring }).finally(() => this.opening.delete(key));
    this.opening.set(key, { view, operation }); return operation;
  }

  async create(view, node, { edit, restoring }) {
    const resolved = this.controller.entities.resolve(node.ref);
    if (!resolved) { this.app.toast(t('Материал недоступен. Возможно, он удалён или зашифрован.')); return; }
    const readOnly = isPinned(view.board, node.id) && !edit;
    const record = { id: restoring?.id || newId('kw-window'), key: referenceKey(node.ref), ref: structuredClone(node.ref), nodeId: node.id, view, readOnly, explicitEdit: edit, pending: false, maximized: !!restoring?.maximized, geometry: restoring?.geometry || { x: 28 + this.records.size % 5 * 22, y: 70 + this.records.size % 5 * 22, width: Math.min(760, Math.max(310, view.root.clientWidth - 56)), height: Math.min(680, Math.max(300, view.root.clientHeight - 132)) } };
    const element = document.createElement('section'); record.element = element;
    element.className = 'knowledge-window workspace-pane'; element.setAttribute('role', 'region'); element.setAttribute('aria-label', resolved.title);
    Object.assign(element.style, { visibility: 'hidden', opacity: '0', transform: 'translateY(10px) scale(.98)' });
    element.dataset.kwWindow = record.id;
    element.innerHTML = `<header class="kw-window-header"><span class="kw-window-kind"><i class="bx ${resolved.icon}" aria-hidden="true"></i></span><strong>${esc(resolved.title)}</strong><small class="kw-document-status" role="status"></small><button type="button" class="btn-icon" data-kw-window-menu aria-label="${esc(t('Действия материала'))}" title="${esc(t('Действия материала'))}" aria-haspopup="menu"><i class="bx bx-dots-horizontal-rounded" aria-hidden="true"></i></button><button type="button" class="btn-icon" data-kw-window-maximize aria-label="${esc(t('Развернуть окно'))}" title="${esc(t('Развернуть окно'))}"><i class="bx bx-expand" aria-hidden="true"></i></button><button type="button" class="btn-icon" data-kw-window-close aria-label="${esc(t('Закрыть'))}" title="${esc(t('Закрыть'))}"><i class="bx bx-x" aria-hidden="true"></i></button></header><div class="kw-window-body"></div>${resizeHandles()}`;
    this.records.set(record.id, record); view.root.querySelector('.kw-window-layer').append(element);
    this.position(record);
    element.addEventListener('pointerdown', () => this.focus(record), { capture: true });
    element.querySelector('[data-kw-window-close]').onclick = event => { event.stopPropagation(); void this.close(record); };
    const maximize = element.querySelector('[data-kw-window-maximize]');
    const updateMaximize = () => {
      const label = t(record.maximized ? 'Восстановить размер окна' : 'Развернуть окно');
      maximize.setAttribute('aria-label', label);
      maximize.title = label;
      maximize.firstElementChild.className = record.maximized ? 'bx bx-collapse' : 'bx bx-expand';
    };
    updateMaximize();
    maximize.addEventListener('pointerdown', event => event.preventDefault());
    maximize.onclick = event => { event.stopPropagation(); record.maximized = !record.maximized; updateMaximize(); this.position(record, { animate: true }); this.persist(view); };
    element.querySelector('[data-kw-window-menu]').onclick = event => {
      event.stopPropagation(); const box = event.currentTarget.getBoundingClientRect();
      this.controller.menu(box.left, box.bottom, [
        ...(this.controller.entities.canRename(record.ref) ? [{ label: 'Переименовать', icon: 'bx-rename', run: () => this.controller.renameNode(view, node) }] : []),
        { label: 'Редактировать', icon: 'bx-edit', run: () => this.enableEditing(record) },
        { label: 'Сохранить', icon: 'bx-save', run: () => this.flush(record) },
      ], { anchor: event.currentTarget, toggle: true });
    };
    this.bindGeometry(record);
    element.querySelector('.kw-window-header').addEventListener('contextmenu', event => { event.preventDefault(); event.stopPropagation(); view.contextMenuAt(event.clientX, event.clientY, [node.id]); });
    const body = element.querySelector('.kw-window-body');
    try {
      if (resolved.adapter.rich || resolved.adapter.richField) {
        const doc = resolved.adapter.richField ? await this.fieldDocument(record, resolved) : node.ref.type === 'notes' ? this.app.getNoteDoc(node.ref.id, node.ref.worldId) : resolved.item;
        if (view.abort.signal.aborted || !element.isConnected) return null;
        const otherDoc = this.documentForId(doc.id);
        if (otherDoc && otherDoc !== doc) throw new Error(t('Материал с таким ID уже открыт. Закройте его окно перед открытием другого произведения.'));
        const sourcePaneId = this.app.paneIdForOpenDoc(doc.id);
        if (sourcePaneId) {
          if (!await this.app.saveDocById(doc.id, { silent: true })) throw new Error(t('Не удалось сохранить открытый документ.'));
          if (view.abort.signal.aborted || !element.isConnected) return null;
          Object.assign(this.app.getPane(sourcePaneId), this.app.emptyPaneDescriptor(sourcePaneId)); this.app.renderWorkspacePane(sourcePaneId);
        }
        record.doc = doc;
        record.pane = { id: record.id, type: 'document', docId: doc.id, isNoteDoc: !!doc.isNoteDoc, loreId: doc.loreId || node.ref.worldId, readOnly };
        this.panes.set(record.id, record.pane); element.dataset.paneId = record.id;
        body.innerHTML = `<div class="kw-window-tools">${commandButtons.map(([command, icon, title]) => `<button class="btn-icon" data-kw-command="${command}" title="${esc(t(title))}" aria-label="${esc(t(title))}"><i class="bx ${icon}"></i></button>`).join('')}</div><div class="editor-scroll-area" data-editor-container data-pane-id="${esc(record.id)}"></div>`;
        this.app.renderEditor(record.id);
        body.querySelectorAll('[data-kw-command]').forEach(button => {
          button.addEventListener('pointerdown', event => event.preventDefault());
          button.onclick = event => {
            event.stopPropagation(); const editor = this.app.nocturneEditor.get(record.id); if (!editor || record.readOnly) return;
            const chain = editor.chain().focus(), command = button.dataset.kwCommand;
            const actions = { bold: () => chain.toggleBold(), italic: () => chain.toggleItalic(), underline: () => chain.toggleUnderline(), strike: () => chain.toggleStrike(), heading: () => chain.toggleHeading({ level: 2 }), quote: () => chain.toggleBlockquote(), left: () => chain.setTextAlign('left'), center: () => chain.setTextAlign('center'), justify: () => chain.setTextAlign('justify'), undo: () => chain.undo(), redo: () => chain.redo() };
            actions[command]?.().run();
          };
        });
        this.app.setSaveStatus(record.recovered ? 'saving' : 'saved', doc.id);
        if (record.recovered) this.app.saveDocByIdDebounced(doc.id);
      } else if (resolved.adapter.children) this.renderCollection(record, resolved);
      else if (['characters', 'locations', 'timeline', 'subtimeline'].includes(node.ref.type)) this.renderLore(record, resolved);
      else this.renderPlain(record, resolved);
      this.enforceReadOnly(record);
      this.focus(record);
      if (!restoring) this.persist(view);
      element.querySelectorAll('.editor-scroll-area, .kw-window-body, .kw-embedded-form').forEach(scroll => {
        scroll.addEventListener('wheel', event => { if (!event.defaultPrevented && event.target.closest('.editor-scroll-area, .kw-embedded-form') === scroll || !event.defaultPrevented && scroll.classList.contains('kw-window-body') && !event.target.closest('.editor-scroll-area, .kw-embedded-form')) smoothScroll(event, scroll, this.app); }, { passive: false });
        scroll.addEventListener('pointerdown', () => cancelSmoothScroll(scroll), { passive: true });
      });
      element.style.visibility = ''; this.visibility(record, true);
      return record;
    } catch (error) {
      this.app.nocturneEditor.destroy(record.id); this.records.delete(record.id); this.panes.delete(record.id); element.remove(); if (!view.abort.signal.aborted) this.app.toast(error.message); return null;
    }
  }

  renderCollection(record, resolved) {
    const body = record.element.querySelector('.kw-window-body'), children = resolved.adapter.children(record.ref);
    body.innerHTML = `<div class="kw-collection"><h2>${esc(resolved.title)}</h2><p>${esc(resolved.preview)}</p>${children.map((child, index) => `<button class="kw-material-row" data-kw-child="${index}"><i class="bx ${child.icon}"></i><span><strong>${esc(child.title)}</strong><small>${esc(child.label)}</small></span><i class="bx bx-chevron-right"></i></button>`).join('') || `<p>${esc(t('Здесь пока нет материалов.'))}</p>`}</div>`;
    body.querySelectorAll('[data-kw-child]').forEach(button => { button.onclick = event => { event.stopPropagation(); void this.open(record.view, { id: record.nodeId, ref: children[Number(button.dataset.kwChild)].ref }, { edit: record.explicitEdit }); }; });
    if (record.ref.type === 'world') {
      const description = document.createElement('div'); description.className = 'kw-plain-content'; description.contentEditable = String(!record.readOnly); description.textContent = resolved.item.description || ''; description.dataset.placeholder = t('Описание произведения');
      body.querySelector('.kw-collection h2').after(description); description.addEventListener('input', () => this.scheduleSave(record));
      let baseline = structuredClone(this.app.loreById.get(record.ref.id));
      record.save = async () => { resolved.item.description = description.innerText; await this.app.saveLoreWorld(resolved.item, record.ref.id, {}, baseline); baseline = structuredClone(this.app.loreById.get(record.ref.id)); };
    }
  }

  async fieldDocument(record, resolved) {
    const source = resolved.item, id = `kw-field:${encodeURIComponent(record.key)}`, field = resolved.adapter.richField, text = String(source[field] || ''), stored = source[`${field}Rich`];
    record.sourceText = text;
    const draft = await this.app.db.get('drafts', id), recover = draft && !draft.locked && draft.workspaceField && (draft.workspaceFieldBaselineText === undefined || draft.workspaceFieldBaselineText === text) && draft.updatedAt > (stored?.updatedAt || 0);
    record.recovered = !!recover;
    return { id, workspaceField: record.ref, workspaceFieldBaselineText: text, title: resolved.title, loreId: record.ref.worldId, ast: recover ? draft.ast : textToLegacyAst(text), pmJson: recover ? draft.pmJson : stored?.text === text ? stored.pmJson : null, bookmarks: recover ? draft.bookmarks || [] : stored?.text === text ? stored.bookmarks || [] : [], updatedAt: recover ? draft.updatedAt : source.updatedAt || Date.now(), createdAt: source.createdAt || Date.now() };
  }

  async saveFieldDocument(docId) {
    const record = [...this.records.values()].find(item => item.doc?.id === docId), doc = record?.doc;
    if (!doc) return false;
    const source = this.app.state.docs.find(item => item.id === record.ref.id), text = plainTextFromTiptapJson(doc.pmJson), revision = doc.updatedAt;
    this.app.setSaveStatus('saving', docId);
    try {
      if (!source || source.locked) throw new Error(t('Материал недоступен. Возможно, он удалён или зашифрован.'));
      const submitted = { text, pmJson: structuredClone(doc.pmJson), bookmarks: structuredClone(doc.bookmarks || []), updatedAt: revision };
      if (String(source.notes || '') !== record.sourceText && source.notes !== text) {
        await this.app.databaseSync?.captureRecordConflict('docs', { ...source, notes: text, notesRich: submitted });
        throw new Error(t('Заметки изменены в другом окне. Обе версии сохранены в разделе «Разные версии».'));
      }
      source.notes = text; source.notesRich = submitted; source.updatedAt = revision; record.sourceText = text; doc.workspaceFieldBaselineText = text;
      await this.app.draftWrites.get(docId);
      if (!await this.app.saveDocById(source.id, { silent: true })) throw new Error(t('Ошибка сохранения.'));
      const changed = doc.updatedAt !== revision || JSON.stringify(doc.pmJson) !== JSON.stringify(submitted.pmJson);
      if (!changed) await this.app.db.delete('drafts', docId); else await this.app.writeLiveDraft(docId);
      this.app.setSaveStatus(changed ? 'saving' : 'saved', docId); this.app.renderNotes(); this.controller.entities.refresh(); return true;
    } catch (error) { this.app.setSaveStatus('error', docId, error.message); this.app.toast(error.message); return false; }
  }

  renderLore(record, resolved) {
    const body = record.element.querySelector('.kw-window-body'), world = this.controller.entities.world(record.ref.worldId);
    const baseline = structuredClone(this.app.loreById.get(record.ref.worldId));
    const surface = document.createElement('div'); surface.className = 'kw-embedded-form'; body.append(surface);
    let original = baseline;
    this.app.editLore(record.ref.type, record.ref.id, record.ref.parentId, {
      surface, world, worldId: record.ref.worldId,
      onSave: async () => {
        await this.app.saveLoreWorld(world, record.ref.worldId, {}, original);
        original = structuredClone(this.app.loreById.get(record.ref.worldId));
        this.controller.refresh(); this.app.refreshVisibleEntityLinks(); return true;
      },
    });
    const form = surface.querySelector('form');
    if (!form) return;
    for (const name of ['title', 'name', 'firstName', 'lastName']) if (form.elements[name]) form.elements[name].readOnly = true;
    surface.querySelector('[data-delete-lore]')?.remove(); surface.querySelectorAll('[data-close-form]').forEach(button => button.remove());
    surface.addEventListener('input', () => this.scheduleSave(record));
    surface.addEventListener('change', () => this.scheduleSave(record));
    const submit = form.onsubmit;
    record.save = async () => {
      if (!this.app.validateForm(form)) throw new Error(t('Заполните обязательные поля карточки.'));
      await submit({ preventDefault() {}, target: form });
    };
    form.onsubmit = event => { event.preventDefault(); void this.flush(record).catch(() => {}); };
  }

  renderPlain(record, resolved) {
    const body = record.element.querySelector('.kw-window-body'), ref = record.ref;
    const field = resolved.adapter.plainField || (ref.type === 'rules' ? 'text' : 'description');
    const value = typeof resolved.item === 'string' ? resolved.item : resolved.item[field] || '';
    body.innerHTML = `<div class="kw-plain-document"><div class="kw-plain-content" contenteditable="${!record.readOnly}" role="textbox" aria-multiline="true" aria-label="${esc(resolved.label)}" data-placeholder="${esc(t('Начните писать…'))}">${esc(value)}</div></div>`;
    const content = body.querySelector('[contenteditable]'); let baseline = ref.worldId ? structuredClone(this.app.loreById.get(ref.worldId)) : null;
    content.addEventListener('input', () => this.scheduleSave(record));
    record.save = async () => {
      const text = content.innerText;
      if (ref.type === 'global-notes') { if ((await this.app.db.get('settings', 'global-notes'))?.locked) throw new Error(t('Введите мастер-пароль для защищённого сохранения.')); this.app.state.globalNotes = text; await this.app.persistGlobalNotes(); }
      else if (ref.type === 'document-notes') { resolved.item.notes = text; resolved.item.updatedAt = Date.now(); if (!await this.app.saveDocById(ref.id, { silent: true })) throw new Error(t('Ошибка сохранения.')); }
      else if (ref.type === 'floatingNotes') { resolved.item.body = text; resolved.item.updatedAt = Date.now(); await this.app.db.put('floatingNotes', { ...resolved.item, forceVisible: false }); }
      else if (ref.worldId) {
        const world = this.controller.entities.world(ref.worldId);
        if (ref.type === 'rules') { const index = world.rules.findIndex((rule, index) => String(rule.id ?? index) === ref.id); world.rules[index] = typeof resolved.item === 'string' ? { id: ref.id, text } : { ...world.rules[index], text }; }
        else world.description = text;
        await this.app.saveLoreWorld(world, ref.worldId, {}, baseline); baseline = structuredClone(this.app.loreById.get(ref.worldId));
      }
      this.controller.entities.refresh();
    };
  }

  scheduleSave(record) {
    if (record.readOnly) return;
    record.pending = true; record.revision = (record.revision || 0) + 1; this.status(record, 'saving');
    clearTimeout(record.saveTimer); record.saveTimer = setTimeout(() => { void this.flush(record).catch(() => {}); }, 450);
  }

  async flush(record) {
    clearTimeout(record.saveTimer);
    if (record.doc) {
      for (;;) {
        this.app.nocturneEditor.syncDocFromEditor(record.id); const before = JSON.stringify(record.doc.pmJson);
        if (!await this.app.saveDocById(record.doc.id, { silent: true, loreId: record.doc.loreId })) throw new Error(t('Не удалось сохранить документ. Окно осталось открытым.'));
        this.app.nocturneEditor.syncDocFromEditor(record.id);
        if (before === JSON.stringify(record.doc.pmJson) && this.app.state.saveStatusByDoc[record.doc.id]?.state === 'saved') break;
      }
      return;
    }
    const previous = record.saving || Promise.resolve();
    record.saving = previous.catch(() => {}).then(async () => {
      if (!record.pending) return;
      const revision = record.revision; this.status(record, 'saving');
      try { await record.save?.(); record.pending = record.revision !== revision; this.status(record, record.pending ? 'saving' : 'saved'); }
      catch (error) { record.pending = true; record.error = error; this.status(record, 'error', error.message); throw error; }
    });
    await record.saving;
    if (record.pending) await this.flush(record);
  }

  status(record, state, message = '') {
    const element = record.element.querySelector('.kw-document-status'); if (!element) return;
    element.textContent = state === 'error' ? t('Ошибка сохранения') : state === 'saving' ? t('Сохраняем…') : record.readOnly ? t('Чтение') : t('Сохранено');
    element.dataset.state = state; element.title = message;
  }
  documentStatus(docId, state, message) { for (const record of this.records.values()) if (record.doc?.id === docId) this.status(record, state, message); }

  enableEditing(record) { record.readOnly = false; record.explicitEdit = true; if (record.pane) record.pane.readOnly = false; this.enforceReadOnly(record); this.focus(record); }
  enforceReadOnly(record) {
    if (record.pane) this.app.nocturneEditor.setEditable(record.id, !record.readOnly && this.app.state.reviewMode !== 'editor');
    record.element.querySelectorAll('.kw-window-tools button, .kw-embedded-form input, .kw-embedded-form textarea, .kw-embedded-form select, .kw-embedded-form button').forEach(control => { control.disabled = record.readOnly; });
    record.element.querySelector('.kw-plain-content')?.setAttribute('contenteditable', String(!record.readOnly));
    record.element.classList.toggle('kw-window-readonly', record.readOnly);
    if (!record.doc && !record.pending) this.status(record, 'saved');
  }
  enforcePins(view) { for (const record of this.records.values()) if (record.view === view && isPinned(view.board, record.nodeId)) { record.explicitEdit = false; record.readOnly = true; if (record.pane) record.pane.readOnly = true; this.enforceReadOnly(record); } }

  focus(record) {
    record.element.style.zIndex = String(++this.z);
    if (record.pane && this.app.state.workspace.focusedPaneId !== record.id) this.app.setFocusedPane(record.id);
    this.syncToolbar(record);
  }

  syncToolbar(record = [...this.records.values()].find(item => item.id === this.app.state.workspace?.focusedPaneId), { force = false } = {}) {
    if (!force && [...this.records.values()].some(record => record.view.exiting)) return;
    this.toolbarHomes ||= new Map();
    if (record?.doc && document.body.classList.contains('kw-immersive')) {
      const host = record.element.querySelector('.kw-window-tools');
      for (const group of document.querySelectorAll('.toolbar-formatting, .toolbar-history')) {
        if (!this.toolbarHomes.has(group)) this.toolbarHomes.set(group, { parent: group.parentElement, next: group.nextSibling });
        host.append(group);
      }
    } else {
      for (const [group, home] of this.toolbarHomes) if (home.parent.isConnected) home.parent.insertBefore(group, home.next?.parentNode === home.parent ? home.next : null);
    }
  }

  position(record, { animate = false, duration = 360 } = {}) {
    const element = record.element, visible = getComputedStyle(element), from = { left: visible.left, top: visible.top, width: visible.width, height: visible.height, borderRadius: visible.borderRadius };
    element.__nocturneMotions?.get('kw-window-geometry')?.animation?.cancel();
    const box = { ...record.geometry }, root = record.view.root;
    if (record.maximized) Object.assign(box, { x: 8, y: 8, width: Math.max(120, root.clientWidth - 16), height: Math.max(160, root.clientHeight - 16) });
    else {
      box.width = Math.min(Math.max(280, box.width), Math.max(120, root.clientWidth - 16)); box.height = Math.min(Math.max(240, box.height), Math.max(160, root.clientHeight - 72));
      box.x = Math.max(8, Math.min(root.clientWidth - box.width - 8, box.x)); box.y = Math.max(54, Math.min(root.clientHeight - box.height - 8, box.y));
    }
    const to = { left: `${box.x}px`, top: `${box.y}px`, width: `${box.width}px`, height: `${box.height}px`, borderRadius: `${Math.min(record.maximized ? 14 : 18, box.width / 8, box.height / 8)}px` };
    Object.assign(element.style, to); element.classList.toggle('kw-maximized', record.maximized);
    const button = element.querySelector('[data-kw-window-maximize]'); button.title = t(record.maximized ? 'Восстановить размер' : 'Развернуть окно'); button.setAttribute('aria-label', button.title); button.setAttribute('aria-pressed', String(record.maximized)); button.querySelector('i').className = `bx ${record.maximized ? 'bx-collapse' : 'bx-expand'}`;
    if (animate) {
      const motion = this.app.runMotion(element, [from, to], { channel: 'kw-window-geometry', duration, startFromCurrent: false });
      motion.finished.then(finished => { if (finished && this.records.has(record.id)) this.app.nocturneEditor.scheduleVisualPages(record.id); });
    } else this.app.nocturneEditor.scheduleVisualPages(record.id);
  }

  visibility(record, visible) {
    const element = record.element, style = getComputedStyle(element), from = { opacity: style.opacity, transform: style.transform }, to = { opacity: visible ? 1 : 0, transform: visible ? 'translateY(0) scale(1)' : 'translateY(8px) scale(.98)' };
    Object.assign(element.style, to);
    return this.app.runMotion(element, [from, to], { channel: 'kw-window-presence', duration: visible ? 240 : 180, startFromCurrent: false });
  }

  reopen(record) {
    record.closeGeneration = (record.closeGeneration || 0) + 1; record.closing = false; record.element.inert = false; record.element.style.pointerEvents = ''; record.element.removeAttribute('aria-busy');
    this.position(record, { animate: true }); this.visibility(record, true);
  }

  reflow(view) { for (const record of this.records.values()) if (record.view === view) this.position(record); }

  bindGeometry(record) {
    const element = record.element, header = element.querySelector('.kw-window-header');
    const start = event => {
      if (event.button !== 0 || event.target.closest('button') || record.maximized) return;
      event.preventDefault(); event.stopPropagation(); const style = getComputedStyle(element), geometry = { x: parseFloat(style.left), y: parseFloat(style.top), width: parseFloat(style.width), height: parseFloat(style.height) }, x = event.clientX, y = event.clientY, edge = event.currentTarget.dataset.kwResize;
      element.__nocturneMotions?.get('kw-window-geometry')?.animation?.cancel(); record.geometry = { ...geometry }; this.position(record);
      const target = event.currentTarget; target.setPointerCapture(event.pointerId);
      const snapX = new ResizeMagnetAxis(), snapY = new ResizeMagnetAxis(); let frame, latest, cancelled = false, previous = performance.now();
      const draw = now => {
        frame = null; if (!latest) return;
        const dx = latest.clientX - x, dy = latest.clientY - y, dt = now - previous; previous = now;
        if (!edge) record.geometry = { ...geometry, x: geometry.x + dx, y: geometry.y + dy };
        else {
          let width = geometry.width + (edge.includes('e') ? dx : edge.includes('w') ? -dx : 0), height = geometry.height + (edge.includes('s') ? dy : edge.includes('n') ? -dy : 0);
          const targets = geometryTargets(new Map([...this.records.values()].filter(other => other !== record && other.view === record.view).map(other => [other.id, { parentId: null, worldX: other.element.offsetLeft, worldY: other.element.offsetTop, width: other.element.offsetWidth, height: other.element.offsetHeight }])), geometry, { align: record.view.board.align && !latest.altKey, magnet: record.view.board.magnet && !latest.altKey, gridSize: record.view.board.gridSize, resize: true, edge });
          if (/[ew]/.test(edge)) width = snapX.update(width, targets.x.filter(item => item.value >= 280), 1, dt);
          if (/[ns]/.test(edge)) height = snapY.update(height, targets.y.filter(item => item.value >= 240), 1, dt);
          width = Math.max(Math.min(300, record.view.root.clientWidth - 16), width); height = Math.max(220, height);
          record.geometry = { x: edge.includes('w') ? geometry.x + geometry.width - width : geometry.x, y: edge.includes('n') ? geometry.y + geometry.height - height : geometry.y, width, height };

        }
        this.position(record);
        if (edge && (snapX.pending || snapY.pending)) frame = visualFrames.request(draw);
      };
      const move = next => {
        latest = { clientX: next.clientX, clientY: next.clientY, altKey: next.altKey }; if (!frame) frame = visualFrames.request(draw);
      };
      const finish = () => {
        if (frame) { visualFrames.cancel(frame); draw(performance.now()); }
        visualFrames.cancel(frame); frame = null;
        if (edge && !cancelled) {
          const width = /[ew]/.test(edge) ? snapX.anchor ?? record.geometry.width : record.geometry.width, height = /[ns]/.test(edge) ? snapY.anchor ?? record.geometry.height : record.geometry.height;
          record.geometry = { ...record.geometry, x: record.geometry.x + (edge.includes('w') ? record.geometry.width - width : 0), y: record.geometry.y + (edge.includes('n') ? record.geometry.height - height : 0), width, height }; this.position(record, { animate: true, duration: 160 });
        }
        target.removeEventListener('pointermove', move); target.removeEventListener('pointerup', finish); target.removeEventListener('pointercancel', cancel); if (target.hasPointerCapture(event.pointerId)) target.releasePointerCapture(event.pointerId); this.persist(record.view);
      };
      const cancel = () => { cancelled = true; visualFrames.cancel(frame); frame = null; latest = null; record.geometry = geometry; this.position(record, { animate: true, duration: 160 }); finish(); };
      target.addEventListener('pointermove', move); target.addEventListener('pointerup', finish); target.addEventListener('pointercancel', cancel);
    };
    header.addEventListener('pointerdown', start); element.querySelectorAll('[data-kw-resize]').forEach(handle => handle.addEventListener('pointerdown', start));
  }

  persist(view) {
    view.board.windows = [...this.records.values()].filter(record => record.view === view).map(record => ({ id: record.id, nodeId: record.nodeId, ref: record.ref, geometry: record.geometry, maximized: !!record.maximized }));
    this.controller.repository.changed(view.board.id);
  }

  close(record) {
    if (record.closing) return record.closePromise;
    record.closing = true; const generation = record.closeGeneration = (record.closeGeneration || 0) + 1;
    record.element.inert = true; record.element.style.pointerEvents = 'none'; record.element.setAttribute('aria-busy', 'true');
    const operation = (async () => {
      try { await this.flush(record); }
      catch (error) { if (record.closeGeneration === generation) { record.closing = false; record.element.inert = false; record.element.style.pointerEvents = ''; record.element.removeAttribute('aria-busy'); this.app.toast(error.message); } return false; }
      if (!record.closing || record.closeGeneration !== generation || !record.element.isConnected) return false;
      const style = getComputedStyle(record.element), geometry = { left: style.left, top: style.top, width: style.width, height: style.height, borderRadius: style.borderRadius };
      record.element.__nocturneMotions?.get('kw-window-geometry')?.animation?.cancel(); Object.assign(record.element.style, geometry);
      const finished = await this.visibility(record, false).finished;
      if (!finished || !record.closing || record.closeGeneration !== generation) return false;
      clearTimeout(record.saveTimer); this.app.nocturneEditor.destroy(record.id); this.panes.delete(record.id); this.records.delete(record.id); record.element.remove();
      if (this.app.state.workspace.focusedPaneId === record.id) this.app.setFocusedPane(record.view.root.closest('.workspace-pane')?.dataset.paneId || 'primary');
      this.syncToolbar(); this.persist(record.view); this.controller.entities.refresh(); return true;
    })();
    record.closePromise = operation;
    operation.finally(() => { if (record.closePromise === operation) record.closePromise = null; });
    return operation;
  }

  async flushView(view) {
    await Promise.all([...this.opening.values()].filter(item => !view || item.view === view).map(item => item.operation));
    for (const record of this.records.values()) if (!view || record.view === view) {
      if (record.closing && await record.closePromise) continue;
      await this.flush(record);
    }
  }
  flushAll() { return this.flushView(); }
  restore(view) {
    const windows = structuredClone(view.board.windows || []);
    for (const saved of windows) {
      const node = view.board.nodes.find(node => node.id === saved.nodeId);
      if (node) void this.open(view, { ...node, ref: saved.ref }, { restoring: saved });
    }
  }
  detach(view, { save = true } = {}) {
    this.syncToolbar(null, { force: true });
    for (const record of [...this.records.values()]) if (record.view === view) {
      if (save && record.doc) { this.app.nocturneEditor.syncDocFromEditor(record.id); this.app.writeLiveDraft(record.doc.id, record.doc.loreId); void this.app.saveDocById(record.doc.id, { silent: true, loreId: record.doc.loreId }); }
      else if (save && record.pending) { void this.flush(record).catch(error => this.app.toast(error.message)); }
      clearTimeout(record.saveTimer); this.app.nocturneEditor.destroy(record.id); this.panes.delete(record.id); this.records.delete(record.id);
      record.element.remove();
    }
  }
}
