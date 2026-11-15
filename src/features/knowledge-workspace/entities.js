import { t } from '../../core/i18n.js';
import { docText, escapeHtml as esc, safeImageUrl } from '../../core/utils.js';

export const referenceKey = ref => JSON.stringify([ref.type, ref.worldId || '', ref.parentId || '', ref.id]);

export class WorkspaceEntities {
  constructor(app) {
    this.app = app; this.adapters = new Map();
    this.register('docs', { label: 'Документ', icon: 'bx-file', resolve: ref => app.state.docs.find(item => item.id === ref.id), title: item => item.title, preview: item => item.description || docText(item.ast), rich: true });
    for (const [type, label, icon] of [['characters', 'Персонаж', 'bx-user-pin'], ['locations', 'Локация', 'bx-map-alt'], ['notes', 'Запись', 'bx-note'], ['timeline', 'Событие', 'bx-git-commit'], ['subtimeline', 'Подсобытие', 'bx-git-branch'], ['rules', 'Правило мира', 'bx-list-check']]) {
      this.register(type, { label, icon, rich: type === 'notes', resolve: ref => {
        const world = this.world(ref.worldId);
        return type === 'subtimeline' ? world?.timeline?.find(item => item.id === ref.parentId)?.subEvents?.find(item => item.id === ref.id) : world?.[type]?.find((item, index) => String(item.id ?? index) === ref.id);
      }, title: item => typeof item === 'string' ? item : item.displayName || item.name || item.title || item.text, preview: item => typeof item === 'string' ? item : item.body || item.text || item.role || item.date });
    }
    this.register('world', { label: 'Произведение', icon: 'bx-book-bookmark', resolve: ref => this.world(ref.id), title: item => item.title, preview: item => item.description, children: ref => this.catalog().filter(item => item.ref.worldId === ref.id && !['world', 'book'].includes(item.ref.type)) });
    this.register('source-folder', { label: 'Папка рукописи', icon: 'bx-folder', resolve: ref => app.state.folders.find(item => item.id === ref.id), title: item => item.title || item.name, children: ref => this.catalog().filter(item => item.ref.type === 'docs' && this.resolve(item.ref)?.item.folderId === ref.id) });
    this.register('book', { label: 'Книга', icon: 'bx-book-open', resolve: ref => {
      const chapters = app.state.docs.filter(item => item.docType === 'book-chapter' && (item.loreId || 'world') === ref.worldId && item.workTitle === ref.id);
      return chapters.length ? { title: ref.id, description: `${chapters.length} · ${t('Главы')}` } : null;
    }, title: item => item.title, preview: item => item.description, children: ref => this.catalog().filter(item => item.ref.type === 'docs' && this.resolve(item.ref)?.item.docType === 'book-chapter' && this.resolve(item.ref).item.workTitle === ref.id && item.ref.worldId === ref.worldId) });
    this.register('floatingNotes', { label: 'Плавающая заметка', icon: 'bx-sticky-note', resolve: ref => app.state.floatingNotes.find(item => item.id === ref.id && !item.temporary), title: item => item.title, preview: item => item.body, plainField: 'body' });
    this.register('global-notes', { label: 'Общие заметки', icon: 'bx-notepad', resolve: () => ({ title: t('Общие заметки'), text: app.state.globalNotes }), title: item => item.title, preview: item => item.text, plainField: 'text' });
    this.register('document-notes', { label: 'Заметки документа', icon: 'bx-comment-detail', resolve: ref => app.state.docs.find(item => item.id === ref.id), title: item => `${t('Заметки')} · ${item.title}`, preview: item => item.notes, plainField: 'notes' });
    this.register('bookmark', { label: 'Закладка', icon: 'bx-bookmark', resolve: ref => {
      const owner = this.resolve(ref.owner)?.item;
      return owner?.bookmarks?.find(item => item.id === ref.id);
    }, title: item => item.title || item.label || item.name || item.quote || t('Закладка'), preview: item => item.quote || item.text || '' });
  }

