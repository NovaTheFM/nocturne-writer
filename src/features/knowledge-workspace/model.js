export const WORKSPACE_PREFIX = 'knowledge-workspace:';
export const MIN_ZOOM = .15;
export const MAX_ZOOM = 3;
const copy = value => structuredClone(value);
const finite = (value, fallback = 0, limit = 1e8) => Number.isFinite(Number(value)) ? Math.max(-limit, Math.min(limit, Number(value))) : fallback;
export const newId = prefix => `${prefix}:${globalThis.crypto.randomUUID()}`;

export function camera(value = {}) {
  return { x: finite(value.x), y: finite(value.y), zoom: Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, finite(value.zoom, 1))) };
}

export function screenToWorld(point, view) {
  return { x: (point.x - view.x) / view.zoom, y: (point.y - view.y) / view.zoom };
}

export function zoomAt(view, point, zoom) {
  const world = screenToWorld(point, view), next = camera({ ...view, zoom });
  return { x: point.x - world.x * next.zoom, y: point.y - world.y * next.zoom, zoom: next.zoom };
}

export function createWorkspace(title = 'Рабочая область', worldId = null) {
  const now = Date.now();
  return { id: newId(WORKSPACE_PREFIX.slice(0, -1)), version: 3, title, worldId, nodes: [], camera: camera(), grid: true, align: false, magnet: false, gridSize: 24, folderId: null, folderViews: {}, windows: [], createdAt: now, updatedAt: now };
}

export function remapWorkspaceReferences(board, idMap, { bookmarkIds = new Map(), floatingIds = new Map() } = {}) {
  const remap = ref => {
    if (!ref) return ref;
    const next = copy(ref);
    if (next.worldId) next.worldId = idMap.get(next.worldId) || next.worldId;
    if (next.parentId) next.parentId = idMap.get(next.parentId) || next.parentId;
    if (next.type === 'bookmark') { next.id = bookmarkIds.get(next.id) || next.id; next.owner = remap(next.owner); }
    else if (next.type === 'floatingNotes') next.id = floatingIds.get(next.id) || next.id;
    else if (!['book', 'global-notes'].includes(next.type)) next.id = idMap.get(next.id) || next.id;
    return next;
  };
  const result = normalizeWorkspace(board);
  result.id = createWorkspace().id;
  result.nodes.forEach(node => { if (node.ref) node.ref = remap(node.ref); });
  result.windows.forEach(window => { window.id = newId('kw-window'); window.ref = remap(window.ref); });
  result.createdAt = Date.now(); result.updatedAt = Date.now(); return result;
}

export function createNode(kind = 'reference', values = {}) {
  return { id: newId('object'), kind, x: 0, y: 0, width: kind === 'group' ? 560 : kind === 'folder' ? 208 : 220, height: kind === 'group' ? 360 : kind === 'text' ? 150 : kind === 'folder' ? 240 : 310, parentId: null, pinned: false, title: kind === 'folder' ? 'Новая папка' : kind === 'group' ? 'Новая группа' : '', text: '', textStyle: 'body', z: 1, order: 0, ...values };
}

