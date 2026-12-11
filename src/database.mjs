import pg from 'pg';
import { EventEmitter } from 'node:events';
import { readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { databaseOptions } from './database-config.mjs';
import { encodeStored, decodeStored } from './database-codec.mjs';

const collections = ['projects', 'workspaces', 'conversations', 'tasks', 'approvals', 'messages', 'bindings'];

export class DatabaseError extends Error {
  constructor(message, status = 503) { super(message); this.status = status; }
}

function snapshot(state) {
  return new Map(collections.map(collection => {
    if (!Array.isArray(state[collection])) throw new DatabaseError('旧数据缺少必要集合，拒绝导入。', 400);
    const records = new Map();
    state[collection].forEach((data, position) => {
      const id = collection === 'messages' ? createHash('sha256').update(JSON.stringify([data.source, data.userId, data.messageId])).digest('hex') : collection === 'bindings' ? data.id || data.userId : data.id;
      if (typeof id !== 'string' || !id || records.has(id)) throw new DatabaseError('数据标识缺失或重复。', 400);
      records.set(id, { id, position, data, serialized: JSON.stringify(data) });
    });
    return [collection, records];
  }));
}

export class Database extends EventEmitter {
  constructor(config) {
    super();
    this.config = config;
    this.kind = 'postgres';
    this.schema = config.databaseSchema || 'app';
    if (!/^[a-z][a-z0-9_]{0,62}$/.test(this.schema)) throw new DatabaseError('无效的数据库命名空间。', 400);
    this.pending = Promise.resolve();
    this.saved = new Map(collections.map(name => [name, new Map()]));
  }

  assertReady() {
    if (this.failure || this.closed) throw new DatabaseError('数据库不可用，任务已暂停。恢复数据库后请重启服务，不会回退到 JSON。');
  }

  fail() {
    if (this.failure || this.closed) return;
    this.failure = true;
    this.emit('failure');
  }

  async open() {
    this.client = new pg.Client({ ...await databaseOptions(this.config), application_name: `devport-${this.schema}`, connectionTimeoutMillis: 5000, statement_timeout: 15000, lock_timeout: 5000, keepAlive: true, keepAliveInitialDelayMillis: 5000 });
    this.client.on('error', () => this.fail());
    try {
      await this.client.connect();
      const result = await this.client.query('SELECT pg_try_advisory_lock(hashtextextended(current_database() || $1, 0)) AS acquired', [`:devport:${this.schema}`]);
      if (!result.rows[0].acquired) throw new DatabaseError('此数据库命名空间已有运行实例，请先停止旧实例。', 409);
      await this.client.query(`CREATE SCHEMA IF NOT EXISTS "${this.schema}"`);
      await this.client.query(`SET search_path TO "${this.schema}"`);
      await this.migrate();
      return this;
    } catch (error) {
      await this.client.end().catch(() => {});
      throw error instanceof DatabaseError ? error : new DatabaseError('数据库连接或迁移失败，请检查服务、凭证及迁移版本。');
    }
  }

  transaction(operation) {
    const running = this.pending.then(async () => {
      this.assertReady();
      try {
        await this.client.query('BEGIN');
        const result = await operation(this.client);
        await this.client.query('COMMIT');
        return result;
      } catch (error) {
        await this.client.query('ROLLBACK').catch(() => this.fail());
        if (error instanceof DatabaseError) throw error;
        if (['23505', '23503', '23514', '23502', '22P02'].includes(error.code)) throw new DatabaseError('数据库约束未通过，操作已回滚；请检查重复标识或关联数据。', 409);
        const code = /^[A-Z0-9]{5}$/.test(error.code || '') ? error.code : 'connection';
        throw new DatabaseError(`数据库操作失败（${code}），事务已回滚。`);
      }
    });
    this.pending = running.catch(() => {});
    return running;
  }

  async migrate() {
    const directory = new URL('../migrations/', import.meta.url);
    const files = (await readdir(directory)).filter(name => /^\d+_[a-z_]+\.sql$/.test(name)).sort();
    await this.transaction(async client => {
      await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())');
      const applied = new Map((await client.query('SELECT name, checksum FROM schema_migrations')).rows.map(row => [row.name, row.checksum]));
      if ([...applied.keys()].some(name => !files.includes(name))) throw new DatabaseError('数据库版本高于当前代码，拒绝降级启动。');
      for (const name of files) {
        const sql = await readFile(new URL(name, directory), 'utf8');
        const checksum = createHash('sha256').update(sql).digest('hex');
        if (applied.has(name)) {
          if (applied.get(name) !== checksum) throw new DatabaseError('已执行迁移的校验和发生变化，请恢复原迁移文件。');
          continue;
        }
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)', [name, checksum]);
      }
    });
  }

  loadState() {
    return this.transaction(async client => {
      const state = {};
      for (const name of collections) state[name] = (await client.query(`SELECT data FROM ${name} ORDER BY position`)).rows.map(row => decodeStored(row.data));
      this.saved = snapshot(state);
      return state;
    });
  }

  empty() { return this.transaction(client => this.isEmpty(client)); }
  health() { return this.transaction(client => client.query('SELECT 1')); }
  loadSettings() { return this.transaction(async client => (await client.query('SELECT data FROM installation_settings WHERE id = 1')).rows[0]?.data || null); }
  saveSettings(data) { return this.transaction(client => client.query('INSERT INTO installation_settings (id, data) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data', [data])); }

  async writeState(client, next, previous = this.saved) {
    let changed = 0;
    for (const name of collections) {
      const current = next.get(name);
      const before = previous.get(name);
      const updates = [...current.values()].filter(row => before.get(row.id)?.serialized !== row.serialized || before.get(row.id)?.position !== row.position).map(({ id, position, data }) => ({ id, position, data: encodeStored(data) }));
      if (updates.length) {
        await client.query(`INSERT INTO ${name} (id, position, data) SELECT id, position, data FROM jsonb_to_recordset($1::jsonb) AS entry(id text, position bigint, data jsonb) ON CONFLICT (id) DO UPDATE SET position = EXCLUDED.position, data = EXCLUDED.data, updated_at = clock_timestamp()`, [JSON.stringify(updates)]);
        changed += updates.length;
      }
      const removed = [...before.keys()].filter(id => !current.has(id));
      if (removed.length) { await client.query(`DELETE FROM ${name} WHERE id = ANY($1::text[])`, [removed]); changed += removed.length; }
    }
    return changed;
  }

  async saveState(contents) {
    const next = snapshot(JSON.parse(contents));
    try {
      return await this.transaction(async client => {
        const changed = await this.writeState(client, next);
        return changed;
      }).then(changed => { this.saved = next; this.lastChangedRows = changed; });
    } catch (error) { this.fail(); throw error; }
  }

  loadConnections() {
    return this.transaction(async client => ({ schema: 1, records: (await client.query('SELECT data FROM model_connection_versions ORDER BY connection_id, version')).rows.map(row => decodeStored(row.data)) }));
  }

  async writeConnection(client, record) {
    const updated = record.version === 1
      ? await client.query('INSERT INTO model_connections (id, current_version) VALUES ($1, $2) ON CONFLICT DO NOTHING', [record.id, record.version])
      : await client.query('UPDATE model_connections SET current_version = $2 WHERE id = $1 AND current_version = $3', [record.id, record.version, record.version - 1]);
    if (updated.rowCount !== 1) throw new DatabaseError('模型连接版本冲突，请重新打开后编辑。', 409);
    await client.query('INSERT INTO model_connection_versions (connection_id, version, data) VALUES ($1, $2, $3)', [record.id, record.version, encodeStored(record)]);
  }

  saveConnection(record) { return this.transaction(client => this.writeConnection(client, record)); }

  async isEmpty(client) {
    for (const name of [...collections, 'model_connections', 'legacy_imports']) if ((await client.query(`SELECT 1 FROM ${name} LIMIT 1`)).rowCount) return false;
    return true;
  }

  importLegacy(state, records, source, digest) {
    const next = snapshot(state);
    return this.transaction(async client => {
      const existing = await client.query('SELECT counts FROM legacy_imports WHERE digest = $1', [digest]);
      if (existing.rowCount) return { alreadyImported: true, counts: existing.rows[0].counts };
      if (!await this.isEmpty(client)) throw new DatabaseError('目标数据库已有数据，拒绝覆盖或合并导入。', 409);
      for (const record of [...records].sort((left, right) => left.id.localeCompare(right.id) || left.version - right.version)) await this.writeConnection(client, record);
      await this.writeState(client, next);
      const counts = Object.fromEntries(collections.map(name => [name, state[name].length]));
      counts.modelVersions = records.length;
      await client.query('INSERT INTO legacy_imports (digest, source, counts) VALUES ($1, $2, $3)', [digest, source, counts]);
      return { alreadyImported: false, counts };
    });
  }

  async close() {
    if (this.closed) return;
    await this.pending;
    this.closed = true;
    await this.client?.end().catch(() => {});
  }
}