  register(type, adapter) { this.adapters.set(type, adapter); }
  cardSize(ref) {
    if (ref?.type === 'docs') return { width: 260, height: 180 };
    if (ref?.type === 'timeline' || ref?.type === 'subtimeline') {
      const html = this.cardMarkup(ref); this.sizeCache ||= new Map(); if (this.sizeCache.has(html)) return this.sizeCache.get(html);
      const measure = document.createElement('div'); Object.assign(measure.style, { position: 'fixed', left: '-10000px', top: '0', visibility: 'hidden', width: '320px', pointerEvents: 'none' }); measure.innerHTML = html; document.body.append(measure);
      const size = { width: 320, height: Math.max(100, Math.ceil(measure.firstElementChild.getBoundingClientRect().height)) }; measure.remove(); if (this.sizeCache.size > 100) this.sizeCache.clear(); this.sizeCache.set(html, size); return size;
    }
    return ref?.type === 'locations' ? { width: 280, height: 140 } : { width: 220, height: 310 };
  }
  cardMarkup(ref, actions = '') {
    const value = this.resolve(ref), item = value?.item, app = this.app;
    if (item && ref.type === 'docs') {
      let preview = value.preview.trim(); if (preview.startsWith(item.title)) preview = preview.slice(item.title.length).trim();
      return `<div class="char-card knowledge-document-card">${actions}<header class="kw-document-head"><span><i class="bx ${value.icon}" aria-hidden="true"></i></span><small>${esc(value.label)}</small></header><h3>${esc(value.title)}</h3><p>${esc(preview.slice(0, 500) || t('Начните писать…'))}</p><footer>${esc(item.workTitle || this.world(ref.worldId)?.title || '')}</footer></div>`;
    }
    if (item && ref.type === 'characters') return app.characterCard(item, false, { actions });
    if (item && ref.type === 'locations') return app.locationCard(item, false, { actions });
    if (item && ref.type === 'notes') return app.noteCard(item, false, { actions });
    if (item && ['timeline', 'subtimeline'].includes(ref.type)) return app.timelineCard(item, { isLast: true, isSub: ref.type === 'subtimeline', parentId: ref.parentId || '', actions, world: this.world(ref.worldId) });
    return `<div class="char-card knowledge-material-card">${actions}<div class="char-img"><i class="bx ${esc(value?.icon || 'bx-link')}"></i></div><div class="char-info"><h3>${esc(value?.title || t('Материал недоступен'))}</h3><p>${esc(value?.preview || '')}</p></div></div>`;
  }
  miniature(node) {
    const value = node.ref && this.resolve(node.ref), image = safeImageUrl(value?.item?.image);
    const icon = value?.item?.icon || value?.icon || (node.kind === 'folder' ? 'bx-folder' : node.kind === 'text' ? 'bx-text' : 'bx-collection');
    return `<div class="kw-mini-card" data-kw-mini="${esc(node.id)}"><div class="kw-mini-visual">${image ? `<img src="${esc(image)}" alt="">` : `<i class="bx ${esc(icon)}"></i>`}</div><strong>${esc(value?.title || node.title || node.text || t('Текст'))}</strong></div>`;
  }
  canRename(ref) { return ['docs', 'document-notes', 'floatingNotes', 'source-folder', 'notes', 'locations', 'characters', 'timeline', 'subtimeline', 'world', 'rules'].includes(ref?.type); }
  world(id) { return !id || id === (this.app.state.activeLoreId || 'world') ? this.app.state.lore : this.app.loreById?.get(id); }
  resolve(ref) {
    if (!ref) return null;
    const adapter = this.adapters.get(ref.type), item = adapter?.resolve(ref);
    const world = ref.worldId && this.world(ref.worldId);
    if (!item || item.locked || item.protectedStore || world?.locked) return null;
    return { adapter, item, title: String(adapter.title(item) || t('Без названия')), preview: String(adapter.preview?.(item) || ''), label: t(ref.type === 'docs' && item.docType === 'book-chapter' ? 'Глава книги' : adapter.label), icon: ref.type === 'docs' && item.docType === 'book-chapter' ? 'bx-book-open' : adapter.icon };
  }

