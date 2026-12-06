import { t } from '../../core/i18n.js';
import { screenToWorld, createNode, ancestors, descendants, isPinned, canTransform, canArrange, selectionRoots, bounds, moveNodes, duplicateNodes, removeNodes } from './model.js';
import { isContainer, isFreeGroup, orderedChildren, placeInContainer, setGroupLayout, sortSections } from './layout.js';
const inputTarget = target => target.closest('input, textarea, select, [contenteditable="true"], .knowledge-window');

export class CanvasActions {
  contextMenuAt(x, y, ids, anchor = null) {
    if (ids.length) this.selection = new Set(ids);
    const point = screenToWorld(anchor ? { x: this.viewport.clientWidth / 2 - 100, y: this.viewport.clientHeight / 2 - 60 } : { x: x - this.viewport.getBoundingClientRect().left, y: y - this.viewport.getBoundingClientRect().top }, this.view), nodes = this.board.nodes.filter(node => ids.includes(node.id));
    const one = nodes.length === 1 ? nodes[0] : null, actions = [];
    const add = (label, icon, run, disabled = false, danger = false) => actions.push({ label, icon, run, disabled, danger });
    if (!nodes.length) {
      add('Добавить материал', 'bx-link', () => this.controller.chooseMaterial(this, point));
      add('Новый документ', 'bx-file-blank', () => this.controller.createMaterial(this, 'docs', point));
      add('Новая запись', 'bx-note', () => this.controller.createMaterial(this, 'notes', point));
      for (const [kind, label, icon] of [['text', 'Текст на холсте', 'bx-text'], ['folder', 'Новая папка', 'bx-folder-plus'], ['group', 'Новая группа', 'bx-collection']]) add(label, icon, () => { const node = this.addNode(kind, {}, point); if (node?.kind === 'text') this.editText(node); });
      add('Вставить', 'bx-paste', () => this.paste(point), !this.controller.clipboard);
      add('Показать всё', 'bx-focus', () => this.fit());
    } else {
      if (one?.kind === 'reference') { add('Открыть', 'bx-show', () => this.controller.windows.open(this, one)); add('Редактировать', 'bx-edit', () => this.controller.windows.open(this, one, { edit: true })); }
      if (one?.kind === 'folder') add(one.expanded ? 'Свернуть папку' : 'Открыть папку', 'bx-folder-open', () => this.toggleFolder(one));
      if (one?.kind === 'text') add('Редактировать', 'bx-edit', () => this.editText(one, true));
      if (one && one.kind !== 'text' && (!one.ref || this.controller.entities.canRename(one.ref))) add('Переименовать', 'bx-rename', () => this.controller.renameNode(this, one));
      if (one?.kind === 'group') add('Описание группы', 'bx-align-left', () => this.controller.describeGroup(this, one));
      if (one && isContainer(one)) add('Нормализировать размеры', 'bx-collapse', () => this.normalizeSizes((this.rects.get(one.id)?.children || []).map(child => child.id)), orderedChildren(this.board, one.id).filter(child => child.kind === 'reference').length < 2 || !canTransform(this.board, one.id));
      if (one?.kind === 'group') add('Компоновка группы', 'bx-layout', () => this.controller.menu(x, y, [
        ...[['ordered', 'Упорядоченная раскладка'], ['free', 'Свободное размещение']].map(([mode, label]) => ({ label, checked: (one.layoutMode || 'ordered') === mode, run: () => this.transact(() => setGroupLayout(this.board, one, mode, this.rects)), disabled: !canTransform(this.board, one.id) })),
        ...[['autoSort', 'Автоматическая сортировка'], ['snapInside', 'Внутренняя сетка'], ['allowChildResize', 'Изменение размеров карточек']].map(([key, label]) => ({ label, checked: key === 'allowChildResize' ? one[key] !== false : !!one[key], run: () => this.transact(() => { one[key] = key === 'allowChildResize' ? one[key] === false : !one[key]; }), disabled: !canTransform(this.board, one.id) || key === 'autoSort' && isFreeGroup(one) })),
      ]));
      if (one && isContainer(one) && one.manualHeight) add('Автоматическая высота', 'bx-expand-vertical', () => this.transact(() => { one.manualHeight = false; }));
      const inheritedPin = nodes.some(node => ancestors(this.board, node.id).some(parent => parent.pinned && !ids.includes(parent.id)));
      add(inheritedPin ? 'Закреплено в контейнере' : nodes.every(node => node.pinned) ? nodes.length > 1 ? 'Открепить выделенные' : 'Открепить' : nodes.length > 1 ? 'Закрепить выделенные' : 'Закрепить', 'bx-pin', () => this.transact(() => {
        const containers = new Set(nodes.flatMap(node => [node.id, ...ancestors(this.board, node.id).map(parent => parent.id)]));
        for (const id of containers) if (this.board.nodes.find(node => node.id === id)?.autoSort) this.rects.get(id)?.children.forEach((child, order) => { const item = this.board.nodes.find(node => node.id === child.id); if (item) item.order = order; });
        const pin = !nodes.every(node => node.pinned); nodes.forEach(node => { if (!ancestors(this.board, node.id).some(parent => parent.pinned && !ids.includes(parent.id))) node.pinned = pin; });
        this.controller.windows.enforcePins(this);
      }), inheritedPin);
      add('Дублировать представление', 'bx-copy-alt', () => this.transact(() => { this.selection = new Set(duplicateNodes(this.board, ids)); }));
      add('Копировать', 'bx-copy', () => this.copy());
      add('Переместить в папку', 'bx-folder', () => this.controller.chooseFolder(this, ids), nodes.some(node => !canTransform(this.board, node.id)));
      if (nodes.some(node => node.parentId)) add('Извлечь из контейнера', 'bx-log-out', () => this.extract(ids), nodes.some(node => !canArrange(this.board, node.id)));
      if (nodes.length > 1) {
        add('Создать группу из выделенного', 'bx-collection', () => this.groupSelection(), nodes.some(node => !canArrange(this.board, node.id)));
        add('Создать папку из выделенного', 'bx-folder-plus', () => this.folderSelection(), nodes.some(node => !canArrange(this.board, node.id)));
        add('Расположение и размеры', 'bx-layout', () => this.controller.menu(x, y, [
          ...[['horizontal', 'Выровнять по горизонтали'], ['vertical', 'Выровнять по вертикали'], ['left', 'Выровнять по левому краю'], ['top', 'Выровнять по верхнему краю'], ['distribute-x', 'Распределить по горизонтали'], ['distribute-y', 'Распределить по вертикали']].map(([mode, label]) => ({ label, icon: 'bx-align-middle', run: () => this.organizeSelection(mode) })),
          { separator: true }, ...[['width', 'Одинаковая ширина'], ['height', 'Одинаковая высота'], ['both', 'Нормализировать размеры']].map(([mode, label]) => ({ label, icon: 'bx-collapse', run: () => this.normalizeSizes([...this.selection], mode) })),
        ]));
        if (nodes.some(node => node.pinned) && !nodes.every(node => node.pinned)) add('Открепить выделенные', 'bx-pin', () => this.transact(() => { nodes.filter(node => !ancestors(this.board, node.id).some(parent => parent.pinned && !ids.includes(parent.id))).forEach(node => { node.pinned = false; }); this.controller.windows.enforcePins(this); }), inheritedPin);
      }
      if (one) add('На передний план', 'bx-layer-plus', () => this.transact(() => { one.z = Math.max(...this.board.nodes.map(node => node.z || 0)) + 1; }));
      if (one?.kind === 'text') {
        const locked = !canTransform(this.board, one.id), textMenu = items => this.controller.menu(x, y, items);
        add('Оформление текста', 'bx-font', () => textMenu([
          ...[['heading', 'Крупный заголовок'], ['body', 'Обычный текст'], ['caption', 'Подпись']].map(([style, label]) => ({ label, checked: one.textStyle === style && !one.fontSize, run: () => this.transact(() => { one.textStyle = style; delete one.fontSize; }), disabled: locked })),
          { separator: true }, ...[12, 16, 20, 24, 32, 48].map(size => ({ label: `${size} px`, checked: one.fontSize === size, run: () => this.transact(() => { one.fontSize = size; }), disabled: locked })),
          { label: 'Другой размер…', icon: 'bx-font-size', disabled: locked, run: async () => { const value = await this.controller.prompt(t('Размер шрифта'), t('Размер от 8 до 128'), String(one.fontSize || (one.textStyle === 'heading' ? 32 : one.textStyle === 'caption' ? 12 : 16))); if (value && Number.isFinite(Number(value))) this.transact(() => { one.fontSize = Math.max(8, Math.min(128, Number(value))); }); } },
        ]));
        add('Выравнивание текста', 'bx-align-left', () => textMenu([['left', 'По левому краю', 'bx-align-left'], ['center', 'По центру', 'bx-align-middle']].map(([align, label, icon]) => ({ label, icon, checked: (one.textAlign || 'left') === align, run: () => this.transact(() => { one.textAlign = align; }), disabled: locked }))));
        add('Автоматический размер', 'bx-collapse', () => this.transact(() => { delete one.wrapWidth; delete one.textHeight; }), locked || !one.wrapWidth && !one.textHeight);
        if (one.wrapWidth) add('Ширина по тексту', 'bx-collapse-horizontal', () => this.transact(() => { delete one.wrapWidth; }), locked);
        if (one.textHeight) add('Высота по тексту', 'bx-collapse-vertical', () => this.transact(() => { delete one.textHeight; }), locked);
      }
      if (one && isContainer(one) && !isFreeGroup(one)) for (const [field, label] of [['title', 'По названию'], ['kind', 'По типу']]) add(label, 'bx-sort', () => this.transact(() => {
        const title = node => field === 'kind' ? node.ref?.type || node.kind : this.controller.entities.resolve(node.ref)?.title || node.title || node.text;
        sortSections(orderedChildren(this.board, one.id), (a, b) => String(title(a)).localeCompare(String(title(b)))).forEach((node, order) => { node.order = order; });
      }), !canTransform(this.board, one.id));
      add('Удалить из рабочей области', 'bx-trash', () => this.deleteSelection(ids, true), false, true);
    }
    this.controller.menu(x, y, actions, { anchor, toggle: !!anchor }); this.render();
  }

