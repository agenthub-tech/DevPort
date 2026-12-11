import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, readFile, access, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Database } from '../src/database.mjs';
import { databaseOptions } from '../src/database-config.mjs';
import { ModelConnections } from '../src/connections.mjs';
import { Store } from '../src/store.mjs';
import { importLegacy } from '../src/legacy-import.mjs';
import { startServer } from '../src/server.mjs';
import { setup, waitFor, finishTask } from './helpers.mjs';

const connectionInput = { name: 'PostgreSQL 测试', baseUrl: 'https://example.invalid/v1', model: 'pg-fixture-a', apiKey: 'only-test-key-for-postgres' };
const newSchema = () => `test_${randomUUID().replaceAll('-', '')}`;

async function dropSchema(schema) {
  assert.match(schema, /^test_[a-f0-9]+$/);
  const client = new pg.Client(await databaseOptions());
  await client.connect();
  try { await client.query(`DROP SCHEMA "${schema}" CASCADE`); }
  finally { await client.end(); }
}

async function temporary(context) {
  const config = { databaseSchema: newSchema(), dataDir: await mkdtemp(join(tmpdir(), 'devport-postgres-')) };
  const databases = [];
  context.after(async () => {
    for (const database of databases) await database.close();
    await dropSchema(config.databaseSchema);
    await rm(config.dataDir, { recursive: true, force: true });
  });
  const open = async () => { const database = await new Database(config).open(); databases.push(database); return database; };
  return { config, open };
}

test('real PostgreSQL applies checksummed migrations and excludes a second writer', async context => {
  const { config, open } = await temporary(context);
  const database = await open();
  assert.equal((await database.transaction(client => client.query('SELECT name FROM schema_migrations'))).rows[0].name, '001_core.sql');
  await assert.rejects(new Database(config).open(), /已有运行实例/);
  await database.close();
  const legacy = new pg.Client(await databaseOptions());
  await legacy.connect();
  try {
    await legacy.query('SELECT pg_advisory_lock(hashtextextended(current_database() || $1, 0))', [`:devport:${config.databaseSchema}`]);
    await assert.rejects(new Database(config).open(), /已有运行实例/);
  } finally { await legacy.end(); }
  const restarted = await open();
  assert.equal((await restarted.transaction(client => client.query('SELECT count(*) FROM schema_migrations'))).rows[0].count, '3');
  await restarted.transaction(client => client.query("UPDATE schema_migrations SET checksum = 'changed'"));
  await restarted.close();
  await assert.rejects(new Database(config).open(), /校验和/);
});

test('entity writes are incremental, constraints rollback the whole transaction, no JSON fallback', async context => {
  const { config, open } = await temporary(context);
  const database = await open();
  const store = await new Store(config.dataDir, database).open();
  store.state.projects.push({ id: 'prj_test', name: 'before', workspaceId: 'ws_test' });
  store.state.workspaces.push({ id: 'ws_test', projectId: 'prj_test', status: 'ready' });
  await store.save();
  assert.equal(database.lastChangedRows, 2);
  const before = (await database.transaction(client => client.query('SELECT xmin::text AS revision FROM workspaces'))).rows[0].revision;
  await store.save();
  assert.equal(database.lastChangedRows, 0);
  store.state.projects[0].name = 'after';
  store.state.projects[0].note = 'output\0invalid\ud800';
  await store.save();
  assert.equal(database.lastChangedRows, 1);
  assert.equal((await database.transaction(client => client.query('SELECT xmin::text AS revision FROM workspaces'))).rows[0].revision, before);
  await assert.rejects(database.transaction(async client => {
    await client.query("UPDATE projects SET data = jsonb_set(data, '{name}', '\"rolled back\"')");
    await client.query("INSERT INTO workspaces (id, position, data) VALUES ('ws_bad', 1, '{\"id\":\"ws_bad\",\"projectId\":\"missing\"}')");
  }), /回滚/);
  assert.equal((await database.transaction(client => client.query("SELECT data->>'name' AS name FROM projects"))).rows[0].name, 'after');
  assert.equal((await database.loadState()).projects[0].note, 'output\0invalid\ud800');
  await assert.rejects(access(join(config.dataDir, 'state.json')));
  store.state = await database.loadState();
  store.state.bindings.push({ userId: 'owner', projectId: 'prj_test', conversationId: 'legacy' }, { id: 'wecom_first', userId: 'owner', projectId: 'prj_test', conversationId: 'first' }, { id: 'wecom_second', userId: 'owner', projectId: 'prj_test', conversationId: 'second' });
  await store.save();
  assert.equal(database.lastChangedRows, 3);
  assert.equal((await database.loadState()).bindings.length, 3);
});

