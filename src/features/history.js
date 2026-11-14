import { t, ui, msg, localizedLabels, getLocaleName, formatCount } from '../core/i18n.js';
import { blockText, buildSummary, countWords, docText, escapeHtml, normalizeHtml, uid } from '../core/utils.js';
import { legacyAstToHtml, tiptapJsonToLegacyAst, plainTextFromTiptapJson } from '../editor/document-adapter.js';
import { diffText, textChange } from './manuscript-search.js';
import { closeHistory } from '../vendor/tiptap/nocturne-tiptap.bundle.js';
import { bookmarkPluginKey } from '../editor/bookmark-plugin.js';
import { editorIndex, mapBookmarks } from './bookmark-model.js';
import { mergeLoreWorld } from '../core/lore-merge.js';

const labels = localizedLabels({ manual: 'Ручная версия', timer: 'По времени работы', growth: 'Рост текста', 'large-edit': 'Перед большой правкой', 'before-restore': 'Перед восстановлением' });
const sentences = text => (text.match(/[.!?…]+(?:\s|$)/gu) || []).length;

export class HistoryController {
  constructor(app) {
    this.app = app;
    this.work = Promise.resolve();
    this.activity = new Map();
    this.growth = new Map();
    this.notified = new Set();
    this.suppressed = new Set();
    this.filters = new Map();
  }

  start() {
    if (this.timer) clearInterval(this.timer);
    this.timer = setInterval(() => this.tick(), 1000);
    if (!this.bound) { this.bound = true; document.addEventListener('input', () => { this.lastInputAt = Date.now(); }); }
  }

  async records(docId) {
    return (await this.app.db.getAll('snapshots')).filter(item => item.docId === docId).sort((a, b) => Number(b.createdAt) - Number(a.createdAt));
  }

  versionTitle(item) { return item.name || (item.reason === 'manual' ? t('Ручная версия') : new Date(item.createdAt).toLocaleString(getLocaleName())); }

  async makeSnapshot(doc, options = {}) {
    const previous = (await this.records(doc.id)).find(item => !item.locked);
    const text = docText(doc.ast), delta = diffText(previous ? docText(previous.ast) : '', text);
    return {
      id: uid('snap'), docId: doc.id, title: doc.title, name: options.name || '', reason: options.reason || 'manual',
      ...(doc.isNoteDoc ? { isNoteDoc: true, loreId: doc.loreId } : {}),
      pinned: options.reason === 'manual', createdAt: Date.now(), ast: structuredClone(doc.ast), pmJson: structuredClone(doc.pmJson),
      ...(this.app.state.settings.bookmarkSnapshots || options.reason === 'before-restore' ? {
        bookmarks: structuredClone(doc.bookmarks || []), fieldBookmarks: structuredClone(doc.fieldBookmarks || {}), globalBookmarks: structuredClone(this.app.state.globalBookmarks || []),
      } : {}),
      notes: doc.notes || '', globalNotes: this.app.state.globalNotes || '',
      summary: buildSummary(doc.ast), wordCount: countWords(text), addedChars: delta.added, removedChars: delta.removed, approximateDelta: delta.approximate,
    };
  }

  capture(doc = this.app.getFocusedDoc(), options = {}) {
    if (!doc || doc.locked || this.app.resettingData || this.app.deletedDocIds?.has(doc.id)) return Promise.resolve(null);
    const captured = structuredClone(doc);
    const operation = this.work.catch(() => {}).then(async () => {
      if (this.app.deletedDocIds?.has(captured.id) || this.app.resettingData) return null;
      const snapshot = await this.makeSnapshot(captured, options);
      await this.app.db.put('snapshots', snapshot);
      await this.prune(captured.id);
      await this.checkSize(captured.id);
      return snapshot;
    });
    this.work = operation;
    return operation;
  }

  async prune(docId) {
    const keep = this.app.state.settings.historyTimerKeep;
    const old = (await this.records(docId)).filter(item => item.reason === 'timer' && !item.pinned && !item.locked).slice(keep);
    if (old.length) await this.app.db.atomicWrite({}, { deletes: { snapshots: old.map(item => item.id) } });
  }

