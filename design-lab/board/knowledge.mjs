import { enableLanguages } from './languages.mjs';
import { getLocale, t } from '/src/core/i18n.js';

const label = (ru, en, uk) => ({ru, en, uk})[getLocale()] || ru;
function element(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text) node.textContent = text;
  return node;
}

function caption(button, title) {
  const text = [...button.childNodes].find(n => n.nodeType === Node.TEXT_NODE && n.textContent.trim());
  if (text) text.textContent = ' ' + title;
}

function enableEntry(app) {
  const action = app.runAction.bind(app);
  app.runAction = (key, ...args) => {
    if (key !== 'toggle-kb-menu') return action(key, ...args);
    app.closeAllFloatingMenus();
    app.openKb(app.state.activeKbTab || 'characters');
  };
  const button = document.querySelector('#kb-dropdown .kb-main-btn');
  if (button) {
    for (const attr of ['aria-expanded','aria-haspopup','aria-controls']) button.removeAttribute(attr);
    button.setAttribute('aria-haspopup','dialog');
  }
}

function splitShortcut(tab, app) {
  const row = element('div','kb-nav-row');
  const button = element('button','btn-icon kb-open-side');
  button.type = 'button';
  button.title = t('Открыть справа');
  button.setAttribute('aria-label',button.title + ' · ' + tab.textContent.trim());
  button.append(element('i','bx bx-dock-right'));
  button.onclick = () => {
    app.runAction('close-kb');
    app.openSecondaryPane({type:'kb-tab',kbTab:tab.dataset.kbTab});
  };
  tab.before(row);
  row.append(tab,button);
}

function buildNavigation(sidebar, app) {
  sidebar.dataset.locale = getLocale();
  const tab = id => sidebar.querySelector('[data-kb-tab="' + id + '"]');
  const header = sidebar.querySelector('.kb-sidebar-header');
  const title = sidebar.querySelector('.kb-title');
  title.textContent = label('База знаний', 'Knowledge base','База знань');
  title.prepend(element('i', 'bx bx-book-open'));
  header.classList.add('settings-sidebar-head');
  header.prepend(title);
  const search = tab('search');
  caption(search, label('Поиск по базе', 'Search library','Пошук у базі'));
  search.append(element('kbd', '', '/'));
  header.append(search);

  const nav = element('nav', 'settings-nav-list');
  for (const [name, keys] of [
    [label('Материалы','Materials','Матеріали'), ['characters','locations','timeline','notes']],
    [label('Инструменты','Tools','Інструменти'), ['workspaces','bookmarks','translator']]
  ]) {
    const group = element('div', 'settings-nav-group');
    group.append(element('h3', '', name));
    for (const key of keys) {
      const item = tab(key);
      if (['characters','locations','timeline','notes'].includes(key)) item.append(element('span','kb-total'));
      group.append(item);
    }
    nav.append(group);
  }
  const footer = sidebar.querySelector('.kb-dump-sidebar-section');
  sidebar.insertBefore(nav, footer);
  const dump = footer.querySelector('button');
  caption(dump, label('Экспорт базы','Export library','Експорт бази'));
  const exit = element('button','kb-exit');
  exit.type = 'button';
  exit.dataset.action = 'close-kb';
  exit.append(element('i','bx bx-arrow-back'), label('К рукописи','Manuscript','До рукопису'), element('kbd','','Esc'));
  exit.title = t('Вернуться к рукописи');
  footer.append(exit);
  for (const item of sidebar.querySelectorAll('[data-kb-tab]')) splitShortcut(item, app);
}

