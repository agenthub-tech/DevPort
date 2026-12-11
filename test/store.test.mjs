import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from '../src/store.mjs';
import { readConfig, redact } from '../src/config.mjs';

test('restart marks unfinished work interrupted instead of replaying side effects', async context => {
  const directory = await mkdtemp(join(tmpdir(), 'devport-store-test-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const store = await new Store(directory).open();
  store.state.tasks.push({ id: 'task_test', status: 'running', transcriptRevision: 1, items: [{ id: 'stream', status: 'inProgress', text: '已保存的部分回复' }] }, { id: 'task_done', status: 'completed' });
  store.state.approvals.push({ status: 'pending' });
  store.state.workspaces.push({ status: 'provisioning' });
  await Promise.all([store.save(), store.save(), store.save()]);
  const restored = await new Store(directory).open();
  assert.equal(restored.state.tasks[0].status, 'interrupted');
  assert.equal(restored.state.tasks[0].items[0].status, 'interrupted');
  assert.equal(restored.state.tasks[0].items[0].text, '已保存的部分回复');
  assert.equal(restored.state.tasks[1].status, 'completed');
  assert.equal(restored.state.approvals[0].status, 'expired');
  assert.equal(restored.state.workspaces[0].status, 'failed');
});

test('unsafe configuration is rejected and configured secrets are redacted', async () => {
  await assert.rejects(readConfig({ host: '0.0.0.0' }), /本机地址/);
  await assert.rejects(readConfig({ mode: 'local', allowLocal: false }), /显式设置/);
  await assert.rejects(readConfig({ mode: 'fixture', allowLocal: true, wecomBotId: 'bot', wecomBotSecret: 'secret' }), /不能连接真实企微/);
  assert.equal(redact({ apiKey: 'secret-api-key', token: 'admin-value', wecomBotSecret: 'bot-secret' }, 'secret-api-key admin-value bot-secret'), '[REDACTED] [REDACTED] [REDACTED]');
});
