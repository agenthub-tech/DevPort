import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { PersonalRuntime } from '../src/personal-runtime.mjs';
import { defaultWorkspaceImage } from '../src/config.mjs';
import { execute } from '../src/process.mjs';

const cases = [
  { name: 'Node20', file: '.nvmrc', version: '20', command: 'node', flag: '--version', pattern: /^v20\./ },
  { name: 'Python3.12', file: '.python-version', version: '3.12', command: 'python3', flag: '--version', pattern: /^Python 3\.12\./ },
  { name: 'Java21', file: '.java-version', version: '21', command: 'javac', flag: '-version', pattern: /^javac 21\./ },
];

for (const entry of cases) test(`真实项目按需安装 ${entry.name}，普通命令与构建采用锁定版本`, { timeout: 1500000 }, async context => {
  await mkdir('.data/docker-tests', { recursive: true });
  const dataDir = await mkdtemp(resolve('.data/docker-tests/toolchains-'));
  const runtime = new PersonalRuntime({ mode: 'docker', image: defaultWorkspaceImage, dataDir, installationId: randomUUID() }, {});
  const workspace = { id: `ws_${randomUUID().replaceAll('-', '').slice(0, 12)}` };
  workspace.container = `devport-toolchains-${workspace.id}`;
  let created = false;
  context.after(async () => {
    if (created) { await runtime.inspect(workspace); await execute('docker', ['rm', '--force', workspace.container]); }
    await rm(dataDir, { recursive: true, force: true });
  });
  const directory = join(runtime.root(workspace), 'files', 'repos', 'service');
  await mkdir(directory, { recursive: true }); await mkdir(join(runtime.root(workspace), 'codex'), { recursive: true });
  await writeFile(join(directory, entry.file), entry.version);
  const project = { repositories: [{ name: 'service', url: 'https://example.invalid/test.git', testCommand: [] }] };
  await runtime.createContainer(workspace, project); created = true;
  workspace.plan = await runtime.plan(workspace, project); await runtime.saveToolchains(workspace);
  assert.equal(workspace.plan.length, 1);
  await runtime.initialize(workspace);
  const options = { cwd: '/workspace/repos/service' };
  assert.match((await runtime.run(workspace, entry.command, [entry.flag], options)).stdout, entry.pattern);
  assert.match((await execute('docker', ['exec', '--workdir', options.cwd, workspace.container, entry.command, entry.flag])).stdout, entry.pattern);
  if (entry.name === 'Java21') {
    await writeFile(join(directory, 'Smoke.java'), 'public class Smoke { public static void main(String[] args) { System.out.println("JAVA21_OK"); } }');
    await runtime.run(workspace, 'javac', ['Smoke.java'], options);
    assert.match((await runtime.run(workspace, 'java', ['Smoke'], options)).stdout, /JAVA21_OK/);
    assert.match((await runtime.run(workspace, 'mvn', ['-version'], options)).stdout, /Java version: 21\./);
    assert.match((await execute('docker', ['exec', '--workdir', options.cwd, '--env', 'JAVA_HOME=/opt/devport/java', workspace.container, 'sh', '-c', '"$JAVA_HOME/bin/javac" -version'])).stdout, /^javac 21\./);
  }
  const locked = JSON.stringify(workspace.toolchains);
  await runtime.initialize(workspace);
  assert.equal(JSON.stringify(workspace.toolchains), locked);
  context.diagnostic(locked);
});