function syncNavigation(sidebar, app) {
  if (sidebar.dataset.locale !== getLocale() && sidebar.querySelector('.kb-exit')) {
    const nav = sidebar.querySelector('nav');
    const search = sidebar.querySelector('.kb-sidebar-header .kb-nav-row');
    search.replaceWith(search.firstElementChild);
    sidebar.append(...nav.querySelectorAll('[data-kb-tab]'));
    nav.remove();
    sidebar.querySelector('.kb-exit').remove();
    sidebar.querySelector('[data-kb-tab="search"] kbd').remove();
    sidebar.querySelectorAll('.kb-total').forEach(count => count.remove());
  }
  if (!sidebar.querySelector('.kb-exit')) buildNavigation(sidebar, app);
  for (const tab of sidebar.querySelectorAll('[data-kb-tab]')) {
    if (tab.classList.contains('active')) tab.setAttribute('aria-current','page');
    else tab.removeAttribute('aria-current');
    const total = tab.querySelector('.kb-total');
    if (total) total.textContent = app.state.lore[tab.dataset.kbTab]?.length ?? 0;
  }
  const project = sidebar.querySelector('.kb-project-switcher');
  project.title = project.querySelector('span').textContent;
}

function showFilterState(section, field, app) {
  const zone = section.querySelector('[data-dnd-zone]');
  const message = element('div','kb-no-match');
  const find = element('button','pill-btn');
  find.type = 'button';
  find.append(element('i','bx bx-search'), label('Искать по всей базе','Search the whole library','Шукати в усій базі'));
  find.onclick = () => {
    const search = app.knowledgeSearch();
    search.query = field.value;
    search.category = 'all';
    search.limit = 50;
    app.openKb('search');
  };
  message.append(element('span','',label('В этом разделе совпадений нет','No matches in this section','У цьому розділі збігів немає')),find);
  section.append(message);
  const filter = field.oninput;
  field.oninput = event => {
    filter(event);
    update();
  };
  function update() {
    const empty = field.value.trim() && zone.childElementCount && !zone.querySelector(':scope > :not(.hidden)');
    message.classList.toggle('visible',Boolean(empty));
  }
  update();
}

function syncList(main, active, app) {
  const section = main.querySelector('.kb-section.active');
  if (!section) return;
  const header = section.querySelector('.kb-header');
  const filter = main.querySelector(':scope > .kb-search-wrap') || section.querySelector('.kb-search-wrap');
  if (!header || !filter) return;
  const field = filter.querySelector('input');
  const titles = { characters:'Персонажи', locations:'Локации', timeline:'Таймлайн', notes:'Записи' };
  if (titles[active]) {
    header.querySelector('h1').textContent = t(titles[active]);
    field.placeholder = label('Найти в разделе', 'Search section','Знайти в розділі');
    field.setAttribute('aria-label',field.placeholder);
    field.type = 'search';
    field.autocomplete = 'off';
    showFilterState(section, field, app);
  }
  header.querySelector('.kb-header-actions').before(filter);
  for (const button of section.querySelectorAll('.empty-card [data-action="new-lore"]')) {
    if (button.querySelector('i')) continue;
    const plus = element('i','bx bx-plus');
    plus.setAttribute('aria-hidden','true');
    button.prepend(plus);
  }
  for (const button of header.querySelectorAll('[data-action^="dump-kb-"], [data-action="clean-all-notes"]')) {
    button.setAttribute('aria-label',button.title);
    button.classList.add('kb-compact');
  }
}

function syncDetail(detail, app) {
  const back = detail.querySelector('[data-action="back-lore-list"]');
  if (!back) return;
  const fromSearch = app.kbSearchReturn?.id === detail.dataset.loreId && !app.kbSearchReturn.paneId;
  if (fromSearch) caption(back, label('К результатам поиска','Back to results','До результатів пошуку'));
  const item = app.activeLoreDetailItem()?.item;
  const subtitle = detail.querySelector('.lore-detail-hero p');
  if (subtitle) subtitle.hidden = !item?.role && !item?.date;
  const actions = detail.querySelector('.lore-detail-actions');
  const dump = actions.querySelector('[data-action="dump-single-entity"]');
  if (dump) {
    caption(dump,label('Экспорт','Export','Експорт'));
    actions.append(dump);
  }
  const panels = detail.querySelector('.lore-detail-grid');
  const rail = element('aside','kb-metadata');
  for (const panel of panels.querySelectorAll(':scope > .lore-detail-panel:not(.lore-detail-main)')) {
    rail.append(panel);
  }
  if (rail.children.length) panels.append(rail);
}

