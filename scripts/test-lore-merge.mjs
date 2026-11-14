import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeLoreWorld } from '../src/core/lore-merge.js';

const world = () => ({ id: 'world', title: 'Novel', characters: [{ id: 'a', name: 'Anna', body: 'Before' }], locations: [], notes: [], timeline: [], rules: [] });

test('Independent cards created by two tabs both survive', () => {
  const base = world(), left = structuredClone(base), right = structuredClone(base);
  left.characters.push({ id: 'b', name: 'Beta' }); right.characters.push({ id: 'c', name: 'Gamma' });
  const result = mergeLoreWorld(base, left, right);
  assert.deepEqual(result.conflicts, []);
  assert.deepEqual(new Set(result.value.characters.map(item => item.id)), new Set(['a', 'b', 'c']));
});
test('Independent fields on one card merge without losing either edit', () => {
  const base = world(), left = structuredClone(base), right = structuredClone(base);
  left.characters[0].name = 'Anya'; right.characters[0].body = 'Remote description';
  const result = mergeLoreWorld(base, left, right);
  assert.deepEqual(result.conflicts, []);
  assert.deepEqual(result.value.characters[0], { id: 'a', name: 'Anya', body: 'Remote description' });
});
test('Overlapping text edits are reported for explicit conflict preservation', () => {
  const base = world(), left = structuredClone(base), right = structuredClone(base);
  left.characters[0].body = 'Local'; right.characters[0].body = 'Remote';
  const result = mergeLoreWorld(base, left, right);
  assert.deepEqual(result.conflicts, ['characters.a.body']);
  assert.equal(result.value.characters[0].body, 'Local');
  assert.equal(right.characters[0].body, 'Remote');
});
test('Delete versus concurrent edit is a conflict; an unchanged deleted card is removed', () => {
  const base = world(), left = structuredClone(base), right = structuredClone(base);
  left.characters = [];
  assert.deepEqual(mergeLoreWorld(base, left, right).value.characters, []);
  right.characters[0].body = 'Remote';
  assert.deepEqual(mergeLoreWorld(base, left, right).conflicts, ['characters.a']);
});
test('Nested events retain independent edits and timestamps do not conflict', () => {
  const base = world(); base.timeline = [{ id: 'event', updatedAt: 1, subEvents: [{ id: 'sub', body: 'Before', title: 'Title' }] }];
  const left = structuredClone(base), right = structuredClone(base);
  left.timeline[0].updatedAt = 2; right.timeline[0].updatedAt = 3;
  left.timeline[0].subEvents[0].title = 'Changed'; right.timeline[0].subEvents[0].body = 'Remote';
  const result = mergeLoreWorld(base, left, right);
  assert.deepEqual(result.conflicts, []);
  assert.equal(result.value.timeline[0].updatedAt, 3);
  assert.deepEqual(result.value.timeline[0].subEvents[0], { id: 'sub', title: 'Changed', body: 'Remote' });
});
test('New worlds and reordered object keys do not produce false conflicts', () => {
  assert.deepEqual(mergeLoreWorld(undefined, world(), undefined), { value: world(), conflicts: [] });
  const base = world(), right = { ...base, characters: [{ body: 'Before', name: 'Anna', id: 'a' }] };
  assert.deepEqual(mergeLoreWorld(base, structuredClone(base), right).conflicts, []);
});