  observe(doc, transaction, now = Date.now()) {
    if (!transaction?.docChanged || this.suppressed.has(doc.id) || doc.locked || this.app.resettingData) return;
    const settings = this.app.state.settings;
    const active = this.activity.get(doc.id) || { last: now, tick: now, elapsed: 0 };
    active.last = now; this.activity.set(doc.id, active);
    if (!settings.timeMachine) return;
    const before = transaction.before.textBetween(0, transaction.before.content.size, '\n\n');
    const after = transaction.doc.textBetween(0, transaction.doc.content.size, '\n\n');
    const delta = textChange(before, after);
    const large = [delta.added, delta.removed].some(part => part.length >= settings.historyBulkChars || sentences(part) >= settings.historyBulkSentences);
    if (settings.historyAutoLargeEdit && large) {
      const pmJson = transaction.before.toJSON();
      this.capture({ ...doc, ast: tiptapJsonToLegacyAst(pmJson), pmJson }, { reason: 'large-edit' }).catch(error => this.backgroundError(error));
    }
    const step = settings.historyGrowthPages * settings.historyPageChars;
    const last = this.growth.get(doc.id) ?? Math.floor(before.length / step) * step;
    if (settings.historyAutoGrowth && after.length >= last + step) {
      this.growth.set(doc.id, Math.floor(after.length / step) * step);
      const pmJson = transaction.doc.toJSON();
      this.capture({ ...doc, ast: tiptapJsonToLegacyAst(pmJson), pmJson }, { reason: 'growth' }).catch(error => this.backgroundError(error));
    }
  }

  tick(now = Date.now()) {
    const app = this.app, settings = app.state.settings;
    const doc = app.getFocusedDoc(), editor = app.nocturneEditor?.getByDocId(doc?.id);
    for (const [id, active] of this.activity) {
      const delta = Math.max(0, Math.min(1500, now - active.tick)); active.tick = now;
      if (!settings.timeMachine || !settings.historyAutoTimer || doc?.id !== id || document.visibilityState !== 'visible' || !document.hasFocus() || !editor?.isFocused || now - active.last > settings.historyIdleSeconds * 1000) continue;
      active.elapsed += delta;
      if (active.elapsed >= settings.historyTimerMinutes * 60_000 && !active.pending) {
        active.pending = true;
        app.nocturneEditor.syncDocFromEditorByDocId(id);
        this.capture(doc, { reason: 'timer' }).then(snapshot => { if (snapshot) active.elapsed = 0; }).catch(error => this.backgroundError(error)).finally(() => { active.pending = false; });
      }
    }
    if (this.pendingNotice && now - Math.max(this.lastInputAt || 0, this.activity.get(doc?.id)?.last || 0) > 1800 && !app.isComposing && !document.querySelector('.modal-overlay.active, .kb-modal.active, .command-palette-overlay.active') && document.visibilityState === 'visible') this.showSizeNotice();
  }

  backgroundError(error) {
    if (Date.now() - (this.lastError || 0) < 30_000) return;
    this.lastError = Date.now();
    this.app.toast(msg`Не удалось сохранить версию: ${error.message}`);
  }

  async checkSize(docId) {
    const records = (await this.app.db.getAllRaw('snapshots')).filter(item => item.docId === docId);
    const bytes = new TextEncoder().encode(JSON.stringify(records)).length;
    if (bytes <= this.app.state.settings.historyLimitMB * 1024 * 1024) { this.notified.delete(docId); return; }
    if (!this.notified.has(docId)) this.pendingNotice = { docId, bytes };
  }

  showSizeNotice() {
    const { docId, bytes } = this.pendingNotice; this.pendingNotice = null; this.notified.add(docId);
    const doc = this.app.resolveDocument(docId); if (!doc) return;
    const overlay = document.getElementById('form-overlay');
    this.app.presentFormModal(ui`<div class="form-modal utility-modal history-limit-modal"><div class="workflow-symbol"><i class="bx bx-history"></i></div><h2>История стала объёмной</h2><p>У главы «${escapeHtml(doc.title)}» сохранено ${(bytes / 1024 / 1024).toFixed(1)} МБ версий. Установленный лимит — ${this.app.state.settings.historyLimitMB} МБ. Все версии остаются на месте.</p><div class="form-actions"><button class="pill-btn" data-history-dismiss>Позже</button><button class="pill-btn ai-btn" data-history-manage>Открыть историю</button><button class="pill-btn" data-history-settings>Изменить лимит</button></div></div>`);
    overlay.querySelector('[data-history-dismiss]').onclick = () => overlay.classList.remove('active');
    overlay.querySelector('[data-history-manage]').onclick = () => this.open(docId);
    overlay.querySelector('[data-history-settings]').onclick = () => { overlay.classList.remove('active'); this.app.openSettingsTab('history'); };
  }