function syncSearch(main, focus) {
  const search = main.querySelector('.knowledge-search');
  if (!search) return;
  search.querySelector('h1').textContent = label('Поиск по базе','Search library','Пошук у базі');
  const input = search.querySelector('[data-knowledge-query]');
  input.placeholder = label('Имя, псевдоним, место или фраза…', 'Name, alias, place or phrase…','Ім’я, псевдонім, місце або фраза…');
  const guide = element('span','kb-key-guide');
  guide.setAttribute('aria-hidden','true');
  for (const [key, action] of [['↑ ↓',label('выбор','select','вибір')], ['Enter',label('открыть','open','відкрити')]]) {
    const hint = element('span','');
    hint.append(element('kbd','',key), action);
    guide.append(hint);
  }
  input.after(guide);
  if (focus) {
    input.focus({ preventScroll:true });
    input.select();
  }
}

function enableTabMotion(app, modal) {
  const enter = app.animateKbEntrance.bind(app);
  const dimmed = .12;
  const cancel = app.cancelKbEntrance.bind(app);
  let pending;

  app.cancelKbEntrance = () => {
    if (pending) {
      pending.main.inert = false;
      pending.fade.animation?.cancel();
      pending = null;
    }
    cancel();
  };
  app.animateKbEntrance = tab => {
    const main = modal.querySelector('.kb-main');
    if (!main || !modal.classList.contains('active') || app.shouldReduceSurfaceMotion()) return;
    const zone = main.querySelector('.kb-section.active > [data-dnd-zone]');
    if (zone) {
      // The original stagger sets its starting frames on the next animation frame.
      zone.classList.add('kb-awaiting-entrance');
      enter(tab);
      requestAnimationFrame(() => zone.classList.remove('kb-awaiting-entrance'));
    }
    app.runMotion(main, [{opacity:dimmed}, {opacity:1}], {
      channel:'view', duration:245, easing:'cubic-bezier(.22,.1,.25,1)', startFromCurrent:false
    });
  };

  modal.addEventListener('click', async event => {
    const tab = event.target.closest('.kb-sidebar [data-kb-tab]');
    if (!tab || event.defaultPrevented || app.shouldReduceSurfaceMotion()) return;
    const main = modal.querySelector('.kb-main');
    if (!main || !modal.classList.contains('active')) return;
    const key = tab.dataset.kbTab;
    if (!pending && key === app.state.activeKbTab && !app.state.activeLoreDetail && !app.state.activeSubtimelineId) return;
    event.stopPropagation();
    modal.querySelector('.kb-project-switcher.open')?.classList.remove('open');
    app.hideEntityHoverCards();
    app.closeSettingsSelects();
    if (app.activeFloatingMenuKey) app.closeAllFloatingMenus();
    for (const item of modal.querySelectorAll('.kb-sidebar [data-kb-tab]')) {
      item.classList.toggle('active', item === tab);
    }
    // Keep a single exit in flight when the user crosses several tabs quickly.
    if (pending) {
      pending.key = key;
      return;
    }
    main.inert = true;
    const fade = app.runMotion(main, [{opacity:1}, {opacity:dimmed}], {
      channel:'view', duration:110, easing:'cubic-bezier(.4,0,.65,1)', fill:'forwards'
    });
    pending = { key, fade, main };
    try {
      const finished = await fade.finished;
      if (pending?.fade !== fade) return;
      const target = pending.key;
      pending = null;
      main.inert = false;
      if (!finished || !main.isConnected || !modal.classList.contains('active')) return;
      app.openKb(target);
    } finally {
      fade.animation?.cancel();
    }
  });
}

