import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile, readdir, rename, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startPersonal } from '../src/personal.mjs';
import { seedRepositories } from '../scripts/sample.mjs';
import { execute } from '../src/process.mjs';

async function setup(context, incomplete = false) {
  const directory = await mkdtemp(join(tmpdir(), 'devport-rebuild-test-'));
  const repositories = await seedRepositories(join(directory, 'sources'));
  const app = await startPersonal({ dataDir: join(directory, 'data'), mode: 'fixture', port: 0 });
  context.after(async () => { await app.close(); await rm(directory, { recursive: true, force: true }); });
  const git = app.runtime.git.bind(app.runtime);
  if (incomplete) app.runtime.git = async (workspace, repository, args, options) => {
    if (repository.name === 'backend' && args[0] === 'clone') throw new Error('injected initial clone failure');
    return git(workspace, repository, args, options);
  };
  const model = await app.platform.connections.save({ name: 'No model calls', model: 'fixture', baseUrl: 'https://example.invalid/v1', apiKey: 'test-only-key' });
  const { project, workspace } = await app.platform.createProject({ name: 'Rebuild', allowedUsers: ['owner'], repositories, modelConnectionId: model.id });
  app.runtime.git = git;
  assert.equal(workspace.status, incomplete ? 'failed' : 'ready', workspace.error);
  const root = app.runtime.root(workspace);
  return { app, directory, root, repositories, project, workspace, git, path: name => join(root, 'files', 'repos', name), rebuild: () => app.personal.workspaceAction(project.id, { action: 'rebuild', confirm: true }) };
}

test('首次拉取中断后重建会补拉缺失仓库，保留已有修改与 Codex 文件', async context => {
  const env = await setup(context, true);
  const originalId = env.workspace.id;
  const kept = join(env.path('frontend'), 'notes.txt');
  await writeFile(kept, 'keep my uncommitted work');
  await writeFile(join(env.root, 'codex', 'session.json'), 'keep session');
  await execute('git', ['-C', env.repositories[1].url, 'branch', 'feature/recovery']);
  env.project.repositories[1].branch = 'feature/recovery';
  env.workspace.rebuildRequired = true; env.workspace.restoreRequired = true;
  await env.rebuild();
  assert.equal(env.workspace.id, originalId);
  assert.equal(env.app.platform.state.workspaces.length, 1);
  assert.equal((await execute('git', ['-C', env.path('backend'), 'branch', '--show-current'])).stdout.trim(), 'feature/recovery');
  assert.equal(await readFile(kept, 'utf8'), 'keep my uncommitted work');
  assert.equal(await readFile(join(env.root, 'codex', 'session.json'), 'utf8'), 'keep session');
  assert.match(await readFile(env.path('AGENTS.md'), 'utf8'), /may commit, push, deploy/);
  assert.equal(env.workspace.status, 'ready');
  assert.equal(env.workspace.error, undefined);
  assert.equal(env.workspace.rebuildRequired, false);
  assert.equal(env.workspace.restoreRequired, false);
  assert.equal(env.workspace.step, '');
});

test('启动时迁移旧工作区指令，不覆盖用户自定义的 AGENTS.md', async context => {
  const env = await setup(context);
  const filename = env.path('AGENTS.md');
  await writeFile(filename, '# Workspace\n\nWork only in the configured repositories. Do not commit, push, deploy, modify remotes, read or print stored credentials, or create subagents. Git fetch/pull may use the configured project helper.\n');
  await env.app.personal.reconcile();
  const migrated = await readFile(filename, 'utf8');
  assert.match(migrated, /may commit, push, deploy/);
  assert.doesNotMatch(migrated, /Do not commit/);

  const custom = '# Workspace\n\nFollow the repository-specific release process.\n';
  await writeFile(filename, custom);
  await env.app.personal.reconcile();
  assert.equal(await readFile(filename, 'utf8'), custom);
});

