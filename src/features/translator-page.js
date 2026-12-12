import { syncLanguages } from './translator-languages.js';
import { formatCount, getLocale, msg, t, ui } from '../core/i18n.js';
import { escapeHtml, uid } from '../core/utils.js';
import { LANGUAGES, PRESETS } from './translator-data.js';
import { glossaryEntries, glossaryEntryKey, glossaryRecordId, groupGlossaryEntries } from './translator-glossary.js';
import {
  ENGINES, TRANSLATOR_BYTE_LIMIT, TRANSLATOR_HISTORY, TRANSLATOR_PREFERENCES,
  fitsTranslationLimit, presentTranslation, translateWord, translationHistory, translationPreferences,
} from './translator-model.js';

const presetNames = { custom_core: 'Авторский', world: 'Мировой', europe: 'Европа', asia: 'Азия', neighbors: 'Соседи' };
const engineNames = { auto: 'Автовыбор', google: 'Google', mymemory: 'MyMemory' };
const providerNames = { google: 'Google', mymemory: 'MyMemory', local: 'Словарь Nocturne', wiktionary: 'Викисловарь' };
const icon = name => '<i class="bx bx-' + name + '" aria-hidden="true"></i>';
const action = (id, label, symbol) => `<button class="btn-icon" type="button" data-translate="${id}" title="${escapeHtml(t(label))}" aria-label="${escapeHtml(t(label))}">${icon(symbol)}</button>`;

function languageLabel(code, locale, displayNames) {
  if (code === 'grc') return t('Древнегреческий');
  if (code === 'el') return t('Новогреческий');
  return locale === 'ru' ? LANGUAGES.get(code) : displayNames.of(code === 'zh-CN' ? 'zh' : code) || LANGUAGES.get(code);
}

function searchLanguage(value) {
  return value.toLocaleLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
}

export class TranslatorPage {
  constructor(app) {
    this.app = app;
    this.preferences = translationPreferences();
    this.history = [];
    this.input = '';
    this.slots = this.preferences.languages.map(() => null);
    this.cache = new Map();
    this.writes = Promise.resolve();
    this.glossary = [];
    this.glossaryKeys = new Set();
    this.savingKeys = new Set();
    this.glossaryQuery = '';
    this.glossaryLimit = 40;
    this.glossaryView = false;
    this.viewScroll = {};
    this.resultChanges = new Set();
  }

  surface({ closeButton = false } = {}) {
    return `<section class="translator-page" data-kb-translator${closeButton ? ' data-close-kb' : ''} aria-labelledby="translator-title"></section>`;
  }

  setView(host, owner) {
    if (host !== this.host && this.languageTools) {
      this.languageTools.observer.disconnect();
      if (host?.contains(this.languageTools.grid)) this.languageTools.observe();
    }
    const entered = !!host && (!this.visible || host !== this.host);
    if (host !== this.host && this.host) {
      clearTimeout(this.timer);
      this.stopSpeaking();
      this.app.closeSettingsSelects(null, { root: this.host, immediate: true, restoreFocus: false });
      this.host.querySelectorAll('details[open]').forEach(disclosure => this.closeDisclosure(disclosure, false));
      this.viewEvents?.abort();
      this.previousHost = this.host;
    }
    this.visible = !!host;
    this.host = host;
    if (!host) {
      this.ownerObserver?.disconnect();
      return;
    }
    if (entered) {
      if (this.previousHost && this.previousHost !== host) this.previousHost.replaceChildren();
      const needsMount = this.previousHost !== host;
      this.previousHost = null;
      if (needsMount) this.mount();
      else this.refresh();
      this.viewEvents = new AbortController();
      document.addEventListener('pointerdown', event => {
        if (!event.target.closest('.translator-disclosure')) {
          host.querySelectorAll('details[open]').forEach(disclosure => this.closeDisclosure(disclosure));
        }
      }, { signal: this.viewEvents.signal });
      this.ownerObserver ||= new MutationObserver(() => this.app.syncTranslatorPage());
      this.ownerObserver.disconnect();
      this.ownerObserver.observe(owner, { attributes: true, attributeFilter: ['class'] });
      void this.load();
      this.historyReady = this.refreshHistory();
      if (this.preferences.automatic && this.input.trim() !== this.submittedWord) this.schedule();
    }
    const worldId = this.app.state.activeLoreId || 'world';
    const changedWork = this.glossaryWorld !== worldId;
    if (changedWork) {
      this.glossaryWorld = worldId;
      this.glossaryQuery = '';
      this.glossaryLimit = 40;
      this.host.querySelector('[data-glossary-search]').value = '';
    }
    if (entered || changedWork) void this.loadGlossary(worldId, entered && !changedWork && this.glossaryState === 'ready');
  }

