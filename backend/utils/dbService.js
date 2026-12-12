const fs = require('fs').promises;
const path = require('path');
const crypto = require('crypto');

class DBService {
  constructor() {
    this.dataDir = process.env.CENTRALOPS_DATA_DIR
      ? path.resolve(process.env.CENTRALOPS_DATA_DIR)
      : path.join(__dirname, '../data');
    this.writeQueues = new Map();
    this._simulateWriteFailureOnce = null;
    this.initializeDataDirectory();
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
      // Recover safely if a prior concurrent write left trailing characters after a top-level JSON array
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

  withCollectionLock(collection, fn) {
    const key = String(collection);
    const prev = this.writeQueues.get(key) || Promise.resolve();
    const run = prev.catch(() => {}).then(() => fn());
    this.writeQueues.set(key, run.catch(() => {}));
    return run;
  }

  async _readFileRaw(collection) {
    try {
      const filePath = this.getFilePath(collection);
      const data = await fs.readFile(filePath, 'utf8');
      if (!data.trim()) return [];
      return this.parseCollectionJson(data);
    } catch (error) {
      if (error.code === 'ENOENT') {
        return [];
      }
      throw error;
    }
  }

  async _writeFileRaw(collection, data) {
    await this.initializeDataDirectory();
    const filePath = this.getFilePath(collection);
    const tempPath = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    const serialized = JSON.stringify(data, null, 2);

    try {
      await fs.writeFile(tempPath, serialized, 'utf8');
      if (this._simulateWriteFailureOnce && this._simulateWriteFailureOnce === String(collection)) {
        this._simulateWriteFailureOnce = null;
        const simErr = new Error(`Simulated atomic persistence failure for ${collection}`);
        simErr.code = 'SIMULATED_ATOMIC_WRITE_FAIL';
        throw simErr;
      }
      await fs.rename(tempPath, filePath);
      return true;
    } catch (error) {
      await fs.unlink(tempPath).catch(() => {});
      throw new Error(`Failed to write to ${collection}: ${error.message}`);
    }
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

    return data.filter(item => {
      return Object.keys(filter).every(key => {
        if (typeof filter[key] === 'object' && filter[key] !== null) {
          // Handle nested queries
          return this.matchesQuery(item[key], filter[key]);
        }
        return item[key] === filter[key];
      });
    });
  }

  async findOne(collection, filter) {
    const data = await this.findAll(collection, filter);
    return data.length > 0 ? data[0] : null;
  }

  async findById(collection, id) {
    return this.findOne(collection, { id });
  }

  async create(collection, newItem) {
    return this.withCollectionLock(collection, async () => {
      const data = await this._readFileRaw(collection);

      // Generate ID if not provided
      if (!newItem.id) {
        const maxId = data.reduce((max, item) => {
          const itemId = parseInt(item.id) || 0;
          return itemId > max ? itemId : max;
        }, 0);
        newItem.id = (maxId + 1).toString();
      }

      // Add timestamps
      newItem.createdAt = new Date().toISOString();
      newItem.updatedAt = new Date().toISOString();

      data.push(newItem);
      await this._writeFileRaw(collection, data);
      return newItem;
    });
  }

  async update(collection, id, updates) {
    return this.withCollectionLock(collection, async () => {
      const data = await this._readFileRaw(collection);
      const index = data.findIndex(item => String(item.id) === String(id));

      if (index === -1) {
        return null;
      }

      // Update item
      data[index] = {
        ...data[index],
        ...updates,
        id: data[index].id, // Preserve original ID
        createdAt: data[index].createdAt, // Preserve creation date
        updatedAt: new Date().toISOString()
      };

      await this._writeFileRaw(collection, data);
      return data[index];
    });
  }

  async delete(collection, id) {
    return this.withCollectionLock(collection, async () => {
      const data = await this._readFileRaw(collection);
      const filteredData = data.filter(item => String(item.id) !== String(id));

      if (filteredData.length === data.length) {
        return false; // Nothing was deleted
      }

      await this._writeFileRaw(collection, filteredData);
      return true;
    });
  }

  async deleteMany(collection, filter) {
    return this.withCollectionLock(collection, async () => {
      const data = await this._readFileRaw(collection);
      const filteredData = data.filter(item => {
        return !Object.keys(filter).every(key => item[key] === filter[key]);
      });

      const deletedCount = data.length - filteredData.length;
      await this._writeFileRaw(collection, filteredData);
      return deletedCount;
    });
  }

  async count(collection, filter = {}) {
    const data = await this.findAll(collection, filter);
    return data.length;
  }

  matchesQuery(value, query) {
    if (query.$gte !== undefined) {
      return value >= query.$gte;
    }
    if (query.$lte !== undefined) {
      return value <= query.$lte;
    }
    if (query.$gt !== undefined) {
      return value > query.$gt;
    }
    if (query.$lt !== undefined) {
      return value < query.$lt;
    }
    if (query.$ne !== undefined) {
      return value !== query.$ne;
    }
    if (query.$in !== undefined) {
      return query.$in.includes(value);
    }
    return value === query;
  }
}

// Compatibility helpers for services using read('file.json') / write('file.json', data)
DBService.prototype.read = async function(filename) {
  const collection = String(filename).replace(/\.json$/i, '');
  return this.readFile(collection);
};
DBService.prototype.write = async function(filename, data) {
  const collection = String(filename).replace(/\.json$/i, '');
  return this.writeFile(collection, data);
};

// Singleton instance
const dbService = new DBService();

module.exports = dbService;
