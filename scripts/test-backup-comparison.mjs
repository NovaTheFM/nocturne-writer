import test from 'node:test';
import assert from 'node:assert/strict';
import { backupStats, compareBackup } from '../src/features/backup-comparison.js';
import { anchorAt, makeBookmark, textIndex, mapBookmarksBetweenBlocks } from '../src/features/bookmark-model.js';

test('Backup comparison distinguishes content changes, additions, missing records and metadata', () => {
  const a = { docs: [{ id: 'a', title: 'Alpha', ast: { blocks: [] }, updatedAt: 1 }, { id: 'b', title: 'Beta' }], folders: [{ id: 'f', title: 'Folder' }], lores: [{ id: 'w', notes: [{ id: 'n', title: 'Note', body: 'Before' }] }] };
  const b = structuredClone(a);
  b.docs[0].updatedAt = 10; b.docs.splice(1, 1); b.docs.push({ id: 'c', title: 'Gamma' }); b.lores[0].notes[0].body = 'After';
  const result = compareBackup(a, b);
  assert.deepEqual(result.counts, { added: 1, missing: 1, changed: 1, same: 2, unavailable: 0 });
  assert.equal(result.rows.find(row => row.id === 'n').worldId, 'w');
});

test('Locked worlds never make readable cards look deleted or newly added', () => {
  const readable = { docs: [{ id: 'd', title: 'Text' }], lores: [{ id: 'w', notes: [{ id: 'n', body: 'Secret' }] }] };
  const locked = { docs: [{ id: 'd', protectedStore: 'docs', encrypted: {} }], lores: [{ id: 'w', protectedStore: 'lore', encrypted: {} }] };
  for (const result of [compareBackup(readable, locked), compareBackup(locked, readable)]) assert.deepEqual(result.counts, { added: 0, missing: 0, changed: 0, same: 0, unavailable: 2 });
});

test('Backup statistics count every world once, including notes and nested events', () => {
  const payload = { lore: { notes: [{ id: 'duplicate' }] }, lores: [{ id: 'w', notes: [{ id: 'n' }], characters: [{ id: 'c' }] }, { id: 'v', notes: [{ id: 'm' }], timeline: [{ subEvents: [{ id: 's' }] }] }, { id: 'locked', protectedStore: 'lore', encrypted: {} }] };
  const result = backupStats(payload);
  assert.equal(result.notes, 2); assert.equal(result.characters, 1); assert.equal(result.subtimelines, 1); assert.equal(result.unavailableWorlds, 1);
});

test('Rich formatting and folder moves count as changes, redundant summaries do not', () => {
  const record = { id: 'd', folderId: 'f', pmJson: { type: 'doc', content: [{ type: 'text', text: 'Hello' }] }, ast: { blocks: [] }, body: 'Hello', summary: 'Old' };
  const same = structuredClone(record); same.summary = 'New'; same.ast.blocks.push({ html: 'Redundant' });
  assert.equal(compareBackup({ docs: [record] }, { docs: [same] }).counts.same, 1);
  const bold = structuredClone(record); bold.pmJson.content[0].marks = [{ type: 'bold' }];
  assert.equal(compareBackup({ docs: [record] }, { docs: [bold] }).counts.changed, 1);
  same.folderId = 'g'; assert.equal(compareBackup({ docs: [record] }, { docs: [same] }).counts.changed, 1);
});

test('Plain-to-rich bookmark conversion and form edits preserve the selected passage', () => {
  const plain = textIndex('First\nSecond'), rich = [{ id: 'a', from: 1, to: 6, text: 'First' }, { id: 'b', from: 8, to: 14, text: 'Second' }];
  const bookmark = makeBookmark(anchorAt(plain, 6, 12, 'range'));
  const converted = mapBookmarksBetweenBlocks([bookmark], plain, rich).bookmarks;
  assert.equal(converted[0].parts[0].anchor.from, 8); assert.equal(converted[0].parts[0].anchor.quote, 'Second');
  const edited = [{ id: 'a', from: 1, to: 10, text: 'New First' }, { id: 'b', from: 12, to: 18, text: 'Second' }];
  const moved = mapBookmarksBetweenBlocks(converted, rich, edited).bookmarks;
  assert.equal(moved[0].parts[0].anchor.from, 12); assert.equal(moved[0].parts[0].anchor.quote, 'Second');
  const removed = mapBookmarksBetweenBlocks(moved, edited, [{ id: 'a', from: 1, to: 10, text: 'New First' }], { bookmarkDeletedText: 'delete', bookmarkFollowText: true });
  assert.equal(removed.deleted.length, 1); assert.equal(removed.bookmarks.length, 0);
});
