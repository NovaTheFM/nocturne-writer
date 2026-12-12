import { Database } from '/src/core/db.js';
import { saveLocalePreference } from '/src/core/i18n.js';
import { defaultSettings } from '/src/core/defaults.js';

const $ = (selector, root = document) => root.querySelector(selector);
const root = document.documentElement;
const choices = new Map([
  ['1a', 'Карточка'], ['1b', 'Путь'], ['1c', 'Вкладка'],
  ['3a', 'Лента'], ['3b', 'Дуэт'], ['3c', 'Палитра'],
  ['0', 'Исходная'], ['1', 'Строка'], ['2', 'Фокус'], ['3', 'Острова']
]);
const shortcuts = ['0', ...Array.from(choices.keys()).slice(0, 6)];
const query = new URLSearchParams(location.search);
const requested = query.get('v')?.toLowerCase();
let version = choices.has(requested) ? requested : '1a';
const icon = name => '<i class="bx bx-' + name + '" aria-hidden="true"></i>';
function element(tag, cls, markup = '') {
  const el = document.createElement(tag);
  el.className = cls;
  el.innerHTML = markup;
  return el;
}
function button(label, markup, cls = 'lab-key') {
  const el = element('button', cls, markup);
  el.type = 'button';
  el.title = label;
  el.setAttribute('aria-label', label);
  return el;
}

async function start() {
  if (!root.hasAttribute('data-lab-loading') || location.hostname !== '127.0.0.1') throw Error('Откройте тестовый сервер Nocturne');
  const db = new Database();
  await db.open({ initialSettings: { ...defaultSettings, automaticBackups: false } });
  await saveLocalePreference(db, 'ru');
  const stories = [
    ['Письмо без адреса', 'Конверт на подоконнике', 'На конверте было только её имя, выведенное тонкими чернилами. У почтальона, который принёс письмо, она не успела спросить даже времени.'],
    ['Последний трамвай', 'Дорога через старый город', 'Последний трамвай уходил в одиннадцать. Лина прибежала на остановку за минуту до отправления и сразу узнала в вагоне знакомое пальто.'],
    ['Свет в окне', 'Встреча у старой обсерватории', 'В доме напротив зажглось окно. Лина перестала крутить ключ в замке и подняла голову. За три года, что она жила на этой улице, в башне обсерватории ни разу не горел свет.',
      'На подоконнике стояла лампа с зелёным абажуром. Кто-то прошёл мимо неё, задел плечом, и по потолку медленно качнулась длинная тень.',
      '— Ты ведь тоже это видишь?',
      'Лина обернулась. На нижней ступеньке сидел мальчишка в мокрой куртке. Он придерживал коленом велосипед, а в руке у него был точно такой же конверт, как у неё.',
      '— Давно ты здесь?',
      '— С половины девятого. Они уже дважды зажигали свет. Если ещё раз зажгут, мне велели идти наверх.',
      'Она снова посмотрела на башню. В окне было темно. Посреди улицы, в полосе света от фонаря, медленно оседала мелкая дождевая пыль.',
      '— А кто тебе велел?',
      'Мальчишка перевернул конверт, и Лина увидела на обороте свой почерк.'],
    ['Три минуты до рассвета', 'Запись на полях карты', 'Бумага была такой тонкой, что сквозь неё проступал узор деревянного стола. Лина разгладила карту и обвела карандашом знакомый поворот.'],
    ['Там, где заканчивается железная дорога', 'По ту сторону залива', 'Поезд остановился в поле. За окном едва заметно серела полоска моря.'],
    ['Черновик финала', 'Разговор на крыше', 'Под утро они всё-таки поднялись на крышу.'],
  ];
  if (!await db.get('settings', 'toolbar-lab-seeded')) {
    for (const [order, [title, description, ...text]] of stories.entries()) {
      const id = 'lab-' + order;
      const blocks = [title, ...text].map((html, i) => ({ id: id + '-' + i, type: i ? 'paragraph' : 'heading', html }));
      await db.put('docs', { id, title, description, summary: description, order, folderId: order === 5 ? 'drafts' : 'manuscript',
        loreId: 'world', createdAt: Date.now(), updatedAt: Date.now(), docType: 'document', ast: { type: 'doc', blocks } });
    }
    await db.put('settings', { id: 'toolbar-lab-seeded', value: true });
  }
  db.db.close();
  await import('/src/main.js');
  const app = window.nocturneApp;
  const deadline = performance.now() + 20000;
  while (!app.startupInteractionReady) {
    if (performance.now() > deadline || document.body.classList.contains('boot-error')) throw Error('Не удалось запустить редактор');
    await new Promise(resolve => setTimeout(resolve, 35));
  }
  if (query.get('theme') === 'paper') { app.state.settings.theme = 'paper'; app.applySettings(); }
  if (app.state.docs.some(doc => doc.id === 'lab-2') && app.state.workspace.mode === 'single') app.selectDoc('lab-2');
  if (!query.has('app')) install(app);
  delete root.dataset.labLoading;
}

