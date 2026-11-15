import { WORKSPACE_PREFIX, normalizeWorkspace, createWorkspace } from './model.js';

export class WorkspaceRepository {
  constructor(db, { onStatus = () => {}, onConflict = async () => {} } = {}) {
    this.db = db; this.onStatus = onStatus; this.onConflict = onConflict; this.entries = new Map();
  }

  async load({ reset = false } = {}) {
    const records = (await this.db.getAllRaw('settings')).filter(record => record.id.startsWith(WORKSPACE_PREFIX));
    if (reset) this.entries.clear();
    const ids = new Set(records.map(record => record.id));
    for (const [id, entry] of this.entries) if (!ids.has(id) && !this.dirty(id) && !entry.interacting) this.entries.delete(id);
    for (const raw of records) {
      if (this.dirty(raw.id) || this.entries.get(raw.id)?.interacting) continue;
      const decoded = await this.db.decodeRecord('settings', raw);
      if (decoded.locked) { this.entries.set(raw.id, { record: decoded, raw, locked: true, revision: 0, saved: 0, tail: Promise.resolve() }); continue; }
      this.entries.set(raw.id, { record: normalizeWorkspace(decoded), raw, revision: 0, saved: 0, tail: Promise.resolve() });
      this.onStatus(raw.id, 'saved');
    }
    return this.list();
  }

  list() { return [...this.entries.values()].filter(entry => !entry.deleted).map(entry => entry.record).sort((a, b) => (a.managerOrder ?? 0) - (b.managerOrder ?? 0) || b.updatedAt - a.updatedAt); }
  get(id) { const entry = this.entries.get(id); return entry && !entry.deleted && !entry.locked ? entry.record : null; }
  dirty(id) { const entry = this.entries.get(id); return !!entry && !entry.deleted && entry.revision !== entry.saved; }
  hasPending() { return [...this.entries.keys()].some(id => this.dirty(id)); }

  async create(title, source) {
    const record = source ? { ...structuredClone(source), ...createWorkspace(title), nodes: structuredClone(source.nodes), camera: structuredClone(source.camera), grid: source.grid, align: !!source.align, magnet: !!source.magnet, gridSize: source.gridSize, folderViews: structuredClone(source.folderViews), windows: [] } : createWorkspace(title);
    record.managerOrder = Math.min(0, ...this.list().map(board => board.managerOrder || 0)) - 1;
    const raw = structuredClone(await this.db.encodeRecord('settings', record));
    await this.db.atomicWrite({ settings: [raw] }, { raw: true, expect: { settings: [{ id: record.id, value: undefined }] } });
    this.entries.set(record.id, { record, raw, revision: 0, saved: 0, tail: Promise.resolve() });
    this.onStatus(record.id, 'saved'); return record;
  }

  changed(id, { immediate = false } = {}) {
    const entry = this.entries.get(id);
    if (!entry || entry.deleted || entry.locked) return;
    entry.revision++; entry.record.updatedAt = Date.now(); entry.error = null;
    this.onStatus(id, 'saving');
    if (immediate) { void this.flush(id).catch(() => {}); return; }
    if (!entry.timer) entry.timer = setTimeout(() => { entry.timer = null; void this.flush(id).catch(() => {}); }, 160);
  }

  flush(id) {
    const entry = this.entries.get(id);
    if (!entry || entry.deleted || entry.locked) return Promise.resolve();
    clearTimeout(entry.timer); entry.timer = null;
    const operation = entry.tail.catch(() => {}).then(async () => {
      while (!entry.deleted && entry.saved !== entry.revision) {
        const revision = entry.revision, submitted = structuredClone(entry.record);
        try {
          const raw = await this.db.encodeRecord('settings', submitted);
          await this.db.atomicWrite({ settings: [raw] }, { raw: true, expect: { settings: [{ id, value: entry.raw }] } });
          entry.raw = raw; entry.saved = revision; entry.error = null;
        } catch (error) {
          entry.error = error;
          if (error.code === 'SYNC_RETRY' && entry.conflictRevision !== revision) {
            await this.onConflict(submitted); entry.conflictRevision = revision;
          }
          this.onStatus(id, 'error', error); throw error;
        }
      }
      if (!entry.deleted) this.onStatus(id, 'saved');
    });
    entry.tail = operation;
    return operation;
  }

  async flushAll() { await Promise.all([...this.entries.keys()].map(id => this.flush(id))); }

  async reorder(ids) {
    const records = [...new Set(ids)].map(id => this.get(id)).filter(Boolean);
    records.forEach((record, index) => { if (record.managerOrder !== index) { record.managerOrder = index; this.changed(record.id); } });
    await Promise.all(records.map(record => this.flush(record.id)));
  }

  async delete(id) {
    const entry = this.entries.get(id);
    if (!entry) return;
    await this.flush(id);
    clearTimeout(entry.timer); entry.deleted = true;
    try {
      await this.db.atomicWrite({}, { deletes: { settings: [id] }, expect: { settings: [{ id, value: entry.raw }] } });
      this.entries.delete(id);
    } catch (error) { entry.deleted = false; throw error; }
  }

  async reloadRecord(id) {
    const entry = this.entries.get(id); if (entry) { clearTimeout(entry.timer); await entry.tail.catch(() => {}); }
    const raw = await this.db.getRaw('settings', id);
    if (!raw) { this.entries.delete(id); return null; }
    const decoded = await this.db.decodeRecord('settings', raw);
    const record = decoded.locked ? decoded : normalizeWorkspace(decoded);
    this.entries.set(id, { record, raw, locked: !!decoded.locked, revision: 0, saved: 0, tail: Promise.resolve() });
    this.onStatus(id, 'saved');
    return record;
  }
}
