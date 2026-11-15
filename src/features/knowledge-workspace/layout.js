import { indexNodes, ancestors, canTransform } from './model.js';

export const CONTAINER_PADDING = 20;
export const CONTAINER_HEADER = 64;
export const CONTAINER_GAP = 16;
export const isContainer = node => node?.kind === 'folder' || node?.kind === 'group';
export const isExpanded = (node, autoExpanded) => node?.kind === 'group' || !!node?.expanded || !!autoExpanded?.has(node?.id);

export function orderedChildren(board, parentId) {
  const positions = new Map(board.nodes.map((node, index) => [node.id, index]));
  return board.nodes.filter(node => node.parentId === parentId).sort((a, b) => (a.order ?? positions.get(a.id)) - (b.order ?? positions.get(b.id)));
}

export function containerLayout(board, { textSize = node => ({ width: node.width, height: node.height }), overrides = new Map(), preview = null, moving = new Set(), autoExpanded = new Set(), scroll = new Map() } = {}) {
  const byId = indexNodes(board), rects = new Map(), children = new Map(), roots = [];
  for (const node of board.nodes) {
    if (!node.parentId || !byId.has(node.parentId)) roots.push(node);
    else { if (!children.has(node.parentId)) children.set(node.parentId, []); children.get(node.parentId).push(node); }
  }
  const sourceOrder = new Map(board.nodes.map((node, index) => [node.id, index]));
  for (const list of children.values()) list.sort((a, b) => (a.order ?? sourceOrder.get(a.id)) - (b.order ?? sourceOrder.get(b.id)));
  for (const [id, list] of children) children.set(id, list.filter(node => !moving.has(node.id)));
  if (preview) {
    for (const [id, list] of children) children.set(id, list.filter(node => !moving.has(node.id)));
    const list = children.get(preview.parentId) || [];
    list.splice(Math.min(list.length, preview.index), 0, { id: '__slot', kind: 'slot', width: 250, height: 174 }); children.set(preview.parentId, list);
  }
  const measure = (node, forcedWidth = null) => {
    const change = overrides.get(node.id) || {}, expanded = isExpanded(node, autoExpanded);
    let width = forcedWidth || change.width || (node.kind === 'folder' && expanded ? node.expandedWidth || 620 : node.width);
    let height = change.height || node.height;
    if (node.kind === 'text') { const size = textSize(change.width ? { ...node, wrapWidth: Math.max(24, change.width - 6) } : node, forcedWidth); width = size.width; height = size.height; }
    if (node.kind === 'folder' && !expanded) { width = forcedWidth ? Math.min(forcedWidth, 208) : Math.max(160, Math.min(260, node.width || 208)); height = Math.max(156, Math.min(220, node.collapsedHeight || 180)); }
    const result = { id: node.id, x: change.x ?? node.x, y: change.y ?? node.y, width, height, expanded, children: [], depth: 0, contentHeight: 0, columns: 0 };
    if (isContainer(node) && expanded) {
      width = Math.max(forcedWidth ? 180 : 320, width); result.width = width;
      const inner = Math.max(120, width - 2 * CONTAINER_PADDING), columns = Math.max(1, Math.floor((inner + CONTAINER_GAP) / 226)), cellWidth = (inner - (columns - 1) * CONTAINER_GAP) / columns;
      let column = 0, rowY = 0, rowHeight = 0;
      for (const child of children.get(node.id) || []) {
        const fullRow = isContainer(child) && isExpanded(child, autoExpanded);
        if (fullRow && column) { rowY += rowHeight + CONTAINER_GAP; column = 0; rowHeight = 0; }
        const geometry = measure(child, fullRow ? inner : cellWidth);
        geometry.x = column * (cellWidth + CONTAINER_GAP); geometry.y = rowY;
        result.children.push(geometry); rowHeight = Math.max(rowHeight, geometry.height);
        column += fullRow ? columns : 1;
        if (column >= columns) { rowY += rowHeight + CONTAINER_GAP; column = 0; rowHeight = 0; }
      }
      result.contentHeight = Math.max(90, rowY + rowHeight - (column ? 0 : CONTAINER_GAP)); result.columns = columns;
      const natural = CONTAINER_HEADER + CONTAINER_GAP + result.contentHeight + CONTAINER_PADDING;
      result.height = change.height || (node.manualHeight ? node.expandedHeight || node.height : Math.max(210, Math.min(720, natural)));
    }
    return result;
  };
  const register = (geometry, parent = null) => {
    const offset = parent ? scroll.get(parent.id) || { x: 0, y: 0 } : { x: 0, y: 0 };
    geometry.worldX = parent ? parent.worldX + CONTAINER_PADDING + geometry.x - offset.x : geometry.x;
    geometry.worldY = parent ? parent.worldY + CONTAINER_HEADER + CONTAINER_GAP + geometry.y - offset.y : geometry.y;
    geometry.parentId = parent?.id || null; geometry.depth = parent ? parent.depth + 1 : 0;
    rects.set(geometry.id, geometry);
    geometry.children.forEach(child => register(child, geometry));
  };
  roots.forEach(node => register(measure(node)));
  for (const id of moving) {
    const node = byId.get(id); if (!node) continue;
    const geometry = measure(node); geometry.x = overrides.get(id)?.x ?? node.x; geometry.y = overrides.get(id)?.y ?? node.y; register(geometry);
  }
  return rects;
}

export function insertionIndex(rects, board, containerId, point, moving = new Set()) {
  const children = orderedChildren(board, containerId).filter(node => !moving.has(node.id));
  const rows = [];
  children.forEach((node, index) => {
    const rect = rects.get(node.id); if (!rect) return;
    let row = rows.at(-1);
    if (!row || Math.abs(row.y - rect.worldY) > .1) { row = { y: rect.worldY, bottom: rect.worldY, items: [] }; rows.push(row); }
    row.bottom = Math.max(row.bottom, rect.worldY + rect.height); row.items.push({ rect, index });
  });
  for (const row of rows) {
    if (point.y > row.bottom) continue;
    for (const { rect, index } of row.items) if (point.x < rect.worldX + rect.width / 2) return index;
    return row.items.at(-1).index + 1;
  }
  return children.length;
}

export function placeInContainer(board, ids, parentId, index = Infinity) {
  const selected = new Set(ids), parent = board.nodes.find(node => node.id === parentId);
  if (parentId && (!isContainer(parent) || !canTransform(board, parentId))) return false;
  if (ids.some(id => id === parentId || ancestors(board, parentId).some(node => node.id === id))) return false;
  if (ids.some(id => !canTransform(board, id) || ancestors(board, id).some(node => !canTransform(board, node.id)))) return false;
  const list = orderedChildren(board, parentId).filter(node => !selected.has(node.id));
  const values = ids.map(id => board.nodes.find(node => node.id === id)).filter(Boolean);
  list.splice(Math.min(list.length, index), 0, ...values);
  list.forEach((node, order) => { node.parentId = parentId; node.order = order; }); return true;
}
