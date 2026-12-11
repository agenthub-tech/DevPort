import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { startPersonal } from '../src/personal.mjs';
import { seedRepositories } from '../scripts/sample.mjs';
import { execute } from '../src/process.mjs';

async function setup(context) {
  const directory = await mkdtemp(join(tmpdir(), 'devport-baseenv-test-'));
  const repositories = await seedRepositories(join(directory, 'sources'));
  await writeFile(join(repositories[0].url, 'package.json'), '{"name":"fixture","scripts":{"postinstall":"exit 99"}}');
  await execute('git', ['-C', repositories[0].url, 'add', 'package.json']);
  await execute('git', ['-C', repositories[0].url, '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'Installation fixture']);
  const dataDir = join(directory, 'data');
  let app = await startPersonal({ dataDir, mode: 'fixture', port: 0 });
  context.after(async () => { await app.close(); await rm(directory, { recursive: true, force: true }); });
  const model = await app.platform.connections.save({ name: 'Not called', model: 'fixture', baseUrl: 'https://example.invalid/v1', apiKey: 'test-only-key' });
  const input = { name: 'Base environment', repositories, allowedUsers: ['owner'], modelConnectionId: model.id };
  return { get app() { return app; }, input, async restart() { await app.close(); app = await startPersonal({ dataDir, mode: 'fixture', port: 0 }); } };
}

test('创建只准备代码与容器，不运行安装脚本，基础环境即可接收任务', async context => {
  const env = await setup(context);
  env.app.runtime.initialize = async () => { throw new Error('must not initialize automatically'); };
  const { project, workspace } = await env.app.platform.createProject(env.input);
  assert.equal(workspace.status, 'ready');
  assert.equal(workspace.setupStatus, 'pending');
  assert.equal(workspace.initialized, false);
  assert.equal(workspace.setupCompleted, 0);
  env.app.platform.runTask = async () => {};
  assert.ok((await env.app.platform.receive({ messageId: 'base-ready', userId: 'owner', projectId: project.id, conversationId: 'test', text: '检查项目配置' })).task);
});

test('显式安装期间锁住维护和任务；安装失败仍可使用基础工作区并重试', async context => {
  const env = await setup(context);
  const { project, workspace } = await env.app.platform.createProject(env.input);
  const initialize = env.app.runtime.initialize.bind(env.app.runtime);
  let entered; let release;
  const waiting = new Promise(resolve => { entered = resolve; });
  const paused = new Promise(resolve => { release = resolve; });
  env.app.runtime.initialize = async () => { entered(); await paused; throw new Error('custom settings required'); };
  const preparation = env.app.personal.workspaceAction(project.id, { action: 'initialize' });
  const rejected = assert.rejects(preparation, /custom settings required/);
  await waiting;
  try {
    assert.equal(workspace.status, 'ready'); assert.equal(workspace.setupStatus, 'running');
    await assert.rejects(env.app.personal.workspaceAction(project.id, { action: 'initialize' }), /活动任务|维护/);
    await assert.rejects(env.app.platform.receive({ messageId: 'during-install', userId: 'owner', projectId: project.id, conversationId: 'test', text: 'wait' }), /准备工具或依赖/);
  } finally { release(); }
  await rejected;
  assert.equal(workspace.status, 'ready'); assert.equal(workspace.setupStatus, 'failed');
  assert.equal(workspace.error, undefined); assert.match(workspace.setupError, /custom settings/);
  env.app.platform.runTask = async () => {};
  const received = await env.app.platform.receive({ messageId: 'after-install', userId: 'owner', projectId: project.id, conversationId: 'test', text: '修复设置' });
  received.task.status = 'completed';
  env.app.runtime.initialize = initialize;
  await env.app.personal.workspaceAction(project.id, { action: 'initialize' });
  assert.equal(workspace.setupStatus, 'complete'); assert.equal(workspace.setupFailed, false);
});

test('旧版依赖失败与待安装状态可恢复为基础可用，重启绝不执行安装脚本', async context => {
  const env = await setup(context);
  const { workspace } = await env.app.platform.createProject(env.input);
  Object.assign(workspace, { status: 'failed', setupFailed: true, error: 'old Maven error' });
  await env.app.platform.persist(); await env.restart();
  let restored = env.app.platform.state.workspaces[0];
  assert.equal(restored.status, 'ready'); assert.equal(restored.setupStatus, 'failed'); assert.equal(restored.setupError, 'old Maven error');
  restored.status = 'awaiting_setup'; restored.setupFailed = false; restored.error = ''; restored.setupStatus = 'pending';
  await env.app.platform.persist(); await env.restart();
  restored = env.app.platform.state.workspaces[0];
  assert.equal(restored.status, 'ready'); assert.equal(restored.setupStatus, 'pending');
  restored.setupStatus = 'running';
  await env.app.platform.persist(); await env.restart();
  assert.equal(env.app.platform.state.workspaces[0].status, 'ready');
  assert.equal(env.app.platform.state.workspaces[0].setupStatus, 'failed');
  for (const state of [{ status: 'stopped' }, { status: 'failed', setupFailed: false }, { status: 'failed', setupFailed: true, rebuildRequired: true }]) {
    Object.assign(env.app.platform.state.workspaces[0], state);
    await env.app.platform.persist(); await env.restart();
    assert.equal(env.app.platform.state.workspaces[0].status, state.status);
  }
});

test('无法推断项目配置时仍保留代码和终端入口；工具链准备不执行依赖步骤', async context => {
  const env = await setup(context);
  const plan = env.app.runtime.plan.bind(env.app.runtime);
  env.app.runtime.plan = async () => { throw new Error('custom Maven settings required'); };
  const { project, workspace } = await env.app.platform.createProject(env.input);
  assert.equal(workspace.status, 'ready'); assert.equal(workspace.setupStatus, 'failed');
  assert.match(await readFile(join(env.app.runtime.root(workspace), 'files/repos/frontend/package.json'), 'utf8'), /postinstall/);
  env.app.runtime.plan = plan;
  let receivedScope;
  env.app.runtime.initialize = async (actual, config, scope) => { receivedScope = scope; assert.ok(actual.plan.every(step => step.kind === 'toolchain')); };
  await env.app.personal.workspaceAction(project.id, { action: 'initialize', scope: 'tools' });
  assert.equal(workspace.status, 'ready'); assert.equal(workspace.initialized, false);
  assert.ok(receivedScope === undefined || receivedScope === 'tools');
});

test('环境检测 API 需要登录，并且只读不执行计划', async context => {
  const env = await setup(context);
  const { project } = await env.app.platform.createProject(env.input);
  const endpoint = `${env.app.url}/api/projects/${project.id}/environment`;
  assert.equal((await fetch(endpoint)).status, 401);
  const response = await fetch(`${env.app.url}/api/session/setup`, { method: 'POST', headers: { 'X-DevPort-Client': 'studio', 'Content-Type': 'application/json' }, body: JSON.stringify({ code: env.app.session.bootstrap, password: 'test-environment-password' }) });
  const cookie = response.headers.get('set-cookie').split(';')[0];
  env.app.runtime.initialize = async () => { throw new Error('must not initialize'); };
  const detected = await fetch(endpoint, { headers: { Cookie: cookie } });
  assert.equal(detected.status, 200);
  const result = await detected.json();
  assert.deepEqual(Object.keys(result.toolchains.frontend), ['node']);
  assert.deepEqual(result.errors, []);
});
