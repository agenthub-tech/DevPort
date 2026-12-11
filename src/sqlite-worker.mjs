import { parentPort, workerData } from 'node:worker_threads';
import Sqlite from 'better-sqlite3';
import { readFileSync, readdirSync, chmodSync } from 'node:fs';
import { createHash } from 'node:crypto';

const names = ['projects', 'workspaces', 'conversations', 'tasks', 'approvals', 'messages', 'bindings'];
let database;
let previous = new Map();
const identity = (name, data) => name === 'messages' ? createHash('sha256').update(JSON.stringify([data.source, data.userId, data.messageId])).digest('hex') : name === 'bindings' ? data.id || data.userId : data.id;

const operations = {
  open() {
    database = new Sqlite(workerData.filename, { timeout: 1500 });
    chmodSync(workerData.filename, 0o600);
    database.pragma('locking_mode = EXCLUSIVE');
    database.pragma('journal_mode = WAL');
    database.pragma('foreign_keys = ON');
    database.pragma('synchronous = FULL');
    database.exec('BEGIN EXCLUSIVE; COMMIT;');
    database.exec('CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, checksum TEXT NOT NULL)');
    const directory = new URL('../migrations/sqlite/', import.meta.url);
    const files = readdirSync(directory).filter(name => /^\d+_[a-z_]+\.sql$/.test(name)).sort();
    database.transaction(() => {
      const applied = new Map(database.prepare('SELECT name, checksum FROM schema_migrations').all().map(row => [row.name, row.checksum]));
      if ([...applied.keys()].some(name => !files.includes(name))) throw new Error('数据库版本高于当前软件，请勿降级启动。');
      for (const name of files) {
        const sql = readFileSync(new URL(name, directory), 'utf8');
        const checksum = createHash('sha256').update(sql).digest('hex');
        if (applied.has(name)) {
          if (applied.get(name) !== checksum) throw new Error('数据库迁移校验失败，请恢复原软件。');
        } else {
          database.exec(sql);
          database.prepare('INSERT INTO schema_migrations VALUES (?, ?)').run(name, checksum);
        }
      }
    })();
    return true;
  },
  health() { return Boolean(database.prepare('SELECT 1 AS ready').get().ready); },
  empty() { return names.every(name => !database.prepare(`SELECT 1 FROM ${name} LIMIT 1`).get()) && !database.prepare('SELECT 1 FROM model_connections LIMIT 1').get(); },
  loadState() {
    previous = new Map();
    return Object.fromEntries(names.map(name => {
      const rows = database.prepare(`SELECT id, position, data FROM ${name} ORDER BY position`).all();
      previous.set(name, new Map(rows.map(row => [row.id, row])));
      return [name, rows.map(row => JSON.parse(row.data))];
    }));
  },
  saveState(state) {
    const next = new Map();
    const changed = database.transaction(() => {
      let count = 0;
      for (const name of names) {
        const records = new Map();
        const before = previous.get(name) || new Map();
        const upsert = database.prepare(`INSERT INTO ${name} (id, position, data) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET position=excluded.position, data=excluded.data`);
        if (!Array.isArray(state[name])) throw new Error('数据集合缺失。');
        state[name].forEach((value, position) => {
          const id = identity(name, value);
          if (typeof id !== 'string' || !id || records.has(id)) throw new Error('数据标识缺失或重复。');
          const data = JSON.stringify(value);
          records.set(id, { id, data, position });
          if (before.get(id)?.data !== data || before.get(id)?.position !== position) { upsert.run(id, position, data); count += 1; }
        });
        for (const id of before.keys()) if (!records.has(id)) { database.prepare(`DELETE FROM ${name} WHERE id=?`).run(id); count += 1; }
        next.set(name, records);
      }
      return count;
    })();
    previous = next;
    return changed;
  },
  loadConnections() { return { schema: 1, records: database.prepare('SELECT data FROM model_connection_versions ORDER BY connection_id, version').all().map(row => JSON.parse(row.data)) }; },
  saveConnection(record) {
    return database.transaction(() => {
      const updated = record.version === 1
        ? database.prepare('INSERT OR IGNORE INTO model_connections VALUES (?, ?)').run(record.id, record.version)
        : database.prepare('UPDATE model_connections SET current_version=? WHERE id=? AND current_version=?').run(record.version, record.id, record.version - 1);
      if (updated.changes !== 1) throw new Error('模型连接版本冲突，请重新打开。');
      database.prepare('INSERT INTO model_connection_versions VALUES (?, ?, ?)').run(record.id, record.version, JSON.stringify(record));
      return true;
    })();
  },
  loadSettings() { const row = database.prepare('SELECT data FROM installation_settings WHERE id=1').get(); return row ? JSON.parse(row.data) : null; },
  saveSettings(data) { database.prepare('INSERT INTO installation_settings VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').run(JSON.stringify(data)); return true; },
  async backup(filename) { await database.backup(filename); chmodSync(filename, 0o600); return true; },
  close() { database?.close(); return true; },
};
let pending = Promise.resolve();
parentPort.on('message', message => {
  pending = pending.then(async () => {
    try {
      if (!Object.hasOwn(operations, message.method)) throw new Error('不支持的数据库操作。');
      parentPort.postMessage({ id: message.id, result: await operations[message.method](message.value) });
    } catch (error) {
      const messageText = error.code === 'SQLITE_BUSY' ? '此个人数据目录已被其他实例使用，请先退出旧实例。' : error.code?.startsWith('SQLITE_CONSTRAINT') ? '数据库约束失败，操作已回滚。' : error.code ? `SQLite 操作失败（${error.code}）。` : error.message;
      parentPort.postMessage({ id: message.id, error: messageText, status: error.code?.startsWith('SQLITE_CONSTRAINT') ? 409 : 503 });
    }
  });
});
