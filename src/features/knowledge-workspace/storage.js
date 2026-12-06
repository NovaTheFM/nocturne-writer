import { WORKSPACE_PREFIX, normalizeWorkspace, createWorkspace } from './model.js';

function entryFor(record, raw) {
  return { record, raw, locked: !!record.locked, revision: 0, saved: 0, interactions: new Set() };
}

export class WorkspaceRepository {
  constructor(db, { onStatus = () => {}, onConflict = async () => {} } = {}) {
    this.db = db;
    this.onStatus = onStatus;
    this.onConflict = onConflict;
    this.entries = new Map();
    this.tail = Promise.resolve();
  }

  enqueue(operation) {
    const pending = this.tail.then(operation);
    this.tail = pending.catch(() => {});
    return pending;
  }

  load({ reset = false } = {}) {
    return this.enqueue(async () => {
      const records = (await this.db.getAllRaw('settings')).filter(record => record.id?.startsWith(WORKSPACE_PREFIX));
      if (reset) {
        for (const entry of this.entries.values()) clearTimeout(entry.timer);
        this.entries.clear();
      }
      const ids = new Set(records.map(record => record.id));
      const canReload = id => {
        const entry = this.entries.get(id);
        if (entry?.interactions.size) entry.reloadPending = true;
        return !this.dirty(id) && !(entry?.interactions.size);
      };

      for (const id of this.entries.keys()) {
        if (!ids.has(id) && canReload(id)) this.entries.delete(id);
      }
      for (const raw of records) {
        if (!canReload(raw.id)) continue;
        const decoded = await this.db.decodeRecord('settings', raw);
        if (!canReload(raw.id)) continue;
        const entry = this.entries.get(raw.id);
        if (entry && entry.locked === !!decoded.locked && JSON.stringify(entry.raw) === JSON.stringify(raw)) continue;
        this.entries.set(raw.id, entryFor(decoded.locked ? decoded : normalizeWorkspace(decoded), raw));
        this.onStatus(raw.id, 'saved');
      }
      return this.list();
    });
  }

  list() {
    return [...this.entries.values()].map(entry => entry.record)
      .sort((a, b) => (a.managerOrder ?? 0) - (b.managerOrder ?? 0) || b.updatedAt - a.updatedAt);
  }

  get(id) {
    const entry = this.entries.get(id);
    return entry && !entry.locked ? entry.record : null;
  }

  dirty(id) {
    const entry = this.entries.get(id);
    return !!entry && entry.revision !== entry.saved;
  }

  hasPending() { return [...this.entries.keys()].some(id => this.dirty(id)); }

  setInteracting(id, owner, active) {
    const entry = this.entries.get(id);
    if (!entry) return false;
    if (active) entry.interactions.add(owner);
    else entry.interactions.delete(owner);
    if (entry.interactions.size || !entry.reloadPending) return false;
    entry.reloadPending = false;
    return true;
  }

  create(title, source) {
    return this.enqueue(async () => {
      const record = this.newRecord(title, source);
      await this.insert(record);
      return record;
    });
  }

  newRecord(title, source) {
    const fresh = createWorkspace(title);
    const record = source ? {
      ...structuredClone(source), id: fresh.id, title, createdAt: fresh.createdAt, updatedAt: fresh.updatedAt, windows: [],
    } : fresh;
    record.managerOrder = this.list().reduce((lowest, board) => Math.min(lowest, board.managerOrder || 0), 0) - 1;
    return record;
  }

  async insert(record, guards = []) {
    const raw = await this.db.encodeRecord('settings', structuredClone(record));
    await this.db.atomicWrite({ settings: [raw] }, { raw: true, expect: { settings: [...guards, { id: record.id, value: undefined }] } });
    this.entries.set(record.id, entryFor(record, raw));
    this.onStatus(record.id, 'saved');
  }

