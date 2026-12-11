import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { personalConfig } from '../src/personal.mjs';
import { startServer } from '../src/server.mjs';
import { execute } from '../src/process.mjs';
import { seedRepositories } from '../scripts/sample.mjs';

test('真实 Docker/HTTP 重建补拉缺失仓库、保留已有代码，失败后可再次重建', { timeout: 180000 }, async context => {
  const directory = await mkdtemp(join(tmpdir(), 'devport-rebuild-docker-'));
  const repositories = await seedRepositories(join(directory, 'sources'));
  repositories[1].branch = '';
  const config = await personalConfig({ dataDir: join(directory, 'app'), port: 0 });
  config.allowLocalRepos = true;
  await execute('docker', ['image', 'inspect', config.image]);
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
    return { status: response.status, body: await response.json() };
  };
  assert.equal((await api('/api/session/setup', { code: app.session.bootstrap, password: 'temporary-test-password' })).status, 200);
  const model = await app.platform.connections.save({ name: 'Not called', model: 'fixture', baseUrl: 'https://example.invalid/v1', apiKey: 'only-test-key' });
  const git = app.runtime.git.bind(app.runtime);
  app.runtime.git = async (...args) => {
    if (args[1].name === 'backend' && args[2][0] === 'clone') throw new Error('injected initial clone failure');
    return git(...args);
  };
  const { project, workspace } = await app.platform.createProject({ name: 'Rebuild integration', repositories, allowedUsers: ['owner'], modelConnectionId: model.id });
  assert.equal(workspace.status, 'failed');
  app.runtime.git = git;
  const root = app.runtime.root(workspace);
  const kept = join(root, 'files', 'repos', 'frontend', 'notes.txt');
  await writeFile(kept, 'keep uncommitted work');
  await writeFile(join(root, 'codex', 'session.json'), 'keep session');
  const containerId = async () => (await execute('docker', ['inspect', '--format', '{{.Id}}', workspace.container])).stdout.trim();
  const originalId = await containerId();
  const rebuild = () => api(`/api/projects/${project.id}/workspace`, { action: 'rebuild', confirm: true });
  const recovered = await rebuild();
  assert.equal(recovered.status, 200, JSON.stringify(recovered.body));
  assert.equal(workspace.status, 'ready');
  assert.notEqual(await containerId(), originalId);
  assert.equal(project.workspaceId, workspace.id);
  assert.equal(await readFile(kept, 'utf8'), 'keep uncommitted work');
  assert.equal(await readFile(join(root, 'codex', 'session.json'), 'utf8'), 'keep session');
  const backend = project.repositories.find(repository => repository.name === 'backend');
  assert.equal((await git(workspace, backend, ['branch', '--show-current'], { cwd: '/workspace/repos/backend' })).stdout.trim(), 'main');
  await rm(join(root, 'files', 'repos', 'backend'), { recursive: true });
  app.runtime.git = async (...args) => {
    const result = await git(...args);
    if (args[2][0] === 'clone') throw new Error('injected interrupted clone');
    return result;
  };
  const failed = await rebuild();
  assert.equal(failed.status, 409);
  assert.match(failed.body.error, /拉取 backend.*injected interrupted clone/);
  assert.equal(workspace.status, 'failed');
  assert.equal((await readdir(join(root, 'files'))).some(name => name.startsWith('.checkout-')), false);
  app.runtime.git = git;
  assert.equal((await rebuild()).status, 200);
  assert.equal(await readFile(kept, 'utf8'), 'keep uncommitted work');
  assert.equal(app.platform.state.tasks.length, 0);
});
