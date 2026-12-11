import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Runtime } from '../src/runtime.mjs';
import { setup } from './helpers.mjs';

test('Docker exec uses container cwd without passing it to the host process', async context => {
  const directory = await mkdtemp(join(tmpdir(), 'devport-docker-test-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, 'docker'), `#!${process.execPath}\nprocess.stdout.write(JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }));\n`, { mode: 0o700 });
  const runtime = new Runtime({ mode: 'docker' });
  const workspace = { container: 'test-workspace' };
  const containerDirectory = '/workspace/repos/backend';
  const result = await runtime.run(workspace, 'git', ['status', '--porcelain'], { cwd: containerDirectory, env: { PATH: directory } });
  const executed = JSON.parse(result.stdout);
  assert.deepEqual(executed.args, ['exec', '--workdir', containerDirectory, workspace.container, 'git', 'status', '--porcelain']);
  assert.equal(executed.cwd, process.cwd());
});

test('artifact collection only reads Git changes and never runs repository tests', async context => {
  const { app, project, workspace } = await setup(context);
  const run = app.runtime.run.bind(app.runtime);
  context.mock.method(app.runtime, 'run', (...args) => {
    assert.equal(args[1], 'git');
    return run(...args);
  });
  await writeFile(join(app.runtime.cwd(workspace), 'backend', 'new-helper.mjs'), 'export const ready = true;\n');
  const results = await app.runtime.collect(workspace, project, new AbortController().signal);
  const backend = results.find(repository => repository.name === 'backend');
  assert.deepEqual(backend.changedFiles, ['new-helper.mjs']);
  assert.match(backend.diff, /new-helper\.mjs/);
  assert.match(backend.diff, /\+export const ready = true/);
  assert.ok(results.every(repository => repository.test.status === 'not_run' && repository.test.output === ''));
});