  manual() {
    const doc = this.app.getFocusedDoc();
    if (!doc || doc.locked) { this.app.toast(t('Откройте главу, чтобы сохранить версию.')); return; }
    const overlay = document.getElementById('form-overlay');
    this.app.presentFormModal(ui`<div class="form-modal utility-modal"><form novalidate><div class="modal-head-row"><div><h2>Сохранить версию</h2><p>${escapeHtml(doc.title)} · ручные версии хранятся до удаления</p></div><button type="button" class="btn-icon" data-close-form aria-label="Закрыть"><i class="bx bx-x"></i></button></div><label class="form-field"><span>Название версии</span><input class="form-control" name="versionName" maxlength="160" placeholder="Например, до правки финала" aria-required="true" aria-describedby="history-name-error" autofocus></label><p class="form-error" id="history-name-error" role="alert"></p><div class="form-actions"><button class="pill-btn" type="button" data-close-form>Отмена</button><button class="pill-btn ai-btn" type="submit"><i class="bx bx-camera"></i> Сохранить версию</button></div></form></div>`);
    overlay.querySelectorAll('[data-close-form]').forEach(button => { button.onclick = () => overlay.classList.remove('active'); });
    overlay.querySelector('form').onsubmit = async event => {
      event.preventDefault(); const button = event.target.querySelector('[type="submit"]');
      try {
        const input = event.target.elements.versionName;
        if (!input.value.trim()) { input.setAttribute('aria-invalid', 'true'); overlay.querySelector('#history-name-error').textContent = t('Назовите версию, чтобы легко найти её в истории.'); input.focus(); return; }
        input.removeAttribute('aria-invalid');
        await this.app.runSurfaceAction(button, t('Сохраняем…'), async () => {
          if (!await this.app.createSnapshot(false, { doc, name: event.target.elements.versionName.value.trim() })) throw new Error(t('Сначала нужно успешно сохранить главу.'));
          overlay.classList.remove('active'); this.app.toast(t('Именованная версия сохранена.'));
        });
      } catch (error) { this.app.toast(error.message); }
    };
  }