  mount() {
    this.composing = false;
    const locale = getLocale();
    const displayNames = new Intl.DisplayNames([locale], { type: 'language', languageDisplay: 'standard' });
    this.labels = new Map([...LANGUAGES.keys()].map(code => [code, languageLabel(code, locale, displayNames)])
      .sort((a, b) => a[1].localeCompare(b[1], locale)));
    const presets = Object.entries(presetNames).map(([id, label]) => [id, t(label)]);
    const engines = ENGINES.map(engine => [engine, t(engineNames[engine])]);
    this.host.innerHTML = ui`
        <header class="kb-header translator-header">
          <h1 id="translator-title">Переводчик</h1>
          <div class="kb-header-actions">
            <details class="translator-disclosure" data-translator-history>
              <summary class="pill-btn" title="Недавние переводы" aria-label="Недавние переводы" aria-expanded="false">${icon('history')} <span>Недавние</span></summary>
              <div class="popover-surface translator-popover">
                <div class="translator-history-head"><strong>Недавние переводы</strong>${action('clear-history', 'Очистить историю', 'trash')}</div>
                <div class="translator-history-list" data-history-list></div>
              </div>
            </details>
            <details class="translator-disclosure" data-translator-options>
              <summary class="tool-btn" title="Настройки перевода" aria-label="Настройки перевода" aria-expanded="false">${icon('cog')}</summary>
              <div class="popover-surface translator-popover translator-options">
                <div class="translator-engine"><span>Сервис перевода</span>${this.app.renderFormSelect('translator-engine', engines, this.preferences.engine, { id: 'translator-engine', label: t('Сервис перевода') })}</div>
                <label><span>Переводить при вводе</span><input type="checkbox" class="toggle" data-automatic></label>
                <label><span>Латиница без диакритики</span><input type="checkbox" class="toggle" data-ascii></label>
                <small>Онлайн-перевод отправляет введённый текст сервисам перевода.</small>
              </div>
            </details>
            ${this.host.hasAttribute('data-close-kb') ? this.app.kbCloseButton() : ''}
          </div>
        </header>
        <div class="mobile-segmented translator-segments" role="group" aria-label="Просмотр переводов">
          <button type="button" class="active" data-translate="results-view" aria-pressed="true">Переводы</button>
          <button type="button" data-translate="glossary-view" aria-pressed="false">Сохранённые</button>
        </div>
        <form class="translator-source" autocomplete="off">
          <div class="translator-source-row">
            <button type="button" class="translator-language translator-source-language" data-translate="choose-source" aria-haspopup="dialog">
              <span data-language-name></span>${icon('chevron-down')}
            </button>
            <div class="translator-query-wrap">
              <textarea class="form-control translator-field" id="translator-query" name="query" rows="1" placeholder="Слово или фраза" aria-label="Слово или фраза" dir="auto" maxlength="500" spellcheck="false" enterkeyhint="go" aria-describedby="translator-status"></textarea>
              ${action('speak-source', 'Озвучить исходный текст', 'volume-full')}
              ${action('clear', 'Очистить текст', 'x')}
            </div>
            <button class="pill-btn ai-btn translator-submit" type="submit">${icon('transfer-alt')} <span>Перевести</span></button>
          </div>
          <div class="translator-source-meta">
            <span class="translator-status" id="translator-status" role="status"></span>
          </div>
        </form>
        <div class="translator-workbench">
          <section class="knowledge-result-group translator-results" aria-labelledby="translator-results-title">
            <header class="translator-results-header">
              <h2 id="translator-results-title">${icon('globe')} Переводы</h2>
              <div class="translator-results-tools">
                <div class="bookmark-status-control">${this.app.renderFormSelect('translator-preset', [['', t('Свой набор')], ...presets], '', { id: 'translator-preset', label: t('Набор языков') })}</div>
                ${action('copy-all', 'Копировать всё', 'copy-alt')}
              </div>
            </header>
            <div class="translator-grid">
              ${this.slots.map((_, index) => `
                <article class="bookmark-manager-row translator-card" data-translation-slot="${index}">
                  <div class="translator-card-head">
                    <button type="button" class="translator-language" data-translate="choose-language" aria-haspopup="dialog">
                      <span data-language-name></span>${icon('chevron-down')}
                    </button>
                    <div class="translator-card-actions">
                      ${action('save', 'Сохранить перевод', 'bookmark')}
                      ${action('retry', 'Повторить перевод', 'refresh')}
                      ${action('copy', 'Копировать перевод', 'copy-alt')}
                    </div>
                  </div>
                  <div class="translator-card-content"></div>
                  <span class="translator-provider"></span>
                </article>`).join('')}
            </div>
          </section>
          <aside class="knowledge-result-group translator-glossary" aria-labelledby="translator-glossary-title">
            <header class="translator-glossary-header">
              <h2 id="translator-glossary-title">${icon('bookmark')} Сохранённые <span data-glossary-count aria-live="polite"></span></h2>
            </header>
            <div class="translator-glossary-tools">
              <label class="bookmark-search translator-glossary-search">
                ${icon('search')}
                <input type="search" class="form-control" data-glossary-search aria-label="Найти сохранённый перевод" placeholder="Поиск по словам и переводам">
              </label>
              ${action('export-saved', 'Экспорт в заметку', 'export')}
            </div>
            <div class="utility-list translator-glossary-list" data-glossary-list></div>
          </aside>
        </div>`;
    this.field = this.host.querySelector('#translator-query');
    this.field.value = this.input;
    this.cards = [...this.host.querySelectorAll('.translator-card')];
    this.host.querySelector('.translator-source').addEventListener('submit', event => {
      event.preventDefault();
      if (!this.composing) void this.run();
    });
    this.field.addEventListener('compositionstart', () => { this.composing = true; clearTimeout(this.timer); });
    this.field.addEventListener('compositionend', () => { this.composing = false; this.changeText(this.field.value); });
    this.field.addEventListener('input', () => { if (!this.composing) this.changeText(this.field.value); });
    this.host.querySelector('[data-glossary-search]').oninput = event => {
      this.glossaryQuery = event.target.value;
      this.glossaryLimit = 40;
      this.renderGlossary();
    };
    this.host.querySelector('[data-glossary-search]').value = this.glossaryQuery;
    this.host.onchange = event => this.change(event.target);
    this.host.onclick = event => void this.click(event);
    this.host.onkeydown = event => {
      if (event.key === 'Enter' && event.target === this.field && !event.shiftKey && !this.composing && !event.isComposing) {
        event.preventDefault();
        this.field.form.requestSubmit();
        return;
      }
      if (event.key !== 'Escape') return;
      if (this.host.querySelector('.nocturne-select.open')) return;
      const disclosure = this.host.querySelector('details[open]:not(.translator-disclosure-closing)');
      if (!disclosure) return;
      event.stopPropagation();
      this.closeDisclosure(disclosure);
      disclosure.querySelector('summary').focus();
    };
    this.refreshPreferences();
    this.refresh();
    this.renderHistory();
    this.setGlossaryView(this.glossaryView, false);
    this.renderGlossary();
  }

  async load() {
    if (!this.loading) {
      const version = this.preferencesVersion;
      const loading = this.app.db.get('settings', TRANSLATOR_PREFERENCES).then(record => {
        if (version !== this.preferencesVersion || this.loading !== loading) return;
        this.preferences = translationPreferences(record?.value);
        if (this.host) {
          this.refreshPreferences();
          this.refresh();
        }
      }).catch(error => console.warn('Translator preferences:', error));
      this.loading = loading;
    }
    return this.loading;
  }

  async refreshHistory() {
    const version = this.historyVersion;
    await this.writes;
    try {
      const record = await this.app.db.get('settings', TRANSLATOR_HISTORY);
      if (version !== this.historyVersion) return;
      this.historyLocked = !!record?.locked || (this.app.state.settings.e2e && !this.app.state.sessionPassword);
      this.history = this.historyLocked ? [] : translationHistory(record?.value);
      this.renderHistory();
    } catch (error) { console.warn('Translator history:', error); }
  }

