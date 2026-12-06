import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorkspace, createNode, normalizeWorkspace, remapWorkspaceReferences, camera, screenToWorld, zoomAt, moveNodes, reparentNodes, resizeNode, canTransform, isPinned, folderOf, expandGroups, duplicateNodes, removeNodes, CanvasHistory } from '../src/features/knowledge-workspace/model.js';
import { WorkspaceRepository } from '../src/features/knowledge-workspace/storage.js';
import { containerLayout, placeInContainer } from '../src/features/knowledge-workspace/layout.js';

test('zoom preserves the world point under the pointer and rejects invalid coordinates', () => {
  const view = { x: -250, y: 180, zoom: .4 }, pointer = { x: 420, y: 380 };
  assert.deepEqual(screenToWorld(pointer, zoomAt(view, pointer, 2)), screenToWorld(pointer, view));
  assert.deepEqual(camera({ x: Infinity, y: NaN, zoom: 0 }), { x: 0, y: 0, zoom: .15 });
});

test('normalization repairs cycles, missing containers and duplicates without losing valid links', () => {
  const board = normalizeWorkspace({ ...createWorkspace(), nodes: [createNode('group', { id: 'a', parentId: 'b' }), createNode('group', { id: 'b', parentId: 'a' }), createNode('reference', { id: 'c', parentId: 'missing', ref: { type: 'notes', id: 'n', worldId: 'world' } }), createNode('text', { id: 'c' })] });
  assert.equal(board.nodes.length, 3); assert.equal(board.nodes[0].parentId, null); assert.equal(board.nodes[2].parentId, null);
  assert.equal(board.nodes[2].ref.worldId, 'world'); assert.equal(reparentNodes(board, ['a'], 'b'), false);
});

test('pinned descendants block all parent transforms, pinned ancestors block contents', () => {
  const board = createWorkspace();
  board.nodes = [createNode('group', { id: 'g' }), createNode('folder', { id: 'f', parentId: 'g' }), createNode('text', { id: 't', parentId: 'f', pinned: true })];
  assert.equal(canTransform(board, 'g'), false); assert.equal(canTransform(board, 'f'), false);
  assert.deepEqual(moveNodes(board, ['g'], 100, 100), []); assert.equal(resizeNode(board, 'g', 900, 900), false);
  assert.equal(reparentNodes(board, ['g'], null, { x: 200, y: 200 }), false);
  board.nodes.push(createNode('text', { id: 'sibling', parentId: 'f' }));
  assert.deepEqual(removeNodes(board, ['sibling']), []); assert.equal(placeInContainer(board, ['sibling'], null), false);
  assert.deepEqual(removeNodes(board, ['sibling'], { explicit: true }), ['sibling']);
  board.nodes[2].pinned = false; board.nodes[0].pinned = true;
  assert.equal(isPinned(board, 't'), true); assert.equal(reparentNodes(board, ['t'], null), false);
});

test('group translation moves derived contents once without rewriting their stored geometry', () => {
  const board = createWorkspace();
  board.nodes = [createNode('group', { id: 'g', x: 10 }), createNode('text', { id: 't', x: 50, parentId: 'g' }), createNode('folder', { id: 'f', x: 90, parentId: 'g' }), createNode('text', { id: 'inside', x: 75, parentId: 'f' })];
  moveNodes(board, ['g', 't'], 20, 30);
  assert.deepEqual(board.nodes.map(node => node.x), [30, 50, 90, 75]); assert.equal(folderOf(board, 'inside'), 'f');
});

test('folders and groups share ordered layout without overlap or changing source coordinates', () => {
  const board = createWorkspace(); board.nodes = [createNode('group', { id: 'g', width: 560 }), ...Array.from({ length: 4 }, (_, order) => createNode('reference', { id: `n${order}`, parentId: 'g', order, x: -500 }))];
  const rects = containerLayout(board), first = rects.get('n0'), second = rects.get('n1');
  assert.ok(second.worldX >= first.worldX + first.width); assert.ok(first.worldY >= rects.get('g').worldY + 64);
  placeInContainer(board, ['n3'], 'g', 0); assert.equal(containerLayout(board).get('n3').x, 0);
  assert.equal(board.nodes[1].x, -500); board.nodes[0].width = 330;
  const narrow = containerLayout(board); assert.equal(narrow.get('g').columns, 1); assert.ok(narrow.get('n0').y > narrow.get('n3').y);
});

