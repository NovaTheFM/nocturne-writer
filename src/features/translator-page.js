import { getLocale, msg, t, ui } from '../core/i18n.js';
import { escapeHtml } from '../core/utils.js';
import { LANGUAGES, PRESETS } from './translator-data.js';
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
  }

  setView(host, visible, focus = false) {
    if (!host) return;
    const entered = visible && (!this.visible || host !== this.host);
    if (!visible && this.visible) {
      clearTimeout(this.timer);
      this.stopSpeaking();
      this.app.closeSettingsSelects(null, { root: host, immediate: true, restoreFocus: false });
      host.querySelectorAll('details[open]').forEach(item => { item.open = false; });
    }
    host.hidden = !visible;
    this.visible = visible;
    if (!visible) return;
    if (host !== this.host) {
      this.host = host;
      this.mount();
    }
    if (entered) {
      void this.load();
      this.historyReady = this.refreshHistory();
      this.app.runMotion(host.querySelector('.translator-workbench'), [
        { opacity: .5, transform: 'translateY(8px)' }, { opacity: 1, transform: 'translateY(0)' },
      ], { channel: 'translator-page', duration: 260 });
    }
    if (focus) (this.app.isMobileLayout() ? host.querySelector('h1') : this.field).focus({ preventScroll: true });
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
      <div class="translator-layout">
        <header class="toolbar translator-header">
          <div class="toolbar-left">
            <button class="tool-btn translator-back" type="button" data-action="close-translator" aria-label="Вернуться к рукописи" title="Вернуться к рукописи">${icon('arrow-back')}</button>
            <span class="tool-divider" aria-hidden="true"></span>
            <h1 id="translator-title" tabindex="-1">Переводчик</h1>
          </div>
          <div class="toolbar-right">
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
          </div>
        </header>
        <div class="translator-workbench">
          <form class="translator-source" autocomplete="off">
            <header class="panel-header translator-panel-head">
              <div class="panel-title">${icon('edit-alt')}<label for="translator-query">Русский</label></div>
              ${action('speak-source', 'Озвучить исходный текст', 'volume-full')}
              ${action('clear', 'Очистить текст', 'x')}
            </header>
            <textarea class="form-control translator-field" id="translator-query" name="query" placeholder="Слово или фраза" maxlength="500" spellcheck="false" enterkeyhint="go" aria-describedby="translator-status"></textarea>
            <footer class="translator-source-actions">
              <span class="translator-status" id="translator-status" role="status"></span>
              <button class="pill-btn ai-btn translator-submit" type="submit">${icon('transfer-alt')} <span>Перевести</span></button>
            </footer>
            <div class="translator-examples" data-translate-examples></div>
          </form>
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
        </div>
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
  }

  async load() {
    if (!this.loading) {
      const version = this.preferencesVersion;
      const loading = this.app.db.get('settings', TRANSLATOR_PREFERENCES).then(record => {
        if (version !== this.preferencesVersion || this.loading !== loading) return;
        this.preferences = translationPreferences(record?.value);
        this.refreshPreferences();
        this.refresh();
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
      case 'choose-language':
        this.chooseLanguage(index);
        break;
      case 'example':
      case 'recall':
        button.closest('details')?.removeAttribute('open');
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
          this.renderCard(index, true);
        }
        this.renderStatus();
      }
    };
    await Promise.all(Array.from({ length: Math.min(jobs.size, 4) }, work));
    if (this.batch === batch) this.batch = null;
  }

  refresh() {
    this.cards.forEach((_, index) => this.renderCard(index));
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
    if (this.visible) this.historyReady = this.refreshHistory();
  }

  renderStatus() {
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