  save(id, value) {
    const pending = this.writes.then(async () => {
      if (id === TRANSLATOR_HISTORY && ((this.app.state.settings.e2e && !this.app.state.sessionPassword)
        || !this.app.state.settings.e2e && (await this.app.db.getRaw('settings', id))?.protectedStore)) return;
      await this.app.db.put('settings', { id, value });
    });
    this.writes = pending.catch(error => {
      console.warn('Translator storage:', error);
      if (this.visible) this.app.toast(t('Не удалось сохранить данные переводчика.'));
    });
    return this.writes;
  }

  async loadGlossary(worldId, keepEntries = false) {
    const token = this.glossaryLoad = {};
    if (!keepEntries) {
      this.setGlossaryEntries([]);
      this.glossaryState = 'loading';
      this.renderGlossary();
      this.refreshSaveButtons();
    }
    await this.writes;
    try {
      const record = await this.app.db.get('settings', glossaryRecordId(worldId));
      if (this.glossaryLoad !== token) return;
      this.glossaryState = record?.locked || this.app.state.settings.e2e && !this.app.state.sessionPassword ? 'locked' : 'ready';
      this.setGlossaryEntries(this.glossaryState === 'ready' ? glossaryEntries(record?.value) : []);
    } catch (error) {
      if (this.glossaryLoad !== token) return;
      console.warn('Translation glossary:', error);
      this.glossaryState = 'error';
    }
    this.refreshSaveButtons();
    this.renderGlossary();
  }

  async updateGlossary(worldId, update) {
    const id = glossaryRecordId(worldId);
    const write = this.writes.then(async () => {
      for (let attempt = 0; attempt < 4; attempt++) {
        const raw = await this.app.db.getRaw('settings', id);
        const record = await this.app.db.decodeRecord('settings', raw);
        const { settings, sessionPassword } = this.app.state;
        if (record?.locked || (settings.e2e && !sessionPassword) || (!settings.e2e && raw?.protectedStore)) {
          throw new Error(t('Войдите с мастер-паролем, чтобы изменить словарь.'));
        }
        const entries = glossaryEntries(record?.value);
        const next = update(entries);
        if (next === entries) return entries;
        try {
          await this.app.db.atomicWrite({ settings: [{ id, value: next, updatedAt: Date.now() }] }, {
            expect: { settings: [{ id, value: raw }] },
          });
          return next;
        } catch (error) {
          if (error.code !== 'SYNC_RETRY' || attempt === 3) throw error;
        }
      }
    });
    this.writes = write.catch(() => {});
    try {
      const entries = await write;
      if (this.glossaryWorld === worldId && this.glossaryState === 'ready') {
        this.setGlossaryEntries(entries);
        this.refreshSaveButtons();
        this.renderGlossary({ animateAdded: true });
      }
      return true;
    } catch (error) {
      console.warn('Translation glossary update:', error);
      this.app.toast(t('Не удалось изменить словарь.'));
      return false;
    }
  }

  setGlossaryEntries(entries) {
    this.glossary = entries;
    this.glossaryKeys = new Set(entries.map(glossaryEntryKey));
  }

  saved(entry) { return this.glossaryKeys.has(glossaryEntryKey(entry)); }

  translationChoices({ value, word: source, sourceLanguage }) {
    const { main, native, variants } = presentTranslation(value, this.preferences.ascii);
    const variantSource = new Map(value.variants.map(raw => [presentTranslation({ text: raw, variants: [] }, this.preferences.ascii).main, raw]));
    return [{ text: main, native }, ...variants.map(text => ({ text, native: variantSource.get(text) !== text ? variantSource.get(text) : '' }))]
      .map(item => ({ ...item, source, sourceLanguage, language: value.language }));
  }

  async saveChoice(choice, button) {
    const key = glossaryEntryKey(choice);
    if (this.glossaryState !== 'ready' || this.saved(choice) || this.savingKeys.has(key)) return;
    this.savingKeys.add(key);
    this.refreshSaveButtons();
    const changed = await this.updateGlossary(this.glossaryWorld, entries => entries.some(entry => glossaryEntryKey(entry) === key)
      ? entries : [...entries, { ...choice, id: uid('word') }]);
    this.savingKeys.delete(key);
    this.refreshSaveButtons();
    if (changed) {
      this.app.runMotion(button.firstElementChild, [
        { transform: 'scale(.8)' }, { transform: 'scale(1.13)', offset: .6 }, { transform: 'scale(1)' },
      ], { channel: 'translation-save', duration: 210 });
    }
  }

  refreshSaveButtons() {
    if (!this.host) return;
    this.cards.forEach((card, index) => {
      const slot = this.activeSlot(index);
      const choices = this.slots[index]?.value ? this.translationChoices(this.slots[index]) : [];
      card.querySelectorAll('[data-translate="save"], [data-translate="save-variant"]').forEach(button => {
        const choice = choices[Number(button.dataset.choice || 0)];
        const saved = choice && this.saved(choice);
        const pending = choice && this.savingKeys.has(glossaryEntryKey(choice));
        const label = saved ? msg`Сохранённый перевод «${choice.text}»`
          : choice ? msg`Сохранить «${choice.text}»` : t('Сохранить перевод');
        button.hidden = !choice || this.glossaryState !== 'ready';
        button.setAttribute('aria-disabled', String(!slot || !!saved || !!pending));
        button.setAttribute('aria-busy', String(!!pending));
        button.classList.toggle('translator-saved', !!saved);
        button.title = label;
        button.setAttribute('aria-label', label);
        button.firstElementChild.className = saved ? 'bx bxs-bookmark' : 'bx bx-bookmark';
      });
    });
  }