test('copying containers remaps only canvas IDs and history never clones the source document', () => {
  const board = createWorkspace(), history = new CanvasHistory();
  board.nodes = [createNode('folder', { id: 'f' }), createNode('reference', { id: 'r', parentId: 'f', ref: { type: 'docs', id: 'source' } })];
  const before = history.snapshot(board), ids = duplicateNodes(board, ['f']);
  history.record(before, board); assert.equal(ids.length, 1);
  const clone = board.nodes.find(node => node.id !== 'r' && node.ref);
  assert.equal(clone.ref.id, 'source'); assert.equal(clone.parentId, ids[0]);
  assert.ok(history.undo(board)); assert.equal(board.nodes.length, 2); assert.ok(history.redo(board)); assert.equal(board.nodes.length, 4);
  removeNodes(board, ids); assert.equal(board.nodes.length, 2);
});

test('merging a backup remaps source identities without changing canvas topology', () => {
  const board = createWorkspace(); board.nodes = [createNode('folder', { id: 'canvas-folder' }), createNode('reference', { id: 'canvas-link', parentId: 'canvas-folder', ref: { type: 'bookmark', id: 'old-bookmark', owner: { type: 'notes', id: 'old-note', worldId: 'old-world' } } })];
  const restored = remapWorkspaceReferences(board, new Map([['old-note', 'new-note'], ['old-world', 'new-world']]), { bookmarkIds: new Map([['old-bookmark', 'new-bookmark']]) });
  assert.notEqual(restored.id, board.id); assert.equal(restored.nodes[1].parentId, 'canvas-folder');
  assert.deepEqual(restored.nodes[1].ref, { type: 'bookmark', id: 'new-bookmark', owner: { type: 'notes', id: 'new-note', worldId: 'new-world' } });
});

class MemoryDatabase {
  constructor() { this.records = new Map(); this.writes = []; }
  async getAllRaw() { return structuredClone([...this.records.values()]); }
  async decodeRecord(_, raw) { return structuredClone(raw); }
  async encodeRecord(_, record) { return record; }
  async getRaw(_, id) { return structuredClone(this.records.get(id)); }
  async atomicWrite(records, { expect = {}, deletes = {} } = {}) {
    if (this.wait) { const wait = this.wait; this.wait = null; await wait; }
    if (this.failure) throw this.failure;
    for (const guard of expect.settings || []) if (JSON.stringify(this.records.get(guard.id)) !== JSON.stringify(guard.value)) { const error = new Error('Concurrent write'); error.code = 'SYNC_RETRY'; throw error; }
    for (const record of records.settings || []) { this.records.set(record.id, structuredClone(record)); this.writes.push(structuredClone(record)); }
    for (const id of deletes.settings || []) this.records.delete(id);
  }
}

test('serial autosave drains edits made while an earlier transaction is pending', async () => {
  const db = new MemoryDatabase(), statuses = [], repository = new WorkspaceRepository(db, { onStatus: (_, value) => statuses.push(value) });
  const board = await repository.create('Test'); let release;
  db.wait = new Promise(resolve => { release = resolve; }); board.title = 'First'; repository.changed(board.id);
  const flushing = repository.flush(board.id); await new Promise(resolve => setImmediate(resolve));
  board.title = 'Latest'; repository.changed(board.id); release(); await flushing; await repository.flushAll();
  assert.equal(db.records.get(board.id).title, 'Latest'); assert.equal(repository.hasPending(), false); assert.equal(statuses.at(-1), 'saved');
});

test('a failed transaction stays dirty and can be retried without a false saved indicator', async () => {
  const db = new MemoryDatabase(), states = [], repository = new WorkspaceRepository(db, { onStatus: (_, state) => states.push(state) });
  const board = await repository.create('Test'); db.failure = new Error('Quota'); board.title = 'Unsaved'; repository.changed(board.id);
  await assert.rejects(repository.flush(board.id), /Quota/); assert.equal(repository.hasPending(), true); assert.equal(states.at(-1), 'error');
  db.failure = null; await repository.flushAll(); assert.equal(repository.hasPending(), false); assert.equal(db.records.get(board.id).title, 'Unsaved');
});

test('concurrent compositions are preserved and deletion cannot resurrect through a timer', async () => {
  const db = new MemoryDatabase(), conflicts = [], repository = new WorkspaceRepository(db, { onConflict: record => conflicts.push(record) });
  const board = await repository.create('Test'); board.title = 'Local'; repository.changed(board.id);
  db.records.get(board.id).title = 'Other tab';
  await assert.rejects(repository.flush(board.id), error => error.code === 'SYNC_RETRY');
  assert.equal(db.records.get(board.id).title, 'Other tab'); assert.equal(conflicts[0].title, 'Local');
  const other = await repository.create('Delete'); repository.changed(other.id); await repository.delete(other.id);
  await new Promise(resolve => setTimeout(resolve, 180)); assert.equal(db.records.has(other.id), false);
});