test('encrypted versions survive PostgreSQL restart and missing master material fails closed', async context => {
  const { config, open } = await temporary(context);
  const database = await open();
  const connections = await new ModelConnections(config, database).open();
  const first = await connections.save(connectionInput);
  const second = await connections.save({ ...connectionInput, version: 1, model: 'pg-fixture-b', apiKey: '' }, first.id);
  assert.equal(second.version, 2);
  await assert.rejects(database.saveConnection(connections.records[0]), /版本冲突/);
  const stored = (await database.transaction(client => client.query('SELECT data FROM model_connection_versions'))).rows;
  assert.equal(stored.length, 2);
  assert.ok(!JSON.stringify(stored).includes(connectionInput.apiKey));
  await assert.rejects(access(join(config.dataDir, 'model-connections.json')));
  await database.close();
  const restarted = await open();
  const restored = await new ModelConnections(config, restarted).open();
  assert.equal(restored.reference(first.id).version, 2);
  assert.equal(restored.resolve(first).apiKey, connectionInput.apiKey);
  await rename(join(config.dataDir, 'secrets.key'), join(config.dataDir, 'secrets.backup'));
  await assert.rejects(new ModelConnections(config, restarted).open(), /恢复原主密钥/);
});

test('legacy import is explicit, atomic, idempotent and preserves source files', async context => {
  const { config, open } = await temporary(context);
  const legacy = await new Store(config.dataDir).open();
  legacy.state.projects.push({ id: 'prj_imported', name: 'legacy', workspaceId: 'ws_imported' });
  legacy.state.workspaces.push({ id: 'ws_imported', projectId: 'prj_imported', status: 'ready' });
  const connections = await new ModelConnections(config).open();
  const saved = await connections.save(connectionInput);
  legacy.state.projects[0].modelConnectionId = saved.id;
  await legacy.save();
  const source = await readFile(join(config.dataDir, 'state.json'), 'utf8');
  const database = await open();
  await assert.rejects(importLegacy(database, config.dataDir), /显式确认/);
  await assert.rejects(new Store(config.dataDir, database).open(), /显式导入/);
  const bad = structuredClone(legacy.state);
  bad.workspaces[0].projectId = 'missing';
  await assert.rejects(database.importLegacy(bad, connections.records, config.dataDir, 'bad'), /回滚/);
  assert.equal(await database.transaction(client => database.isEmpty(client)), true);
  const imported = await importLegacy(database, config.dataDir, { confirmed: true });
  assert.equal(imported.counts.projects, 1);
  assert.equal(imported.counts.modelVersions, 1);
  assert.equal((await importLegacy(database, config.dataDir, { confirmed: true })).alreadyImported, true);
  assert.equal(await readFile(join(config.dataDir, 'state.json'), 'utf8'), source);
  assert.equal((await new Store(config.dataDir, database).open()).state.projects[0].modelConnectionId, saved.id);
  legacy.state.projects[0].name = 'changed source';
  await legacy.save();
  await assert.rejects(importLegacy(database, config.dataDir, { confirmed: true }), /已有数据/);
});