  async open(docId = this.app.getFocusedDoc()?.id, selectedId = null, mode = this.app.state.settings.historyOpenMode) {
    const doc = this.app.resolveDocument(docId);
    if (!doc || doc.locked) { this.app.toast(t('Откройте доступную главу для просмотра истории.')); return; }
    const existing = document.querySelector('.modal-overlay.active .history-modal');
    if (!existing || this.fragmentTarget?.docId !== docId) {
      this.app.nocturneEditor.syncDocFromEditorByDocId(docId);
      const editor = this.app.nocturneEditor.getByDocId(docId);
      this.fragmentTarget = editor ? { docId, loreId: doc.isNoteDoc ? doc.loreId : null, editor, from: editor.state.selection.from, to: editor.state.selection.to, content: JSON.stringify(editor.getJSON()) } : null;
    }
    const revision = this.viewRevision = (this.viewRevision || 0) + 1;
    const records = await this.records(docId);
    if (revision !== this.viewRevision) return;
    const selected = records.find(item => item.id === selectedId && !item.locked);
    const choices = this.restoreChoice?.id === selectedId ? this.restoreChoice.fields : {};
    const overlay = document.getElementById('form-overlay'), settings = this.app.state.settings;
    const currentText = docText(doc.ast), savedText = selected ? docText(selected.ast) : '';
    const change = diffText(savedText, currentText);
    const preview = (record, side = '') => this.documentPreview(record, side ? change.segments : [], side);
    this.app.presentFormModal(ui`<div class="form-modal utility-modal history-modal"><div class="modal-head-row"><div><span class="workflow-eyebrow">История и восстановление</span><h2>${escapeHtml(doc.title)}</h2><p>Просматривайте версии перед заменой текста. Текущий вариант будет сохранён.</p></div><button class="btn-icon" data-close-form aria-label="Закрыть"><i class="bx bx-x"></i></button></div>
      <div class="workflow-toolbar"><button class="pill-btn ai-btn" data-history-save><i class="bx bx-camera"></i> Сохранить версию</button><button class="pill-btn" data-history-settings><i class="bx bx-slider-alt"></i> Настройки</button>${doc.historyUndoId ? ui('<button class="pill-btn" data-history-undo><i class="bx bx-undo"></i> Отменить восстановление</button>') : ''}</div>
      <div class="history-layout"><div class="history-library" data-surface-key="history-library"><label class="history-search"><span class="sr-only">Поиск по названию и тексту версий</span><input class="form-control" type="search" data-history-search placeholder="Поиск по названию и тексту версий" value="${escapeHtml(this.filters.get(docId)?.query || '')}"></label><div class="history-filters knowledge-search-scope workflow-choice">${[['all', t('Все')], ['manual', t('Ручные')], ['automatic', t('Автоматические')], ['pinned', t('Закреплённые')]].map(([value, label]) => `<button class="context-chip ${(this.filters.get(docId)?.type || 'all') === value ? 'active' : ''}" aria-pressed="${(this.filters.get(docId)?.type || 'all') === value}" data-history-filter="${value}">${label}</button>`).join('')}</div><div class="history-versions utility-list" data-surface-key="history-versions">${this.versionList(records, docId, selectedId)}</div></div>
      <section class="history-preview" data-surface-key="history-preview">${selected ? ui`<div class="history-preview-scroll" data-surface-key="history-preview-scroll"><div class="workflow-toolbar history-view-modes knowledge-search-scope workflow-choice">${[['text', t('Текст')], ['compare', t('Сравнить')], ['copy', t('Копия главы')]].map(([value, label]) => `<button class="context-chip ${mode === value ? 'active' : ''}" aria-pressed="${mode === value}" data-history-mode="${value}">${label}</button>`).join('')}</div><h3>${escapeHtml(this.versionTitle(selected) || t('Сохранённая версия'))}</h3>
      <div class="history-document-view" data-surface-key="history-document-view" data-history-view="${escapeHtml(selected.id)}:${mode}">${mode === 'compare' ? ui`<div class="history-change-summary"><span class="history-change-removed">−${change.removed} знаков в текущем тексте</span><span class="history-change-added">+${change.added} новых знаков</span></div><div class="history-compare"><section data-history-fragment-source><h4>Сохранённая версия</h4>${preview(selected, 'saved')}</section><section><h4>Текущий текст</h4>${preview(doc, 'current')}</section></div><div class="history-fragment-tools"><p class="form-helper">Выделите фрагмент сохранённой версии: он заменит выделение в редакторе или вставится на место курсора.</p><button class="pill-btn" data-history-fragment disabled>Восстановить фрагмент</button></div>` : preview(selected)}</div>
      ${mode !== 'copy' ? this.restoreFlow(selected) : ''}
      ${mode === 'copy' ? ui('<p class="workflow-note">Откроем отдельную главу с текстом и заметками этой версии. Исходная глава останется на месте.</p>') : ui`<fieldset class="history-restore-options"><legend>Что восстановить</legend>${[['text', t('Текст главы'), true], ['notes', t('Заметки главы'), settings.historyRestoreNotes], ['bookmarks', t('Закладки главы'), settings.historyRestoreBookmarks && !!selected.bookmarks], ['globalNotes', t('Общие заметки всего проекта'), false]].map(([key, label, checked]) => `<label class="nocturne-check"><input type="checkbox" name="restore-${key}" ${(choices[key] ?? checked) ? 'checked' : ''} ${key === 'bookmarks' && !selected.bookmarks ? 'disabled' : ''}><span class="check-mark"></span><span>${label}</span></label>`).join('')}</fieldset>`}
      </div><div class="form-actions"><button class="pill-btn" data-history-rename><i class="bx bx-pencil"></i> Назвать</button><button class="pill-btn" data-history-pin>${selected.pinned ? t('Открепить') : t('Закрепить')}</button><button class="btn-icon danger-btn" data-history-delete aria-label="Удалить версию"><i class="bx bx-trash"></i></button><button class="pill-btn ai-btn" data-history-apply>${mode === 'copy' ? t('Открыть копию') : t('Восстановить выбранное')}</button></div>` : ui('<div class="history-no-selection"><i class="bx bx-time-five"></i><h3>Выберите версию</h3><p>Сначала покажем сохранённый текст.</p></div>')}</section></div></div>`);
    overlay.querySelector('[data-close-form]').onclick = () => overlay.classList.remove('active');
    overlay.querySelector('[data-history-save]').onclick = () => this.manual();
    overlay.querySelector('[data-history-settings]').onclick = () => { overlay.classList.remove('active'); this.app.openSettingsTab('history'); };
    overlay.querySelector('[data-history-undo]')?.addEventListener('click', () => this.undo(doc.id).then(() => this.open(doc.id)).catch(error => this.app.toast(error.message)));
    const bindVersions = () => overlay.querySelectorAll('[data-history-preview]').forEach(button => { button.onclick = async () => {
      overlay.querySelector('[data-history-search]')?.blur();
      await this.open(doc.id, button.dataset.historyPreview, mode);
      if (this.app.isMobileLayout()) {
        const modal = overlay.querySelector('.history-modal'), preview = overlay.querySelector('.history-preview');
        if (modal && preview) {
          preview.querySelector('[data-history-mode].active')?.focus({ preventScroll: true });
          modal.scrollTo({ top: modal.scrollTop + preview.getBoundingClientRect().top - modal.getBoundingClientRect().top - 16, behavior: this.app.shouldReduceSurfaceMotion() ? 'instant' : 'smooth' });
        }
      }
    }; });
    bindVersions();
    const filterList = () => {
      this.app.updateSurfaceHTML(overlay.querySelector('.history-versions'), this.versionList(records, docId, selectedId));
      bindVersions();
    };
    overlay.querySelector('[data-history-search]').oninput = event => {
      this.filters.set(docId, { ...this.filters.get(docId), query: event.target.value }); filterList();
    };
    overlay.querySelectorAll('[data-history-filter]').forEach(button => { button.onclick = () => {
      this.filters.set(docId, { ...this.filters.get(docId), type: button.dataset.historyFilter });
      overlay.querySelectorAll('[data-history-filter]').forEach(item => { const active = item === button; item.classList.toggle('active', active); item.setAttribute('aria-pressed', String(active)); });
      filterList();
    }; });
    overlay.querySelectorAll('[data-history-mode]').forEach(button => { button.onclick = () => { if (mode !== button.dataset.historyMode) this.open(doc.id, selected.id, button.dataset.historyMode); }; });
    this.fragmentObserver?.abort();
    if (!selected) return;
    this.bindFragment(overlay, selected, mode);
    overlay.querySelectorAll('[name^="restore-"]').forEach(input => { input.onchange = () => {
      this.restoreChoice = { id: selected.id, fields: Object.fromEntries([...overlay.querySelectorAll('[name^="restore-"]')].map(field => [field.name.slice(8), field.checked])) };
    }; });
    overlay.querySelector('[data-history-pin]').onclick = async () => { try { await this.app.db.put('snapshots', { ...selected, pinned: !selected.pinned }); await this.open(doc.id, selected.id, mode); } catch (error) { this.app.toast(error.message); } };
    overlay.querySelector('[data-history-rename]').onclick = () => this.editVersion(selected, mode);
    overlay.querySelector('[data-history-delete]').onclick = () => this.deleteVersion(selected);
    overlay.querySelector('[data-history-apply]').onclick = async event => {
      try { await this.app.runSurfaceAction(event.currentTarget, mode === 'copy' ? t('Открываем копию…') : t('Восстанавливаем…'), async () => {
        if (mode === 'copy') { await this.copy(selected); overlay.classList.remove('active'); }
        else { const fields = Object.fromEntries(['text', 'notes', 'bookmarks', 'globalNotes'].map(key => [key, !!overlay.querySelector(`[name="restore-${key}"]`)?.checked])); await this.restore(selected.id, fields, { onProgress: phase => this.showRestoreProgress(phase) }); await this.open(doc.id, selected.id, mode); this.app.toast(t('Версия восстановлена. Прежний вариант сохранён в истории.')); }
      }); } catch (error) { this.showRestoreProgress('error'); this.app.toast(error.message); }
    };
  }