test('完整仓库重建不联网、不切分支，保留安装状态、提交和未提交内容', async context => {
  const env = await setup(context);
  await execute('git', ['-C', env.path('frontend'), 'switch', '-c', 'local/work']);
  await writeFile(join(env.path('frontend'), 'notes.txt'), 'keep');
  env.workspace.initialized = true;
  env.workspace.plan = [{ repository: 'frontend', args: ['never-run'] }];
  env.app.runtime.git = async (...args) => { assert.ok(!['clone', 'fetch', 'ls-remote', 'switch'].includes(args[2][0])); return env.git(...args); };
  await env.rebuild();
  assert.equal(env.workspace.initialized, true);
  assert.equal(env.workspace.status, 'ready');
  assert.equal((await execute('git', ['-C', env.path('frontend'), 'branch', '--show-current'])).stdout.trim(), 'local/work');
  assert.equal(await readFile(join(env.path('frontend'), 'notes.txt'), 'utf8'), 'keep');
});

test('补拉后刷新待选计划，不自动运行脚本', async context => {
  const env = await setup(context);
  await rm(env.path('backend'), { recursive: true });
  await writeFile(join(env.repositories[1].url, 'package.json'), JSON.stringify({ name: 'recovery', scripts: { postinstall: 'exit 99' }, engines: { node: '20' } }));
  await execute('git', ['-C', env.repositories[1].url, 'add', 'package.json']);
  await execute('git', ['-C', env.repositories[1].url, '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'Recovery fixture']);
  env.workspace.initialized = true; env.workspace.plan = [];
  env.app.runtime.run = async () => { throw new Error('must not execute installation'); };
  await env.rebuild();
  assert.equal(env.workspace.status, 'ready');
  assert.equal(env.workspace.initialized, false);
  assert.equal(env.workspace.setupCompleted, 0);
  assert.equal(env.workspace.toolchains.backend.node.requested, '20');
  assert.ok(env.workspace.plan.some(step => step.repository === 'backend' && step.args[0] === 'npm'));
});

test('补拉失败可重试，临时目录被清理且不会把缺仓库的环境标为就绪', async context => {
  const env = await setup(context);
  await rm(env.path('backend'), { recursive: true });
  env.workspace.rebuildRequired = true;
  env.app.runtime.git = async (...args) => {
    if (args[2][0] === 'clone') {
      await env.git(...args);
      throw new Error('injected clone failure');
    }
    return env.git(...args);
  };
  await assert.rejects(env.rebuild(), /拉取 backend.*injected clone failure/);
  assert.equal(env.workspace.status, 'failed');
  assert.equal(env.workspace.rebuildRequired, true);
  await assert.rejects(readFile(join(env.path('backend'), 'calculator.mjs')), { code: 'ENOENT' });
  assert.equal((await readdir(join(env.root, 'files'))).some(name => name.startsWith('.checkout-')), false);
  env.app.runtime.git = env.git;
  await env.rebuild();
  assert.equal(env.workspace.status, 'ready');
});

test('无法推断初始化计划仍保留补拉的代码，可在终端继续处理', async context => {
  const env = await setup(context, true);
  const plan = env.app.runtime.plan.bind(env.app.runtime);
  env.app.runtime.plan = async () => { throw new Error('invalid plan'); };
  await env.rebuild();
  assert.equal(env.workspace.status, 'ready');
  assert.equal(env.workspace.setupStatus, 'failed');
  assert.match(env.workspace.setupError, /invalid plan/);
  assert.ok(await readFile(join(env.path('backend'), 'calculator.mjs'), 'utf8'));
  env.app.runtime.plan = plan;
  await env.rebuild();
  assert.equal(env.workspace.status, 'ready');
});

test('拒绝覆盖残缺仓库与软链接，不把父目录误认为仓库', async context => {
  const env = await setup(context);
  await rename(join(env.path('backend'), '.git'), join(env.directory, 'saved-git'));
  const before = await readFile(join(env.path('backend'), 'calculator.mjs'), 'utf8');
  await assert.rejects(env.rebuild(), /backend 不是完整的代码库/);
  assert.equal(await readFile(join(env.path('backend'), 'calculator.mjs'), 'utf8'), before);
  await rename(env.path('backend'), join(env.directory, 'saved-backend'));
  await symlink(env.repositories[1].url, env.path('backend'));
  await assert.rejects(env.rebuild(), /真实目录/);
  assert.equal(env.workspace.status, 'failed');
});

test('代码父目录为软链接时在替换容器前拒绝重建', async context => {
  const env = await setup(context);
  const repositories = join(env.root, 'files', 'repos');
  await rename(repositories, join(env.root, 'saved-repos'));
  await symlink(join(env.directory, 'sources'), repositories);
  let created = false;
  env.app.runtime.createContainer = async () => { created = true; };
  await assert.rejects(env.rebuild(), /真实目录/);
  assert.equal(created, false);
  assert.equal(env.workspace.status, 'failed');
});

test('重建在途操作受维护和关闭流程跟踪，阻止任务与重复操作', async context => {
  const env = await setup(context);
  let release;
  let entered;
  const waiting = new Promise(resolve => { entered = resolve; });
  const lifecycle = env.app.runtime.lifecycle.bind(env.app.runtime);
  env.app.runtime.lifecycle = async (...args) => { entered(); await new Promise(resolve => { release = resolve; }); return lifecycle(...args); };
  const rebuilding = env.rebuild();
  await waiting;
  try {
    assert.equal(env.workspace.status, 'changing');
    assert.equal(env.app.platform.provisions.size, 1);
    await assert.rejects(env.rebuild(), /活动任务|维护/);
    await assert.rejects(env.app.platform.receive({ messageId: 'during-rebuild', userId: 'owner', projectId: env.project.id, conversationId: 'test', text: 'do not run' }), /尚未就绪/);
  } finally { release(); await rebuilding; }
  assert.equal(env.app.platform.provisions.size, 0);
});

test('运行环境升级复用原工作区并在空闲时重建容器；已是最新版本时不执行操作', async context => {
  const env = await setup(context);
  let lifecycleAction = '';
  env.app.runtime.imageUpgradeStatus = async () => ({ available: true, prepared: true, currentVersion: 'old', targetVersion: 'new' });
  env.app.runtime.lifecycle = async (workspace, project, action) => { lifecycleAction = action; };
  await env.app.personal.workspaceAction(env.project.id, { action: 'upgrade', confirm: true });
  assert.equal(lifecycleAction, 'rebuild');
  assert.equal(env.workspace.status, 'ready');
  assert.equal(env.app.platform.state.workspaces.length, 1);
  lifecycleAction = '';
  env.app.runtime.imageUpgradeStatus = async () => ({ available: false, prepared: true, currentVersion: 'new', targetVersion: 'new' });
  await assert.rejects(env.app.personal.workspaceAction(env.project.id, { action: 'upgrade', confirm: true }), /已是最新版本/);
  assert.equal(lifecycleAction, '');
});

test('升级在新镜像准备阶段失败时保留仍可用的旧运行环境', async context => {
  const env = await setup(context);
  const previousMode = env.app.platform.config.mode;
  env.app.platform.config.mode = 'docker';
  env.app.runtime.imageUpgradeStatus = async () => ({ available: true, prepared: false, currentVersion: 'old', targetVersion: 'new' });
  env.app.runtime.inspect = async () => ({ running: true, init: true, credentialHelper: true });
  env.app.runtime.lifecycle = async () => { throw new Error('injected image build failure'); };
  try {
    await assert.rejects(env.app.personal.workspaceAction(env.project.id, { action: 'upgrade', confirm: true }), /injected image build failure/);
  } finally { env.app.platform.config.mode = previousMode; }
  assert.equal(env.workspace.status, 'ready');
  assert.match(env.workspace.error, /原运行环境仍可用/);
});
