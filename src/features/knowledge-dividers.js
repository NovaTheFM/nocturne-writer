import { t } from '../core/i18n.js';
import { escapeHtml, uid } from '../core/utils.js';

export const knowledgeDividerTabs = new Set(['characters', 'locations', 'notes']);
const textLimit = 600;
const styles = ['heading', 'body', 'caption'];
const alignments = ['left', 'center', 'right'];
const textStyle = value => styles.includes(value) ? value : 'body';
const textAlign = value => alignments.includes(value) ? value : 'left';
const position = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;

export function normalizeKnowledgeDividers(items) {
  if (!Array.isArray(items)) return [];
  const ids = new Set();
  return items.flatMap(item => {
    if (!item || !knowledgeDividerTabs.has(item.tab) || typeof item.id !== 'string' || !item.id || ids.has(item.id)
      || typeof item.text !== 'string' || !item.text.trim()) return [];
    ids.add(item.id);
    return [{ id: item.id, tab: item.tab, text: item.text.trim().slice(0, textLimit), style: textStyle(item.style), align: textAlign(item.align), visualSeparation: item.visualSeparation === true,
      beforeId: typeof item.beforeId === 'string' ? item.beforeId : '', afterId: typeof item.afterId === 'string' ? item.afterId : '',
      position: position(item.position), order: position(item.order) }];
  });
}

export function knowledgeDividerRows(cards, dividers, tab) {
  const ordered = [...cards].sort((a, b) => (tab === 'notes' ? Number(!!a.completed) - Number(!!b.completed) : 0) || a.order - b.order);
  const active = tab === 'notes' ? ordered.filter(card => !card.completed) : ordered;
  const indices = new Map(active.map((card, index) => [card.id, index]));
  const slots = new Map();
  for (const divider of dividers.filter(item => item.tab === tab).sort((a, b) => a.order - b.order)) {
    const index = indices.get(divider.beforeId) ?? (indices.has(divider.afterId) ? indices.get(divider.afterId) + 1 : Math.min(divider.position, active.length));
    if (!slots.has(index)) slots.set(index, []);
    slots.get(index).push({ divider });
  }
  return [...ordered.flatMap((card, index) => [...(slots.get(index) || []), { card }]), ...(slots.get(ordered.length) || [])];
}

export function placeKnowledgeDividers(rows, dividers) {
  const nextCards = new Map();
  let nextCard = '';
  for (const row of [...rows].reverse()) {
    if (row.card && !row.card.completed) nextCard = row.card.id;
    if (row.divider) nextCards.set(row.divider.id, nextCard);
  }
  const placements = new Map();
  let previousCard = '', index = 0, order = 0;
  for (const row of rows) {
    if (row.card && !row.card.completed) { previousCard = row.card.id; index++; }
    if (row.divider) placements.set(row.divider.id, { beforeId: nextCards.get(row.divider.id), afterId: previousCard, position: index, order: order++ });
  }
  return dividers.map(divider => placements.has(divider.id) ? { ...divider, ...placements.get(divider.id) } : divider);
}

// During a search, retain a divider if its title or a card in its section matches.
export function visibleKnowledgeRows(rows, matches) {
  const visible = new Set();
  let matchingSection = false;
  for (const row of [...rows].reverse()) {
    const matched = matches(row);
    if (row.divider) {
      if (matched || matchingSection) visible.add(row);
      matchingSection = false;
    } else if (matched) {
      visible.add(row);
      if (!row.card?.completed) matchingSection = true;
    }
  }
  return visible;
}

const labels = {
  heading: () => t('Крупный заголовок'), body: () => t('Обычный текст'), caption: () => t('Подпись'),
  left: () => t('По левому краю'), center: () => t('По центру'), right: () => t('По правому краю'),
};

export class KnowledgeDividers {
  constructor(app) { this.app = app; }

  get all() { return this.app.state.lore.dividers || []; }

  rows(tab) { return knowledgeDividerRows(this.app.state.lore[tab] || [], this.all, tab); }

  addButton(tab) {
    if (!knowledgeDividerTabs.has(tab) || this.app.state.lore.locked) return '';
    return `<button type="button" class="pill-btn" data-action="new-kb-divider" data-divider-tab="${tab}" title="${escapeHtml(t('Добавить текстовый разделитель'))}"><i class="bx bx-text" aria-hidden="true"></i>${escapeHtml(t('Разделитель'))}</button>`;
  }

