import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setup, waitFor } from './helpers.mjs';
import { studioSnapshot, snapshotDelta } from '../src/studio.mjs';
import { applyDelta, commandArguments, projectItems } from '../client/model.mjs';

test('studio summaries exclude logs, diff, conversation history and secrets; deltas remove old items', () => {
  const project = { id: 'project', name: 'Example', workspaceId: 'workspace', allowedUsers: ['member'], repositories: [] };
  const task = { id: 'task', projectId: project.id, text: 'request', userId: 'member', status: 'completed', events: [{ at: 'now', kind: 'status', text: 'collected' }], repositories: [{ diff: 'PRIVATE DIFF' }], summary: 'PRIVATE SUMMARY', threadId: 'PRIVATE THREAD' };
  const platform = { config: { apiKey: 'PRIVATE KEY', token: 'PRIVATE TOKEN' }, state: { projects: [project], workspaces: [{ id: 'workspace', projectId: 'project', status: 'ready', path: '/private/code', tests: { status: 'failed', repositories: [{ name: 'backend', status: 'failed', exitCode: 1, output: 'PRIVATE TEST OUTPUT' }] } }], tasks: [task], approvals: [] } };
  const first = studioSnapshot(platform);
  assert.ok(!JSON.stringify(first).includes('PRIVATE'));
  assert.ok(!JSON.stringify(first).includes('/private/code'));
  assert.deepEqual(first.workspaces[0].tests, { status: 'failed', repositories: [{ name: 'backend', status: 'failed', exitCode: 1 }] });
  assert.equal(first.projects[0].taskCount, 1);
  task.status = 'running';
  const second = studioSnapshot(platform);
  const delta = snapshotDelta(first, second);
  assert.deepEqual(Object.keys(delta), ['tasks']);
  assert.deepEqual(applyDelta(first, delta), second);
  platform.state.tasks = [];
  const third = studioSnapshot(platform);
  assert.deepEqual(applyDelta(second, snapshotDelta(second, third)), third);
});

test('scene keeps environment failure distinct from completed tasks; commands are parsed without a shell', () => {
  const state = { projects: [{ id: 'project', name: '订单', workspaceId: 'workspace', allowedUsers: ['member'] }], workspaces: [{ id: 'workspace', status: 'failed' }], tasks: [{ projectId: 'project', status: 'completed', createdAt: '2026-11-25' }] };
  assert.equal(projectItems(state)[0].status, 'failed');
  assert.equal(projectItems(state, 'member').length, 1);
  assert.equal(projectItems(state, 'absent').length, 0);
  state.workspaces[0].status = 'ready';
  state.tasks.push({ projectId: 'project', status: 'waiting_approval', createdAt: '2026-11-26T01:00' }, { projectId: 'project', status: 'queued', createdAt: '2026-11-26T02:00' });
  assert.equal(projectItems(state)[0].status, 'waiting_approval');
  assert.deepEqual(commandArguments('node --test "tests/my file.test.mjs"'), ['node', '--test', 'tests/my file.test.mjs']);
  assert.deepEqual(commandArguments(''), []);
  assert.throws(() => commandArguments('npm test && npm run build'), /组合命令/);
  assert.throws(() => commandArguments('node "unterminated'), /不完整/);
});