export function normalizeWorkspace(raw) {
  raw = copy(raw);
  const board = { ...createWorkspace(), ...raw, version: 3 };
  board.title = String(raw.title || 'Рабочая область');
  board.camera = camera(raw.camera);
  board.gridSize = Math.max(12, Math.min(96, finite(raw.gridSize, 24)));
  if (raw.managerOrder !== undefined) board.managerOrder = finite(raw.managerOrder);
  board.grid = raw.grid !== false;
  board.align = !!(raw.align ?? raw.snap); board.magnet = !!raw.magnet; delete board.snap;
  board.folderViews = raw.folderViews && typeof raw.folderViews === 'object' && !Array.isArray(raw.folderViews) ? raw.folderViews : {};
  board.windows = Array.isArray(raw.windows) ? raw.windows.filter(item => item?.ref && typeof item.id === 'string') : [];
  const ids = new Set();
  board.nodes = (Array.isArray(raw.nodes) ? raw.nodes : []).filter(item => {
    if (!item || typeof item.id !== 'string' || ids.has(item.id)) return false;
    ids.add(item.id); return true;
  }).map(item => ({ ...createNode(item.kind), ...item, x: finite(item.x), y: finite(item.y), width: Math.max(item.kind === 'text' ? 24 : 160, finite(item.width, 260, 1e5)), height: Math.max(item.kind === 'text' ? 22 : item.ref?.type === 'docs' ? 40 : 80, finite(item.height, 180, 1e5)), z: finite(item.z, 1), pinned: !!item.pinned, title: String(item.title || ''), text: String(item.text || '') }));
  const linkIds = new Set();
  const byId = indexNodes(board);
  for (const node of board.nodes) {
    if (Array.isArray(node.links)) {
      node.links = node.links.filter(link => {
        if (!link || !byId.has(link.to) || node.id === link.to || typeof link.id !== 'string' || !link.id || linkIds.has(link.id)) return false;
        linkIds.add(link.id);
        return true;
      }).map(link => ({
        id: link.id, to: link.to, label: String(link.label ?? ''), dashed: !!link.dashed,
        direction: ['both', 'none'].includes(link.direction) ? link.direction : 'end',
        shape: link.shape === 'line' ? 'line' : 'curve', bend: finite(link.bend, 0, 240),
      }));
    } else delete node.links;
    if (!['folder', 'group'].includes(byId.get(node.parentId)?.kind)) node.parentId = null;
    const seen = new Set([node.id]);
    let parent = byId.get(node.parentId);
    while (parent) {
      if (seen.has(parent.id)) { node.parentId = null; break; }
      seen.add(parent.id); parent = byId.get(parent.parentId);
    }
  }
  if (byId.get(board.folderId)?.kind !== 'folder') board.folderId = null;
  if (board.folderId) { for (const node of [byId.get(board.folderId), ...ancestors(board, board.folderId)]) if (node.kind === 'folder') node.expanded = true; board.folderId = null; }
  for (const [index, node] of board.nodes.entries()) {
    node.order = Number.isFinite(node.order) ? node.order : index;
    if (node.kind === 'text') {
      if (node.wrapWidth !== undefined) node.wrapWidth = Math.max(24, finite(node.wrapWidth, 420, 1e5));
      if (node.textHeight !== undefined) node.textHeight = Math.max(0, finite(node.textHeight, 0, 1e5));
      if (node.fontSize !== undefined) node.fontSize = Math.max(8, Math.min(128, finite(node.fontSize, 16)));
      if (node.textAlign !== undefined) node.textAlign = node.textAlign === 'center' ? 'center' : 'left';
    }
    if (raw.version < 3 && node.kind === 'reference' && node.ref?.type !== 'docs' && !node.userSize && node.width === 260 && node.height === 180) Object.assign(node, node.ref?.type === 'locations' ? { width: 280, height: 140 } : { width: 220, height: 310 });
    if (node.ref?.type === 'docs' && !node.userSize && (node.width === 240 && node.height <= 100 || node.width === 220 && node.height === 310)) Object.assign(node, { width: 260, height: 180 });
    if (node.kind === 'folder') {
      if (raw.version < 3 && !node.manualWidth && node.expandedWidth === 620) delete node.expandedWidth;
      if (node.expandedWidth) node.expandedWidth = Math.max(280, finite(node.expandedWidth, 504, 1e5));
      node.width = Math.max(160, Math.min(260, node.width));
    }
    if (node.kind === 'group') { node.layoutMode = node.layoutMode === 'free' ? 'free' : 'ordered'; node.snapInside = !!node.snapInside; node.allowChildResize = node.allowChildResize !== false; }
  }
  return board;
}

export const indexNodes = board => new Map(board.nodes.map(node => [node.id, node]));

export function nodeStates(board) {
  const byId = indexNodes(board), states = new Map(), pinnedBelow = new Set();
  for (const node of board.nodes) if (node.pinned) {
    let parent = byId.get(node.parentId);
    while (parent && !pinnedBelow.has(parent.id)) {
      pinnedBelow.add(parent.id);
      parent = byId.get(parent.parentId);
    }
  }
  const visit = node => {
    if (states.has(node.id)) return states.get(node.id);
    const parent = byId.get(node.parentId), inherited = parent ? visit(parent) : { folderId: null, pinned: false, depth: -1, canArrange: true };
    const pinned = !!node.pinned || inherited.pinned, canTransform = !pinned && !pinnedBelow.has(node.id);
    const state = {
      folderId: parent?.kind === 'folder' ? parent.id : inherited.folderId,
      folded: inherited.folded || parent?.kind === 'folder' && !parent.expanded,
      pinned, canTransform, canArrange: canTransform && inherited.canArrange, depth: inherited.depth + 1,
    };
    states.set(node.id, state); return state;
  };
  board.nodes.forEach(visit); return states;
}

