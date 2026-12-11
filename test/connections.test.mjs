import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, stat, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { ModelConnections } from '../src/connections.mjs';
import { Runtime } from '../src/runtime.mjs';
import { startServer } from '../src/server.mjs';
import { setup, waitFor, finishTask } from './helpers.mjs';

const input = { name: '测试网关', model: 'test-model-a', baseUrl: 'https://example.invalid/v1', apiKey: 'test-private-key-alpha' };

test('model connection API is authenticated, write-only for secrets, encrypted and recoverable', async context => {
  const { api, config } = await setup(context);
  assert.equal((await api('/api/model-connections', undefined, false)).status, 401);
  assert.equal((await api('/api/model-connections', input, false)).status, 401);
  for (const patch of [{ baseUrl: 'http://example.invalid/v1' }, { baseUrl: 'https://secret@example.invalid/v1' }, { baseUrl: 'https://example.invalid/v1/responses' }, { baseUrl: 'https://example.invalid/v1?key=secret' }, { model: '' }, { apiKey: '' }, { name: input.apiKey }]) {
    assert.equal((await api('/api/model-connections', { ...input, ...patch })).status, 400);
  }
  const created = await api('/api/model-connections', input);
  assert.equal(created.status, 201);
  assert.equal(created.body.version, 1);
  assert.equal(created.body.keyConfigured, true);
  assert.ok(!JSON.stringify(created.body).includes(input.apiKey));
  const filename = join(config.dataDir, 'model-connections.json');
  const stored = await readFile(filename, 'utf8');
  assert.ok(!stored.includes(input.apiKey));
  assert.equal((await stat(filename)).mode & 0o777, 0o600);
  assert.equal((await stat(join(config.dataDir, 'secrets.key'))).mode & 0o777, 0o600);
  const restored = await new ModelConnections(config).open();
  assert.equal(restored.resolve(created.body).apiKey, input.apiKey);
  for (const path of ['/api/state', '/api/studio', '/api/model-connections']) {
    const response = JSON.stringify((await api(path)).body);
    assert.ok(!response.includes(input.apiKey));
    assert.ok(!response.includes('ciphertext'));
    assert.ok(!response.includes('"secret":'));
  }
  const tampered = JSON.parse(stored);
  tampered.records[0].model = 'changed-model';
  await writeFile(filename, JSON.stringify(tampered));
  await assert.rejects(new ModelConnections(config).open(), /解密失败/);
  await writeFile(filename, stored);
  await rename(join(config.dataDir, 'secrets.key'), join(config.dataDir, 'secrets.backup'));
  await assert.rejects(new ModelConnections(config).open(), /恢复原主密钥/);
});

test('revision updates preserve old keys, reject stale editors and survive failed saves', async context => {
  const { api, app } = await setup(context);
  const first = (await api('/api/model-connections', input)).body;
  const path = `/api/model-connections/${first.id}`;
  const updated = await api(path, { ...input, version: 1, model: 'test-model-b', apiKey: '' });
  assert.equal(updated.body.version, 2);
  assert.equal(app.platform.connections.resolve(updated.body).apiKey, input.apiKey);
  const rotated = await api(path, { ...input, version: 2, apiKey: 'test-rotated-key-bravo' });
  assert.equal(rotated.body.version, 3);
  assert.equal(app.platform.connections.resolve(first).apiKey, input.apiKey);
  assert.equal((await api(path, { ...input, version: 1 })).status, 409);
  const originalPath = app.platform.connections.filename;
  app.platform.connections.filename = join(originalPath, 'missing', 'connections.json');
  assert.equal((await api(path, { ...input, version: 3 })).status, 500);
  assert.equal(app.platform.connections.reference(first.id).version, 3);
  app.platform.connections.filename = originalPath;
});

test('WorkBuddy Code connections store only the regional API credential and optional model', async context => {
  const { api, app } = await setup(context);
  const workbuddy = { name: 'WorkBuddy 中国版', protocol: 'codebuddy', region: 'internal', baseUrl: '', model: '', apiKey: 'test-workbuddy-private-key' };
  const created = await api('/api/model-connections', workbuddy);
  assert.equal(created.status, 201);
  assert.equal(created.body.protocol, 'codebuddy');
  assert.equal(created.body.region, 'internal');
  assert.equal(created.body.baseUrl, '');
  assert.equal(created.body.model, '');
  assert.ok(!JSON.stringify(created.body).includes(workbuddy.apiKey));
  assert.equal(app.platform.connections.resolve(created.body).apiKey, workbuddy.apiKey);
  const updated = await api(`/api/model-connections/${created.body.id}`, { ...workbuddy, version: 1, region: 'global', model: 'hy3', apiKey: '' });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.version, 2);
  assert.equal(updated.body.region, 'global');
  assert.equal(updated.body.model, 'hy3');
  assert.equal(app.platform.connections.resolve(updated.body).apiKey, workbuddy.apiKey);
  assert.equal((await api('/api/model-connections', { ...workbuddy, region: 'unsupported' })).status, 400);
  assert.equal((await api('/api/model-connections', { ...workbuddy, baseUrl: 'https://example.invalid' })).status, 400);
});