  versionList(records, docId, selectedId) {
    const { query = '', type = 'all' } = this.filters.get(docId) || {};
    const normalize = value => String(value).normalize('NFKC').toLocaleLowerCase().replace(/ё/g, 'е');
    const terms = normalize(query).trim().split(/\s+/u).filter(Boolean);
    const shown = records.filter(item => (type === 'all' || type === 'pinned' && item.pinned || type === 'manual' && item.reason === 'manual' || type === 'automatic' && item.reason !== 'manual') && (!terms.length || !item.locked && terms.every(term => normalize(`${this.versionTitle(item)} ${docText(item.ast)}`).includes(term))));
    return shown.map(item => ui`<div class="history-version ${item.id === selectedId ? 'active' : ''}" data-surface-key="history-${escapeHtml(item.id)}"><button class="history-item" data-history-preview="${escapeHtml(item.id)}" ${item.locked ? 'disabled' : ''}><strong>${escapeHtml(this.versionTitle(item) || t('Версия'))}</strong><span>${new Date(item.createdAt).toLocaleString(getLocaleName())}</span><small>${escapeHtml(labels[item.reason] || '')} · ${formatCount(item.wordCount ?? countWords(docText(item.ast)), 'words')} · ${item.approximateDelta ? '&asymp;' : ''}+${item.addedChars || 0} / −${item.removedChars || 0} знаков${item.pinned ? t(' · закреплена') : ''}</small></button></div>`).join('') || this.app.emptyStateMarkup('bx-history', records.length ? t('Версии не найдены') : t('История пока пуста'), records.length ? t('Измените запрос или фильтр.') : t('Ручная версия сохраняет важный этап. Автоматические версии появятся во время работы.'));
  }

  bindFragment(overlay, snapshot, mode) {
    this.fragmentObserver?.abort();
    this.fragmentObserver = new AbortController();
    if (mode !== 'compare') return;
    const button = overlay.querySelector('[data-history-fragment]'), source = overlay.querySelector('[data-history-fragment-source] .history-paper-content');
    let html = '';
    document.addEventListener('selectionchange', () => {
      if (!button.isConnected || !overlay.classList.contains('active')) { this.fragmentObserver.abort(); return; }
      const selection = window.getSelection();
      if (!selection?.rangeCount || selection.isCollapsed) return;
      const range = selection.getRangeAt(0);
      if (!source.contains(range.startContainer) || !source.contains(range.endContainer)) return;
      const fragment = document.createElement('div'); fragment.append(range.cloneContents());
      fragment.querySelectorAll('del, ins').forEach(mark => mark.replaceWith(...mark.childNodes));
      html = fragment.textContent.trim() ? fragment.innerHTML : '';
      button.disabled = !html || !this.fragmentTarget;
    }, { signal: this.fragmentObserver.signal });
    button.onpointerdown = event => event.preventDefault();
    button.onclick = async () => {
      try {
        const restored = await this.app.runSurfaceAction(button, t('Восстанавливаем…'), () => this.restoreFragment(html));
        await this.open(snapshot.docId, snapshot.id, mode);
        if (restored) this.app.toast(t('Фрагмент восстановлен. Прежний вариант сохранён в истории.'));
      } catch (error) { this.app.toast(error.message); }
    };
  }