test('reload preserves the live board if an edit starts during asynchronous decryption', async () => {
  const db = new MemoryDatabase(), repository = new WorkspaceRepository(db);
  const board = await repository.create('Original');
  let decode, release;
  const entered = new Promise(resolve => { decode = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  db.decodeRecord = async (_, raw) => { decode(); await gate; return raw; };
  const loading = repository.load();
  await entered;
  board.title = 'Typed while loading';
  repository.changed(board.id);
  release();
  await loading;
  await repository.flushAll();
  assert.strictEqual(repository.get(board.id), board);
  assert.equal(db.records.get(board.id).title, 'Typed while loading');
});

test('an incoming deletion waits for every active interaction', async () => {
  const db = new MemoryDatabase(), repository = new WorkspaceRepository(db);
  const board = await repository.create('Local'), first = {}, second = {};
  repository.setInteracting(board.id, first, true);
  repository.setInteracting(board.id, second, true);
  db.records.delete(board.id);
  await repository.load();
  assert.strictEqual(repository.get(board.id), board);
  assert.equal(repository.setInteracting(board.id, first, false), false);
  assert.equal(repository.setInteracting(board.id, second, false), true);
  await repository.load();
  assert.equal(repository.get(board.id), null);
});

test('simultaneous creation and atomic reorder preserve the last valid order on failure', async () => {
  const db = new MemoryDatabase(), repository = new WorkspaceRepository(db);
  const [a, b, c] = await Promise.all(['A', 'B', 'C'].map(title => repository.create(title)));
  assert.deepEqual(repository.list().map(board => board.id), [c.id, b.id, a.id]);
  await repository.reorder([b.id, a.id, c.id]);
  assert.deepEqual(repository.list().map(board => board.id), [b.id, a.id, c.id]);
  db.records.get(a.id).title = 'Other device';
  await assert.rejects(repository.reorder([c.id, a.id, b.id]), { code: 'SYNC_RETRY' });
  assert.deepEqual(repository.list().map(board => board.id), [b.id, a.id, c.id]);
  assert.deepEqual([b, a, c].map(board => db.records.get(board.id).managerOrder), [0, 1, 2]);
  await repository.load();
  assert.equal(repository.get(a.id).title, 'Other device');
});

test('a reorder keeps edits made while its transaction was in flight', async () => {
  const db = new MemoryDatabase(), repository = new WorkspaceRepository(db);
  const [a, b] = await Promise.all(['A', 'B'].map(title => repository.create(title)));
  let release, started;
  const gate = new Promise(resolve => { release = resolve; });
  const entered = new Promise(resolve => { started = resolve; });
  const atomic = db.atomicWrite.bind(db);
  db.atomicWrite = async (...args) => { started(); await gate; return atomic(...args); };
  const reorder = repository.reorder([a.id, b.id]);
  await entered;
  a.nodes.push(createNode('text', { text: 'New composition' }));
  repository.changed(a.id);
  release();
  await reorder;
  await repository.flushAll();
  assert.equal(db.records.get(a.id).managerOrder, 0);
  assert.equal(db.records.get(a.id).nodes[0].text, 'New composition');
});

test('explicit conflict recovery preserves both compositions and the source links', async () => {
  const db = new MemoryDatabase(), repository = new WorkspaceRepository(db);
  const board = await repository.create('Local');
  db.records.get(board.id).title = 'Remote';
  board.nodes.push(createNode('reference', { ref: { type: 'docs', id: 'source' } }));
  repository.changed(board.id);
  await assert.rejects(repository.flush(board.id), { code: 'SYNC_RETRY' });
  const recovered = await repository.recover(board.id, 'Recovered');
  assert.equal(repository.get(board.id).title, 'Remote');
  assert.equal(db.records.get(recovered.id).nodes[0].ref.id, 'source');
  assert.equal(repository.hasPending(), false);
});

test('duplicating nested groups preserves local coordinates and remaps saved free geometry', () => {
  const board = createWorkspace();
  board.nodes = [
    createNode('group', { id: 'outer', x: 20, y: 40, layoutMode: 'free' }),
    createNode('group', { id: 'inner', parentId: 'outer', x: 50, y: 60, layoutMode: 'free' }),
    createNode('text', { id: 'label', parentId: 'inner', x: 10, y: 20, freeRect: { parentId: 'inner', x: 30, y: 40 } }),
  ];
  const [root] = duplicateNodes(board, ['outer']);
  const inner = board.nodes.find(node => node.parentId === root), child = board.nodes.find(node => node.parentId === inner.id);
  assert.deepEqual([inner.x, inner.y, child.x, child.y], [50, 60, 10, 20]);
  assert.deepEqual(child.freeRect, { parentId: inner.id, x: 30, y: 40 });
});
