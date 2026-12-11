import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile, mkdir, stat, readdir, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { request } from 'node:http';
import { startPersonal, personalConfig } from '../src/personal.mjs';
import { SqliteDatabase } from '../src/sqlite.mjs';
import { seedRepositories } from '../scripts/sample.mjs';
import { finishTask } from './helpers.mjs';
import { restorePersonal } from '../src/backup.mjs';
import * as tar from 'tar';

async function setupPersonal(context) {
  const directory = await mkdtemp(join(tmpdir(), 'devport-personal-'));
  const dataDir = join(directory, 'app');
  let app = await startPersonal({ dataDir, mode: 'fixture', port: 0 });
  let cookie = '';
  const api = async (path, input, headers = {}) => {
    const response = await fetch(`${app.url}${path}`, { method: input === undefined ? 'GET' : 'POST', headers: { Cookie: cookie, 'X-DevPort-Client': 'studio', 'Content-Type': 'application/json', ...headers }, ...(input === undefined ? {} : { body: JSON.stringify(input) }) });
    if (response.headers.get('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
    return { status: response.status, body: await response.json() };
  };
  const login = () => api(app.session.passwordConfigured ? '/api/session' : '/api/session/setup', { code: app.session.bootstrap, password: 'personal-test-password' });
  context.after(async () => { await app.close(); await rm(directory, { recursive: true, force: true }); });
  return { directory, dataDir, get app() { return app; }, api, login, async restart() { await app.close(); app = await startPersonal({ dataDir, mode: 'fixture', port: 0 }); await login(); } };
}

const modelInput = { name: '个人测试连接', model: 'personal-fixture', baseUrl: 'https://example.invalid/v1', apiKey: 'test-only-personal-model-key' };

async function createProject(context, environment) {
  const model = await environment.api('/api/model-connections', modelInput);
  assert.equal(model.status, 201);
  const created = await environment.api('/api/projects', { name: '本人双仓库', allowedUsers: ['forged'], modelConnectionId: model.body.id, repositories: await seedRepositories(join(environment.directory, 'repositories')) });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.workspace.status, 'ready', created.body.workspace.error);
  return created.body;
}

test('personal SQLite setup requires local proof and rejects origin, host and forged owner', async context => {
  const environment = await setupPersonal(context);
  assert.equal((await environment.api('/api/studio')).status, 401);
  const code = environment.app.session.bootstrap;
  assert.equal((await environment.login()).status, 200);
  assert.equal((await environment.api('/api/session/setup', { code, password: 'another-password' })).status, 401);
  const rebindingStatus = await new Promise((resolve, reject) => { const connection = request(`${environment.app.url}/api/session`, { headers: { Host: 'attacker.invalid' } }, response => { response.resume(); resolve(response.statusCode); }); connection.on('error', reject); connection.end(); });
  assert.equal(rebindingStatus, 403);
  assert.equal((await environment.api('/api/studio', undefined, { Origin: 'https://attacker.invalid' })).status, 403);
  assert.equal((await environment.api('/api/settings/bind', {}, { 'X-DevPort-Client': '' })).status, 403);
  assert.equal((await environment.api('/api/studio')).body.runtime.storage, 'sqlite');
  const { project } = await createProject(context, environment);
  assert.deepEqual(project.allowedUsers, ['owner']);
  const task = await environment.api('/api/messages', { messageId: randomUUID(), projectId: project.id, userId: 'forged', conversationId: 'personal', text: '修复两个仓库' });
  assert.equal(task.status, 202);
  assert.equal(task.body.task.userId, 'owner');
  const result = await finishTask(environment.api, task.body.task.id);
  assert.equal(result.status, 'completed', result.error);
  assert.ok(result.repositories.every(repository => repository.test.status === 'not_run'));
  await environment.restart();
  assert.equal((await environment.api('/api/tasks/' + result.id)).body.status, 'completed');
  assert.equal((await stat(join(environment.dataDir, 'platform.sqlite'))).mode & 0o077, 0);
  await assert.rejects(stat(join(environment.dataDir, 'state.json')), { code: 'ENOENT' });
});

test('SQLite excludes duplicate writers, rolls back constraints and preserves arbitrary log text', async context => {
  const environment = await setupPersonal(context);
  await assert.rejects(new SqliteDatabase({ dataDir: environment.dataDir }).open(), /其他实例/);
  const database = environment.app.database;
  const state = await database.loadState();
  state.projects.push({ id: 'prj_sqlite', name: 'test\0\ud800', workspaceId: 'ws_sqlite' });
  state.workspaces.push({ id: 'ws_sqlite', projectId: 'prj_sqlite', status: 'ready' });
  await database.saveState(JSON.stringify(state));
  assert.equal(database.lastChangedRows, 2);
  await database.saveState(JSON.stringify(state));
  assert.equal(database.lastChangedRows, 0);
  assert.equal((await database.loadState()).projects[0].name, 'test\0\ud800');
  state.workspaces[0].projectId = 'missing';
  await assert.rejects(database.saveState(JSON.stringify(state)), /约束/);
  await environment.app.close();
  const restored = await new SqliteDatabase({ dataDir: environment.dataDir }).open();
  try { assert.equal((await restored.loadState()).workspaces[0].projectId, 'prj_sqlite'); } finally { await restored.close(); }
});

test('personal settings are encrypted, versions checked, secrets write-only and binding does not auto-authorize strangers', async context => {
  const environment = await setupPersonal(context);
  await environment.login();
  const { project } = await createProject(context, environment);
  const endpoint = `/api/projects/${project.id}/wecom`;
  const input = { version: environment.app.settings.value.version, botId: 'personal-test-bot', secret: 'only-test-wecom-secret', enabled: false };
  const saved = await environment.api(endpoint, input);
  assert.equal(saved.status, 200);
  assert.ok(!JSON.stringify(saved.body).includes(input.secret));
  assert.equal((await environment.api(endpoint, input)).status, 409);
  const git = await environment.api('/api/settings/git', { version: input.version + 1, name: '私有代码', origin: 'https://git.example.invalid', username: 'git', token: 'only-test-private-git-token' });
  assert.equal(git.status, 200);
  const encrypted = JSON.stringify(await environment.app.database.loadSettings());
  assert.ok(!encrypted.includes(input.secret));
  assert.ok(!encrypted.includes('only-test-private-git-token'));
  assert.equal((await environment.api(`${endpoint}/bind`, {})).status, 409);
  assert.equal((await environment.api('/api/settings/wecom', input)).status, 404);
  assert.equal((await environment.api('/api/settings/bind', {})).status, 404);
  await environment.restart();
  const settings = (await environment.api('/api/settings')).body;
  assert.equal(settings.projectWecom[project.id].ownerUserId, '');
  assert.equal(settings.projectWecom[project.id].keyConfigured, true);
  assert.equal(settings.git.length, 1);
});

test('personal project edit, stop/start and backup restore preserve work and refuse destructive overwrite', async context => {
  const environment = await setupPersonal(context);
  await environment.login();
  const { project } = await createProject(context, environment);
  const edited = await environment.api(`/api/projects/${project.id}/edit`, { ...project, name: '改名', revision: 1 });
  assert.equal(edited.status, 200);
  assert.equal((await environment.api(`/api/projects/${project.id}/edit`, { ...project, revision: 1 })).status, 409);
  assert.equal((await environment.api(`/api/projects/${project.id}/workspace`, { action: 'stop' })).status, 200);
  assert.equal((await environment.api(`/api/projects/${project.id}/workspace`, { action: 'start' })).status, 200);
  assert.equal((await environment.api('/api/backups', {})).status, 400);
  const backup = await environment.api('/api/backups', { confirm: true });
  assert.equal(backup.status, 200, JSON.stringify(backup.body));
  const target = join(environment.directory, 'restored');
  await restorePersonal(backup.body.filename, target);
  const restored = await startPersonal({ dataDir: target, port: 0, mode: 'fixture' });
  try {
    assert.equal(restored.platform.state.projects[0].name, '改名');
    assert.equal(restored.platform.state.workspaces[0].status, 'stopped');
    assert.equal(restored.platform.state.workspaces[0].restoreRequired, true);
    assert.equal(restored.platform.connections.list()[0].name, modelInput.name);
    assert.deepEqual(restored.settings.value.password, environment.app.settings.value.password);
    assert.equal(restored.settings.value.sessionEpoch, environment.app.settings.value.sessionEpoch + 1);
    assert.ok((await readFile(join(target, 'workspaces', project.workspaceId, 'files', 'repos', 'frontend', 'format-total.mjs'), 'utf8')).includes('formatTotal'));
  } finally { await restored.close(); }
  await assert.rejects(restorePersonal(backup.body.filename, target), /必须为空/);
});

test('保存语言版本或编码工具后自动重建，准备期间不能执行旧环境', async context => {
  const environment = await setupPersonal(context);
  await environment.login();
  const { project, workspace } = await createProject(context, environment);
  const kept = join(environment.app.runtime.root(workspace), 'files', 'repos', 'frontend', 'uncommitted.txt');
  await writeFile(kept, 'keep me');
  const state = environment.app.platform.state.workspaces.find(entry => entry.id === workspace.id);
  const lifecycle = environment.app.runtime.lifecycle.bind(environment.app.runtime);
  let release;
  const paused = new Promise(resolve => { release = resolve; });
  environment.app.runtime.lifecycle = async (...args) => { await paused; return lifecycle(...args); };
  let edited;
  try {
    edited = await environment.api(`/api/projects/${project.id}/edit`, { ...project, runtimes: { node: '20', java: '21' }, revision: 1 });
    assert.equal(edited.status, 200);
    assert.equal(edited.body.workspaceId, workspace.id);
    assert.equal(state.rebuildRequired, true);
    assert.equal(state.status, 'changing');
    assert.equal((await environment.api(`/api/projects/${project.id}/workspace`, { action: 'initialize' })).status, 409);
    assert.equal((await environment.api('/api/messages', { messageId: randomUUID(), projectId: project.id, conversationId: 'test', text: '不会执行' })).status, 409);
  } finally { release(); await Promise.allSettled([...environment.app.platform.provisions]); environment.app.runtime.lifecycle = lifecycle; }
  assert.equal(state.status, 'ready');
  assert.equal(await readFile(kept, 'utf8'), 'keep me');
  assert.equal(state.rebuildRequired, false);
  assert.equal((await environment.api(`/api/projects/${project.id}/edit`, { ...edited.body, revision: 2, agent: 'claude-code' })).status, 400);
  const model = (await environment.api('/api/model-connections', { ...modelInput, name: 'Claude fixture', protocol: 'anthropic' })).body;
  const changed = await environment.api(`/api/projects/${project.id}/edit`, { ...edited.body, revision: 2, agent: 'claude-code', modelConnectionId: model.id });
  assert.equal(changed.status, 200);
  await Promise.allSettled([...environment.app.platform.provisions]);
  assert.equal(state.status, 'ready');
  await environment.restart();
  assert.equal(environment.app.platform.state.projects[0].agent, 'claude-code');
  assert.deepEqual(environment.app.platform.state.projects[0].runtimes, { node: '20', java: '21' });
  assert.equal(environment.app.platform.state.workspaces[0].rebuildRequired, false);
});

test('personal installation never silently takes over legacy JSON or an unknown database', async context => {
  const directory = await mkdtemp(join(tmpdir(), 'devport-legacy-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, 'state.json'), '{}');
  await assert.rejects(personalConfig({ dataDir: directory }), /已有数据/);
  await mkdir(join(directory, 'empty'));
  await writeFile(join(directory, 'empty', 'installation.json'), JSON.stringify({ format: 1, storage: 'postgres', id: 'old' }));
  await assert.rejects(personalConfig({ dataDir: join(directory, 'empty') }), /拒绝切换/);
});

test('personal relaunch keys are local-only, setup links rotate and logout invalidates cookies', async context => {
  const environment = await setupPersonal(context);
  assert.equal((await environment.api('/api/session/launch', { key: 'invalid' })).status, 403);
  const first = environment.app.session.bootstrap;
  const link = await environment.api('/api/session/launch', { key: environment.app.session.launchKey });
  assert.equal(link.status, 200);
  assert.notEqual(link.body.url.split('=')[1], first);
  assert.equal((await environment.api('/api/session/setup', { code: first, password: 'personal-test-password' })).status, 401);
  assert.equal((await environment.login()).status, 200);
  assert.equal((await environment.api('/api/session/logout', {})).status, 200);
  assert.equal((await environment.api('/api/studio')).status, 401);
});

test('personal connection check uses a disposable workspace, requires consent and validates Git credential scope', async context => {
  const environment = await setupPersonal(context);
  await environment.login();
  const model = (await environment.api('/api/model-connections', modelInput)).body;
  assert.equal((await environment.api('/api/connections/check', { type: 'model', id: model.id })).status, 400);
  const checked = await environment.api('/api/connections/check', { type: 'model', id: model.id, confirm: true });
  assert.equal(checked.status, 200, checked.body.error);
  assert.match(checked.body.scope, /替身/);
  assert.deepEqual(await readdir(join(environment.dataDir, 'workspaces')), []);
  const saved = await environment.api('/api/settings/git', { version: environment.app.settings.value.version, name: 'Git', origin: 'https://git.example.invalid', username: 'git', token: 'test-git-scope-token' });
  const connection = saved.body.git[0];
  assert.throws(() => environment.app.settings.gitFor({ url: 'https://other.invalid/a.git', gitConnectionId: connection.id }), /不匹配/);
  assert.equal((await environment.api('/api/settings/git', { ...connection, version: environment.app.settings.value.version, origin: 'https://other.invalid' })).status, 400);
  const local = { ...modelInput, baseUrl: 'http://192.168.1.2:8000/v1' };
  assert.equal((await environment.api('/api/model-connections', local)).status, 400);
  assert.equal((await environment.api('/api/model-connections', { ...local, confirmLocalHttp: true })).status, 201);
  assert.equal((await environment.api('/api/model-connections', { ...modelInput, baseUrl: 'http://example.invalid/v1', confirmLocalHttp: true })).status, 400);
});

test('saving Git credentials or editing a project refreshes workspace Git configuration', async context => {
  const environment = await setupPersonal(context);
  await environment.login();
  const { project } = await createProject(context, environment);
  const runtime = environment.app.runtime;
  const original = runtime.syncGitCredentials;
  const calls = [];
  runtime.syncGitCredentials = async (workspace, current) => { calls.push({ workspaceId: workspace.id, projectId: current.id }); };
  try {
    const saved = await environment.api('/api/settings/git', { version: environment.app.settings.value.version, name: '项目凭证', origin: 'https://git.example.test', username: 'git', token: 'test-project-git-token' });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.deepEqual(calls, [{ workspaceId: project.workspaceId, projectId: project.id }]);
    const edited = await environment.api(`/api/projects/${project.id}/edit`, { ...project, name: '凭证刷新测试', revision: project.revision || 1 });
    assert.equal(edited.status, 200, JSON.stringify(edited.body));
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1], { workspaceId: project.workspaceId, projectId: project.id });
  } finally {
    runtime.syncGitCredentials = original;
  }
});

test('project replacement locks the old workspace while Docker stop is pending', async context => {
  const environment = await setupPersonal(context);
  await environment.login();
  const { project, workspace } = await createProject(context, environment);
  const service = environment.app.personal;
  const runtime = environment.app.runtime;
  const original = runtime.lifecycle;
  let release;
  let entered;
  const waiting = new Promise(resolve => { entered = resolve; });
  runtime.lifecycle = async () => { entered(); await new Promise(resolve => { release = resolve; }); };
  environment.app.platform.config.mode = 'docker';
  const replacing = service.updateProject(project.id, { ...project, revision: 1, replaceWorkspace: true });
  try {
    await waiting;
    assert.equal(environment.app.platform.state.workspaces.find(entry => entry.id === workspace.id).status, 'changing');
    await assert.rejects(service.updateProject(project.id, { ...project, revision: 1 }), /活动任务|维护/);
    await assert.rejects(environment.app.platform.receive({ messageId: 'race', userId: 'owner', projectId: project.id, conversationId: 'race', text: 'no execution' }), /尚未就绪/);
  } finally { environment.app.platform.config.mode = 'fixture'; runtime.lifecycle = original; release(); }
  await replacing;
});

test('backup restoration rejects traversal, duplicate entries and external symlinks without writing target', async context => {
  const directory = await mkdtemp(join(tmpdir(), 'devport-backup-safety-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, 'platform.sqlite'), 'not a database');
  await mkdir(join(directory, 'workspaces'));
  await symlink('/etc/passwd', join(directory, 'workspaces', 'escape'));
  const archives = [
    { name: 'traversal', options: { prefix: '../outside' }, paths: ['platform.sqlite'] },
    { name: 'duplicate', options: {}, paths: ['platform.sqlite', 'platform.sqlite'] },
    { name: 'symlink', options: {}, paths: ['workspaces'] },
  ];
  for (const item of archives) {
    const filename = join(directory, `${item.name}.tgz`);
    await tar.c({ file: filename, cwd: directory, gzip: true, ...item.options }, item.paths);
    await assert.rejects(restorePersonal(filename, join(directory, 'target')), /不安全|重复|符号链接/);
    await assert.rejects(stat(join(directory, 'target')), { code: 'ENOENT' });
  }
});

test('环境准备完成后自动运行各仓库测试，失败记录结果但不丢弃工作区', async context => {
  const environment = await setupPersonal(context);
  await environment.login();
  const { project, workspace } = await createProject(context, environment);
  const actual = environment.app.platform.state.projects.find(item => item.id === project.id);
  const calls = [];
  context.mock.method(environment.app.runtime, 'run', async (target, command, args, options) => {
    calls.push({ command, args, cwd: options.cwd });
    if (options.cwd.endsWith('/backend')) throw Object.assign(new Error('backend test failed'), { exitCode: 1 });
    return { code: 0, stdout: 'frontend passed\n', stderr: '' };
  });
  await environment.app.personal.verifyEnvironment(workspace);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].args, ['--test']);
  assert.equal(workspace.tests.status, 'failed');
  assert.deepEqual(workspace.tests.repositories.map(item => [item.name, item.status]), [['frontend', 'passed'], ['backend', 'failed']]);
  assert.equal(workspace.tests.repositories[1].exitCode, 1);
  assert.match(workspace.tests.repositories[1].output, /backend test failed/);
  assert.equal(workspace.status, 'ready');
});