  setGlossaryView(saved, animate = true) {
    const tabs = this.host.querySelector('.translator-segments');
    const scroll = this.host.closest('.mobile-panel-body, .kb-main, .workspace-pane-body');
    const switching = animate && saved !== this.glossaryView && this.app.isSurfaceVisible(tabs);
    if (switching && scroll) this.viewScroll[this.glossaryView ? 'glossary' : 'results'] = scroll.scrollTop;
    this.glossaryView = saved;
    this.host.dataset.translatorView = saved ? 'glossary' : 'results';
    for (const button of tabs.querySelectorAll('button')) {
      const active = (button.dataset.translate === 'glossary-view') === saved;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    }
    this.app.updateWorkflowSelections(this.host);
    if (switching) {
      if (scroll) scroll.scrollTop = this.viewScroll[saved ? 'glossary' : 'results'] || 0;
      this.host.querySelectorAll(saved ? '.translator-glossary' : '.translator-source, .translator-results').forEach(panel => {
        this.app.runMotion(panel, [{ opacity: .5 }, { opacity: 1 }],
          { channel: 'translator-view', duration: 230 });
      });
    }
  }

  renderGlossary({ animateAdded = false } = {}) {
    if (!this.host) return;
    const list = this.host.querySelector('[data-glossary-list]');
    const count = this.host.querySelector('[data-glossary-count]');
    const words = searchLanguage(this.glossaryQuery.trim()).split(/\s+/u);
    const groups = groupGlossaryEntries(this.glossary).reverse().map(group => ({
      ...group,
      translations: group.translations.filter(entry => words.every(word => searchLanguage([
        group.source, this.labels.get(group.sourceLanguage), entry.text, entry.native || '', this.labels.get(entry.language) || '', entry.language,
      ].join(' ')).includes(word))),
    })).filter(group => group.translations.length);
    count.textContent = this.glossary.length || '';
    this.host.querySelector('[data-translate="export-saved"]').disabled = this.glossaryState !== 'ready' || !this.glossary.length;
    this.host.querySelector('[data-glossary-search]').disabled = !this.glossary.length && !this.glossaryQuery;
    const notice = this.glossaryState === 'loading' ? t('Загрузка…')
      : this.glossaryState === 'locked' ? t('Сохранённые переводы защищены')
        : this.glossaryState === 'error' ? t('Не удалось открыть словарь')
          : this.glossary.length ? t('Совпадений нет') : t('Нажмите на закладку рядом с переводом, чтобы сохранить его.');
    const markup = groups.slice(0, this.glossaryLimit).map(group => `
      <article class="bookmark-manager-row translator-glossary-group" data-surface-key="${escapeHtml(group.key)}">
        <h3>
          <button type="button" class="bookmark-manager-main translator-glossary-source" data-translate="recall-saved" data-source-language="${group.sourceLanguage}" title="${escapeHtml(t('Перевести снова'))}"><span class="bookmark-row-icon"><i class="bx bxs-bookmark" aria-hidden="true"></i></span><span class="bookmark-row-copy"><strong dir="auto">${escapeHtml(group.source)}</strong>${group.sourceLanguage !== 'ru' ? `<small>${escapeHtml(this.labels.get(group.sourceLanguage))}</small>` : ''}</span></button>
        </h3>
        ${group.translations.map(entry => `<div class="translator-glossary-row" data-entry-id="${escapeHtml(entry.id)}" data-surface-key="${escapeHtml(entry.id)}">
          <div class="bookmark-row-copy"><strong dir="auto">${escapeHtml(entry.text)}</strong><small>${escapeHtml(this.labels.get(entry.language) || entry.language)}${entry.native ? ` · <bdi>${escapeHtml(entry.native)}</bdi>` : ''}</small></div>
          <div class="bookmark-row-actions">
            ${action('copy-saved', 'Копировать перевод', 'copy-alt')}${action('remove-saved', 'Удалить сохранённый перевод', 'trash')}
          </div>
        </div>`).join('')}
      </article>`).join('');
    const previous = animateAdded && this.app.isSurfaceVisible(list)
      ? new Set([...list.querySelectorAll('[data-entry-id]')].map(row => row.dataset.entryId)) : null;
    this.app.updateSurfaceHTML(list, markup
      ? markup + (groups.length > this.glossaryLimit ? ui('<button class="pill-btn translator-glossary-more" type="button" data-translate="more-saved">Показать ещё</button>') : '')
      : `<p class="utility-empty">${escapeHtml(notice)}</p>`, { animate: false });
    if (previous) for (const row of list.querySelectorAll('[data-entry-id]')) {
      if (!previous.has(row.dataset.entryId)) this.app.runMotion(row, [{ opacity: .15 }, { opacity: 1 }], { channel: 'translation-save', duration: 200 });
    }
  }

  async exportGlossary() {
    const app = this.app, world = app.state.lore, worldId = this.glossaryWorld;
    if (world.locked || this.glossaryState !== 'ready' || (app.state.activeLoreId || 'world') !== worldId) return;
    await this.writes;
    const record = await app.db.get('settings', glossaryRecordId(worldId));
    if (record?.locked || world !== app.state.lore || worldId !== this.glossaryWorld) return;
    const groups = groupGlossaryEntries(glossaryEntries(record?.value)).reverse();
    if (!groups.length) return;
    const body = groups.map(group => {
      const source = group.sourceLanguage === 'ru' ? group.source : `${group.source} (${this.labels.get(group.sourceLanguage)})`;
      return group.translations.map(entry => {
        const translated = entry.native ? `${entry.text} (${entry.native})` : entry.text;
        return `${source} — ${translated} · ${this.labels.get(entry.language) || entry.language}`;
      }).join('\n');
    }).join('\n\n');
    const id = uid('note');
    const title = t('Сохранённые переводы');
    app.upsertNote({ id, title, body });
    let saved;
    try {
      saved = await app.saveLore();
    } finally {
      if (!saved) world.notes = world.notes.filter(note => note.id !== id);
    }
    if (saved) {
      app.knowledgeDividers.refresh('notes');
      if (world === app.state.lore) this.showExportResult(id, title, groups);
    }
  }

