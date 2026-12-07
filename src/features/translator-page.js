import { getLocale, msg, t, ui } from '../core/i18n.js';
import { escapeHtml, uid } from '../core/utils.js';
import { LANGUAGES, PRESETS } from './translator-data.js';
import { glossaryEntries, glossaryEntryKey, glossaryRecordId, groupGlossaryEntries } from './translator-glossary.js';
import {
  ENGINES, EXAMPLES, TRANSLATOR_BYTE_LIMIT, TRANSLATOR_HISTORY, TRANSLATOR_PREFERENCES,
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
    this.glossaryQuery = '';
    this.glossaryLimit = 40;
  }

  surface({ closeButton = false } = {}) {
    return `<section class="translator-page" data-kb-translator${closeButton ? ' data-close-kb' : ''} aria-labelledby="translator-title"></section>`;
  }

  setView(host, owner) {
    const entered = !!host && (!this.visible || host !== this.host);
    if (host !== this.host && this.host) {
      clearTimeout(this.timer);
      this.stopSpeaking();
      this.app.closeSettingsSelects(null, { root: this.host, immediate: true, restoreFocus: false });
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
      this.previousHost = null;
      this.mount();
      this.ownerObserver ||= new MutationObserver(() => this.app.syncTranslatorPage());
      this.ownerObserver.disconnect();
      this.ownerObserver.observe(owner, { attributes: true, attributeFilter: ['class'] });
      void this.load();
      this.historyReady = this.refreshHistory();
      this.app.runMotion(host, [{ opacity: .5, transform: 'translateY(6px)' }, { opacity: 1, transform: 'translateY(0)' }], { channel: 'kb-tab', duration: 260 });
    }
    const worldId = this.app.state.activeLoreId || 'world';
    if (entered || this.glossaryWorld !== worldId) {
      this.glossaryWorld = worldId;
      this.glossaryQuery = '';
      this.glossaryLimit = 40;
      this.host.querySelector('[data-glossary-search]').value = '';
      void this.loadGlossary(worldId);
    }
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
              <summary class="pill-btn" title="Недавние переводы" aria-label="Недавние переводы">${icon('history')} <span>Недавние</span></summary>
              <div class="popover-surface translator-popover">
                <div class="translator-history-head"><strong>Недавние переводы</strong>${action('clear-history', 'Очистить историю', 'trash')}</div>
                <div class="translator-history-list" data-history-list></div>
              </div>
            </details>
            <details class="translator-disclosure" data-translator-options>
              <summary class="tool-btn" title="Настройки перевода" aria-label="Настройки перевода">${icon('cog')}</summary>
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
            <label for="translator-query">Русский</label>
            <div class="translator-query-wrap">
              <textarea class="form-control translator-field" id="translator-query" name="query" rows="1" placeholder="Слово или фраза" maxlength="500" spellcheck="false" enterkeyhint="go" aria-describedby="translator-status"></textarea>
              ${action('speak-source', 'Озвучить исходный текст', 'volume-full')}
              ${action('clear', 'Очистить текст', 'x')}
            </div>
            <button class="pill-btn ai-btn translator-submit" type="submit">${icon('transfer-alt')} <span>Перевести</span></button>
          </div>
          <span class="translator-status" id="translator-status" role="status"></span>
          <div class="translator-examples" data-translate-examples></div>
        </form>
        <div class="translator-workbench">
          <section class="translator-results" aria-labelledby="translator-results-title">
            <header class="translator-results-header">
              <h2 id="translator-results-title">Переводы</h2>
              ${this.app.renderFormSelect('translator-preset', [['', t('Свой набор')], ...presets], '', { id: 'translator-preset', label: t('Набор языков') })}
              ${action('copy-all', 'Копировать всё', 'copy-alt')}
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
                      ${action('speak', 'Озвучить перевод', 'volume-full')}
                      ${action('copy', 'Копировать перевод', 'copy-alt')}
                    </div>
                  </div>
                  <div class="translator-card-content"></div>
                  <span class="translator-provider"></span>
                </article>`).join('')}
            </div>
          </section>
          <aside class="translator-glossary" aria-labelledby="translator-glossary-title">
            <header class="translator-glossary-header">
              <h2 id="translator-glossary-title">${icon('book-bookmark')} Сохранённые</h2>
              <span class="translator-glossary-count" data-glossary-count aria-live="polite"></span>
            </header>
            <div class="translator-language-search" data-glossary-filter>
              ${icon('search-alt')}
              <input type="search" class="form-control" data-glossary-search aria-label="Найти сохранённый перевод" placeholder="Поиск по словам и переводам">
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
    const examples = this.host.querySelector('[data-translate-examples]');
    for (const term of EXAMPLES) examples.append(this.termButton(term, 'example'));
    this.field.addEventListener('compositionstart', () => { this.composing = true; clearTimeout(this.timer); });
    this.field.addEventListener('compositionend', () => { this.composing = false; this.changeText(this.field.value); });
    this.field.addEventListener('input', () => { if (!this.composing) this.changeText(this.field.value); });
    this.host.querySelector('[data-glossary-search]').oninput = event => {
      this.glossaryQuery = event.target.value;
      this.glossaryLimit = 40;
      this.renderGlossary();
    };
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
      const disclosure = this.host.querySelector('details[open]');
      if (!disclosure) return;
      event.stopPropagation();
      disclosure.open = false;
      disclosure.querySelector('summary').focus();
    };
    this.refreshPreferences();
    this.refresh();
    this.renderHistory();
    this.setGlossaryView(false);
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

  async loadGlossary(worldId) {
    const token = this.glossaryLoad = {};
    this.setGlossaryEntries([]);
    this.glossaryState = 'loading';
    this.renderGlossary();
    this.refreshSaveButtons();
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
        this.renderGlossary();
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

  translationChoices(value) {
    const source = this.input.trim();
    const { main, native, variants } = presentTranslation(value, this.preferences.ascii);
    const variantSource = new Map(value.variants.map(raw => [presentTranslation({ text: raw, variants: [] }, this.preferences.ascii).main, raw]));
    return [{ text: main, native }, ...variants.map(text => ({ text, native: variantSource.get(text) !== text ? variantSource.get(text) : '' }))]
      .map(item => ({ ...item, source, language: value.language }));
  }

  async saveChoice(worldId, choice) {
    const key = glossaryEntryKey(choice);
    const changed = await this.updateGlossary(worldId, entries => entries.some(entry => glossaryEntryKey(entry) === key)
      ? entries : [...entries, { ...choice, id: uid('word') }]);
    if (changed) this.app.toast(t('Перевод сохранён'));
    return changed;
  }

  async chooseTranslation(value) {
    const worldId = this.glossaryWorld;
    const choices = this.translationChoices(value);
    if (choices.length === 1) {
      await this.saveChoice(worldId, choices[0]);
      return;
    }
    const overlay = document.getElementById('form-overlay');
    this.app.presentFormModal(ui`
      <section class="form-modal utility-modal">
        <div class="modal-head-row"><h2>Сохранить перевод</h2><button type="button" class="btn-icon" data-close-choices aria-label="Закрыть">${icon('x')}</button></div>
        <div class="utility-list translator-save-choices">
          ${choices.map((choice, index) => `<button type="button" class="utility-row" data-translation-choice="${index}" ${this.saved(choice) ? 'disabled' : ''}>
            ${icon(this.saved(choice) ? 'check' : 'bookmark')}<div><strong dir="auto">${escapeHtml(choice.text)}</strong>${choice.native ? `<small dir="auto">${escapeHtml(choice.native)}</small>` : ''}</div>
          </button>`).join('')}
        </div>
      </section>`);
    overlay.querySelector('[data-close-choices]').onclick = () => this.app.closeOverlay(overlay);
    const list = overlay.querySelector('.translator-save-choices');
    list.onclick = async event => {
      const button = event.target.closest('[data-translation-choice]');
      if (!button || button.disabled) return;
      button.disabled = true;
      const saved = await this.saveChoice(worldId, choices[Number(button.dataset.translationChoice)]);
      if (!saved) button.disabled = false;
      else {
        button.firstElementChild.className = 'bx bx-check';
        list.querySelector('button:not(:disabled)')?.focus();
      }
    };
    list.querySelector('button:not(:disabled)')?.focus();
  }

  refreshSaveButtons() {
    if (!this.host) return;
    this.cards.forEach((card, index) => {
      const button = card.querySelector('[data-translate="save"]');
      const value = this.slots[index]?.value;
      const choices = value ? this.translationChoices(value) : [];
      const saved = choices.filter(choice => this.saved(choice)).length;
      const complete = !!choices.length && saved === choices.length;
      button.hidden = !value || this.glossaryState !== 'ready';
      button.disabled = complete;
      button.classList.toggle('translator-saved', saved > 0);
      button.title = t(complete ? 'Перевод сохранён' : 'Сохранить перевод');
      button.setAttribute('aria-label', button.title);
      button.firstElementChild.className = saved ? 'bx bxs-bookmark' : 'bx bx-bookmark';
    });
  }

  setGlossaryView(saved) {
    this.host.dataset.translatorView = saved ? 'glossary' : 'results';
    for (const button of this.host.querySelectorAll('.translator-segments button')) {
      const active = (button.dataset.translate === 'glossary-view') === saved;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    }
    this.app.updateWorkflowSelections(this.host);
  }

  renderGlossary() {
    if (!this.host) return;
    const list = this.host.querySelector('[data-glossary-list]');
    const count = this.host.querySelector('[data-glossary-count]');
    const words = searchLanguage(this.glossaryQuery.trim()).split(/\s+/u);
    const groups = groupGlossaryEntries(this.glossary).reverse().map(group => ({
      ...group,
      translations: group.translations.filter(entry => words.every(word => searchLanguage([
        group.source, entry.text, entry.native || '', this.labels.get(entry.language) || '', entry.language,
      ].join(' ')).includes(word))),
    })).filter(group => group.translations.length);
    count.textContent = this.glossary.length || '';
    this.host.querySelector('[data-glossary-filter]').hidden = !this.glossary.length && !this.glossaryQuery;
    const notice = this.glossaryState === 'loading' ? t('Загрузка…')
      : this.glossaryState === 'locked' ? t('Сохранённые переводы защищены')
        : this.glossaryState === 'error' ? t('Не удалось открыть словарь')
          : this.glossary.length ? t('Совпадений нет') : t('Нажмите на закладку рядом с переводом, чтобы сохранить его.');
    const markup = groups.slice(0, this.glossaryLimit).map(group => `
      <article class="translator-glossary-group" data-surface-key="${escapeHtml(group.source)}">
        <h3><button type="button" class="translator-glossary-source" data-translate="recall-saved" title="${escapeHtml(t('Перевести снова'))}">${escapeHtml(group.source)}</button></h3>
        ${group.translations.map(entry => `<div class="translator-glossary-row" data-entry-id="${escapeHtml(entry.id)}" data-surface-key="${escapeHtml(entry.id)}">
          <div><strong dir="auto">${escapeHtml(entry.text)}</strong><small>${escapeHtml(this.labels.get(entry.language) || entry.language)}${entry.native ? ` · <bdi>${escapeHtml(entry.native)}</bdi>` : ''}</small></div>
          ${action('copy-saved', 'Копировать перевод', 'copy-alt')}
          ${action('remove-saved', 'Удалить сохранённый перевод', 'trash')}
        </div>`).join('')}
      </article>`).join('');
    this.app.updateSurfaceHTML(list, markup
      ? markup + (groups.length > this.glossaryLimit ? ui('<button class="pill-btn translator-glossary-more" type="button" data-translate="more-saved">Показать ещё</button>') : '')
      : `<p class="utility-empty">${escapeHtml(notice)}</p>`);
  }

  setHistory(history) {
    if (this.historyLocked || (this.app.state.settings.e2e && !this.app.state.sessionPassword)) return;
    this.historyVersion = (this.historyVersion || 0) + 1;
    this.history = translationHistory(history);
    this.renderHistory();
    void this.save(TRANSLATOR_HISTORY, this.history);
  }

  termButton(term, actionName) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'translator-term';
    button.dataset.translate = actionName;
    button.textContent = term;
    return button;
  }

  renderHistory() {
    if (!this.host) return;
    const list = this.host.querySelector('[data-history-list]');
    this.host.querySelector('[data-translate="clear-history"]').hidden = !this.history.length;
    if (this.history.length) {
      list.replaceChildren(...this.history.map(term => {
        const button = this.termButton(term, 'recall');
        button.classList.add('floating-menu-item');
        button.title = term;
        return button;
      }));
    } else {
      list.textContent = t(this.historyLocked ? 'История защищена' : 'История пуста');
    }
  }

  refreshPreferences() {
    const { engine, automatic, ascii, languages } = this.preferences;
    this.syncChoice('#translator-engine', engine);
    this.syncChoice('#translator-preset', Object.keys(PRESETS).find(id => PRESETS[id].every((code, index) => code === languages[index])) || '');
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
      if (preferences.automatic && !this.slots.some(Boolean)) this.schedule();
    } else if (target.matches('#translator-engine')) {
      preferences.engine = target.value;
      this.resetSlots();
      if (this.input.trim()) void this.run();
    } else if (target.matches('#translator-preset')) {
      preferences.languages = [...PRESETS[target.value]];
      this.resetSlots();
      if (this.input.trim()) void this.run();
    } else return;
    this.savePreferences();
  }

  savePreferences() {
    this.preferencesVersion = (this.preferencesVersion || 0) + 1;
    this.refreshPreferences();
    this.refresh();
    void this.save(TRANSLATOR_PREFERENCES, structuredClone(this.preferences));
  }

  chooseLanguage(index) {
    const current = this.preferences.languages[index];
    const overlay = document.getElementById('form-overlay');
    this.app.presentFormModal(ui`
      <section class="form-modal utility-modal translator-language-dialog">
        <div class="modal-head-row">
          <h2>Язык перевода</h2>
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
    const entries = [...this.labels].map(([code, name]) => {
      const label = escapeHtml(name);
      const selected = code === current;
      const markup = `<button type="button" class="utility-row" data-target-language="${code}" ${selected ? 'aria-current="true"' : ''}>
        ${icon('globe')}<div><strong>${label}</strong><small>${code}</small></div>${icon(selected ? 'check' : 'chevron-right')}
      </button>`;
      return { searchable: searchLanguage(name + ' ' + code), markup };
    });
    const render = () => {
      const words = searchLanguage(field.value.trim()).split(/\s+/u);
      list.innerHTML = entries.filter(entry => words.every(word => entry.searchable.includes(word))).map(entry => entry.markup).join('');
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
      this.preferences.languages[index] = code;
      this.slots[index] = null;
      this.savePreferences();
      if (this.input.trim()) void this.run([index]);
    };
    render();
    field.focus({ preventScroll: true });
  }

  async click(event) {
    const button = event.target.closest('button[data-translate]');
    const disclosure = event.target.closest('summary');
    if (disclosure) {
      this.host.querySelectorAll('details[open]').forEach(item => { if (item !== disclosure.parentElement) item.open = false; });
      return;
    }
    if (!event.target.closest('details')) this.host.querySelectorAll('details[open]').forEach(item => { item.open = false; });
    if (!button) return;
    const index = Number(button.closest('[data-translation-slot]')?.dataset.translationSlot);
    const value = this.slots[index]?.value;
    switch (button.dataset.translate) {
      case 'results-view':
      case 'glossary-view':
        this.setGlossaryView(button.dataset.translate === 'glossary-view');
        break;
      case 'save':
        if (value) await this.chooseTranslation(value);
        break;
      case 'copy-saved': {
        const entry = this.glossary.find(item => item.id === button.closest('[data-entry-id]').dataset.entryId);
        if (entry) await this.copy(entry.text);
        break;
      }
      case 'remove-saved': {
        const { entryId } = button.closest('[data-entry-id]').dataset;
        await this.updateGlossary(this.glossaryWorld, entries => entries.filter(entry => entry.id !== entryId));
        break;
      }
      case 'more-saved':
        this.glossaryLimit += 40;
        this.renderGlossary();
        break;
      case 'choose-language':
        this.chooseLanguage(index);
        break;
      case 'example':
      case 'recall':
      case 'recall-saved':
        button.closest('details')?.removeAttribute('open');
        if (button.dataset.translate === 'recall-saved') this.setGlossaryView(false);
        this.field.value = button.textContent;
        this.changeText(button.textContent, false);
        if (button.dataset.translate === 'recall') this.host.querySelector('[data-translator-history] summary').focus();
        await this.run();
        break;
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
        this.speak(this.input.trim(), 'ru-RU');
        break;
      case 'speak':
        if (value) this.speak(value.text, value.language);
        break;
      case 'copy':
        if (value) await this.copy(presentTranslation(value, this.preferences.ascii).main);
        break;
      case 'copy-text':
        await this.copy(button.textContent);
        break;
      case 'copy-all': {
        const lines = this.slots.flatMap(slot => {
          if (!slot?.value) return [];
          const value = slot.value;
          const { main, native, variants } = presentTranslation(value, this.preferences.ascii);
          return [this.labels.get(value.language) + ' — ' + main + (native ? ' (' + native + ')' : '') + (variants.length ? '\n  ' + variants.join(' · ') : '')];
        });
        if (lines.length) await this.copy([t('Русский') + ' — ' + this.input.trim(), ...lines].join('\n'));
        break;
      }
    }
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
    this.batch?.abort();
    this.batch = null;
  }

  resetSlots() {
    this.cancel();
    this.slots = this.preferences.languages.map(() => null);
  }

  changeText(text, automatic = this.preferences.automatic) {
    if (text === this.input) return;
    this.input = text;
    this.stopSpeaking();
    this.resetSlots();
    this.refresh();
    if (automatic) this.schedule();
  }

  schedule() {
    if (this.visible && this.input.trim() && fitsTranslationLimit(this.input)) this.timer = setTimeout(() => void this.run(), 480);
  }

  async run(indices = this.slots.map((_, index) => index), refresh = false) {
    clearTimeout(this.timer);
    const input = this.input;
    const word = input.trim();
    if (!word || !fitsTranslationLimit(word)) return;
    await Promise.all([this.loading, this.historyReady]);
    if (input !== this.input || !this.visible || this.app.resettingData || this.app.importingProject) return;
    const requested = new Set(indices);
    this.slots.forEach((slot, index) => { if (slot?.pending) requested.add(index); });
    this.cancel();
    const batch = this.batch = new AbortController();
    const { engine, languages } = this.preferences;
    if (this.history[0] !== word) this.setHistory([word, ...this.history]);
    const jobs = new Map();
    for (const index of requested) {
      const language = languages[index];
      this.slots[index] = { pending: true };
      if (!jobs.has(language)) jobs.set(language, []);
      jobs.get(language).push(index);
    }
    this.refresh();
    const queue = jobs.entries();
    const work = async () => {
      for (const [language, slots] of queue) {
        if (batch.signal.aborted) return;
        const key = JSON.stringify([word, engine, language]);
        const cached = this.cache.get(key);
        let value = !refresh && cached?.expires > Date.now() ? cached.value : null;
        try { value ||= await translateWord(word, language, engine, batch.signal); }
        catch { if (batch.signal.aborted) return; }
        if (batch.signal.aborted) return;
        if (value && value.provider !== 'local') {
          this.cache.delete(key);
          this.cache.set(key, { value, expires: Date.now() + 600_000 });
          if (this.cache.size > 120) this.cache.delete(this.cache.keys().next().value);
        }
        for (const index of slots) {
          this.slots[index] = value ? { value } : { failed: true };
          if (this.host) this.renderCard(index, true);
        }
        this.refreshSaveButtons();
        this.renderStatus();
      }
    };
    await Promise.all(Array.from({ length: Math.min(jobs.size, 4) }, work));
    if (this.batch === batch) this.batch = null;
  }

  refresh() {
    this.cards.forEach((_, index) => this.renderCard(index));
    this.refreshSaveButtons();
    this.renderStatus();
  }

  reset(reloadPreferences = false) {
    this.input = '';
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
    const ready = this.slots.filter(slot => slot?.value).length;
    const pending = this.slots.some(slot => slot?.pending);
    const failed = this.slots.filter(slot => slot?.failed).length;
    const status = this.host.querySelector('#translator-status');
    this.field.setAttribute('aria-invalid', String(tooLong));
    this.host.querySelector('button[type="submit"]').disabled = !hasText || tooLong;
    this.host.querySelector('[data-translate="speak-source"]').hidden = !hasText || !window.speechSynthesis;
    this.host.querySelector('[data-translate="clear"]').hidden = !this.input;
    this.host.querySelector('[data-translate="copy-all"]').disabled = !ready;
    this.host.querySelector('[data-translate-examples]').hidden = hasText;
    const label = tooLong ? msg`Лимит — ${TRANSLATOR_BYTE_LIMIT} байт` : pending ? t('Переводим…') : failed ? t(ready ? 'Часть переводов недоступна' : 'Перевод недоступен') : '';
    if (status.textContent !== label) status.textContent = label;
    status.classList.toggle('translator-status-error', tooLong);
  }

  renderCard(index, animate = false) {
    const card = this.cards[index];
    const slot = this.slots[index];
    const value = slot?.value;
    const content = card.querySelector('.translator-card-content');
    const provider = card.querySelector('.translator-provider');
    card.dataset.state = slot?.pending ? 'pending' : value ? 'ready' : slot?.failed ? 'failed' : 'empty';
    card.setAttribute('aria-busy', String(!!slot?.pending));
    card.querySelector('[data-translate="retry"]').hidden = !slot?.failed && value?.provider !== 'local' && !(value?.language === 'el' && this.preferences.languages[index] === 'grc');
    card.querySelector('[data-translate="copy"]').hidden = !value;
    card.querySelector('[data-translate="speak"]').hidden = !value || !window.speechSynthesis;
    provider.textContent = '';
    provider.hidden = true;
    content.removeAttribute('title');
    if (!value) {
      content.textContent = slot?.failed ? t('Нет перевода') : '—';
      return;
    }
    const { main, native, variants } = presentTranslation(value, this.preferences.ascii);
    const primary = this.termButton(main, 'copy-text');
    primary.className = 'translator-word';
    primary.dir = 'auto';
    primary.title = t('Копировать перевод');
    const nodes = [primary];
    if (native) {
      const original = this.termButton(native, 'copy-text');
      original.className = 'translator-native';
      original.dir = 'auto';
      original.lang = value.language;
      original.title = t('Копировать оригинал');
      nodes.push(original);
    }
    if (variants.length) {
      const list = document.createElement('div');
      list.className = 'translator-variants';
      for (const variant of variants) list.append(this.termButton(variant, 'copy-text'));
      nodes.push(list);
    }
    content.replaceChildren(...nodes);
    const name = t(providerNames[value.provider]);
    const modernGreek = value.language === 'el' && this.preferences.languages[index] === 'grc';
    provider.textContent = modernGreek ? t('Новогреческий') + ' · ' + name : name;
    provider.hidden = !modernGreek && value.provider !== 'local' && value.provider !== 'wiktionary';
    if (provider.hidden) content.title = name;
    if (animate && this.visible) this.app.runMotion(content, [
      { opacity: .45, transform: 'translateY(4px)' }, { opacity: 1, transform: 'translateY(0)' },
    ], { channel: 'translator-result', duration: 190 });
  }
}