  async restoreFragment(html) {
    const target = this.fragmentTarget, editor = target?.editor;
    const doc = target && this.app.resolveDocument(target.docId, target.loreId);
    const valid = () => doc && !doc.locked && editor && !editor.isDestroyed && this.app.nocturneEditor.getByDocId(doc.id) === editor && JSON.stringify(editor.getJSON()) === target.content;
    if (!html || !valid()) throw new Error(t('Текст изменился. Закройте историю, выберите место вставки и откройте сравнение снова.'));
    let transaction;
    editor.chain().setTextSelection({ from: target.from, to: target.to }).insertContent(html).command(({ tr }) => { transaction = tr; tr.setMeta('preventDispatch', true); return true; }).run();
    if (!transaction?.docChanged) return false;
    const projection = mapBookmarks(bookmarkPluginKey.getState(editor.state) || [], transaction.mapping, editorIndex(transaction.doc), this.app.state.settings);
    if (projection.deleted.length && this.app.state.settings.bookmarkConfirmTextDeletion && this.app.state.settings.bookmarkDeletedText === 'delete' && !await this.app.bookmarks.confirmTextDeletion(projection.deleted)) return false;
    await this.work;
    if (!await this.app.saveDocById(doc.id, { silent: true })) throw new Error(t('Сначала нужно успешно сохранить главу.'));
    const safety = await this.makeSnapshot(doc, { reason: 'before-restore' });
    safety.restoreFields = { text: true, bookmarks: true };
    await this.app.db.put('snapshots', safety);
    if (!valid()) throw new Error(t('Текст изменился. Закройте историю, выберите место вставки и откройте сравнение снова.'));
    this.suppressed.add(doc.id);
    try {
      editor.view.dispatch(closeHistory(transaction.setMeta('preventDispatch', false).setMeta('bookmarkDeletionApproved', true).setMeta('addToHistory', true)));
      editor.view.dispatch(closeHistory(editor.state.tr));
      this.app.nocturneEditor.syncDocFromEditorByDocId(doc.id);
      doc.historyUndoId = safety.id;
      if (!await this.app.saveDocById(doc.id, { silent: true })) throw new Error(t('Не удалось сохранить фрагмент. Прежний вариант доступен в истории.'));
      this.fragmentTarget = { ...target, from: editor.state.selection.from, to: editor.state.selection.to, content: JSON.stringify(editor.getJSON()) };
      return true;
    } finally { this.suppressed.delete(doc.id); }
  }

