import { indexNodes, ancestors, canArrange, canTransform } from './model.js';

export const CONTAINER_PADDING = 20;
export const CONTAINER_HEADER = 64;
export const CONTAINER_GAP = 24;
export const CONTAINER_BORDER = 1;
export const isContainer = node => node?.kind === 'folder' || node?.kind === 'group';
export const isExpanded = node => node?.kind === 'group' || !!node?.expanded;
export const isFreeGroup = node => node?.kind === 'group' && node.layoutMode === 'free';

export function orderedChildren(board, parentId) {
  return board.nodes.filter(node => node.parentId === parentId).sort((a, b) => (a.order || 0) - (b.order || 0));
}

export function sortSections(items, compare) {
  const result = [], section = [];
  const flush = () => { result.push(...section.sort(compare)); section.length = 0; };
  for (const item of items) { if (item.kind === 'text') { flush(); result.push(item); } else section.push(item); }
  flush(); return result;
}

export function containerLayout(board, { textSize = node => node, overrides = new Map(), preview = null, moving = new Set(), scroll = new Map(), titleFor = node => node.title || node.text || '' } = {}) {
  const byId = indexNodes(board), rects = new Map(), children = new Map();
  for (const node of board.nodes) {
    if (!children.has(node.parentId || null)) children.set(node.parentId || null, []);
    children.get(node.parentId || null).push(node);
  }
  for (const [parentId, list] of children) {
    list.sort((a, b) => (a.order || 0) - (b.order || 0));
    const sorted = byId.get(parentId)?.autoSort && canTransform(board, parentId) ? sortSections(list, (a, b) => titleFor(a).localeCompare(titleFor(b))) : list;
    children.set(parentId, sorted.filter(node => !moving.has(node.id)));
  }
  if (preview && !isFreeGroup(byId.get(preview.parentId)) && isExpanded(byId.get(preview.parentId))) {
    const list = children.get(preview.parentId) || [];
    list.splice(Math.min(list.length, preview.index), 0, ...(preview.items || [{ width: preview.width || 220, height: preview.height || 310 }]).map((size, index) => ({ ...size, id: `__slot:${index}`, kind: size.kind || 'slot' })));
    children.set(preview.parentId, list);
  }
  const measure = (node, cellWidth = null, parent = null) => {
    const change = overrides.get(node.id) || {}, expanded = isExpanded(node);
    let width = change.width ?? node.width, height = change.height ?? node.height;
    if (node.kind === 'text') {
      const size = textSize({ ...node, ...(change.width !== undefined ? { wrapWidth: Math.max(24, change.width - 6) } : {}), ...(change.height !== undefined ? { textHeight: change.height } : {}) });
      width = size.width; height = size.height;
    }
    const result = { id: node.id, x: change.x ?? node.x, y: change.y ?? node.y, width, height, expanded, children: [], contentHeight: 0, contentWidth: 0, columns: 0 };
    if (!isContainer(node)) return result;
    if (!expanded) {
      result.width = Math.max(160, Math.min(260, node.width || 208)); result.height = 240;
      const cellWidth = (result.width - 54) / 2, cellHeight = 59;
      const previewItems = (children.get(node.id) || []).filter(child => child.kind !== 'text').slice(0, 4);
      (children.get(node.id) || []).forEach(child => {
        const geometry = measure(child), sourceWidth = geometry.width, sourceHeight = geometry.height;
        const index = previewItems.findIndex(item => item.id === child.id), slot = Math.max(0, index);
        const ratio = Math.min(cellWidth / sourceWidth, cellHeight / sourceHeight), miniWidth = sourceWidth * ratio, miniHeight = sourceHeight * ratio;
        Object.assign(geometry, { x: slot % 2 * (cellWidth + 12) + (cellWidth - miniWidth) / 2, y: Math.floor(slot / 2) * (cellHeight + 12) + (cellHeight - miniHeight) / 2, width: miniWidth, height: miniHeight, sourceWidth, sourceHeight, miniature: true, miniHidden: index < 0, children: [] });
        result.children.push(geometry);
      });
      result.contentWidth = result.width - 42; result.contentHeight = 130; return result;
    }
    const list = children.get(node.id) || [];
    const sizes = list.map(child => measure(child)), widest = Math.max(160, ...sizes.filter((child, index) => list[index].kind !== 'text' || isFreeGroup(node)).map(child => child.width));
    if (node.kind === 'folder') { const columns = Math.min(2, Math.max(1, list.filter(child => child.kind !== 'text').length)); width = change.width || node.expandedWidth || Math.min(640, columns * Math.max(220, widest) + (columns - 1) * CONTAINER_GAP + 42); }
    width = Math.max(280, widest + 2 * (CONTAINER_PADDING + CONTAINER_BORDER), width); result.width = width;
    const inner = width - 2 * (CONTAINER_PADDING + CONTAINER_BORDER);
    if (isFreeGroup(node)) {
      for (const [index, child] of list.entries()) {
        const geometry = sizes[index];
        const change = overrides.get(child.id);
        geometry.x = Math.max(0, change?.localX ?? child.x); geometry.y = Math.max(0, change?.localY ?? child.y);
        result.children.push(geometry);
      }
      result.contentWidth = Math.max(inner, ...result.children.map(child => child.x + child.width));
      result.width = Math.max(width, result.contentWidth + 2 * (CONTAINER_PADDING + CONTAINER_BORDER));
      result.contentHeight = Math.max(90, ...result.children.map(child => child.y + child.height));
    } else {
      let rowX = 0, rowY = 0, rowHeight = 0, columns = 0, rowCount = 0;
      for (const [index, child] of list.entries()) {
        const fullRow = child.kind === 'text' || child.fullRow || isContainer(child) && isExpanded(child);
        const geometry = sizes[index];
        if (child.kind === 'text') { const size = textSize({ ...child, wrapWidth: Math.max(24, inner - 6), textHeight: 0 }); Object.assign(geometry, { width: inner, height: size.height, separator: true }); }
        if (rowX && (fullRow || rowX + geometry.width > inner + .01 || node.kind === 'folder' && rowCount >= 2)) { rowY += rowHeight + CONTAINER_GAP; rowX = 0; rowHeight = 0; rowCount = 0; }
        geometry.x = rowX; geometry.y = rowY;
        result.children.push(geometry); rowHeight = Math.max(rowHeight, geometry.height);
        rowX += geometry.width + CONTAINER_GAP; rowCount++; columns = Math.max(columns, rowCount);
        if (fullRow) { rowY += rowHeight + CONTAINER_GAP; rowX = 0; rowHeight = 0; rowCount = 0; }
      }
      result.contentWidth = inner; result.contentHeight = Math.max(90, rowY + rowHeight - (rowX ? 0 : CONTAINER_GAP)); result.columns = Math.max(1, columns);
    }
    const natural = CONTAINER_HEADER + CONTAINER_GAP + result.contentHeight + CONTAINER_PADDING + 2 * CONTAINER_BORDER;
    result.height = node.kind === 'group' ? Math.max(240, natural, change.height ?? (node.manualHeight ? node.expandedHeight || node.height : 0)) : Math.min(1400, Math.max(240, natural, change.height ?? (node.manualHeight ? node.expandedHeight || 0 : 0)));
    result.scrollable = node.kind === 'folder' && natural > result.height + .5;
    return result;
  };
  const register = (geometry, parent = null) => {
    const offset = parent?.scrollable ? scroll.get(parent.id) || { x: 0, y: 0 } : { x: 0, y: 0 };
    geometry.worldX = parent ? parent.worldX + CONTAINER_BORDER + CONTAINER_PADDING + geometry.x - offset.x : geometry.x;
    geometry.worldY = parent ? parent.worldY + CONTAINER_BORDER + CONTAINER_HEADER + CONTAINER_GAP + geometry.y - offset.y : geometry.y;
    geometry.parentId = parent?.id || null; geometry.depth = parent ? parent.depth + 1 : 0;
    rects.set(geometry.id, geometry); geometry.children.forEach(child => register(child, geometry));
  };
  for (const node of board.nodes) if (!node.parentId && !moving.has(node.id)) register(measure(node));
  for (const id of moving) {
    const node = byId.get(id); if (!node) continue;
    const geometry = measure(node); geometry.x = overrides.get(id)?.x ?? node.x; geometry.y = overrides.get(id)?.y ?? node.y; register(geometry);
  }
  return rects;
}