export function enableKnowledge(app) {
  const modal = document.getElementById('kb-modal');
  enableEntry(app);
  enableTabMotion(app, modal);
  enableLanguages(app.translator);
  const render = app.renderKb.bind(app);
  let previous, position;
  app.renderKb = (...args) => {
    const oldMain = modal.querySelector('.kb-main');
    const scroll = oldMain?.scrollTop || 0;
    oldMain?.querySelector('.kb-no-match')?.remove();
    oldMain?.querySelector('.kb-key-guide')?.remove();
    const rail = oldMain?.querySelector('.kb-metadata');
    if (rail) {
      rail.parentElement.firstElementChild.after(...rail.children);
      rail.remove();
    }
    const filter = oldMain?.querySelector('.kb-header > .kb-search-wrap');
    if (filter) (filter.closest('.kw-manager') || oldMain).prepend(filter);
    const active = app.state.activeKbTab;
    const detailId = app.state.activeLoreDetail?.id;
    if (previous && !previous.detailId && detailId)
      position = { tab:previous.tab, scroll };
    if (!detailId && !app.kbSearchReturn?.paneId) app.kbSearchReturn = null;
    const result = render(...args);
    const main = modal.querySelector('.kb-main');
    if (!main) return result;
    syncNavigation(modal.querySelector('.kb-sidebar'), app);
    const detail = main.querySelector(':scope > .lore-detail');
    if (detail) syncDetail(detail, app);
    else if (active === 'search') syncSearch(main, previous?.tab !== active || previous?.detailId);
    else syncList(main, active, app);
    if (previous?.tab !== active || previous?.detailId !== detailId) {
      const top = previous?.detailId && position?.tab === active && !detailId ? position.scroll : 0;
      main.scrollTo({top,behavior:'instant'});
      if (detail && !app.shouldReduceSurfaceMotion()) {
        app.runMotion(detail, [{opacity:.25,transform:'translateY(8px)'},{opacity:1,transform:'translateY(0)'}], {channel:'kb-tab',duration:320});
      }
    }
    previous = { tab:active, detailId };
    return result;
  };

  window.addEventListener('keydown', event => {
    if (!['Escape','/','Enter','ArrowUp','ArrowDown'].includes(event.key)) return;
    if (!modal.classList.contains('active') || event.defaultPrevented || event.isComposing ||
        event.ctrlKey || event.metaKey || event.altKey || app.pendingConfirmation || app.commandPalette?.opened ||
        app.activeFloatingMenuKey || app.state.activeSubtimelineId ||
        document.querySelector('#form-overlay.active, #settings-overlay.active, #shortcuts-overlay.active, .floating-notes-modal.active, .kb-project-switcher.open, .nocturne-select.open, #app-context-menu.active, .portal-floating-menu.active, #kb-modal details.translator-disclosure[open], #kb-modal .note-read-search:not([hidden])')) return;
    const target = event.target;
    const field = modal.contains(target) && target.matches('#kb-search, [data-knowledge-query], [data-kw-manager-search]');
    const consume = () => { event.preventDefault(); event.stopImmediatePropagation(); };
    if (event.key === 'Escape') {
      if (field && target.value) {
        consume();
        target.value = '';
        target.dispatchEvent(new Event('input', { bubbles:true }));
      } else if (!target.closest('input,textarea,[contenteditable=true]') || field) {
        consume();
        const action = modal.querySelector('.lore-detail-topbar > [data-action="toggle-note-read-mode"], .lore-detail-topbar > [data-action="back-lore-list"]') || modal.querySelector('.kb-exit');
        if (!event.repeat) action?.click();
      }
    } else if (event.key === '/' && !target.closest('input,textarea,[contenteditable=true]')) {
      consume();
      const query = modal.querySelector('[data-knowledge-query]');
      if (query && !query.closest('[inert]')) query.select();
      else app.openKb('search');
    } else if (modal.contains(target) && target.matches('[data-knowledge-query],.knowledge-result-open')) {
      if (event.key === 'Enter' && field) app.refreshKnowledgeSearch();
      const results = [...modal.querySelectorAll('.knowledge-search-output .knowledge-result-open')];
      if (event.key === 'Enter' && field && results.length) {
        consume();
        results[0].click();
      } else if (['ArrowUp','ArrowDown'].includes(event.key) && results.length) {
        consume();
        const index = results.indexOf(target) + (event.key === 'ArrowDown' ? 1 : -1);
        (index < 0 ? modal.querySelector('[data-knowledge-query]') : results[Math.min(index, results.length-1)]).focus();
      }
    }
  }, true);
}