test('authenticated event stream gives a current snapshot and bounded task deltas', async context => {
  const { app, config, api, message } = await setup(context);
  assert.equal((await api('/api/studio', undefined, false)).status, 401);
  assert.equal((await api('/api/events', undefined, false)).status, 401);
  const controller = new AbortController();
  const response = await fetch(`${app.url}/api/events`, { headers: { Authorization: `Bearer ${config.token}` }, signal: controller.signal });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/event-stream/);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const nextEvent = async () => {
    while (!buffer.includes('\n\n')) {
      const { value, done } = await reader.read();
      assert.ok(!done);
      buffer += decoder.decode(value, { stream: true });
    }
    const boundary = buffer.indexOf('\n\n');
    const event = buffer.slice(0, boundary);
    buffer = buffer.slice(boundary + 2);
    return { type: event.split('\n')[0].slice(7), data: JSON.parse(event.split('\n')[1].slice(6)) };
  };
  try {
    const snapshot = await nextEvent();
    assert.equal(snapshot.type, 'snapshot');
    assert.equal(snapshot.data.state.projects.length, 1);
    const created = await api('/api/messages', message('a task requiring approval'));
    const event = await nextEvent();
    assert.equal(event.type, 'delta');
    assert.equal(event.data.revision, snapshot.data.revision + 1);
    assert.equal(event.data.delta.tasks.upsert[0].id, created.body.task.id);
    assert.equal(event.data.delta.tasks.upsert[0].events, undefined);
    assert.equal(event.data.delta.tasks.upsert[0].repositories, undefined);
    const detail = await api(`/api/tasks/${created.body.task.id}`);
    assert.ok(Array.isArray(detail.body.approvals));
    assert.ok(Array.isArray(detail.body.events));
  } finally { controller.abort(); await reader.cancel().catch(() => {}); }
});

test('async project creation returns a saved chassis before environment preparation finishes', async context => {
  const { api, app } = await setup(context);
  let release;
  const waiting = new Promise(resolve => { release = resolve; });
  app.runtime.provision = async () => waiting;
  try {
    const result = await api('/api/projects?async=1', { name: 'New chassis', allowedUsers: ['developer'], repositories: [{ name: 'repo', url: 'https://example.com/repo.git' }] });
    assert.equal(result.status, 202);
    assert.equal(result.body.workspace.status, 'provisioning');
    const snapshot = await api('/api/studio');
    assert.ok(snapshot.body.projects.some(project => project.id === result.body.project.id));
    release();
    await waitFor(async () => (await api('/api/studio')).body.workspaces.find(workspace => workspace.id === result.body.workspace.id), workspace => workspace.status === 'ready');
  } finally { release(); }
});

test('task history is paged and static asset paths cannot read project files', async context => {
  const { api, app, project } = await setup(context);
  app.store.state.tasks = Array.from({ length: 45 }, (_, index) => ({ id: `task_${String(index).padStart(12, '0')}`, projectId: project.id, text: 'history', events: [], repositories: [], status: 'completed' }));
  const first = await api(`/api/projects/${project.id}/tasks`);
  assert.equal(first.body.tasks.length, 30);
  const second = await api(`/api/projects/${project.id}/tasks?before=${first.body.next}`);
  assert.equal(second.body.tasks.length, 15);
  assert.equal(second.body.next, null);
  const root = await fetch(app.url);
  assert.equal(root.status, 200);
  assert.match(root.headers.get('content-security-policy'), /connect-src 'self' blob:/);
  const html = await root.text();
  assert.match(html, /DevPort · 开发港/);
  assert.match(html, /id="surface" class="world-surface" hidden/);
  assert.doesNotMatch(html, /<dialog|<aside|class="app-header"/);
  const traversal = await fetch(`${app.url}/assets/%2e%2e%2f.env`);
  assert.equal(traversal.status, 401);
  const report = JSON.parse(await readFile(new URL('../.data/reports/studio-build.json', import.meta.url), 'utf8'));
  const model = report.files.find(file => file.path.endsWith('.glb'));
  assert.ok(model, '构建报告应包含 3D 场景模型');
  const asset = await fetch(`${app.url}/${model.path.replace(/^public\//, '')}`, { headers: { 'Accept-Encoding': 'gzip' } });
  assert.equal(asset.status, 200);
  assert.equal(asset.headers.get('content-type'), 'model/gltf-binary');
  assert.equal(asset.headers.get('content-encoding'), null);
  assert.equal((await asset.arrayBuffer()).byteLength, model.bytes);
});
