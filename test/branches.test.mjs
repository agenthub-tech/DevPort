import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile, rename, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startPersonal } from '../src/personal.mjs';
import { seedRepositories } from '../scripts/sample.mjs';
import { execute } from '../src/process.mjs';

const git = (directory, args) => execute('git', ['-C', directory, '-c', 'core.hooksPath=/dev/null', ...args]);
const current = async directory => (await git(directory, ['branch', '--show-current'])).stdout.trim();
const head = async directory => (await git(directory, ['rev-parse', 'HEAD'])).stdout.trim();
const commit = async directory => {
  await git(directory, ['add', '--all']);
  await git(directory, ['-c', 'commit.gpgsign=false', '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'Branch fixture']);
};

async function setup(context) {
  const directory = await mkdtemp(join(tmpdir(), 'devport-branches-test-'));
  const repositories = await seedRepositories(join(directory, 'sources'));
  for (const repository of repositories) {
    await git(repository.url, ['switch', '-c', 'feature/work']);
    await writeFile(join(repository.url, 'branch.txt'), repository.name);
    await commit(repository.url);
    await git(repository.url, ['switch', 'main']);
  }
  const app = await startPersonal({ dataDir: join(directory, 'data'), mode: 'fixture', port: 0 });
  context.after(async () => { await app.close(); await rm(directory, { recursive: true, force: true }); });
  const model = await app.platform.connections.save({ name: 'No model calls', model: 'fixture', baseUrl: 'https://example.invalid/v1', apiKey: 'test-only-key' });
  const { project, workspace } = await app.platform.createProject({ name: 'Branches', allowedUsers: ['owner'], repositories, modelConnectionId: model.id });
  assert.equal(workspace.status, 'ready', workspace.error);
  const path = name => join(app.runtime.cwd(workspace), name);
  const input = branches => ({ ...structuredClone(project), revision: project.revision || 1, repositories: project.repositories.map(repository => ({ ...repository, branch: branches[repository.name] ?? repository.branch })) });
  const edit = branches => app.personal.updateProject(project.id, input(branches));
  return { app, directory, repositories, project, workspace, path, input, edit };
}

test('保存分支直接切换原工作区；保留本地提交，并可返回默认分支', async context => {
  const env = await setup(context);
  const originalId = env.workspace.id;
  const originalContainer = env.workspace.container;
  const originalBranch = await current(env.path('frontend'));
  const originalHead = await head(env.path('frontend'));
  const updated = await env.edit({ frontend: 'feature/work' });
  assert.equal(updated.workspaceId, originalId);
  assert.equal(env.workspace.container, originalContainer);
  assert.equal(env.app.platform.state.workspaces.length, 1);
  assert.equal(await current(env.path('frontend')), 'feature/work');
  assert.equal((await git(env.path('frontend'), ['rev-parse', originalBranch])).stdout.trim(), originalHead);
  await writeFile(join(env.path('frontend'), 'local.txt'), 'local commit');
  await commit(env.path('frontend'));
  const localHead = await head(env.path('frontend'));
  await env.edit({ frontend: '' });
  assert.equal(await current(env.path('frontend')), 'main');
  await env.edit({ frontend: 'feature/work' });
  assert.equal(await head(env.path('frontend')), localHead);
  assert.equal(env.project.revision, 4);
});

test('未提交、已暂存和未跟踪文件均阻止切换，不会自动清理代码', async context => {
  const env = await setup(context);
  const filename = join(env.path('frontend'), 'format-total.mjs');
  const original = await readFile(filename, 'utf8');
  for (const kind of ['modified', 'staged', 'untracked']) {
    const target = kind === 'untracked' ? join(env.path('frontend'), 'notes.txt') : filename;
    await writeFile(target, 'keep my changes');
    if (kind === 'staged') await git(env.path('frontend'), ['add', target]);
    await assert.rejects(env.edit({ frontend: 'feature/work' }), /frontend 有未提交修改/);
    assert.equal(await readFile(target, 'utf8'), 'keep my changes');
    assert.equal(env.project.repositories[0].branch, 'main');
    assert.equal(env.workspace.status, 'ready');
    if (kind === 'untracked') await rm(target); else { await writeFile(filename, original); await git(env.path('frontend'), ['add', target]); }
  }
});

test('多仓库预检失败不会先切换其他仓库，Git 操作未结束也拒绝切换', async context => {
  const env = await setup(context);
  const original = await current(env.path('frontend'));
  await assert.rejects(env.edit({ frontend: 'feature/work', backend: 'missing' }), /backend.*missing/);
  assert.equal(await current(env.path('frontend')), original);
  assert.equal(env.project.revision, undefined);
  await writeFile(join(env.path('frontend'), '.git', 'MERGE_HEAD'), await head(env.path('frontend')));
  await assert.rejects(env.edit({ frontend: 'feature/work' }), /未结束的 Git 操作/);
});

test('后续仓库切换失败时退回原分支，保留配置与已有提交', async context => {
  const env = await setup(context);
  const originals = await Promise.all(['frontend', 'backend'].map(name => current(env.path(name))));
  const originalGit = env.app.runtime.git.bind(env.app.runtime);
  let failed = false;
  env.app.runtime.git = async (workspace, repository, args, options) => {
    if (!failed && repository.name === 'backend' && args[0] === 'switch') { failed = true; throw new Error('injected checkout conflict'); }
    return originalGit(workspace, repository, args, options);
  };
  await assert.rejects(env.edit({ frontend: 'feature/work', backend: 'feature/work' }), /切换 backend.*conflict/);
  assert.deepEqual(await Promise.all(['frontend', 'backend'].map(name => current(env.path(name)))), originals);
  assert.deepEqual(env.project.repositories.map(repository => repository.branch), ['main', 'main']);
  assert.equal(env.workspace.status, 'ready');
});

test('拉取中断可在原工作区补拉缺失仓库，保留未变更仓库中的工作', async context => {
  const env = await setup(context);
  await rm(env.path('backend'), { recursive: true });
  await rm(join(env.app.runtime.cwd(env.workspace), 'AGENTS.md'));
  await writeFile(join(env.path('frontend'), 'notes.txt'), 'keep');
  env.workspace.status = 'failed'; env.workspace.error = '命令已取消或超时';
  await env.edit({ backend: 'feature/work' });
  assert.equal(await current(env.path('backend')), 'feature/work');
  assert.equal(await readFile(join(env.path('frontend'), 'notes.txt'), 'utf8'), 'keep');
  assert.match(await readFile(join(env.app.runtime.cwd(env.workspace), 'AGENTS.md'), 'utf8'), /may commit, push, deploy/);
  assert.equal(env.workspace.status, 'ready');
  assert.equal(env.workspace.error, undefined);
  assert.equal(env.app.platform.state.workspaces.length, 1);
});

test('不覆盖不完整目录或指向工作区外的代码库', async context => {
  const env = await setup(context);
  await rename(join(env.path('backend'), '.git'), join(env.directory, 'saved-git'));
  await assert.rejects(env.edit({ backend: 'feature/work' }), /不是完整的代码库/);
  await rename(env.path('backend'), join(env.directory, 'saved-backend'));
  await symlink(env.repositories[1].url, env.path('backend'));
  await assert.rejects(env.edit({ backend: 'feature/work' }), /真实目录/);
});

test('切换期间锁住任务与其他保存请求，活动任务不能切分支', async context => {
  const env = await setup(context);
  env.app.platform.state.tasks.push({ id: 'busy', workspaceId: env.workspace.id, status: 'running' });
  await assert.rejects(env.edit({ frontend: 'feature/work' }), /活动任务/);
  env.app.platform.state.tasks.pop();
  const originalGit = env.app.runtime.git.bind(env.app.runtime);
  let release;
  let entered;
  const waiting = new Promise(resolve => { entered = resolve; });
  env.app.runtime.git = async (...args) => { entered(); await new Promise(resolve => { release = resolve; }); return originalGit(...args); };
  const switching = env.edit({ frontend: 'feature/work' });
  await waiting;
  try {
    assert.equal(env.workspace.status, 'changing');
    assert.equal(env.app.platform.provisions.size, 1);
    await assert.rejects(env.edit({ backend: 'feature/work' }), /活动任务/);
    await assert.rejects(env.app.platform.receive({ messageId: 'race', userId: 'owner', projectId: env.project.id, conversationId: 'race', text: 'no task' }), /尚未就绪/);
  } finally { env.app.runtime.git = originalGit; release(); }
  await switching;
  assert.equal(env.app.platform.provisions.size, 0);
});

test('切换后刷新待选计划但不自动安装，不复用旧分支上下文', async context => {
  const env = await setup(context);
  const remote = env.repositories[0].url;
  await git(remote, ['switch', 'feature/work']);
  await writeFile(join(remote, 'package.json'), JSON.stringify({ name: 'fixture', scripts: { postinstall: 'exit 99' }, engines: { node: '20' } }));
  await commit(remote);
  env.app.platform.state.conversations.push({ id: 'conv_fixture', projectId: env.project.id, userId: 'owner', threadId: 'previous-thread', connectionVersion: 1, agentVersion: 'codex' });
  await env.edit({ frontend: 'feature/work' });
  assert.equal(env.workspace.status, 'ready');
  assert.equal(env.workspace.toolchains.frontend.node.requested, '20');
  assert.equal(env.workspace.initialized, false);
  assert.equal(env.workspace.setupCompleted, 0);
  assert.ok(env.workspace.plan.some(step => step.args[0] === 'npm'));
  assert.equal(env.app.platform.state.conversations[0].threadId, null);
});

test('分支安装失败保留已切换的分支和配置，不因脚本修改触发 Git 回滚', async context => {
  const env = await setup(context);
  const remote = env.repositories[0].url;
  await git(remote, ['switch', 'feature/work']);
  await writeFile(join(remote, 'package.json'), '{"name":"branch-fixture"}'); await commit(remote);
  const initialize = env.app.runtime.initialize.bind(env.app.runtime);
  env.app.runtime.initialize = async () => { await writeFile(join(env.path('frontend'), 'install-output.txt'), 'keep'); throw new Error('injected install failure'); };
  await env.edit({ frontend: 'feature/work' });
  await assert.rejects(env.app.personal.workspaceAction(env.project.id, { action: 'initialize' }), /injected install failure/);
  assert.equal(await current(env.path('frontend')), 'feature/work');
  assert.equal(env.project.repositories[0].branch, 'feature/work');
  assert.equal(env.project.revision, 2);
  assert.equal(env.workspace.status, 'ready');
  assert.equal(env.workspace.setupFailed, true);
  assert.match(env.workspace.setupError, /injected install failure/);
  env.app.runtime.initialize = initialize;
  await env.app.personal.workspaceAction(env.project.id, { action: 'initialize' });
  assert.equal(env.workspace.status, 'ready');
  assert.equal(await readFile(join(env.path('frontend'), 'install-output.txt'), 'utf8'), 'keep');
});

test('环境计划无法推断不回退已切换分支，停止的 Docker 环境不自动启动', async context => {
  const env = await setup(context);
  const originalPlan = env.app.runtime.plan;
  env.app.runtime.plan = async () => { throw new Error('invalid version'); };
  await env.edit({ frontend: 'feature/work' });
  assert.equal(await current(env.path('frontend')), 'feature/work');
  assert.match(env.workspace.setupError, /invalid version/);
  assert.equal(env.workspace.status, 'ready');
  env.app.runtime.plan = originalPlan;
  env.app.runtime.inspect = async () => ({ running: false });
  env.app.runtime.config.mode = 'docker';
  try { await assert.rejects(env.edit({ frontend: 'main' }), /先启动环境/); }
  finally { env.app.runtime.config.mode = 'fixture'; }
});

test('持久化失败回退 Git 与元数据，回退失败则禁止继续开发', async context => {
  const env = await setup(context);
  const original = await current(env.path('frontend'));
  const persist = env.app.platform.persist.bind(env.app.platform);
  let failed = false;
  env.app.platform.persist = async () => {
    if (!failed && env.project.revision === 2) { failed = true; throw new Error('injected storage failure'); }
    return persist();
  };
  await assert.rejects(env.edit({ frontend: 'feature/work' }), /storage failure/);
  assert.equal(await current(env.path('frontend')), original);
  assert.equal(env.project.revision, undefined);
  env.app.platform.persist = persist;
  env.app.platform.persist = async () => { if (env.project.revision === 2) throw new Error('invalid save'); return persist(); };
  const originalGit = env.app.runtime.git.bind(env.app.runtime);
  env.app.runtime.git = async (workspace, repository, args, options) => {
    if (args[0] === 'switch' && args.includes(original)) throw new Error('injected rollback failure');
    return originalGit(workspace, repository, args, options);
  };
  await assert.rejects(env.edit({ frontend: 'feature/work' }), /未能退回原分支/);
  assert.equal(env.workspace.status, 'failed');
});

test('Git 忽略文件不会被目标分支静默覆盖', async context => {
  const env = await setup(context);
  await writeFile(join(env.path('frontend'), '.git', 'info', 'exclude'), 'branch.txt\n');
  await writeFile(join(env.path('frontend'), 'branch.txt'), 'private local content');
  await assert.rejects(env.edit({ frontend: 'feature/work' }), /切换 frontend/);
  assert.equal(await readFile(join(env.path('frontend'), 'branch.txt'), 'utf8'), 'private local content');
});

test('仓库地址变更仍需显式新建，界面不要求为分支变更勾选', async context => {
  const env = await setup(context);
  const input = env.input({}); input.repositories[0].url = env.repositories[1].url;
  await assert.rejects(env.app.personal.updateProject(env.project.id, input), /仓库地址或目录已改变/);
  const client = await readFile(new URL('../client/personal.mjs', import.meta.url), 'utf8');
  assert.match(client, /repositoryEditor\(/);
  const editor = await readFile(new URL('../client/repository-editor.mjs', import.meta.url), 'utf8');
  assert.match(editor, /const branch = element\('select'/);
  assert.match(client, /advanced = element\('details'\)/);
  assert.match(client, /分支已切换/);
});