export function insertionIndex(rects, board, containerId, point, moving = new Set()) {
  const byId = indexNodes(board), children = (rects.get(containerId)?.children || orderedChildren(board, containerId)).map(child => byId.get(child.id)).filter(node => node && !moving.has(node.id)), rows = [];
  if (byId.get(containerId)?.kind === 'folder' && !isExpanded(byId.get(containerId))) return children.length;
  const movingText = board.nodes.some(node => moving.has(node.id) && node.kind === 'text');
  children.forEach((node, index) => {
    const rect = rects.get(node.id); if (!rect) return;
    let row = rows.at(-1);
    if (!row || Math.abs(row.y - rect.worldY) > .1) { row = { y: rect.worldY, bottom: rect.worldY, separator: !!rect.separator, items: [] }; rows.push(row); }
    row.bottom = Math.max(row.bottom, rect.worldY + rect.height); row.items.push({ rect, index });
  });
  for (const row of rows) {
    if (point.y > row.bottom) continue;
    if (movingText || row.separator) return point.y < (row.y + row.bottom) / 2 ? row.items[0].index : row.items.at(-1).index + 1;
    for (const { rect, index } of row.items) if (point.x < rect.worldX + rect.width / 2) return index;
    return row.items.at(-1).index + 1;
  }
  return children.length;
}

export function placeInContainer(board, ids, parentId, index = Infinity) {
  const selected = new Set(ids), parent = board.nodes.find(node => node.id === parentId);
  if (parentId && (!isContainer(parent) || !canTransform(board, parentId))) return false;
  if (ids.some(id => id === parentId || ancestors(board, parentId).some(node => node.id === id) || !canArrange(board, id))) return false;
  const list = orderedChildren(board, parentId).filter(node => !selected.has(node.id));
  list.splice(Math.min(list.length, index), 0, ...ids.map(id => board.nodes.find(node => node.id === id)).filter(Boolean));
  list.forEach((node, order) => { node.parentId = parentId; node.order = order; }); return true;
}

export function setGroupLayout(board, group, mode, rects) {
  if (group.kind !== 'group' || !canTransform(board, group.id)) return;
  for (const child of orderedChildren(board, group.id)) {
    if (group.layoutMode === 'free') child.freeRect = { parentId: group.id, x: child.x, y: child.y, width: child.width, height: child.height };
    else if (mode === 'free') {
      const geometry = rects.get(child.id);
      const free = child.freeRect?.parentId === group.id ? child.freeRect : { x: geometry.x, y: geometry.y, width: geometry.width, height: geometry.height };
      Object.assign(child, { x: free.x, y: free.y, width: free.width, height: free.height });
    }
  }
  group.layoutMode = mode;
  if (mode === 'free') group.autoSort = false;
}
