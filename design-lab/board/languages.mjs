import { getLocale } from '/src/core/i18n.js';
import { LANGUAGES, PRESETS } from '/src/features/translator-data.js';
import { TRANSLATOR_PREFERENCES, translationPreferences } from '/src/features/translator-model.js';

const text = (ru,uk,en) => ({ru,uk,en})[getLocale()] || ru;

function tool(icon, title) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'btn-icon';
  button.title = title;
  button.setAttribute('aria-label',title);
  const glyph = document.createElement('i');
  glyph.className = 'bx bx-' + icon;
  button.append(glyph);
  return button;
}

function readPreferences(value) {
  const settings = translationPreferences(value);
  if (Array.isArray(value?.languages)) {
    const languages = [...new Set(value.languages.filter(code => LANGUAGES.has(code)))];
    if (languages.length) settings.languages = languages;
  }
  return settings;
}

// The stock preferences reader always maps over the ten default slots.
function loadPreferences() {
  if (!this.loading) {
    const version = this.preferencesVersion;
    const loading = this.app.db.get('settings', TRANSLATOR_PREFERENCES).then(record => {
      if (this.loading !== loading || version !== this.preferencesVersion) return;
      this.preferences = readPreferences(record?.value);
      this.resetSlots();
      if (this.host) {
        this.refreshPreferences();
        this.refresh();
      }
    }).catch(error => console.warn('Translator preferences:', error));
    this.loading = loading;
  }
  return this.loading;
}

function fitLanguages(page) {
  const { grid, scroller, add, counter } = page.languageTools;
  if (!grid.isConnected || !grid.clientWidth) return;
  const style = getComputedStyle(grid);
  const columns = style.gridTemplateColumns.split(' ').length;
  const gap = parseFloat(style.rowGap);
  const row = parseFloat(style.getPropertyValue('--language-row'));
  const bottom = Math.min(scroller.getBoundingClientRect().bottom,window.innerHeight);
  const available = bottom - (grid.getBoundingClientRect().top + scroller.scrollTop) - 20;
  const count = page.preferences.languages.length;
  const rows = Math.ceil(count / columns);
  const remainingRows = Math.floor((available - grid.offsetHeight) / (row + gap));
  const limit = Math.min(LANGUAGES.size, Math.max(count, (rows + remainingRows) * columns));
  const caption = count + ' / ' + limit;
  if (counter.textContent !== caption) counter.textContent = caption;
  const full = count >= limit;
  const title = count >= LANGUAGES.size ? text('Все языки добавлены','Усі мови додано','All languages added')
    : full ? text('Нет места для ещё одного языка. Расширьте окно или уберите язык.',
      'Бракує місця для ще однієї мови. Розширте вікно або приберіть мову.',
      'Widen the window or remove a language to make space.')
    : text('Добавить язык','Додати мову','Add language');
  add.title = title;
  add.setAttribute('aria-disabled',String(full));
  add.setAttribute('aria-label',title);
}

function removeLanguage(page, card) {
  const index = page.cards.indexOf(card);
  if (index < 0 || page.cards.length <= 1) return;
  const pending = page.slots.some(slot => slot?.pending) || !!page.timer;
  page.cancel();
  page.preferences.languages.splice(index,1);
  page.slots.splice(index,1);
  page.cards.splice(index,1);
  const update = () => {
    card.remove();
    page.savePreferences();
  };
  if (page.app.shouldReduceSurfaceMotion()) update();
  else page.app.animateLayoutTransition(page.languageTools.grid,update,{targets:page.cards,duration:.28});
  if (pending) page.translateConfigured(page.slots.flatMap((slot,i) => slot?.value ? [] : [i]));
}

function buildTools(page) {
  const { host } = page;
  const grid = host.querySelector('.translator-grid');
  const scroller = host.closest('.kb-main,.workspace-pane-body,.mobile-panel-body,.mobile-tab-surface') || host.parentElement;
  const template = page.cards[0].cloneNode(true);
  const add = tool('plus',text('Добавить язык','Додати мову','Add language'));
  add.className = 'pill-btn language-add';
  add.setAttribute('aria-haspopup','dialog');
  add.append(document.createTextNode(text('Язык','Мова','Language')));
  add.onclick = () => {
    fitLanguages(page);
    if (add.getAttribute('aria-disabled') === 'true') return;
    page.chooseLanguage(page.cards.length);
  };
  const counter = document.createElement('span');
  counter.className = 'language-count';
  host.querySelector('#translator-results-title').append(counter);
  host.querySelector('[data-translate="copy-all"]').before(add);
  const observer = new ResizeObserver(() => {
    if (page.languageTools?.grid === grid) fitLanguages(page);
  });
  const observe = () => {
    for (const node of [grid,scroller,host.querySelector('.translator-source'),host.querySelector('.translator-results-header')]) observer.observe(node);
  };
  page.languageTools = { grid, scroller, add, template, counter, observer, observe };
  observe();
}

function syncLanguages(page) {
  if (!page.languageTools || !page.host.contains(page.languageTools.grid)) {
    page.languageTools?.observer.disconnect();
    buildTools(page);
  }
  const { grid,template } = page.languageTools;
  const { languages } = page.preferences;
  if (page.slots.length !== languages.length) page.resetSlots();
  while (page.cards.length > languages.length) page.cards.pop().remove();
  while (page.cards.length < languages.length) {
    const card = template.cloneNode(true);
    page.cards.push(card);
    grid.append(card);
    if (!page.app.shouldReduceSurfaceMotion()) {
      page.app.runMotion(card,[{opacity:0,translate:'0 8px'},{opacity:1,translate:'0 0'}],{channel:'translator-result',duration:260});
    }
  }
  page.cards.forEach((card,index) => {
    card.dataset.translationSlot = index;
    let remove = card.querySelector('.language-remove');
    if (!remove) {
      remove = tool('x','');
      remove.classList.add('language-remove');
      remove.onclick = () => removeLanguage(page,card);
      card.querySelector('.translator-card-actions').append(remove);
    }
    remove.hidden = languages.length === 1;
    remove.title = text('Убрать язык','Прибрати мову','Remove language') + ' · ' + page.labels.get(languages[index]);
    remove.setAttribute('aria-label',remove.title);
  });
  fitLanguages(page);
}

export function enableLanguages(page) {
  const preferences = page.refreshPreferences.bind(page);
  const choose = page.chooseLanguage.bind(page);
  const view = page.setView.bind(page);
  page.load = loadPreferences;
  page.setView = (host,owner) => {
    if (host !== page.host) {
      page.languageTools?.observer.disconnect();
      if (host && page.languageTools && host.contains(page.languageTools.grid)) {
        page.languageTools.observe();
      }
    }
    return view(host,owner);
  };
  page.refreshPreferences = () => {
    syncLanguages(page);
    preferences();
    if (page.preferences.languages.length !== PRESETS.custom_core.length) page.syncChoice('#translator-preset','');
  };
  page.chooseLanguage = index => {
    if (index === undefined) return choose();
    // Keep the built-in dialog, its keyboard navigation and its query ranking.
    const labels = page.labels;
    const used = new Set(page.preferences.languages);
    used.delete(page.preferences.languages[index]);
    page.labels = new Map([...labels].filter(([code]) => !used.has(code)));
    try { choose(index); } finally { page.labels = labels; }
  };
}