  catalog() {
    const output = [], books = new Set(), app = this.app;
    const add = ref => { const value = this.resolve(ref); if (value) output.push({ ref, ...value }); };
    for (const doc of app.state.docs) {
      const ref = { type: 'docs', id: doc.id, worldId: doc.loreId || 'world' }; add(ref);
      add({ type: 'document-notes', id: doc.id, worldId: ref.worldId });
      for (const bookmark of doc.bookmarks || []) add({ type: 'bookmark', id: bookmark.id, owner: ref });
      if (doc.docType === 'book-chapter' && doc.workTitle && !books.has(`${ref.worldId}\0${doc.workTitle}`)) { books.add(`${ref.worldId}\0${doc.workTitle}`); add({ type: 'book', id: doc.workTitle, worldId: ref.worldId }); }
    }
    const worlds = new Map(app.loreById || []); worlds.set(app.state.activeLoreId || 'world', app.state.lore);
    for (const [worldId, world] of worlds) {
      if (world.locked) continue;
      add({ type: 'world', id: worldId, worldId });
      for (const type of ['characters', 'locations', 'notes', 'timeline', 'rules']) for (const [index, item] of (world[type] || []).entries()) {
        const ref = { type, id: String(item.id ?? index), worldId }; add(ref);
        for (const bookmark of item.bookmarks || []) add({ type: 'bookmark', id: bookmark.id, owner: ref });
        if (type === 'timeline') for (const sub of item.subEvents || []) add({ type: 'subtimeline', id: sub.id, parentId: item.id, worldId });
      }
    }
    for (const item of app.state.folders) add({ type: 'source-folder', id: item.id });
    for (const item of app.state.floatingNotes) if (!item.temporary) add({ type: 'floatingNotes', id: item.id });
    add({ type: 'global-notes', id: 'global-notes' });
    return output;
  }

  async rename(ref, title) {
    const resolved = this.resolve(ref), app = this.app;
    if (!resolved) throw new Error(t('Материал недоступен.'));
    const { item } = resolved;
    if (ref.type === 'docs' || ref.type === 'document-notes') {
      item.title = title; item.updatedAt = Date.now();
      if (!await app.saveDocById(item.id, { silent: true })) throw new Error(t('Ошибка сохранения.'));
    } else if (ref.type === 'floatingNotes') {
      item.title = title; item.updatedAt = Date.now(); await app.db.put('floatingNotes', { ...item, forceVisible: false });
    } else if (ref.type === 'source-folder') {
      item.title = title; item.name = title; await app.db.put('folders', item);
    } else if (['notes', 'locations', 'characters', 'timeline', 'subtimeline', 'world', 'rules'].includes(ref.type)) {
      const world = this.world(ref.worldId), baseline = structuredClone(app.loreById.get(ref.worldId));
      if (ref.type === 'notes') {
        const doc = app.getNoteDoc(ref.id, ref.worldId); doc.title = title; item.title = title; doc.updatedAt = Date.now();
        if (!await app.saveDocById(ref.id, { silent: true, loreId: ref.worldId })) throw new Error(t('Ошибка сохранения.'));
      } else {
        if (ref.type === 'characters') { item.aliases = [...new Set([...(item.aliases || []), item.displayName || item.name].filter(Boolean))]; item.firstName = title; item.lastName = ''; item.displayName = title; item.name = title; }
        else if (ref.type === 'locations') { item.name = title; item.displayName = title; }
        else if (ref.type === 'rules') {
          const index = world.rules.findIndex((rule, index) => String(rule.id ?? index) === ref.id);
          if (typeof item === 'string') world.rules[index] = { id: ref.id, text: title }; else item.text = title;
        } else item.title = title;
        await app.saveLoreWorld(world, ref.worldId, {}, baseline);
      }
    } else throw new Error(t('Название этого материала задаётся в исходном объекте.'));
    this.refresh();
  }

  refresh() {
    const app = this.app;
    app.renderDocs(); app.renderNotes(); app.updateElectronTitlebarTitle();
    app.knowledgeWorkspace?.refresh();
    if (!app.knowledgeWorkspace?.external) {
      for (const paneId of ['primary', 'secondary']) {
        const pane = app.getPane(paneId);
        if (!['kb-tab', 'character-detail', 'location-detail', 'note-detail'].includes(pane?.type)) continue;
        const element = document.querySelector(`#workspace-stage > [data-pane-id="${paneId}"]`);
        if (element) element.__paneConfig = null;
        app.renderWorkspacePane(paneId);
      }
      app.setupKbDragDrop();
      if (document.querySelector('#kb-modal.active')) app.renderKb();
    }
  }
}
