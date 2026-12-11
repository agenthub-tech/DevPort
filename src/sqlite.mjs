import { EventEmitter } from 'node:events';
import { Worker } from 'node:worker_threads';
import { join } from 'node:path';
import { DatabaseError } from './database.mjs';

export class SqliteDatabase extends EventEmitter {
  constructor(config) {
    super();
    this.kind = 'sqlite';
    this.filename = join(config.dataDir, 'platform.sqlite');
    this.requests = new Map();
    this.sequence = 0;
  }

  assertReady() {
    if (this.failure || this.closed) throw new DatabaseError('本地数据库不可用；请停止任务并重启，不会自动切换数据源。');
  }

  fail() {
    if (this.failure || this.closed) return;
    this.failure = true;
    for (const pending of this.requests.values()) pending.reject(new DatabaseError('SQLite 工作线程中断。'));
    this.requests.clear();
    this.emit('failure');
  }

  async open() {
    this.worker = new Worker(new URL('./sqlite-worker.mjs', import.meta.url), { workerData: { filename: this.filename }, execArgv: [] });
    this.worker.on('error', () => this.fail());
    this.worker.on('exit', () => { if (!this.closed) this.fail(); });
    this.worker.on('message', message => {
      const pending = this.requests.get(message.id);
      if (!pending) return;
      this.requests.delete(message.id);
      if (message.error) pending.reject(new DatabaseError(message.error, message.status));
      else pending.resolve(message.result);
    });
    try { await this.call('open'); return this; }
    catch (error) { await this.close(); throw error; }
  }

  call(method, value) {
    this.assertReady();
    const id = ++this.sequence;
    return new Promise((resolve, reject) => { this.requests.set(id, { resolve, reject }); this.worker.postMessage({ id, method, value }); });
  }

  health() { return this.call('health'); }
  empty() { return this.call('empty'); }
  loadState() { return this.call('loadState'); }
  loadConnections() { return this.call('loadConnections'); }
  saveConnection(record) { return this.call('saveConnection', record); }
  loadSettings() { return this.call('loadSettings'); }
  saveSettings(data) { return this.call('saveSettings', data); }
  backup(filename) { return this.call('backup', filename); }
  async saveState(contents) {
    try { this.lastChangedRows = await this.call('saveState', JSON.parse(contents)); }
    catch (error) { this.fail(); throw error; }
  }
  async close() {
    if (this.closed) return;
    if (!this.failure) await this.call('close').catch(() => {});
    this.closed = true;
    await this.worker?.terminate();
  }
}