test('project binding reaches App Server, freezes queued versions and restarts conversations on model change', async context => {
  const { api, app, project, message } = await setup(context);
  const first = (await api('/api/model-connections', input)).body;
  const bindPath = `/api/projects/${project.id}/model-connection`;
  assert.equal((await api(bindPath, { modelConnectionId: 'model_missing', previousId: null })).status, 400);
  assert.equal((await api(bindPath, { modelConnectionId: first.id, previousId: null })).status, 200);
  assert.equal((await api(bindPath, { modelConnectionId: null, previousId: null })).status, 409);
  const running = (await api('/api/messages', message('[fixture:connection] 修复两个仓库'))).body.task;
  await waitFor(async () => (await api(`/api/tasks/${running.id}`)).body, task => task.status === 'waiting_approval');
  const queued = (await api('/api/messages', message('[fixture:connection] 只解释'))).body.task;
  assert.equal(queued.status, 'queued');
  const second = (await api(`/api/model-connections/${first.id}`, { ...input, version: 1, model: 'test-model-b', baseUrl: 'https://example-b.invalid/v1', apiKey: 'test-second-secret' })).body;
  const completed = await finishTask(api, running.id);
  const queuedResult = await finishTask(api, queued.id);
  for (const task of [completed, queuedResult]) {
    assert.equal(task.status, 'completed', task.error);
    const observed = JSON.parse(task.summary);
    assert.equal(observed.model, input.model);
    assert.ok(observed.arguments.includes(`model_providers.platform.base_url="${input.baseUrl}"`));
    assert.equal(observed.apiKey, '[REDACTED]');
    assert.equal(observed.keyDigest, createHash('sha256').update(input.apiKey).digest('hex'));
    assert.equal(task.modelConnection.version, 1);
  }
  assert.equal(queuedResult.resumed, true);
  const next = (await api('/api/messages', message('[fixture:connection] 只解释'))).body.task;
  const nextResult = await finishTask(api, next.id);
  assert.equal(JSON.parse(nextResult.summary).model, second.model);
  assert.equal(JSON.parse(nextResult.summary).keyDigest, createHash('sha256').update('test-second-secret').digest('hex'));
  assert.ok(JSON.parse(nextResult.summary).arguments.includes('model_providers.platform.base_url="https://example-b.invalid/v1"'));
  assert.equal(nextResult.modelConnection.version, 2);
  assert.equal(nextResult.resumed, false);
  assert.notEqual(nextResult.threadId, completed.threadId);
  const otherConnection = (await api('/api/model-connections', { ...input, name: '另一连接', model: 'other-model', apiKey: 'other-private-key' })).body;
  const otherProject = await api('/api/projects', { ...project, name: '独立项目', modelConnectionId: otherConnection.id });
  const other = (await api('/api/messages', { ...message('[fixture:connection] 修复'), projectId: otherProject.body.project.id })).body.task;
  assert.equal(JSON.parse((await finishTask(api, other.id)).summary).model, 'other-model');
  assert.ok(!JSON.stringify(app.store.state).includes(input.apiKey));
});

test('Docker launch injects selected key only through environment, not argv', () => {
  const runtime = new Runtime({ mode: 'docker', model: 'legacy-model', apiKey: 'legacy-private-key' });
  const selected = runtime.appServer({ container: 'test-container' }, input);
  assert.equal(selected.env.CODEX_API_KEY, input.apiKey);
  assert.ok(selected.args.includes(`model="${input.model}"`));
  assert.ok(!JSON.stringify(selected.args).includes(input.apiKey));
  assert.equal(selected.env.WECOM_BOT_SECRET, undefined);
  assert.equal(selected.env.PLATFORM_TOKEN, undefined);
  assert.throws(() => runtime.appServer({ container: 'test-container' }, { model: 'missing' }), /选择模型连接/);
});

test('server restart keeps the project binding and executes with the encrypted stored connection', async context => {
  const { api, app, config, project, message } = await setup(context);
  const saved = (await api('/api/model-connections', input)).body;
  await api(`/api/projects/${project.id}/model-connection`, { modelConnectionId: saved.id, previousId: null });
  await app.close();
  app.close = async () => {};
  const restarted = await startServer(config);
  try {
    const request = async (path, body) => {
      const response = await fetch(`${restarted.url}${path}`, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
      return { status: response.status, body: await response.json() };
    };
    const snapshot = (await request('/api/studio')).body;
    assert.equal(snapshot.projects[0].modelConnection.id, saved.id);
    const task = (await request('/api/messages', message('[fixture:connection] 修复'))).body.task;
    const completed = await finishTask(request, task.id);
    assert.equal(completed.status, 'completed', completed.error);
    assert.equal(JSON.parse(completed.summary).model, input.model);
    assert.equal(JSON.parse(completed.summary).apiKey, '[REDACTED]');
  } finally { await restarted.close(); }
});