  extract(ids) {
    const nodes = selectionRoots(this.board, ids).filter(node => canArrange(this.board, node.id)), geometries = nodes.map(node => this.rects.get(node.id));
    if (!nodes.length) return;
    const box = bounds(geometries.map(rect => ({ ...rect, x: rect.worldX, y: rect.worldY }))), right = Math.max(...nodes.map(node => { const parent = this.rects.get(node.parentId); return parent ? parent.worldX + parent.width + 30 : box.x; }));
    let top = box.y;
    const obstacles = this.board.nodes.filter(node => !node.parentId && !nodes.includes(node)).map(node => this.rects.get(node.id)).filter(Boolean);
    for (let pass = 0; pass < obstacles.length; pass++) {
      const collisions = obstacles.filter(rect => right < rect.worldX + rect.width + 24 && right + box.width + 24 > rect.worldX && top < rect.worldY + rect.height + 24 && top + box.height + 24 > rect.worldY);
      if (!collisions.length) break; top = Math.max(...collisions.map(rect => rect.worldY + rect.height)) + 30;
    }
    this.transact(() => nodes.forEach((node, index) => { const rect = geometries[index]; node.parentId = null; node.x = rect.worldX + right - box.x; node.y = rect.worldY + top - box.y; if (node.kind === 'reference') { node.width = rect.sourceWidth || rect.width; node.height = rect.sourceHeight || rect.height; node.userSize = true; } }));
    this.revealNode(nodes[0].id);
  }