export function ancestors(board, id) {
  const byId = indexNodes(board), result = [], seen = new Set([id]);
  let node = byId.get(byId.get(id)?.parentId);
  while (node && !seen.has(node.id)) { result.push(node); seen.add(node.id); node = byId.get(node.parentId); }
  return result;
}

export function descendants(board, id, { spatial = false } = {}) {
  const children = new Map();
  for (const node of board.nodes) {
    if (!children.has(node.parentId)) children.set(node.parentId, []);
    children.get(node.parentId).push(node);
  }
  const result = [], seen = new Set([id]);
  const visit = parentId => {
    for (const node of children.get(parentId) || []) {
      if (seen.has(node.id)) continue;
      seen.add(node.id); result.push(node);
      if (!spatial || node.kind !== 'folder') visit(node.id);
    }
  };
  if (!spatial || board.nodes.find(node => node.id === id)?.kind !== 'folder') visit(id);
  return result;
}

export function folderOf(board, id) {
  return ancestors(board, id).find(node => node.kind === 'folder')?.id || null;
}

export function isPinned(board, id) {
  return !!board.nodes.find(node => node.id === id)?.pinned || ancestors(board, id).some(node => node.pinned);
}

export function canTransform(board, id, { strictPins = true } = {}) {
  return !isPinned(board, id) && (!strictPins || !descendants(board, id).some(node => node.pinned));
}

export function canArrange(board, id) {
  return canTransform(board, id) && ancestors(board, id).every(parent => canTransform(board, parent.id));
}

export function selectionRoots(board, ids) {
  const selected = new Set(ids);
  return board.nodes.filter(node => selected.has(node.id) && !ancestors(board, node.id).some(parent => selected.has(parent.id)));
}

export function bounds(nodes) {
  if (!nodes.length) return { x: 0, y: 0, width: 520, height: 360 };
  const x = Math.min(...nodes.map(node => node.x)), y = Math.min(...nodes.map(node => node.y));
  return { x, y, width: Math.max(...nodes.map(node => node.x + node.width)) - x, height: Math.max(...nodes.map(node => node.y + node.height)) - y };
}

export function fitCamera(nodes, width, height) {
  const box = bounds(nodes), zoom = Math.max(MIN_ZOOM, Math.min(1.25, (width - 120) / Math.max(box.width, 1), (height - 120) / Math.max(box.height, 1)));
  return { x: width / 2 - (box.x + box.width / 2) * zoom, y: height / 2 - (box.y + box.height / 2) * zoom, zoom };
}

export function expandGroups(board) {
  if (board.version >= 2) return;
  const groups = board.nodes.filter(node => node.kind === 'group').sort((a, b) => ancestors(board, b.id).length - ancestors(board, a.id).length);
  for (const group of groups) {
    const children = board.nodes.filter(node => node.parentId === group.id);
    if (!children.length) continue;
    const box = bounds(children), right = Math.max(group.x + group.width, box.x + box.width + 24), bottom = Math.max(group.y + group.height, box.y + box.height + 24);
    group.x = Math.min(group.x, box.x - 24); group.y = Math.min(group.y, box.y - 72);
    group.width = right - group.x; group.height = bottom - group.y;
  }
}

export function moveNodes(board, ids, dx, dy, policy) {
  const roots = selectionRoots(board, ids).filter(node => canTransform(board, node.id, policy)), moving = new Map();
  for (const root of roots) for (const node of board.version >= 2 ? [root] : [root, ...descendants(board, root.id, { spatial: true })]) moving.set(node.id, node);
  for (const node of moving.values()) { node.x = finite(node.x + dx); node.y = finite(node.y + dy); }
  return [...moving.keys()];
}

export function canReparent(board, id, parentId, policy) {
  const node = board.nodes.find(item => item.id === id), parent = board.nodes.find(item => item.id === parentId);
  return !!node && canTransform(board, id, policy) && (!parentId || !!parent && ['folder', 'group'].includes(parent.kind) && !isPinned(board, parentId)) && id !== parentId && !ancestors(board, parentId).some(item => item.id === id);
}

