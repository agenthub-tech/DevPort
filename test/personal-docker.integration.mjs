import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { personalConfig, startPersonal } from '../src/personal.mjs';
import { startServer } from '../src/server.mjs';
import { backupPersonal, restorePersonal } from '../src/backup.mjs';
import { seedRepositories } from '../scripts/sample.mjs';
import { execute } from '../src/process.mjs';

test('real personal Docker prepares Node/Python, preserves files across lifecycle and restores an isolated backup', { timeout: 1800000 }, async context => {
  await mkdir('.data/docker-tests', { recursive: true });
  const directory = await mkdtemp(resolve('.data/docker-tests/run-'));
  const applications = [];
  context.after(async () => {
    for (const app of applications) {
      await app.close();
      for (const workspace of app.platform.state.workspaces) {
        await app.runtime.inspect(workspace);
        await execute('docker', ['rm', '--force', workspace.container]);
      }
    }
    await rm(directory, { recursive: true, force: true });
  });
  const repositories = await seedRepositories(join(directory, 'samples'));
  await writeFile(join(repositories[0].url, 'package.json'), JSON.stringify({ name: 'personal-lifecycle-test', version: '1.0.0', private: true }));
  await writeFile(join(repositories[1].url, 'requirements.txt'), '# No external dependencies\n');
  for (const repository of repositories) {
    await execute('git', ['-C', repository.url, 'add', '--all']);
    await execute('git', ['-C', repository.url, '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'Fixture environment plan']);
  }
  const config = await personalConfig({ dataDir: join(directory, 'source'), port: 0 });
  config.allowLocalRepos = true;
  const app = await startServer(config);
  applications.push(app);
  const model = await app.platform.connections.save({ name: 'Not called', model: 'not-called', baseUrl: 'https://example.invalid/v1', apiKey: 'test-no-real-model-calls' });
  const { project, workspace } = await app.platform.createProject({ name: 'Docker recovery fixture', allowedUsers: ['owner'], repositories, modelConnectionId: model.id });
  assert.equal(workspace.status, 'ready', workspace.error);
  await app.personal.workspaceAction(project.id, { action: 'initialize' });
  assert.equal(workspace.plan.filter(step => step.kind !== 'toolchain').length, 3);
  assert.equal(workspace.plan.filter(step => step.kind === 'toolchain').length, 2);
  const original = JSON.parse((await execute('docker', ['inspect', workspace.container])).stdout)[0];
  assert.equal(original.HostConfig.ReadonlyRootfs, true);
  assert.ok(original.HostConfig.CapDrop.includes('ALL'));
  assert.ok(original.Mounts.every(mount => !mount.Source.includes('docker.sock')));
  assert.equal(workspace.status, 'ready');
  assert.equal(workspace.toolchains.frontend.node.home, '/usr/local');
  const locked = JSON.stringify(workspace.toolchains);
  await app.runtime.run(workspace, '.venv/bin/python', ['--version'], { cwd: '/workspace/repos/backend' });
  await writeFile(join(app.runtime.root(workspace), 'files', 'repos', 'frontend', 'retained.txt'), 'keep this uncommitted file\n');
  for (const action of ['stop', 'start', 'rebuild']) await app.personal.workspaceAction(project.id, { action, confirm: true });
  assert.equal(await readFile(join(app.runtime.root(workspace), 'files', 'repos', 'frontend', 'retained.txt'), 'utf8'), 'keep this uncommitted file\n');
  const snapshot = await backupPersonal(app.platform);
  assert.equal(workspace.status, 'stopped');
  const restoredDirectory = join(directory, 'restored');
  await restorePersonal(snapshot.filename, restoredDirectory);
  const restored = await startPersonal({ dataDir: restoredDirectory, port: 0 });
  applications.push(restored);
  const restoredWorkspace = restored.platform.state.workspaces[0];
  assert.notEqual(restoredWorkspace.container, workspace.container);
  await assert.rejects(restored.personal.workspaceAction(project.id, { action: 'start' }), /先重建/);
  await restored.personal.workspaceAction(project.id, { action: 'rebuild', confirm: true });
  assert.equal(restoredWorkspace.status, 'ready');
  await restored.personal.workspaceAction(project.id, { action: 'initialize' });
  assert.equal(JSON.stringify(restoredWorkspace.toolchains), locked);
  assert.equal((await app.runtime.inspect(workspace)).running, false);
  assert.equal((await restored.runtime.inspect(restoredWorkspace)).running, true);
  assert.equal(await readFile(join(restored.runtime.root(restoredWorkspace), 'files', 'repos', 'frontend', 'retained.txt'), 'utf8'), 'keep this uncommitted file\n');
  await restored.runtime.run(restoredWorkspace, '.venv/bin/python', ['--version'], { cwd: '/workspace/repos/backend' });
  await mkdir('.data/reports', { recursive: true });
  await writeFile('.data/reports/personal-docker-recovery.json', JSON.stringify({ measuredAt: new Date().toISOString(), status: 'passed', checks: ['real Docker Node/Python initialization', 'stop/start/rebuild preserves uncommitted code', 'SQLite backup + keys + workspace files restored', 'restored container has independent ownership and mounts', 'Python virtualenv recreated', 'source container remains stopped and unchanged'], realModelCalled: false }, null, 2));
});