  markup(divider, { moveUp, moveDown }) {
    const button = (action, icon, label, disabled = false) => `<button type="button" class="btn-icon" data-action="${action}" title="${escapeHtml(label)}" aria-label="${escapeHtml(label)}"${disabled ? ' disabled' : ''}><i class="bx ${icon}" aria-hidden="true"></i></button>`;
    const id = escapeHtml(divider.id);
    return `<div class="kb-text-divider" data-kb-divider-id="${id}" data-surface-key="kb-divider-${id}" data-divider-tab="${divider.tab}">
      <div class="kw-text-content kw-text-${divider.style} kb-text-divider-heading kb-text-divider-${divider.align}" role="heading" aria-level="3"${divider.visualSeparation ? ' data-divider-lines' : ''}><span>${escapeHtml(divider.text)}</span></div>
      <div class="kb-text-divider-actions">
        ${button('kb-divider-up', 'bx-chevron-up', t('Выше в списке'), !moveUp)}
        ${button('kb-divider-down', 'bx-chevron-down', t('Ниже в списке'), !moveDown)}
        ${button('edit-kb-divider', 'bx-edit', t('Редактировать разделитель'))}
        ${button('delete-kb-divider', 'bx-trash', t('Удалить разделитель'))}
      </div>
    </div>`;
  }

  render(tab, view, query = '') {
    const app = this.app;
    const rows = this.rows(tab);
    const match = row => row.divider ? row.divider.text.toLowerCase().includes(query) :
      `${app.entityDisplayName(row.card)} ${row.card.title || ''} ${row.card.role || ''} ${row.card.body || ''}`.toLowerCase().includes(query);
    const visible = query ? visibleKnowledgeRows(rows, match) : null;
    if (visible && !visible.size) return app.emptyStateMarkup('bx-search', t('Совпадений нет'), t('Попробуйте другое имя или очистите поиск.'));
    if (!rows.length) {
      const mobile = view === 'mobile';
      const [icon, title, description, action] = {
        characters: ['bx-user-pin', t('Персонажей пока нет.'), mobile ? t('Создайте первый профиль.') : view === 'pane' ? t('Создайте первый профиль для распознавания имён в тексте.') : t('Создайте первый профиль, чтобы Nocturne начал узнавать имена в тексте.'), mobile ? t('Создать') : t('Создать профиль')],
        locations: ['bx-map-alt', t('Локаций пока нет.'), mobile ? t('Добавьте место.') : view === 'pane' ? t('Добавьте первое место, чтобы связать сцену с миром.') : t('Добавьте первое место мира или сцены.'), mobile ? t('Добавить') : t('Добавить место')],
        notes: ['bx-note', t('Записей пока нет.'), mobile ? t('Сохраните идеи для своего мира.') : t('Добавьте первую свободную запись или заметку к миру.'), mobile ? t('Добавить') : t('Создать запись')],
      }[tab];
      return app.emptyStateMarkup(icon, title, description, 'new-lore', action, `data-lore-type="${tab}"`);
    }
    const shown = visible ? rows.filter(row => visible.has(row)) : rows;
    const cards = shown.filter(row => row.card);
    const renderCard = { characters: 'characterCard', locations: 'locationCard', notes: 'noteCard' }[tab];
    const indices = new Map(cards.map((row, index) => [row, index]));
    return shown.map((row, index) => row.divider ? this.markup(row.divider, {
      moveUp: !query && index > 0,
      moveDown: !query && index < shown.length - 1 && !shown[index + 1].card?.completed,
    })
      : view === 'mobile' ? app.mobileLoreCard(tab, row.card, indices.get(row), cards.length) : app[renderCard](row.card, view === 'modal')).join('');
  }

  domRows(tab, zone) {
    const cards = new Map((this.app.state.lore[tab] || []).map(card => [card.id, card]));
    const dividers = new Map(this.all.filter(item => item.tab === tab).map(divider => [divider.id, divider]));
    return [...zone.children].flatMap(element => {
      const divider = dividers.get(element.dataset.kbDividerId), card = cards.get(element.dataset.loreId);
      return divider ? [{ element, divider }] : card ? [{ element, card }] : [];
    });
  }

  refresh(tab, except) {
    const app = this.app;
    document.querySelectorAll(`[data-kb-divider-view][data-dnd-zone="${tab}"]`).forEach(zone => {
      const view = zone.dataset.kbDividerView;
      const query = view === 'mobile' ? (app.state.mobile.loreSearch || '').toLowerCase().trim() : '';
      if (zone === except) this.updateMoveButtons(this.domRows(tab, zone), !!query);
      else {
        zone.__motionMarkup = null;
        app.updateSurfaceHTML(zone, this.render(tab, view, query), { animate: app.isSurfaceVisible(zone) && !app.shouldReduceSurfaceMotion() });
      }
    });
    if (!app.isMobileLayout()) app.applyKbSearch();
  }

  updateMoveButtons(rows, filtered) {
    rows.forEach((row, index) => {
      if (!row.divider) return;
      row.element.querySelector('[data-action="kb-divider-up"]').disabled = filtered || index === 0;
      row.element.querySelector('[data-action="kb-divider-down"]').disabled = filtered || index === rows.length - 1 || !!rows[index + 1]?.card?.completed;
    });
  }

  async save(tab, world, update) {
    if (this.app.state.lore !== world || world.locked) return false;
    const previous = world.dividers;
    world.dividers = update;
    if (!await this.app.saveLore()) {
      if (world.dividers === update) world.dividers = previous;
      return false;
    }
    if (this.app.state.lore === world) this.refresh(tab);
    return true;
  }