function install(app) {
  const bar = $('.toolbar');
  const stage = $('#workspace-stage');
  const left = $('.toolbar-left', bar);
  const center = $('.toolbar-center', bar);
  const right = $('.toolbar-right', bar);
  const save = $('#save-indicator');
  const search = $('#search-menu-wrap');
  const divider = element('div','tool-divider');
  bar.className = 'toolbar';
  app.toolbarObserver?.disconnect();
  left.append(save);
  center.append(divider, search);
  bar.insertBefore(center,right);
  $('.toolbar-document',bar).remove();
  $('.toolbar-tools',bar).remove();
  $('#toolbar-more').remove();
  for (const item of [...$('#toolbar-more-menu').children]) {
    item.className = 'pill-btn';
    item.removeAttribute('role');
    $('i:last-child',item)?.remove();
    right.insertBefore(item,$('.ai-btn',right));
  }
  const assistant = $('.ai-btn', right);
  const knowledge = $('.kb-main-btn', left);
  knowledge.title = $('span', knowledge).textContent;
  knowledge.setAttribute('aria-label', knowledge.title);
  const tools = element('div', 'lab-tools');
  const actions = element('div', 'lab-actions');
  const doc = element('div', 'lab-document');
  const heading = element('div', 'lab-heading', icon('file') + '<span class="lab-copy"><small></small><strong></strong></span>');
  const mode = $('.review-mode-trigger', left);
  const hint = () => { mode.title = mode.getAttribute('aria-label'); };
  hint();
  new MutationObserver(hint).observe(mode, { attributes:true, attributeFilter:['aria-label'] });
  const bookmark = element('div', 'lab-bookmark');
  bookmark.id = 'toolbar-bookmarks';
  const previous = button('Предыдущая глава', icon('chevron-left'), 'lab-key lab-previous');
  const next = button('Следующая глава', icon('chevron-right'), 'lab-key lab-next');
  const format = button('Инструменты текста', '<b>Аа</b><span>Формат</span>' + icon('chevron-down'), 'lab-key lab-format');
  const more = button('Дополнительные действия', icon('dots-horizontal-rounded'), 'lab-key lab-more');
  const dock = element('nav', 'lab-dock');
  dock.setAttribute('aria-label', 'Сравнение верхних панелей');
  const layouts = new Map();
  const compare = button('Показать прежние варианты',icon('layer'),'lab-key lab-compare');
  const showOriginals = show => {
    dock.classList.toggle('lab-originals',show);
    compare.setAttribute('aria-pressed',String(show));
    compare.title = show ? 'Показать шесть новых вариантов' : 'Показать прежние варианты';
    compare.setAttribute('aria-label',compare.title);
    compare.innerHTML = show ? icon('arrow-back') : icon('layer');
  };
  compare.onclick = () => showOriginals(!dock.classList.contains('lab-originals'));
  dock.append(compare);
  for (const [code, name] of choices) {
    const shortcut = shortcuts.indexOf(code);
    const label = (code === '0' ? '' : 'V' + code.toUpperCase() + ' · ') + name;
    const key = button(label + (shortcut >= 0 ? ' · Alt+' + shortcut : ''), '<b>' + code.toUpperCase() + '</b><span>' + name + '</span>', 'lab-option');
    key.dataset.code = code;
    key.onclick = () => switchTo(code);
    dock.append(key);
    layouts.set(code,key);
  }
  const theme = button('Переключить тему', icon('sun'));
  const collapse = button('Свернуть сравнение', icon('chevron-down'));
  dock.append(theme, collapse);
  document.body.append(dock);
  doc.append(previous, heading, next, bookmark);
  const panels = new Map([[format, center], [more, right]]);
  let opened = null;
  function close() {
    if (!opened) return;
    opened.setAttribute('aria-expanded', 'false');
    panels.get(opened).classList.remove('lab-open');
    opened = null;
  }
  function list() {
    return [...app.state.docs].sort((a,b) => app.state.folders.findIndex(f => f.id === a.folderId) - app.state.folders.findIndex(f => f.id === b.folderId) || a.order - b.order);
  }
  for (const [key, panel] of panels) {
    key.setAttribute('aria-expanded', 'false');
    key.onclick = () => {
      const wasOpen = opened === key;
      close();
      app.closeAllFloatingMenus();
      if (wasOpen) return;
      opened = key;
      key.setAttribute('aria-expanded','true');
      panel.classList.add('lab-open');
      panel.style.removeProperty('--shift');
      const rect = panel.getBoundingClientRect();
      panel.style.setProperty('--shift', Math.max(10 - rect.left, Math.min(0, innerWidth - 10 - rect.right)) + 'px');
      app.runMotion(panel, [{ opacity:0, translate:'0 -4px' }, { opacity:1, translate:'0 0' }], { channel:'lab', duration:180 });
    };
  }
  for (const [key, offset] of [[previous,-1],[next,1]]) key.onclick = () => {
    const items = list();
    const entry = items[items.findIndex(item => item.id === app.state.activeDocId) + offset];
    if (entry) app.selectDoc(entry.id);
  };
  document.addEventListener('pointerdown', event => {
    if (opened && !opened.contains(event.target) && !panels.get(opened).contains(event.target) && !event.target.closest('#floating-menu-portal')) close();
  }, true);
  right.addEventListener('click', event => {
    if (opened === more && event.target.closest('[data-action]:not([data-action^="toggle-split"]):not([data-action^="toggle-floating"])')) close();
  });
  document.addEventListener('keydown', event => {
    if (event.altKey && !event.ctrlKey && /^Digit[0-6]$/.test(event.code)) {
      event.preventDefault(); switchTo(shortcuts[Number(event.code.at(-1))]);
    } else if (event.key === 'Escape' && opened && !$('#floating-menu-portal .active')) {
      event.preventDefault(); event.stopPropagation(); opened.focus(); close();
    }
  }, true);
  function updateTheme() {
    $('i',theme).className = 'bx ' + (document.body.classList.contains('theme-paper') ? 'bx-moon' : 'bx-sun');
  }
  theme.onclick = () => {
    app.state.settings.theme = app.state.settings.theme === 'paper' ? 'nocturne' : 'paper';
    app.applySettings();
    updateTheme();
  };
  updateTheme();
  collapse.onclick = () => {
    const small = dock.classList.toggle('lab-folded');
    $('i',collapse).className = 'bx ' + (small ? 'bx-layer' : 'bx-chevron-down');
    collapse.title = small ? 'Показать варианты' : 'Свернуть сравнение';
    collapse.setAttribute('aria-label',collapse.title);
  };
  const isIntegrated = () => version !== '0' && innerWidth > 900 && !app.isMobileLayout() && stage.dataset.mode === 'single' && !!app.getDocForPane('primary');
  app.paneDocumentInToolbar = id => id === 'primary' && isIntegrated();
  function refresh() {
    const active = app.getDocForPane('primary');
    const integrate = isIntegrated();
    const key = integrate ? String(version) : '0';
    if (bar.dataset.layout !== key) {
      close();
      bar.dataset.layout = key;
      bar.classList.toggle('lab-new',key.length === 2);
      bar.classList.toggle('lab-float',key.length === 2 && key.startsWith('3'));
      $('i',heading).className = key === '1b' ? 'bx bx-folder' : 'bx bx-file';
      if (integrate && !doc.isConnected) {
        bar.prepend(doc);
        bar.append(tools, actions);
        tools.append(format, center);
        actions.append(search, assistant, more, right);
        doc.insertBefore(save, bookmark);
        divider.hidden = true;
      } else if (!integrate && doc.isConnected) {
        left.append(save);
        center.append(search);
        divider.hidden = false;
        right.insertBefore(assistant, $('#import-input'));
        bar.append(center, right);
        doc.remove(); tools.remove(); actions.remove();
      }
      stage.classList.toggle('lab-integrated', integrate);
      app.bookmarks.menu('primary');
    }
    if (!integrate) return;
    const title = $('.primary-pane > .workspace-pane-header strong',stage)?.textContent || active.title;
    const label = $('strong',heading);
    if (label.textContent !== title) {
      label.textContent = title;
      heading.title = title;
      app.runMotion(label,[{opacity:.4,transform:'translateY(3px)'},{opacity:1,transform:'translateY(0)'}],{channel:'lab-title',duration:230});
    }
    $('small',heading).textContent = active.isNoteDoc ? 'Запись' : app.state.folders.find(f => f.id === active.folderId)?.title || 'Документ';
    const ids = list().map(item => item.id);
    previous.disabled = ids.indexOf(active.id) <= 0;
    next.disabled = ids.indexOf(active.id) < 0 || ids.indexOf(active.id) === ids.length - 1;
    const exit = $('.primary-pane .exit-note-doc-btn',stage);
    if (exit && !$('.lab-exit', doc)) {
      const back = button('Закрыть запись',icon('arrow-back'),'lab-key lab-exit');
      back.onclick = () => $('.primary-pane .exit-note-doc-btn',stage)?.click();
      doc.prepend(back);
    } else if (!exit) $('.lab-exit',doc)?.remove();
  }
  function resize() {
    const width = bar.clientWidth;
    const popup = version === '2' || width < (version.startsWith('3') ? 1070 : 1000) || center.dataset.toolbarReviewMode === 'finalization' && width < 1280;
    if (bar.classList.contains('lab-popup') !== popup) close();
    bar.classList.toggle('lab-popup',popup);
    bar.classList.toggle('lab-narrow',width < 860);
    bar.classList.toggle('lab-small',width < (version.length === 2 ? 800 : 710));
    bar.classList.toggle('lab-compact',width < 1080 && !popup);
    bar.classList.toggle('lab-roomy',width >= 1150);
    bar.classList.toggle('lab-wide',width >= 1310);
  }
  function switchTo(i, animate = true) {
    close();
    app.closeAllFloatingMenus();
    const change = () => { version = i; refresh(); resize(); };
    if (animate && version !== '0' && i !== '0' && doc.isConnected) {
      app.animateLayoutTransition(bar, change, { targets:[heading,bookmark,$('#kb-dropdown'),$('#review-mode-dropdown'),actions], duration:.32 });
    } else change();
    showOriginals(i.length === 1);
    layouts.forEach((item,n) => item.setAttribute('aria-pressed', String(n === i)));
    const url = new URL(location.href);
    url.searchParams.set('v', i);
    history.replaceState(null,'',url);
  }
  const observer = new MutationObserver(refresh);
  observer.observe(stage, { childList:true, subtree:true, characterData:true, attributes:true, attributeFilter:['data-mode'] });
  new MutationObserver(resize).observe(center,{attributes:true, attributeFilter:['data-toolbar-review-mode']});
  new ResizeObserver(() => { refresh(); resize(); }).observe(bar);
  window.matchMedia('(min-width:901px)').addEventListener('change', () => { refresh(); resize(); });
  switchTo(version, false);
}

start().catch(error => {
  console.error(error);
  delete root.dataset.labLoading;
  const message = element('div','lab-failure');
  message.textContent = 'Не удалось открыть макет. ' + error.message;
  document.body.append(message);
});