  groupSelection() {
    const nodes = selectionRoots(this.board, [...this.selection]);
    if (!nodes.length || nodes.some(node => !canArrange(this.board, node.id))) return;
    const box = bounds(nodes.map(node => { const rect = this.rects.get(node.id); return { x: rect.worldX, y: rect.worldY, width: rect.width, height: rect.height }; }));
    this.transact(() => { const group = createNode('group', { title: t('Новая группа'), x: box.x - 20, y: box.y - 64, width: Math.max(520, Math.min(850, box.width + 40)), parentId: null }); this.board.nodes.push(group); placeInContainer(this.board, nodes.map(node => node.id), group.id); this.selection = new Set([group.id]); });
  }

  folderSelection() {
    const nodes = selectionRoots(this.board, [...this.selection]); if (!nodes.length || nodes.some(node => !canArrange(this.board, node.id))) return;
    const box = bounds(nodes.map(node => { const rect = this.rects.get(node.id); return { x: rect.worldX, y: rect.worldY, width: rect.width, height: rect.height }; }));
    this.transact(() => { const folder = createNode('folder', { title: t('Новая папка'), x: box.x, y: box.y, width: 208, height: 240, expanded: false }); this.board.nodes.push(folder); placeInContainer(this.board, nodes.map(node => node.id), folder.id); this.selection = new Set([folder.id]); });
  }

