const fsSync = require('fs');
const fs = fsSync.promises;
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

class DBService {
  constructor() {
    this.dataDir = process.env.CENTRALOPS_DATA_DIR
      ? path.resolve(process.env.CENTRALOPS_DATA_DIR)
      : path.join(__dirname, '../data');
    const isTempDir = this.dataDir.toLowerCase().startsWith(os.tmpdir().toLowerCase());
    this.dbPath = process.env.CENTRALOPS_DB_PATH
      ? path.resolve(process.env.CENTRALOPS_DB_PATH)
      : isTempDir
      ? path.join(os.tmpdir(), `centralops-test-${crypto.createHash('md5').update(this.dataDir).digest('hex')}.db`)
      : path.join(this.dataDir, 'centralops.db');
    this.writeQueues = new Map();
    this._simulateWriteFailureOnce = null;
    this.db = null;
    this.migratedCollections = new Set();
    this.initDatabase();
  }

  initDatabase() {
    if (!fsSync.existsSync(this.dataDir)) {
      fsSync.mkdirSync(this.dataDir, { recursive: true });
    }
    const dbDir = path.dirname(this.dbPath);
    if (!fsSync.existsSync(dbDir)) {
      fsSync.mkdirSync(dbDir, { recursive: true });
    }
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;

      CREATE TABLE IF NOT EXISTS records (
        collection TEXT NOT NULL,
        id TEXT NOT NULL,
        seq INTEGER NOT NULL DEFAULT 0,
        created_at TEXT,
        updated_at TEXT,
        payload TEXT NOT NULL,
        PRIMARY KEY (collection, id)
      );
      CREATE INDEX IF NOT EXISTS idx_records_collection_seq ON records (collection, seq);
      CREATE INDEX IF NOT EXISTS idx_records_collection_updated ON records (collection, updated_at);

      CREATE TABLE IF NOT EXISTS migrated_collections (
        collection TEXT PRIMARY KEY,
        migrated_at TEXT NOT NULL
      );
    `);

    const rows = this.db.prepare('SELECT collection FROM migrated_collections').all();
    for (const r of rows) {
      this.migratedCollections.add(r.collection);
    }
  }

  async initializeDataDirectory() {
    try {
      await fs.access(this.dataDir);
    } catch {
      await fs.mkdir(this.dataDir, { recursive: true });
    }
  }

  getFilePath(collection) {
    return path.join(this.dataDir, `${collection}.json`);
  }

  parseCollectionJson(rawData) {
    try {
      return JSON.parse(rawData);
    } catch (error) {
      const trimmed = rawData.trim();
      if (trimmed.startsWith('[')) {
        const lastArrayClose = trimmed.lastIndexOf(']');
        for (let idx = lastArrayClose; idx > 0; idx = trimmed.lastIndexOf(']', idx - 1)) {
          try {
            const candidate = JSON.parse(trimmed.slice(0, idx + 1));
            if (Array.isArray(candidate)) {
              return candidate;
            }
          } catch {
            // Continue searching for valid array boundary
          }
        }
      }
      throw error;
    }
  }

  _ensureCollectionMigrated(collection) {
    const col = String(collection);
    if (this.migratedCollections.has(col)) return;

    const existingCount = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM records WHERE collection = ?')
      .get(col).cnt;
    if (existingCount > 0) {
      this.db
        .prepare('INSERT OR IGNORE INTO migrated_collections (collection, migrated_at) VALUES (?, ?)')
        .run(col, new Date().toISOString());
      this.migratedCollections.add(col);
      return;
    }

    const legacyJsonPath = this.getFilePath(col);
    if (fsSync.existsSync(legacyJsonPath)) {
      try {
        const raw = fsSync.readFileSync(legacyJsonPath, 'utf8');
        const parsed = raw.trim() ? this.parseCollectionJson(raw) : [];
        if (Array.isArray(parsed) && parsed.length > 0) {
          this._replaceCollectionSync(col, parsed);
        }
      } catch {
        // Leave empty if unreadable; marked migrated below so we don't retry corrupt JSON repeatedly
      }
    }

    this.db
      .prepare('INSERT OR IGNORE INTO migrated_collections (collection, migrated_at) VALUES (?, ?)')
      .run(col, new Date().toISOString());
    this.migratedCollections.add(col);
  }

  _syncJsonSnapshot(collection) {
    if (process.env.CENTRALOPS_DISABLE_JSON_SNAPSHOT === 'true') return;
    try {
      const col = String(collection);
      const rows = this.db
        .prepare('SELECT payload FROM records WHERE collection = ? ORDER BY seq ASC, rowid ASC')
        .all(col);
      const data = rows.map((r) => JSON.parse(r.payload));
      if (!fsSync.existsSync(this.dataDir)) {
        fsSync.mkdirSync(this.dataDir, { recursive: true });
      }
      fsSync.writeFileSync(this.getFilePath(col), JSON.stringify(data, null, 2), 'utf8');
    } catch (_) {}
  }

  _replaceCollectionSync(collection, items) {
    const col = String(collection);
    const list = Array.isArray(items) ? items : [];
    const nowIso = new Date().toISOString();

    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('DELETE FROM records WHERE collection = ?').run(col);
      const insertStmt = this.db.prepare(
        'INSERT OR REPLACE INTO records (collection, id, seq, created_at, updated_at, payload) VALUES (?, ?, ?, ?, ?, ?)'
      );
      list.forEach((item, idx) => {
        const recId = String(item?.id ?? idx + 1);
        const rec = item && typeof item === 'object' ? { ...item, id: item.id ?? recId } : { id: recId, value: item };
        insertStmt.run(
          col,
          recId,
          idx + 1,
          rec.createdAt || nowIso,
          rec.updatedAt || nowIso,
          JSON.stringify(rec)
        );
      });
      this.db
        .prepare('INSERT OR IGNORE INTO migrated_collections (collection, migrated_at) VALUES (?, ?)')
        .run(col, nowIso);
      this.migratedCollections.add(col);
      this.db.exec('COMMIT');
      this._syncJsonSnapshot(col);
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch (_) {}
      throw err;
    }
  }

  withCollectionLock(collection, fn) {
    const key = String(collection);
    const prev = this.writeQueues.get(key) || Promise.resolve();
    const run = prev.catch(() => {}).then(() => fn());
    this.writeQueues.set(key, run.catch(() => {}));
    return run;
  }

  async _readFileRaw(collection) {
    const col = String(collection);
    this._ensureCollectionMigrated(col);
    const rows = this.db
      .prepare('SELECT payload FROM records WHERE collection = ? ORDER BY seq ASC, rowid ASC')
      .all(col);
    return rows.map((r) => JSON.parse(r.payload));
  }

  _checkSimulatedWriteFailure(col) {
    if (this._simulateWriteFailureOnce && this._simulateWriteFailureOnce === col) {
      this._simulateWriteFailureOnce = null;
      const simErr = new Error(`Simulated atomic persistence failure for ${col}`);
      simErr.code = 'SIMULATED_ATOMIC_WRITE_FAIL';
      throw new Error(`Failed to write to ${col}: ${simErr.message}`);
    }
  }

  async _writeFileRaw(collection, data) {
    const col = String(collection);
    this._checkSimulatedWriteFailure(col);
    this._replaceCollectionSync(col, data);
    return true;
  }

  async mutate(collection, mutator) {
    return this.withCollectionLock(collection, async () => {
      const current = await this._readFileRaw(collection);
      const list = Array.isArray(current) ? [...current] : [];
      const { nextRecords, result } = await mutator(list);
      if (nextRecords !== undefined) {
        await this._writeFileRaw(collection, nextRecords);
      }
      return result;
    });
  }

  async readFile(collection) {
    return this.withCollectionLock(collection, () => this._readFileRaw(collection));
  }

  async writeFile(collection, data) {
    return this.withCollectionLock(collection, () => this._writeFileRaw(collection, data));
  }

  async findAll(collection, filter = {}) {
    const data = await this.readFile(collection);
    if (Object.keys(filter).length === 0) {
      return data;
    }
    return data.filter((item) =>
      Object.keys(filter).every((key) => {
        if (typeof filter[key] === 'object' && filter[key] !== null) {
          return this.matchesQuery(item[key], filter[key]);
        }
        return item[key] === filter[key];
      })
    );
  }

  async findOne(collection, filter) {
    if (filter && Object.keys(filter).length === 1 && filter.id !== undefined) {
      return this.findById(collection, filter.id);
    }
    const data = await this.findAll(collection, filter);
    return data.length > 0 ? data[0] : null;
  }

  async findById(collection, id) {
    if (id === undefined || id === null) return null;
    const col = String(collection);
    return this.withCollectionLock(col, () => {
      this._ensureCollectionMigrated(col);
      const row = this.db
        .prepare('SELECT payload FROM records WHERE collection = ? AND id = ?')
        .get(col, String(id));
      return row ? JSON.parse(row.payload) : null;
    });
  }

  async create(collection, newItem) {
    const col = String(collection);
    return this.withCollectionLock(col, async () => {
      this._checkSimulatedWriteFailure(col);
      this._ensureCollectionMigrated(col);
      const item = { ...newItem };
      const rows = this.db
        .prepare('SELECT id, seq FROM records WHERE collection = ?')
        .all(col);

      let maxId = 0;
      let maxSeq = 0;
      for (const r of rows) {
        const parsed = parseInt(r.id, 10);
        if (Number.isFinite(parsed) && parsed > maxId) maxId = parsed;
        if (r.seq > maxSeq) maxSeq = r.seq;
      }

      if (!item.id) {
        item.id = String(maxId + 1);
      }
      const nowIso = new Date().toISOString();
      item.createdAt = item.createdAt || nowIso;
      item.updatedAt = nowIso;

      this.db
        .prepare(
          'INSERT INTO records (collection, id, seq, created_at, updated_at, payload) VALUES (?, ?, ?, ?, ?, ?)'
        )
        .run(col, String(item.id), maxSeq + 1, item.createdAt, item.updatedAt, JSON.stringify(item));

      this._syncJsonSnapshot(col);
      return item;
    });
  }

  async update(collection, id, updates) {
    const col = String(collection);
    return this.withCollectionLock(col, async () => {
      this._checkSimulatedWriteFailure(col);
      this._ensureCollectionMigrated(col);
      const row = this.db
        .prepare('SELECT payload FROM records WHERE collection = ? AND id = ?')
        .get(col, String(id));
      if (!row) return null;

      const current = JSON.parse(row.payload);
      const next = {
        ...current,
        ...updates,
        id: current.id,
        createdAt: current.createdAt,
        updatedAt: new Date().toISOString()
      };
      this.db
        .prepare('UPDATE records SET updated_at = ?, payload = ? WHERE collection = ? AND id = ?')
        .run(next.updatedAt, JSON.stringify(next), col, String(id));

      this._syncJsonSnapshot(col);
      return next;
    });
  }

  async delete(collection, id) {
    const col = String(collection);
    return this.withCollectionLock(col, async () => {
      this._checkSimulatedWriteFailure(col);
      this._ensureCollectionMigrated(col);
      const res = this.db
        .prepare('DELETE FROM records WHERE collection = ? AND id = ?')
        .run(col, String(id));
      if (res.changes > 0) this._syncJsonSnapshot(col);
      return res.changes > 0;
    });
  }

  async deleteMany(collection, filter) {
    const col = String(collection);
    return this.withCollectionLock(col, async () => {
      const data = await this._readFileRaw(col);
      const filteredData = data.filter(
        (item) => !Object.keys(filter).every((key) => item[key] === filter[key])
      );
      const deletedCount = data.length - filteredData.length;
      if (deletedCount > 0) {
        await this._writeFileRaw(col, filteredData);
      }
      return deletedCount;
    });
  }

  async count(collection, filter = {}) {
    const col = String(collection);
    if (Object.keys(filter).length === 0) {
      return this.withCollectionLock(col, () => {
        this._ensureCollectionMigrated(col);
        return this.db
          .prepare('SELECT COUNT(*) AS cnt FROM records WHERE collection = ?')
          .get(col).cnt;
      });
    }
    const data = await this.findAll(col, filter);
    return data.length;
  }

  ping() {
    const row = this.db.prepare('SELECT 1 AS ok').get();
    return Boolean(row && row.ok === 1);
  }

  close() {
    if (this.db) {
      try {
        this.db.close();
      } catch (_) {}
      this.db = null;
    }
  }

  matchesQuery(value, query) {
    if (query.$gte !== undefined) return value >= query.$gte;
    if (query.$lte !== undefined) return value <= query.$lte;
    if (query.$gt !== undefined) return value > query.$gt;
    if (query.$lt !== undefined) return value < query.$lt;
    if (query.$ne !== undefined) return value !== query.$ne;
    if (query.$in !== undefined) return query.$in.includes(value);
    return value === query;
  }
}

DBService.prototype.read = async function (filename) {
  const collection = String(filename).replace(/\.json$/i, '');
  return this.readFile(collection);
};
DBService.prototype.write = async function (filename, data) {
  const collection = String(filename).replace(/\.json$/i, '');
  return this.writeFile(collection, data);
};

const dbService = new DBService();
module.exports = dbService;