  showExportResult(id, title, groups) {
    const app = this.app;
    const paneId = this.host?.closest('.workspace-pane')?.dataset.paneId;
    const modal = app.presentFormModal(ui`
      <div class="form-modal project-dump-modal translator-export-modal" aria-labelledby="translator-export-title">
        <div class="modal-head-row">
          <div><h2 id="translator-export-title">Экспорт завершён</h2><p>${escapeHtml(title)}</p></div>
          <button type="button" class="btn-icon" data-close-form aria-label="Закрыть">${icon('x')}</button>
        </div>
        <div class="dump-summary-grid">
          <span>${escapeHtml(formatCount(groups.length, 'words'))}</span>
          <span>${escapeHtml(formatCount(groups.reduce((sum, group) => sum + group.translations.length, 0), 'translations'))}</span>
        </div>
        <div class="form-actions">
          <button type="button" class="pill-btn" data-close-form>Готово</button>
          <button type="button" class="pill-btn ai-btn" data-open-exported-note>${icon('note')} Открыть заметку</button>
        </div>
      </div>`);
    const overlay = modal.parentElement;
    modal.querySelectorAll('[data-close-form]').forEach(button => { button.onclick = () => app.closeOverlay(overlay); });
    modal.querySelector('[data-open-exported-note]').onclick = () => {
      app.closeOverlay(overlay);
      app.openLoreDetail('notes', id, paneId);
    };
  }

  setHistory(history) {
    if (this.historyLocked || (this.app.state.settings.e2e && !this.app.state.sessionPassword)) return;
    this.historyVersion = (this.historyVersion || 0) + 1;
    this.history = translationHistory(history);
    this.renderHistory();
    void this.save(TRANSLATOR_HISTORY, this.history);
  }

