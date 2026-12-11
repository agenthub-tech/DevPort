import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readConfig } from '../src/config.mjs';
import { startServer } from '../src/server.mjs';
import { seedRepositories } from '../scripts/sample.mjs';

export async function setup(context, overrides = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'devport-test-'));
  const config = await readConfig({ storage: 'json', dataDir, mode: 'fixture', allowLocal: true, allowLocalRepos: true, host: '127.0.0.1', port: 0, token: 'test-platform-token', baseUrl: '', model: '', apiKey: '', secretsKeyFile: '', wecomBotId: '', wecomBotSecret: '', approvalTimeout: 3000, taskTimeout: 10000, ...overrides });
  const app = await startServer(config);
  context.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const api = async (path, input, authorized = true) => {
    const response = await fetch(`${app.url}${path}`, { method: input === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json', ...(authorized ? { Authorization: `Bearer ${config.token}` } : {}) }, ...(input === undefined ? {} : { body: JSON.stringify(input) }) });
    return { status: response.status, body: await response.json() };
  };
  const created = await api('/api/projects', { name: 'Test project', allowedUsers: ['developer', 'reviewer'], repositories: await seedRepositories(join(dataDir, 'samples')) });
  assert.equal(created.status, 201);
  assert.equal(created.body.workspace.status, 'ready', created.body.workspace.error);
  const message = text => ({ messageId: randomUUID(), projectId: created.body.project.id, userId: 'developer', conversationId: 'same-conversation', text });
  return { app, config, api, project: created.body.project, workspace: created.body.workspace, message };
}

export async function waitFor(operation, predicate, timeout = 10000) {
  const deadline = Date.now() + timeout;
  let value;
  while (Date.now() < deadline) {
    value = await operation();
    if (predicate(value)) return value;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error(`等待条件超时: ${JSON.stringify(value)}`);
}

export async function finishTask(api, taskId, decision = 'accept') {
  return waitFor(async () => {
    const { body: state } = await api('/api/state');
    for (const approval of state.approvals.filter(item => item.taskId === taskId && item.status === 'pending')) await api(`/api/approvals/${approval.id}`, { decision });
    return (await api(`/api/tasks/${taskId}`)).body;
  }, task => !['queued', 'running', 'waiting_approval', 'cancelling'].includes(task.status));
}
