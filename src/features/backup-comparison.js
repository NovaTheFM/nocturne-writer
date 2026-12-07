import { sameBackupRecords } from '../core/compute.js';

const collections = ['characters', 'locations', 'timeline', 'notes', 'rules'];
const unavailable = value => !!(value?.locked || value?.protectedStore || value?.encrypted && !value?.ast && !value?.pmJson && !value?.characters);

export function backupWorlds(payload = {}) {
  return payload.lores?.length ? payload.lores : payload.lore ? [{ id: payload.activeLoreId || 'world', ...payload.lore }] : [];
}

export function backupStats(payload = {}) {
  const worlds = backupWorlds(payload), readable = worlds.filter(world => !unavailable(world));
  return {
    docs: payload.docs?.length || 0, snapshots: payload.snapshots?.length || 0, floatingNotes: payload.floatingNotes?.length || 0,
    ...Object.fromEntries(collections.map(type => [type, readable.reduce((sum, world) => sum + (world[type]?.length || 0), 0)])),
    subtimelines: readable.flatMap(world => world.timeline || []).reduce((sum, item) => sum + (item.subEvents?.length || 0), 0),
    unavailableWorlds: worlds.filter(unavailable).length,
  };
}

const transientFields = new Set(['updatedAt', 'createdAt', 'renderRevision', 'historyUndoId', 'encrypted', 'locked']);

function retained(value, key) {
  if (transientFields.has(key) || key.startsWith('_')) return false;
  if ((value.pmJson || value.ast) && (key === 'summary' || key === 'body')) return false;
  return !value.pmJson || key !== 'ast';
}

function projectRecord(value) {
  return Object.fromEntries(Object.keys(value).filter(key => retained(value, key)).map(key => [key, value[key]]));
}

function content(value) {
  if (Array.isArray(value)) return value.map(content);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().filter(key => retained(value, key)).map(key => [key, content(value[key])]));
}

function equalContent(left, right) {
  if (left === right) return true;
  return sameBackupRecords(left, right, projectRecord) ?? JSON.stringify(content(left)) === JSON.stringify(content(right));
}

export function compareBackup(current, incoming) {
  const blocked = new Set([...backupWorlds(current), ...backupWorlds(incoming)].filter(unavailable).map(world => world.id));
  const flatten = payload => {
    const entries = new Map();
    const add = (key, type, record, worldId = '') => entries.set(key, { key, type, worldId, id: record.id, title: record.title || record.displayName || record.name || record.text?.slice(0, 80) || record.id, record });
    for (const type of ['docs', 'folders']) for (const record of payload[type] || []) add(`${type}:${record.id}`, type, record);
    for (const world of backupWorlds(payload)) {
      if (blocked.has(world.id)) continue;
      for (const type of collections) for (const record of world[type] || []) add(`lore:${world.id}:${type}:${record.id}`, type, record, world.id);
    }
    return entries;
  };
  const a = flatten(current), b = flatten(incoming), rows = [];
  for (const key of new Set([...a.keys(), ...b.keys()])) {
    const before = a.get(key), after = b.get(key), item = after || before;
    const state = unavailable(before?.record) || unavailable(after?.record) ? 'unavailable' : !before ? 'added' : !after ? 'missing' : !equalContent(before.record, after.record) ? 'changed' : 'same';
    rows.push({ ...item, record: undefined, state });
  }
  for (const id of blocked) {
    const world = [...backupWorlds(incoming), ...backupWorlds(current)].find(world => world.id === id);
    rows.push({ key: `lore:${id}`, id, type: 'lore', title: world.title || id, state: 'unavailable' });
  }
  return { rows, counts: Object.fromEntries(['added', 'changed', 'missing', 'same', 'unavailable'].map(state => [state, rows.filter(row => row.state === state).length])) };
}