  normalizeSizes(ids, mode = 'both') {
    const nodes = ids.map(id => this.board.nodes.find(node => node.id === id)).filter(node => node?.kind === 'reference'), geometry = this.rects.get(nodes[0]?.id); if (!geometry || nodes.length < 2) return;
    const sample = { width: geometry.sourceWidth || geometry.width, height: geometry.sourceHeight || geometry.height };
    this.transact(() => {
      for (const node of nodes.slice(1)) {
        if (!canArrange(this.board, node.id)) continue;
        if (mode !== 'height') node.width = sample.width;
        if (mode !== 'width') node.height = sample.height;
        node.userSize = true;
        if (node.parentId && !isFreeGroup(this.board.nodes.find(parent => parent.id === node.parentId))) continue;
        const others = this.board.nodes.filter(other => other.id !== node.id && other.parentId === node.parentId);
        for (let pass = 0; pass < others.length; pass++) {
          const overlaps = others.filter(other => node.x < other.x + other.width && node.x + node.width > other.x && node.y < other.y + other.height && node.y + node.height > other.y);
          if (!overlaps.length) break;
          node.y = Math.max(...overlaps.map(other => other.y + other.height)) + 24;
        }
      }
    });
  }

  organizeSelection(mode) {
    const nodes = selectionRoots(this.board, [...this.selection]).filter(node => canArrange(this.board, node.id) && (!node.parentId || isFreeGroup(this.board.nodes.find(parent => parent.id === node.parentId))));
    if (nodes.length < 2) return;
    const entries = nodes.map(node => ({ node, rect: this.rects.get(node.id) })), box = bounds(entries.map(({ rect }) => ({ ...rect, x: rect.worldX, y: rect.worldY })));
    this.transact(() => {
      if (mode.startsWith('distribute')) {
        const horizontal = mode.endsWith('x'), axis = horizontal ? 'x' : 'y', position = horizontal ? 'worldX' : 'worldY', size = horizontal ? 'width' : 'height';
        entries.sort((a, b) => a.rect[position] - b.rect[position]); const extent = horizontal ? box.width : box.height, gap = Math.max(24, (extent - entries.reduce((sum, item) => sum + item.rect[size], 0)) / (entries.length - 1));
        let cursor = horizontal ? box.x : box.y; for (const { node, rect } of entries) { node[axis] += cursor - rect[position]; cursor += rect[size] + gap; }
      } else for (const { node, rect } of entries) {
        if (mode === 'left') node.x += box.x - rect.worldX;
        if (mode === 'top') node.y += box.y - rect.worldY;
        if (mode === 'horizontal') node.y += box.y + (box.height - rect.height) / 2 - rect.worldY;
        if (mode === 'vertical') node.x += box.x + (box.width - rect.width) / 2 - rect.worldX;
      }
    });
  }

  align(direction) {
    this.transact(() => {
      const nodes = selectionRoots(this.board, [...this.selection]); if (nodes.some(node => node.parentId || !canTransform(this.board, node.id))) return;
      const box = bounds(nodes); for (const node of nodes) moveNodes(this.board, [node.id], direction === 'left' ? box.x - node.x : 0, direction === 'top' ? box.y - node.y : 0);
    });
  }

  copy() {
    const roots = selectionRoots(this.board, [...this.selection]);
    if (!roots.length) return;
    const rootIds = new Set(roots.map(node => node.id)), ids = new Set();
    for (const node of roots) for (const child of [node, ...descendants(this.board, node.id)]) ids.add(child.id);
    this.controller.clipboard = structuredClone(this.board.nodes.filter(node => ids.has(node.id))).map(node => {
      if (!rootIds.has(node.id)) return node;
      const rect = this.rects.get(node.id);
      const { freeRect, ...root } = node;
      return { ...root, parentId: null, x: rect?.worldX ?? node.x, y: rect?.worldY ?? node.y };
    });
  }