  renderHistory() {
    if (!this.host) return;
    const list = this.host.querySelector('[data-history-list]');
    this.host.querySelector('[data-translate="clear-history"]').hidden = !this.history.length;
    if (this.history.length) {
      list.replaceChildren(...this.history.map(({ text, sourceLanguage }) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'floating-menu-item';
        button.dataset.translate = 'recall';
        button.dataset.sourceLanguage = sourceLanguage;
        const word = document.createElement('span'), language = document.createElement('small');
        word.textContent = text;
        word.dir = 'auto';
        language.textContent = this.labels.get(sourceLanguage);
        button.append(word, language);
        button.title = text;
        return button;
      }));
    } else {
      list.textContent = t(this.historyLocked ? 'История защищена' : 'История пуста');
    }
  }

  refreshPreferences() {
    syncLanguages(this);
    const { engine, automatic, ascii, languages, sourceLanguage } = this.preferences;
    const source = this.host.querySelector('[data-translate="choose-source"]');
    const sourceName = this.labels.get(sourceLanguage);
    source.querySelector('[data-language-name]').textContent = sourceName;
    source.setAttribute('aria-label', `${t('Язык оригинала')} — ${sourceName}`);
    source.title = source.getAttribute('aria-label');
    this.field.lang = sourceLanguage;
    this.syncChoice('#translator-engine', engine);
    this.syncChoice('#translator-preset', Object.keys(PRESETS).find(id => PRESETS[id].length === languages.length && PRESETS[id].every((code, index) => code === languages[index])) || '');
    for (const [selector, checked] of [['[data-automatic]', automatic], ['[data-ascii]', ascii]]) {
      const toggle = this.host.querySelector(selector);
      toggle.checked = checked;
      toggle.classList.toggle('on', checked);
    }
    this.cards.forEach((card, index) => {
      const button = card.querySelector('.translator-language');
      const name = this.labels.get(languages[index]);
      const description = msg`Изменить язык (${name})`;
      button.querySelector('[data-language-name]').textContent = name;
      button.dataset.language = languages[index];
      button.setAttribute('aria-label', description);
      button.title = description;
    });
  }

  syncChoice(selector, value) {
    const field = this.host.querySelector(selector);
    field.value = value;
    const select = field.closest('.nocturne-select');
    for (const option of select.querySelectorAll('[data-form-option]')) {
      const selected = option.dataset.value === value;
      option.classList.toggle('selected', selected);
      option.setAttribute('aria-selected', String(selected));
      if (option.dataset.value === '') option.hidden = true;
      if (selected) select.querySelector('.nocturne-select-trigger > span').textContent = option.querySelector('span').textContent;
    }
  }

  change(target) {
    const { preferences } = this;
    if (target.matches('[data-ascii]')) {
      preferences.ascii = target.checked;
      this.refresh();
    } else if (target.matches('[data-automatic]')) {
      preferences.automatic = target.checked;
      clearTimeout(this.timer);
      if (preferences.automatic && this.input.trim() !== this.submittedWord) this.schedule();
    } else if (target.matches('#translator-engine')) {
      preferences.engine = target.value;
      this.resetSlots();
      this.translateConfigured();
    } else if (target.matches('#translator-preset')) {
      preferences.languages = [...PRESETS[target.value]];
      this.resetSlots();
      this.translateConfigured();
    } else return;
    this.savePreferences();
  }

  translateConfigured(indices) {
    if (this.preferences.automatic || this.input.trim() === this.submittedWord) void this.run(indices);
  }

  savePreferences() {
    this.preferencesVersion = (this.preferencesVersion || 0) + 1;
    this.refreshPreferences();
    this.refresh();
    void this.save(TRANSLATOR_PREFERENCES, structuredClone(this.preferences));
  }

  chooseLanguage(index) {
    const source = index === undefined;
    const current = source ? this.preferences.sourceLanguage : this.preferences.languages[index];
    const overlay = document.getElementById('form-overlay');
    this.app.presentFormModal(ui`
      <section class="form-modal utility-modal translator-language-dialog">
        <div class="modal-head-row">
          <h2>${t(source ? 'Язык оригинала' : 'Язык перевода')}</h2>
          <button type="button" class="btn-icon" data-close-language aria-label="Закрыть">${icon('x')}</button>
        </div>
        <div class="translator-language-search">
          ${icon('search-alt')}
          <input type="search" class="form-control" placeholder="Найти язык" aria-label="Найти язык" autocomplete="off" spellcheck="false">
        </div>
        <div class="utility-list global-search-results"></div>
        <p class="utility-empty" role="status" hidden>Совпадений нет</p>
      </section>`);
    const dialog = overlay.querySelector('.translator-language-dialog');
    const field = dialog.querySelector('input');
    const list = dialog.querySelector('.utility-list');
    const empty = dialog.querySelector('.utility-empty');
    const used = new Set(this.preferences.languages);
    const entries = [...this.labels].filter(([code]) => source || code === current || !used.has(code)).map(([code, name]) => {
      const label = escapeHtml(name);
      const selected = code === current;
      const markup = `<button type="button" class="utility-row" data-target-language="${code}" ${selected ? 'aria-current="true"' : ''}>
        ${icon('globe')}<div><strong>${label}</strong><small>${code}</small></div>${icon(selected ? 'check' : 'chevron-right')}
      </button>`;
      return { name: searchLanguage(name), code, markup };
    });
    const render = () => {
      const query = searchLanguage(field.value.trim());
      const words = query.split(/\s+/u);
      const score = entry => entry.name === query || entry.code.toLowerCase() === query ? 2 : Number(entry.name.startsWith(query));
      list.innerHTML = entries.filter(entry => words.every(word => `${entry.name} ${entry.code.toLowerCase()}`.includes(word)))
        .sort((a, b) => score(b) - score(a)).map(entry => entry.markup).join('');
      empty.hidden = !!list.firstElementChild;
      list.scrollTop = 0;
    };
    field.oninput = render;
    dialog.querySelector('[data-close-language]').onclick = () => this.app.closeOverlay(overlay);
    dialog.onkeydown = event => {
      if (event.isComposing || (event.target !== field && !event.target.matches('[data-target-language]'))) return;
      if (event.key === 'ArrowDown') (event.target === field ? list.firstElementChild : event.target.nextElementSibling)?.focus();
      else if (event.key === 'ArrowUp' && event.target !== field) (event.target.previousElementSibling || field).focus();
      else if (event.key === 'Enter' && event.target === field) list.firstElementChild?.click();
      else return;
      event.preventDefault();
    };
    list.onclick = event => {
      const code = event.target.closest('[data-target-language]')?.dataset.targetLanguage;
      if (!code) return;
      this.app.closeOverlay(overlay);
      if (code === current) return;
      if (source) {
        this.setSourceLanguage(code);
        return;
      }
      this.preferences.languages[index] = code;
      this.slots[index] = null;
      this.savePreferences();
      this.translateConfigured([index]);
    };
    render();
    field.focus({ preventScroll: true });
  }

  setSourceLanguage(code, translate = true) {
    if (!LANGUAGES.has(code) || code === this.preferences.sourceLanguage) return;
    this.preferences.sourceLanguage = code;
    this.stopSpeaking();
    this.resetSlots();
    this.savePreferences();
    if (translate) this.translateConfigured();
  }

  async click(event) {
    const button = event.target.closest('button[data-translate]');
    const disclosure = event.target.closest('summary');
    if (disclosure) {
      event.preventDefault();
      const details = disclosure.parentElement;
      if (details.open && !details.classList.contains('translator-disclosure-closing')) this.closeDisclosure(details);
      else {
        this.host.querySelectorAll('details[open]').forEach(item => { if (item !== details) this.closeDisclosure(item); });
        const panel = details.querySelector('.translator-popover');
        details.classList.remove('translator-disclosure-closing');
        details.open = true;
        panel.inert = false;
        disclosure.setAttribute('aria-expanded', 'true');
        this.app.runMotion(panel, [{ opacity: 0, transform: 'translateY(-5px) scale(.98)' }, { opacity: 1, transform: 'none' }],
          { channel: 'translator-popover', duration: 200 });
      }
      return;
    }
    if (!button || button.getAttribute('aria-disabled') === 'true') return;
    const index = Number(button.closest('[data-translation-slot]')?.dataset.translationSlot);
    const slot = this.activeSlot(index);
    const value = slot?.value;
    switch (button.dataset.translate) {
      case 'results-view':
      case 'glossary-view':
        this.setGlossaryView(button.dataset.translate === 'glossary-view');
        break;
      case 'save':
      case 'save-variant': {
        const choice = slot && this.translationChoices(slot)[Number(button.dataset.choice || 0)];
        if (choice) await this.saveChoice(choice, button);
        break;
      }
      case 'copy-saved': {
        const entry = this.glossary.find(item => item.id === button.closest('[data-entry-id]').dataset.entryId);
        if (entry) await this.copy(entry.text);
        break;
      }
      case 'remove-saved': {
        const row = button.closest('[data-entry-id]');
        const { entryId } = row.dataset;
        const next = row.nextElementSibling || row.previousElementSibling;
        const focused = document.activeElement === button;
        await this.app.runSurfaceAction(button, t('Удаляем перевод…'), () =>
          this.updateGlossary(this.glossaryWorld, entries => entries.filter(entry => entry.id !== entryId)));
        if (focused && !row.isConnected && this.host?.contains(next)) next.querySelector('[data-translate="remove-saved"]')?.focus({ preventScroll: true });
        else if (focused && !row.isConnected && this.host) {
          const search = this.host.querySelector('[data-glossary-search]');
          const tab = this.host.querySelector('[data-translate="glossary-view"]');
          (search.getClientRects().length ? search : tab.getClientRects().length ? tab : this.field).focus({ preventScroll: true });
        }
        break;
      }
      case 'more-saved':
        this.glossaryLimit += 40;
        this.renderGlossary();
        break;
      case 'export-saved':
        await this.app.runSurfaceAction(button, t('Сохранение…'), () => this.exportGlossary())
          .catch(error => this.app.toast(error.message || t('Не удалось сохранить изменения.')));
        break;
      case 'choose-source':
        this.chooseLanguage();
        break;
      case 'choose-language':
        this.chooseLanguage(index);
        break;
      case 'recall':
      case 'recall-saved': {
        this.closeDisclosure(button.closest('details'));
        const original = button.querySelector('strong, :scope > span')?.textContent ?? '';
        this.setSourceLanguage(button.dataset.sourceLanguage, false);
        if (button.dataset.translate === 'recall-saved') {
          this.setGlossaryView(false);
          this.field.scrollIntoView({ block: 'nearest' });
          if (!this.app.isMobileLayout()) this.field.focus({ preventScroll: true });
        }
        this.field.value = original;
        this.changeText(original, false);
        if (button.dataset.translate === 'recall') this.host.querySelector('[data-translator-history] summary').focus();
        await this.run();
        break;
      }
      case 'clear':
        this.field.value = '';
        this.changeText('');
        this.field.focus();
        break;
      case 'clear-history':
        this.setHistory([]);
        this.host.querySelector('[data-translator-history] summary').focus();
        break;
      case 'retry':
        await this.run([index], true);
        break;
      case 'speak-source':
        this.speak(this.input.trim(), this.preferences.sourceLanguage === 'ru' ? 'ru-RU' : this.preferences.sourceLanguage);
        break;
      case 'copy':
        if (value) await this.copy(presentTranslation(value, this.preferences.ascii).main);
        break;
      case 'copy-text':
        if (value) await this.copy(button.textContent);
        break;
      case 'copy-all': {
        const lines = this.slots.flatMap((slot, index) => {
          if (!this.activeSlot(index)) return [];
          const value = slot.value;
          const { main, native, variants } = presentTranslation(value, this.preferences.ascii);
          return [this.labels.get(value.language) + ' — ' + main + (native ? ' (' + native + ')' : '') + (variants.length ? '\n  ' + variants.join(' · ') : '')];
        });
        if (lines.length) await this.copy([this.labels.get(this.preferences.sourceLanguage) + ' — ' + this.input.trim(), ...lines].join('\n'));
        break;
      }
    }
  }

  closeDisclosure(disclosure, animate = true) {
    if (!disclosure?.open) return;
    const panel = disclosure.querySelector('.translator-popover');
    const summary = disclosure.querySelector('summary');
    this.app.closeSettingsSelects(null, { root: disclosure, immediate: !animate, restoreFocus: false });
    summary.setAttribute('aria-expanded', 'false');
    panel.inert = true;
    if (animate && disclosure.classList.contains('translator-disclosure-closing')) return;
    const close = () => {
      disclosure.open = false;
      disclosure.classList.remove('translator-disclosure-closing');
    };
    if (!animate || this.app.shouldReduceSurfaceMotion()) {
      close();
      return;
    }
    disclosure.classList.add('translator-disclosure-closing');
    const style = getComputedStyle(panel);
    this.app.runMotion(panel, [{ opacity: style.opacity, transform: style.transform }, { opacity: 0, transform: 'translateY(-4px) scale(.98)' }],
      { channel: 'translator-popover', duration: 140 }).finished.then(completed => {
      if (completed && disclosure.classList.contains('translator-disclosure-closing')) close();
    });
  }

  async copy(text) {
    if (await this.app.copyTextToClipboard(text)) this.app.toast(t('Скопировано'));
  }

  stopSpeaking() {
    if (!this.utterance) return;
    this.utterance = null;
    window.speechSynthesis.cancel();
  }

  speak(text, language) {
    const speech = window.speechSynthesis;
    if (!text || !speech || !window.SpeechSynthesisUtterance) return;
    const voices = speech.getVoices();
    const matches = voices.filter(voice => voice.lang.split(/[-_]/)[0] === language.split('-')[0]);
    if (!matches.length && (voices.length || language === 'grc')) {
      this.app.toast(t('Для этого языка нет голоса на устройстве.'));
      return;
    }
    this.stopSpeaking();
    const utterance = this.utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = language;
    utterance.voice = matches.find(voice => voice.localService && voice.lang.toLowerCase() === language.toLowerCase())
      || matches.find(voice => voice.localService) || matches[0] || null;
    utterance.onend = utterance.onerror = event => {
      if (this.utterance !== utterance) return;
      this.utterance = null;
      if (event.type === 'error') this.app.toast(t('Не удалось озвучить текст.'));
    };
    speech.speak(utterance);
  }

  cancel() {
    clearTimeout(this.timer);
    this.batch?.controller.abort();
    this.batch = null;
    this.slots = this.slots.map(slot => {
      if (!slot?.pending) return slot;
      const { pending, ...previous } = slot;
      return previous.word ? previous : null;
    });
  }

  resetSlots() {
    this.cancel();
    this.slots = this.preferences.languages.map(() => null);
  }

  changeText(text, automatic = this.preferences.automatic) {
    if (text === this.input) return;
    const previous = this.input.trim();
    this.input = text;
    if (this.input.trim() === previous) { this.renderStatus(); return; }
    this.stopSpeaking();
    if (this.input.trim()) this.cancel();
    else {
      this.submittedWord = '';
      this.resetSlots();
    }
    this.refresh();
    if (automatic) this.schedule();
  }

  schedule() {
    if (this.visible && this.input.trim() && fitsTranslationLimit(this.input)) this.timer = setTimeout(() => void this.run(), 480);
  }

  activeSlot(index) {
    const slot = this.slots[index];
    return slot?.word === this.input.trim() && slot.sourceLanguage === this.preferences.sourceLanguage && !slot.pending && slot.value ? slot : null;
  }

  async run(indices, refresh = false) {
    clearTimeout(this.timer);
    const word = this.input.trim();
    if (!word || !fitsTranslationLimit(word)) return;
    await Promise.all([this.loading, this.historyReady]);
    if (word !== this.input.trim() || !this.visible || this.app.resettingData || this.app.importingProject) return;
    const { engine, languages, sourceLanguage } = this.preferences;
    const signature = JSON.stringify([word, sourceLanguage, engine, languages]);
    if (this.batch?.signature === signature && !refresh) return;
    const requested = new Set(this.submittedWord === word && indices ? indices : this.slots.keys());
    this.slots.forEach((slot, index) => { if (slot?.pending) requested.add(index); });
    this.cancel();
    const controller = new AbortController();
    const batch = this.batch = { signature, controller };
    this.submittedWord = word;
    if (this.history[0]?.text !== word || this.history[0]?.sourceLanguage !== sourceLanguage) this.setHistory([{ text: word, sourceLanguage }, ...this.history]);
    const jobs = new Map();
    for (const index of requested) {
      const language = languages[index];
      this.slots[index] = { ...this.slots[index], pending: true };
      if (!jobs.has(language)) jobs.set(language, []);
      jobs.get(language).push(index);
    }
    this.refresh();
    const queue = jobs.entries();
    const work = async () => {
      for (const [language, slots] of queue) {
        if (controller.signal.aborted) return;
        const key = JSON.stringify([word, sourceLanguage, engine, language]);
        const cached = this.cache.get(key);
        let value = !refresh && cached?.expires > Date.now() ? cached.value : null;
        try { value ||= await translateWord(word, language, engine, controller.signal, undefined, sourceLanguage); }
        catch { if (controller.signal.aborted) return; }
        if (controller.signal.aborted) return;
        if (value && value.provider !== 'local') {
          this.cache.delete(key);
          this.cache.set(key, { value, expires: Date.now() + 600_000 });
          if (this.cache.size > 120) this.cache.delete(this.cache.keys().next().value);
        }
        for (const index of slots) {
          this.slots[index] = value ? { word, sourceLanguage, value } : { word, sourceLanguage, failed: true };
          this.resultChanges.add(index);
        }
        this.scheduleResults();
      }
    };
    await Promise.all(Array.from({ length: Math.min(jobs.size, 4) }, work));
    if (this.batch === batch) this.batch = null;
  }

  scheduleResults() {
    if (!this.host || this.resultsFrame) return;
    this.resultsFrame = requestAnimationFrame(() => {
      this.resultsFrame = 0;
      if (!this.host) return;
      for (const index of this.resultChanges) this.renderCard(index, true);
      this.resultChanges.clear();
      this.refreshSaveButtons();
      this.renderStatus();
    });
  }

  refresh() {
    if (!this.host) return;
    cancelAnimationFrame(this.resultsFrame);
    this.resultsFrame = 0;
    this.resultChanges.clear();
    this.cards.forEach((_, index) => this.renderCard(index));
    this.refreshSaveButtons();
    this.renderStatus();
  }

  reset(reloadPreferences = false) {
    this.input = '';
    this.submittedWord = '';
    this.stopSpeaking();
    this.resetSlots();
    this.cache.clear();
    this.history = [];
    this.historyLocked = !!this.app.state.settings.e2e && !this.app.state.sessionPassword;
    this.historyVersion = (this.historyVersion || 0) + 1;
    if (reloadPreferences) {
      this.preferences = translationPreferences();
      this.loading = null;
      if (this.visible) void this.load();
    }
    if (this.host) {
      this.field.value = '';
      this.refreshPreferences();
      this.refresh();
      this.renderHistory();
    }
    this.setGlossaryEntries([]);
    this.glossaryLoad = null;
    this.glossaryState = 'loading';
    if (this.visible) {
      this.historyReady = this.refreshHistory();
      void this.loadGlossary(this.glossaryWorld);
    }
  }

  renderStatus() {
    if (!this.host) return;
    const hasText = !!this.input.trim();
    const tooLong = !fitsTranslationLimit(this.input);
    const ready = this.slots.filter((_, index) => this.activeSlot(index)).length;
    const pending = this.slots.some(slot => slot?.pending);
    const failed = this.slots.filter(slot => slot?.failed && slot.word === this.input.trim()).length;
    const draft = hasText && this.input.trim() !== this.submittedWord;
    const status = this.host.querySelector('#translator-status');
    this.field.setAttribute('aria-invalid', String(tooLong));
    this.host.querySelector('button[type="submit"]').disabled = !hasText || tooLong;
    this.host.querySelector('[data-translate="speak-source"]').hidden = !hasText || !window.speechSynthesis;
    this.host.querySelector('[data-translate="clear"]').hidden = !this.input;
    this.host.querySelector('[data-translate="copy-all"]').disabled = !ready;
    const label = tooLong ? msg`Лимит — ${TRANSLATOR_BYTE_LIMIT} байт`
      : pending ? t('Переводим…')
        : draft && !this.preferences.automatic ? t('Нажмите «Перевести», чтобы обновить результаты.')
          : draft && this.slots.some(slot => slot?.value) ? t('Показан предыдущий перевод')
            : failed ? t(ready ? 'Часть переводов недоступна' : 'Перевод недоступен') : '';
    if (status.textContent !== label) status.textContent = label;
    status.classList.toggle('translator-status-error', tooLong);
  }

  renderCard(index, animate = false) {
    const card = this.cards[index];
    const slot = this.slots[index];
    const value = slot?.value;
    const active = !!this.activeSlot(index);
    const content = card.querySelector('.translator-card-content');
    const provider = card.querySelector('.translator-provider');
    const failed = slot?.failed && slot.word === this.input.trim();
    card.dataset.state = slot?.pending ? 'pending' : active ? 'ready' : value ? 'stale' : failed ? 'failed' : 'empty';
    card.classList.toggle('translator-card-preview', !!value && !active);
    card.setAttribute('aria-busy', String(!!slot?.pending));
    card.querySelector('[data-translate="retry"]').hidden = !failed && !(active && (value.provider === 'local' || (value.language === 'el' && this.preferences.languages[index] === 'grc')));
    const copyButton = card.querySelector('[data-translate="copy"]');
    copyButton.hidden = !value;
    copyButton.setAttribute('aria-disabled', String(!active));
    if (!value) {
      this.app.updateSurfaceHTML(content, failed ? escapeHtml(t('Нет перевода')) : '—', { animate: false });
      provider.hidden = true;
      content.removeAttribute('title');
      return;
    }
    const { main, native, variants } = presentTranslation(value, this.preferences.ascii);
    const copy = (text, className, label) => `<button type="button" class="${className}" data-translate="copy-text"
      title="${escapeHtml(t(label))}" dir="auto" aria-disabled="${!active}">${escapeHtml(text)}</button>`;
    const markup = copy(main, 'translator-word', 'Копировать перевод')
      + (native ? copy(native, 'translator-native', 'Копировать оригинал') : '')
      + (variants.length ? `<div class="translator-variants">${variants.map((text, i) => `
        <span class="translator-variant" data-surface-key="variant:${i}">
          ${copy(text, 'translator-term', 'Копировать перевод')}
          <button type="button" class="btn-icon translator-variant-save" data-translate="save-variant" data-choice="${i + 1}"
            aria-label="${escapeHtml(t('Сохранить перевод'))}">${icon('bookmark')}</button>
        </span>`).join('')}</div>` : '');
    const changed = content.__motionMarkup !== markup;
    this.app.updateSurfaceHTML(content, markup, { animate: false });
    const name = t(providerNames[value.provider]);
    const modernGreek = value.language === 'el' && this.preferences.languages[index] === 'grc';
    provider.textContent = modernGreek ? t('Новогреческий') + ' · ' + name : name;
    provider.hidden = !modernGreek && value.provider !== 'local' && value.provider !== 'wiktionary';
    if (provider.hidden) content.title = name;
    else content.removeAttribute('title');
    if (animate && changed && active && this.app.isSurfaceVisible(content)) this.app.runMotion(content, [
      { opacity: .55 }, { opacity: 1 },
    ], { channel: 'translator-result', duration: 210 });
  }
}