  edit(tab, id) {
    const app = this.app, world = app.state.lore;
    if (!knowledgeDividerTabs.has(tab) || world.locked) return;
    const divider = id ? this.all.find(item => item.id === id && item.tab === tab) : null;
    if (id && !divider) return;
    const title = t(id ? 'Редактировать разделитель' : 'Добавить текстовый разделитель');
    const select = (name, values, current, label) => `<div class="lore-field"><span>${escapeHtml(label)}</span>${app.renderFormSelect(name, values.map(value => [value, labels[value]()]), current, { id: `kb-divider-${name}`, label })}</div>`;
    const form = app.presentFormModal(`<form class="form-modal kb-divider-form" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}">
      <div class="modal-head-row"><h2>${escapeHtml(title)}</h2><button type="button" class="btn-icon" data-close-form aria-label="${escapeHtml(t('Закрыть'))}"><i class="bx bx-x" aria-hidden="true"></i></button></div>
      <div class="kb-divider-form-body">
        <label class="lore-field"><span>${escapeHtml(t('Текст разделителя'))}</span><textarea class="form-control" name="text" rows="3" maxlength="${textLimit}" required>${escapeHtml(divider?.text || '')}</textarea></label>
        <div class="kb-divider-form-options">
          ${select('style', styles, divider?.style || 'body', t('Оформление текста'))}
          ${select('align', alignments, divider?.align || 'left', t('Выравнивание текста'))}
        </div>
        <label class="kb-divider-switch"><span>${escapeHtml(t('Визуальное разделение'))}</span><input type="checkbox" class="toggle" name="visualSeparation" role="switch"${divider?.visualSeparation ? ' checked' : ''}></label>
      </div>
      <div class="form-actions"><button type="button" class="pill-btn" data-close-form>${escapeHtml(t('Отмена'))}</button><button type="submit" class="pill-btn ai-btn">${escapeHtml(t('Сохранить'))}</button></div>
    </form>`);
    if (!form) return;
    const overlay = form.parentElement;
    form.querySelectorAll('[data-close-form]').forEach(button => { button.onclick = () => app.closeOverlay(overlay); });
    form.onsubmit = async event => {
      event.preventDefault();
      const field = form.elements.text, text = field.value.trim();
      if (!text) { field.focus(); return; }
      const current = id ? this.all.find(item => item.id === id && item.tab === tab) : null;
      if (id && !current) return;
      const fields = { text, style: textStyle(form.elements.style.value), align: textAlign(form.elements.align.value), visualSeparation: form.elements.visualSeparation.checked };
      const created = current || { id: uid('kb-divider'), tab, position: 0, order: 0, beforeId: '', afterId: '' };
      const next = current ? this.all.map(item => item.id === id ? { ...item, ...fields } : item) : this.addToList(tab, { ...created, ...fields });
      const saved = await app.runSurfaceAction(form.querySelector('[type="submit"]'), t('Сохранение…'), () => this.save(tab, world, next));
      if (saved && form.isConnected) app.closeOverlay(overlay);
    };
    requestAnimationFrame(() => { if (form.isConnected && overlay.classList.contains('active')) form.elements.text.focus(); });
  }

  addToList(tab, divider) {
    const rows = this.rows(tab);
    const completed = rows.findIndex(row => row.card?.completed);
    rows.splice(completed < 0 ? rows.length : completed, 0, { divider });
    return placeKnowledgeDividers(rows, [...this.all, divider]);
  }

  async remove(tab, id) {
    const world = this.app.state.lore;
    const divider = this.all.find(item => item.id === id && item.tab === tab);
    if (!divider || !await this.app.confirmDialog({ title: t('Удалить разделитель?'), message: divider.text, confirmText: t('Удалить'), icon: 'bx-trash' })) return;
    await this.save(tab, world, this.all.filter(item => item.id !== id));
  }

  moveFrom(target, direction) {
    const row = target.closest('[data-kb-divider-id]');
    if (row) return this.move(row.dataset.dividerTab, row.dataset.kbDividerId, direction, target.closest('button'));
  }

  async move(tab, id, direction, button) {
    const zone = button?.closest('[data-dnd-zone]');
    if (!zone || zone.__sortable?.option?.('disabled')) return;
    const rows = this.domRows(tab, zone);
    const index = rows.findIndex(row => row.divider?.id === id);
    const other = rows[index + direction];
    if (index < 0 || !other || other.card?.completed) return;
    [rows[index], rows[index + direction]] = [other, rows[index]];
    if (await this.save(tab, this.app.state.lore, placeKnowledgeDividers(rows, this.all))) {
      const row = zone.querySelector(`[data-kb-divider-id="${CSS.escape(id)}"]`);
      (row?.querySelector(`[data-action="${button.dataset.action}"]:not(:disabled)`) || row?.querySelector('[data-action="edit-kb-divider"]'))?.focus({ preventScroll: true });
    }
  }
}