  changed(id, { immediate = false } = {}) {
    const entry = this.entries.get(id);
    if (!entry || entry.locked) return;
    entry.revision++;
    entry.record.updatedAt = Date.now();
    if (entry.error?.code === 'SYNC_RETRY' && !immediate) return;
    this.onStatus(id, 'saving');
    if (immediate) void this.flush(id).catch(() => {});
    else if (!entry.timer) {
      entry.timer = setTimeout(() => {
        entry.timer = null;
        void this.flush(id).catch(() => {});
      }, 160);
    }
  }

  flush(id) { return this.enqueue(() => this.writePending(id)); }

  async writePending(id) {
    const entry = this.entries.get(id);
    if (!entry || entry.locked || !this.dirty(id)) return;
    clearTimeout(entry.timer);
    entry.timer = null;
    while (entry.saved !== entry.revision) {
      const revision = entry.revision;
      const submitted = structuredClone(entry.record);
      try {
        const raw = await this.db.encodeRecord('settings', submitted);
        await this.db.atomicWrite({ settings: [raw] }, { raw: true, expect: { settings: [{ id, value: entry.raw }] } });
        entry.raw = raw;
        entry.saved = revision;
        entry.error = null;
      } catch (error) {
        entry.error = error;
        this.onStatus(id, 'error', error);
        if (error.code === 'SYNC_RETRY' && entry.conflictRevision !== revision) {
          try {
            await this.onConflict(submitted);
            entry.conflictRevision = revision;
          } catch (captureError) {
            console.error('Failed to record workspace conflict', captureError);
          }
        }
        throw error;
      }
    }
    this.onStatus(id, 'saved');
  }

  flushAll() {
    return this.enqueue(async () => {
      let failure;
      for (const id of this.entries.keys()) {
        try { await this.writePending(id); }
        catch (error) { failure ??= error; }
      }
      if (failure) throw failure;
    });
  }

  reorder(ids) {
    return this.enqueue(async () => {
      const records = [...new Set(ids)].map(id => this.get(id)).filter(Boolean);
      const changes = records.flatMap((record, order) => record.managerOrder === order ? [] : [{ record, order }]);
      if (!changes.length) return;

      const guards = records.map(({ id }) => ({ id, value: this.entries.get(id).raw }));
      const writes = await Promise.all(changes.map(async ({ record, order }) => {
        const entry = this.entries.get(record.id), revision = entry.revision;
        const raw = await this.db.encodeRecord('settings', { ...structuredClone(record), managerOrder: order });
        return { entry, order, revision, raw };
      }));
      await this.db.atomicWrite({ settings: writes.map(write => write.raw) }, { raw: true, expect: { settings: guards } });
      for (const { entry, order, revision, raw } of writes) {
        entry.record.managerOrder = order;
        entry.raw = raw;
        entry.saved = revision;
        entry.error = null;
        if (entry.revision === revision) this.onStatus(entry.record.id, 'saved');
      }
    });
  }

  delete(id) {
    return this.enqueue(async () => {
      const entry = this.entries.get(id);
      if (!entry || entry.locked) return;
      await this.writePending(id);
      await this.db.atomicWrite({}, { deletes: { settings: [id] }, expect: { settings: [{ id, value: entry.raw }] } });
      clearTimeout(entry.timer);
      this.entries.delete(id);
    });
  }

  recover(id, title) {
    return this.enqueue(async () => {
      const entry = this.entries.get(id);
      if (!entry || entry.locked) return null;
      const raw = await this.db.getRaw('settings', id);
      const decoded = raw && await this.db.decodeRecord('settings', raw);
      const revision = entry.revision;
      const copy = this.newRecord(title, entry.record);
      await this.insert(copy, [{ id, value: raw }]);
      if (entry.revision === revision) {
        clearTimeout(entry.timer);
        if (decoded) this.entries.set(id, entryFor(decoded.locked ? decoded : normalizeWorkspace(decoded), raw));
        else this.entries.delete(id);
        this.onStatus(id, 'saved');
      }
      return copy;
    });
  }
}