test('HTTP + PostgreSQL + real fixture child process locks queued versions and restores after restart', async context => {
  const schema = newSchema();
  const { api, app, config, project, message } = await setup(context, { storage: 'postgres', databaseSchema: schema });
  context.after(() => dropSchema(schema));
  const saved = (await api('/api/model-connections', connectionInput)).body;
  await api(`/api/projects/${project.id}/model-connection`, { modelConnectionId: saved.id, previousId: null });
  const input = message('[fixture:connection] 修复');
  const first = (await api('/api/messages', input)).body.task;
  assert.equal((await api('/api/messages', input)).body.duplicate, true);
  await waitFor(async () => (await api(`/api/tasks/${first.id}`)).body, task => task.status === 'waiting_approval');
  const queued = (await api('/api/messages', message('[fixture:connection] 只解释'))).body.task;
  assert.equal(queued.status, 'queued');
  await api(`/api/model-connections/${saved.id}`, { ...connectionInput, version: 1, model: 'pg-fixture-b' });
  const completed = await finishTask(api, first.id);
  const queuedResult = await finishTask(api, queued.id);
  assert.equal(completed.status, 'completed', completed.error);
  assert.equal(queuedResult.modelConnection.version, 1);
  assert.equal(JSON.parse(queuedResult.summary).model, 'pg-fixture-a');
  assert.equal(JSON.parse(queuedResult.summary).apiKey, '[REDACTED]');
  const health = await fetch(`${app.url}/api/health`).then(response => response.json());
  assert.equal(health.storage, 'postgres');
  await app.close();
  const restarted = await startServer(config);
  try {
    assert.equal(restarted.store.state.tasks.find(task => task.id === first.id).status, 'completed');
    assert.equal(restarted.platform.connections.reference(saved.id).version, 2);
    const received = await restarted.platform.receive(message('[fixture:connection] 只解释'));
    await waitFor(() => restarted.store.state.tasks.find(task => task.id === received.task.id), task => ['completed', 'failed', 'tests_failed'].includes(task.status));
    assert.equal(received.task.status, 'completed', received.task.error);
    assert.equal(JSON.parse(received.task.summary).model, 'pg-fixture-b');
    assert.equal(received.task.resumed, false);
    await assert.rejects(access(join(config.dataDir, 'state.json')));
  } finally { await restarted.close(); }
});

test('failed entity persistence blocks further writes; restarting restores only committed data', async context => {
  const { config, open } = await temporary(context);
  const database = await open();
  const store = await new Store(config.dataDir, database).open();
  store.state.projects.push({ id: 'prj_safe', name: 'committed' });
  await store.save();
  store.state.projects[0].name = 'must not persist';
  store.state.workspaces.push({ id: 'ws_bad', projectId: 'missing' });
  await assert.rejects(store.save(), /回滚/);
  assert.throws(() => database.assertReady(), /不会回退到 JSON/);
  store.state.workspaces = [];
  await assert.rejects(store.save(), /数据库不可用/);
  await database.close();
  const restarted = await open();
  assert.equal((await new Store(config.dataDir, restarted).open()).state.projects[0].name, 'committed');
});

test('PostgreSQL recovery interrupts unfinished tasks and expires approvals without replay', async context => {
  const { config, open } = await temporary(context);
  const database = await open();
  const store = await new Store(config.dataDir, database).open();
  store.state.projects.push({ id: 'prj_recover', workspaceId: 'ws_recover' });
  store.state.workspaces.push({ id: 'ws_recover', projectId: 'prj_recover', status: 'ready' });
  store.state.conversations.push({ id: 'conv_recover', projectId: 'prj_recover', userId: 'test', externalId: 'test', source: 'console' });
  store.state.tasks.push({ id: 'task_recover', projectId: 'prj_recover', workspaceId: 'ws_recover', conversationId: 'conv_recover', status: 'running' });
  store.state.approvals.push({ id: 'approval_recover', taskId: 'task_recover', status: 'pending' });
  await store.save();
  await database.close();
  const restarted = await open();
  const restored = await new Store(config.dataDir, restarted).open();
  assert.equal(restored.state.tasks[0].status, 'interrupted');
  assert.equal(restored.state.approvals[0].status, 'expired');
  assert.equal((await restarted.transaction(client => client.query("SELECT data->>'status' AS status FROM tasks"))).rows[0].status, 'interrupted');
});

test('lost database session fails health and API requests closed, never writes JSON', async context => {
  const schema = newSchema();
  const { app, config, api } = await setup(context, { storage: 'postgres', databaseSchema: schema });
  context.after(() => dropSchema(schema));
  const backend = (await app.database.transaction(client => client.query('SELECT pg_backend_pid() AS pid'))).rows[0].pid;
  const admin = new pg.Client(await databaseOptions());
  await admin.connect();
  try { await admin.query('SELECT pg_terminate_backend($1)', [backend]); }
  finally { await admin.end(); }
  await waitFor(() => app.database.failure, Boolean);
  assert.equal((await fetch(`${app.url}/api/health`)).status, 503);
  assert.equal((await api('/api/state')).status, 503);
  await assert.rejects(access(join(config.dataDir, 'state.json')));
});