  paste(point = this.insertionPoint()) {
    const clipboard = this.controller.clipboard;
    if (!clipboard?.length) return;
    this.transact(() => {
      const temporary = { version: this.board.version, nodes: structuredClone(clipboard) };
      const cloned = new Set(duplicateNodes(temporary, temporary.nodes.filter(node => !node.parentId).map(node => node.id), { offset: 0 }));
      const pasted = temporary.nodes.slice(clipboard.length), roots = pasted.filter(node => cloned.has(node.id)), box = bounds(roots);
      const z = this.board.nodes.reduce((highest, node) => Math.max(highest, node.z || 0), 0);
      for (const node of roots) { node.x += point.x - box.x; node.y += point.y - box.y; node.z += z; }
      this.board.nodes.push(...pasted);
      this.selection = cloned;
    });
  }

  keydown(event) {
    if (inputTarget(event.target)) {
      if (event.key === 'Escape' && event.target.closest('.kw-text-content')) {
        event.target.blur();
        this.root.focus({ preventScroll: true });
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }
    if (event.isComposing || event.defaultPrevented || event.target.closest('button, a')) return;
    const focusedId = event.target.dataset.kwNode;
    const modifier = event.ctrlKey || event.metaKey;
    let handled = true;
    if (event.code === 'Space') { this.space = true; this.root.classList.add('kw-hand'); }
    else if (event.key === 'Escape') { this.cancelGesture(); this.controller.closeMenu(); this.selection.clear(); this.render(); }
    else if (focusedId && (event.key === 'ContextMenu' || event.shiftKey && event.key === 'F10')) {
      const box = event.target.getBoundingClientRect();
      this.contextMenuAt(box.left, box.top + Math.min(box.height, 36), [focusedId]);
    }
    else if (modifier && event.code === 'KeyZ') this.action(event.shiftKey ? 'redo' : 'undo', event);
    else if (modifier && event.code === 'KeyY') this.action('redo', event);
    else if (modifier && event.code === 'KeyA') { this.selection = new Set(this.currentNodes().map(node => node.id)); this.render(); }
    else if (modifier && event.code === 'KeyC') this.copy();
    else if (modifier && event.code === 'KeyV') this.paste();
    else if (modifier && event.code === 'KeyD') this.transact(() => { this.selection = new Set(duplicateNodes(this.board, [...this.selection].filter(id => ancestors(this.board, id).every(parent => canTransform(this.board, parent.id))))); });
    else if (modifier && event.code === 'KeyG') this.groupSelection();
    else if (modifier && event.code === 'KeyF') this.controller.findObject(this);
    else if (event.key === 'Delete' || event.key === 'Backspace') void this.deleteSelection([...this.selection]);
    else if (event.key === 'Home') this.fit();
    else if (event.key === 'Enter' && (focusedId || this.selection.size === 1)) {
      const node = this.board.nodes.find(item => item.id === (focusedId || [...this.selection][0]));
      if (node) {
        this.selection = new Set([node.id]);
        this.render();
        if (node.kind === 'folder') this.toggleFolder(node); else if (node.kind === 'reference') this.controller.windows.open(this, node); else if (node.kind === 'text') this.editText(node);
      }
    } else if (event.key.startsWith('Arrow') && this.selection.size) {
      const step = event.shiftKey ? 24 : 1, nodes = selectionRoots(this.board, [...this.selection]);
      this.transact(() => {
        const parentId = nodes[0]?.parentId;
        if (parentId && isFreeGroup(this.board.nodes.find(node => node.id === parentId))) {
          for (const node of nodes) if (canArrange(this.board, node.id)) { node.x += event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0; node.y += event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0; }
        } else if (parentId && nodes.every(node => node.parentId === parentId)) {
          const children = orderedChildren(this.board, parentId), first = children.findIndex(node => node.id === nodes[0].id), columns = this.rects.get(parentId)?.columns || 1;
          const delta = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : event.key === 'ArrowUp' ? -columns : columns;
          placeInContainer(this.board, nodes.map(node => node.id), parentId, Math.max(0, first + delta));
        } else moveNodes(this.board, nodes.filter(node => !node.parentId).map(node => node.id), event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0, event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0);
      });
    } else handled = false;
    if (handled) { event.preventDefault(); event.stopPropagation(); }
  }

}