export function reparentNodes(board, ids, parentId, point, policy) {
  const roots = selectionRoots(board, ids);
  if (!roots.length || roots.some(node => !canReparent(board, node.id, parentId, policy))) return false;
  const parent = board.nodes.find(node => node.id === parentId), oldBox = bounds(roots);
  if (point) {
    const dx = point.x - oldBox.x, dy = point.y - oldBox.y;
    moveNodes(board, roots.map(node => node.id), dx, dy, policy);
  } else if (parent?.kind === 'folder') {
    const occupied = board.nodes.filter(node => node.parentId === parentId);
    moveNodes(board, roots.map(node => node.id), 60 - oldBox.x, (occupied.length ? bounds(occupied).y + bounds(occupied).height + 40 : 60) - oldBox.y, policy);
  }
  roots.forEach(node => { node.parentId = parentId || null; });
  expandGroups(board); return true;
}

export function resizeNode(board, id, width, height, policy) {
  const node = board.nodes.find(item => item.id === id);
  if (!node || !canTransform(board, id, policy)) return false;
  const children = node.kind === 'group' ? board.nodes.filter(item => item.parentId === id) : [];
  const box = children.length ? bounds(children) : null;
  node.width = Math.max(160, finite(width, node.width), box ? box.x + box.width + 24 - node.x : 0);
  node.height = Math.max(node.kind === 'group' ? 140 : 80, finite(height, node.height), box ? box.y + box.height + 24 - node.y : 0);
  expandGroups(board); return true;
}

export function removeNodes(board, ids, { explicit = false } = {}) {
  const removing = new Set();
  for (const node of selectionRoots(board, ids)) {
    if (!explicit && !canArrange(board, node.id)) continue;
    for (const item of [node, ...descendants(board, node.id)]) removing.add(item.id);
  }
  board.nodes = board.nodes.filter(node => !removing.has(node.id));
  if (removing.has(board.folderId)) board.folderId = null;
  return [...removing];
}

export function duplicateNodes(board, ids, { offset = 32, parentId } = {}) {
  const roots = selectionRoots(board, ids);
  const originals = new Map();
  for (const node of roots) for (const item of [node, ...descendants(board, node.id)]) originals.set(item.id, item);
  const idMap = new Map([...originals.keys()].map(id => [id, newId('object')]));
  const clones = [...originals.values()].map(node => {
    const clone = copy(node), root = !idMap.has(node.parentId);
    clone.id = idMap.get(node.id); clone.parentId = idMap.get(node.parentId) || (root && parentId !== undefined ? parentId : node.parentId);
    if (root) { clone.x += offset; clone.y += offset; }
    if (clone.freeRect) {
      if (idMap.has(clone.freeRect.parentId)) clone.freeRect.parentId = idMap.get(clone.freeRect.parentId);
      else if (clone.freeRect.parentId !== clone.parentId) delete clone.freeRect;
      else if (root) { clone.freeRect.x += offset; clone.freeRect.y += offset; }
    }
    return clone;
  });
  board.nodes.push(...clones); expandGroups(board);
  return roots.map(node => idMap.get(node.id));
}

export class CanvasHistory {
  constructor(limit = 80) { this.limit = limit; this.undoStack = []; this.redoStack = []; }
  clear() { this.undoStack = []; this.redoStack = []; }
  snapshot(board) { return copy(board.nodes); }
  record(before, board) {
    if (board.nodes.some(node => node.links?.length)) {
      const ids = new Set(board.nodes.map(node => node.id));
      const original = new Set(before.map(node => node.id));
      for (const node of board.nodes) {
        if (!node.links) continue;
        if (!original.has(node.id)) delete node.links;
        else node.links = node.links.filter(link => ids.has(link.to));
      }
    }
    if (JSON.stringify(before) === JSON.stringify(board.nodes)) return false;
    this.undoStack.push(before); if (this.undoStack.length > this.limit) this.undoStack.shift(); this.redoStack = []; return true;
  }
  undo(board) { return this.restore(board, this.undoStack, this.redoStack); }
  redo(board) { return this.restore(board, this.redoStack, this.undoStack); }
  restore(board, from, to) {
    if (!from.length) return false;
    to.push(this.snapshot(board)); board.nodes = from.pop();
    if (!board.nodes.some(node => node.id === board.folderId && node.kind === 'folder')) board.folderId = null;
    return true;
  }
}
