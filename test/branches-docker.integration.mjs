import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { personalConfig } from '../src/personal.mjs';
import { startServer } from '../src/server.mjs';
import { execute } from '../src/process.mjs';
import { seedRepositories } from '../scripts/sample.mjs';

test('真实 Docker 和 HTTP 保存项目可原地切换分支并补拉缺失仓库', { timeout: 180000 }, async context => {
  const directory = await mkdtemp(join(tmpdir(), 'devport-branches-docker-'));
  const repositories = await seedRepositories(join(directory, 'sources'));
  for (const repository of repositories) {
    await execute('git', ['-C', repository.url, 'branch', 'feature/work']);
  }
  const config = await personalConfig({ dataDir: join(directory, 'app'), port: 0 });
  config.allowLocalRepos = true;
  const app = await startServer(config);
  context.after(async () => {
    await app.close();
    for (const workspace of app.platform.state.workspaces) {
      await app.runtime.inspect(workspace);
      await execute('docker', ['rm', '--force', workspace.container]);
    }
    await rm(directory, { recursive: true, force: true });
  });
  let cookie = '';
  const api = async (path, input) => {
    const response = await fetch(`${app.url}${path}`, { method: 'POST', headers: { Cookie: cookie, 'X-DevPort-Client': 'studio', 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
    if (response.headers.get('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
    const result = await response.json();
    assert.ok(response.ok, JSON.stringify(result));
    return result;
  };
  await api('/api/session/setup', { code: app.session.bootstrap, password: 'temporary-test-password' });
  const model = await api('/api/model-connections', { name: 'Not called', model: 'fixture', baseUrl: 'https://example.invalid/v1', apiKey: 'only-test-key' });
  const { project, workspace } = await app.platform.createProject({ name: 'Branch integration', repositories, allowedUsers: ['owner'], modelConnectionId: model.id });
  assert.equal(workspace.status, 'ready', workspace.error);
  const inspectId = async () => (await execute('docker', ['inspect', '--format', '{{.Id}}', workspace.container])).stdout.trim();
  const originalId = await inspectId();
  const edit = async branch => api(`/api/projects/${project.id}/edit`, { ...project, revision: project.revision || 1, repositories: project.repositories.map(repository => ({ ...repository, branch })) });
  await edit('feature/work');
  for (const repository of project.repositories) assert.equal((await app.runtime.git(workspace, repository, ['branch', '--show-current'], { cwd: join(app.runtime.cwd(workspace), repository.name) })).stdout.trim(), 'feature/work');
  await edit('');
  await rm(join(app.runtime.root(workspace), 'files', 'repos', 'backend'), { recursive: true });
  workspace.status = 'failed';
  await edit('feature/work');
  assert.equal(await inspectId(), originalId);
  assert.equal(workspace.status, 'ready');
  await writeFile(join(app.runtime.root(workspace), 'files', 'repos', 'frontend', 'notes.txt'), 'keep');
  await assert.rejects(app.personal.updateProject(project.id, { ...project, revision: project.revision, repositories: project.repositories.map(repository => ({ ...repository, branch: 'main' })) }), /未提交修改/);
  assert.equal(project.repositories[0].branch, 'feature/work');
});