  documentPreview(record, segments = [], side = '') {
    const blocks = (record.ast?.blocks || []).map(block => ({ ...block, align: ['left', 'center', 'right', 'justify'].includes(block.align) ? block.align : 'left', html: normalizeHtml(block.html || '<br>') }));
    const container = document.createElement('div'); container.innerHTML = legacyAstToHtml({ blocks });
    if (side) {
      let cursor = 0;
      const ranges = [];
      for (const part of segments) {
        if (part.type === (side === 'saved' ? 'added' : 'removed')) continue;
        if (part.type !== 'equal') ranges.push({ start: cursor, end: cursor + part.text.length });
        cursor += part.text.length;
      }
      let offset = 0;
      [...container.children].forEach((element, index) => {
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT), nodes = [];
        while (walker.nextNode()) nodes.push(walker.currentNode);
        let local = offset;
        for (const node of nodes) {
          const text = node.nodeValue, fragment = document.createDocumentFragment(); let used = 0;
          for (const range of ranges) {
            const from = Math.max(0, range.start - local), to = Math.min(text.length, range.end - local);
            if (to <= from) continue;
            fragment.append(document.createTextNode(text.slice(used, from)));
            const mark = document.createElement(side === 'saved' ? 'del' : 'ins'); mark.textContent = text.slice(from, to); fragment.append(mark); used = to;
          }
          if (used) { fragment.append(document.createTextNode(text.slice(used))); node.replaceWith(fragment); }
          local += text.length;
        }
        offset += blockText(blocks[index]).length + 2;
      });
    }
    return ui`<div class="history-paper-scroll"><article class="history-paper"><div class="history-paper-caption"><i class="bx bx-file"></i><span>${formatCount(countWords(docText(record.ast)), 'words')} · предпросмотр главы</span></div><div class="history-paper-content">${container.innerHTML}</div></article></div>`;
  }

  restoreFlow(snapshot) {
    const complete = this.lastRestore?.id === snapshot.id;
    return `<div class="history-restore-flow" data-history-restore-flow data-phase="${complete ? 'complete' : 'preview'}"><div class="history-flow-steps">${[['current', 'bx-file', t('Текущая глава')], ['safety', 'bx-shield-quarter', t('Сохраним прежнюю')], ['version', 'bx-history', t('Вернём выбранное')]].map(([id, icon, label]) => `<div class="history-flow-step ${complete ? 'complete' : ''}" data-restore-step="${id}"><span class="history-flow-icon"><i class="bx ${icon}"></i></span><span>${label}</span></div>`).join('')}</div><p data-restore-status role="status">${complete ? t('Готово. Прежний вариант сохранён — восстановление можно отменить.') : t('Сначала сохраним текущую главу. После восстановления доступна отмена.')}</p></div>`;
  }

  showRestoreProgress(phase) {
    const flow = document.querySelector('[data-history-restore-flow]'); if (!flow) return;
    flow.dataset.phase = phase;
    if (phase === 'saving') {
      const scroller = flow.closest('.history-preview-scroll');
      if (scroller) {
        const bounds = scroller.getBoundingClientRect(), rect = flow.getBoundingClientRect();
        scroller.scrollTo({ top: scroller.scrollTop + rect.top - bounds.top - Math.max(0, (scroller.clientHeight - rect.height) / 2), behavior: this.app.shouldReduceSurfaceMotion() ? 'instant' : 'smooth' });
      }
    }
    const index = { saving: 0, restoring: 1, complete: 3, error: -1 }[phase];
    [...flow.querySelectorAll('[data-restore-step]')].forEach((step, position) => { step.classList.toggle('complete', position < index); step.classList.toggle('active', position === index); });
    flow.querySelector('[data-restore-status]').textContent = { saving: t('Сохраняем текущую главу…'), restoring: t('Сохраняем прежний вариант и восстанавливаем выбранное…'), complete: t('Готово. Прежний вариант сохранён — доступна отмена.'), error: t('Восстановление не завершено. Подробности — в уведомлении.') }[phase];
  }

  editVersion(snapshot, mode) {
    const overlay = document.getElementById('form-overlay');
    this.app.presentFormModal(ui`<div class="form-modal utility-modal"><form novalidate><h2>Название версии</h2><label class="form-field"><span>Как узнавать эту версию</span><input class="form-control" name="name" maxlength="160" value="${escapeHtml(snapshot.name || '')}"></label><div class="form-actions"><button type="button" class="pill-btn" data-back>Отмена</button><button type="submit" class="pill-btn ai-btn">Сохранить</button></div></form></div>`);
    overlay.querySelector('[data-back]').onclick = () => this.open(snapshot.docId, snapshot.id, mode);
    overlay.querySelector('form').onsubmit = async event => { event.preventDefault(); try { await this.app.db.put('snapshots', { ...snapshot, name: event.target.elements.name.value.trim() }); await this.open(snapshot.docId, snapshot.id, mode); } catch (error) { this.app.toast(error.message); } };
  }

  deleteVersion(snapshot) {
    const overlay = document.getElementById('form-overlay');
    this.app.presentFormModal(ui`<div class="form-modal utility-modal"><h2>Удалить эту версию?</h2><p class="workflow-note">${escapeHtml(snapshot.name || new Date(snapshot.createdAt).toLocaleString(getLocaleName()))}. Версию можно будет найти в корзине.</p><div class="form-actions"><button class="pill-btn" data-back>Оставить</button><button class="pill-btn danger-btn" data-delete>Удалить версию</button></div></div>`);
    overlay.querySelector('[data-back]').onclick = () => this.open(snapshot.docId, snapshot.id);
    overlay.querySelector('[data-delete]').onclick = async () => { try { await this.app.trash.store('snapshots', snapshot, 'documents'); await this.app.db.delete('snapshots', snapshot.id); await this.checkSize(snapshot.docId); await this.open(snapshot.docId); } catch (error) { this.app.toast(error.message); } };
  }

  async restore(id, fields = { text: true }, { undo = false, onProgress = () => {} } = {}) {
    if (!Object.values(fields).some(Boolean)) throw new Error(t('Выберите хотя бы один пункт для восстановления.'));
    await this.work;
    const snapshot = await this.app.db.get('snapshots', id), doc = this.app.resolveDocument(snapshot?.docId, snapshot?.loreId);
    if (!snapshot || snapshot.locked || !doc || doc.locked) throw new Error(t('Эта версия сейчас недоступна.'));
    onProgress('saving');
    if (!await this.app.saveDocById(doc.id, { silent: true })) throw new Error(t('Не удалось сохранить текущую главу. Восстановление не выполнено.'));
    const safety = await this.makeSnapshot(doc, { reason: 'before-restore' }); safety.restoreFields = { ...fields };
    const restored = structuredClone(doc);
    if (fields.text) { restored.ast = structuredClone(snapshot.ast); restored.pmJson = structuredClone(snapshot.pmJson); restored.summary = buildSummary(restored.ast); if (doc.isNoteDoc) restored.body = restored.pmJson ? plainTextFromTiptapJson(restored.pmJson) : docText(restored.ast); }
    if (fields.notes) restored.notes = snapshot.notes || '';
    if (fields.bookmarks && snapshot.bookmarks) { restored.bookmarks = structuredClone(snapshot.bookmarks); restored.fieldBookmarks = structuredClone(snapshot.fieldBookmarks || {}); }
    restored.updatedAt = Date.now(); restored.historyUndoId = undo ? null : safety.id;
    const records = { docs: [restored], snapshots: [safety] };
    if (fields.globalNotes) records.settings = [{ id: 'global-notes', text: snapshot.globalNotes || '', bookmarks: structuredClone(snapshot.globalBookmarks || this.app.state.globalBookmarks || []), updatedAt: Date.now() }];
    const previous = this.app.db.documentVersions.get(doc.id);
    onProgress('restoring');
    if (doc.isNoteDoc) {
      const worldId = doc.loreId, owner = worldId === this.app.state.activeLoreId ? this.app.state.lore : this.app.loreById.get(worldId);
      const before = structuredClone(owner), world = structuredClone(owner);
      const note = world.notes.find(note => note.id === doc.noteId);
      const next = { ...note, ast: restored.ast, pmJson: restored.pmJson, bookmarks: restored.bookmarks, notes: restored.notes, fieldBookmarks: restored.fieldBookmarks, updatedAt: restored.updatedAt, historyUndoId: restored.historyUndoId };
      next.body = restored.pmJson ? plainTextFromTiptapJson(restored.pmJson) : docText(restored.ast);
      world.notes = world.notes.map(item => item.id === next.id ? next : item);
      delete records.docs;
      await this.app.saveLoreWorld(world, worldId, records);
      Object.assign(owner, mergeLoreWorld(before, owner, world).value);
    } else await this.app.db.atomicWrite(records, { expect: previous ? { docs: [{ id: doc.id, value: previous }] } : {} });
    Object.assign(doc, restored);
    if (fields.globalNotes) { this.app.state.globalNotes = records.settings[0].text; this.app.state.globalBookmarks = records.settings[0].bookmarks; }
    this.suppressed.add(doc.id);
    try { if (fields.text) this.app.nocturneEditor.applyDocumentContent(doc, { ast: restored.ast, pmJson: restored.pmJson, history: true }); } finally { this.suppressed.delete(doc.id); }
    this.app.bookmarks.resetPlainTextBaselines(); this.app.renderAll();
    this.lastRestore = undo ? null : { id, at: Date.now() }; onProgress('complete');
    return safety;
  }

  async undo(docId = this.app.getFocusedDoc()?.id) {
    const doc = this.app.resolveDocument(docId);
    const snapshot = doc?.historyUndoId ? await this.app.db.get('snapshots', doc.historyUndoId) : null;
    if (!snapshot) throw new Error(t('Нет последнего восстановления для отмены. Выберите прежнюю версию в истории.'));
    return this.restore(snapshot.id, snapshot.restoreFields || { text: true, notes: true, bookmarks: true }, { undo: true });
  }

  async copy(snapshot) {
    const source = this.app.resolveDocument(snapshot.docId, snapshot.loreId);
    if (!source || source.locked) throw new Error(t('Эта версия сейчас недоступна.'));
    const copy = { ...structuredClone(source), id: uid('doc'), title: `${source.title} — ${snapshot.name || t('копия версии')}`, ast: structuredClone(snapshot.ast), pmJson: structuredClone(snapshot.pmJson), notes: snapshot.notes || '', bookmarks: structuredClone(snapshot.bookmarks || []), fieldBookmarks: structuredClone(snapshot.fieldBookmarks || {}), historyUndoId: null, createdAt: Date.now(), updatedAt: Date.now() };
    for (const key of ['isNoteDoc', 'noteId', 'loreId', 'body']) delete copy[key];
    this.app.bookmarks.cloneRecordBookmarks(copy);
    await this.app.db.put('docs', copy); this.app.state.docs.push(copy); this.app.selectDoc(copy.id); this.app.renderDocs();
    this.app.toast(t('Версия открыта как отдельная глава.'));
    return copy;
  }
}
