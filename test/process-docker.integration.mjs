import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { personalConfig } from '../src/personal.mjs';
import { PersonalRuntime } from '../src/personal-runtime.mjs';
import { execute } from '../src/process.mjs';

test('真实 Docker Maven 失败经安装流程保留可读诊断，而非仅 ANSI 重置符', { timeout: 60000 }, async context => {
  const directory = await mkdtemp(join(tmpdir(), 'devport-maven-output-'));
  const config = await personalConfig({ dataDir: directory, port: 0 });
  const runtime = new PersonalRuntime(config, { value: { git: [] }, gitFor: () => null });
  const suffix = randomBytes(6).toString('hex');
  const workspace = { id: `ws_${suffix}`, container: `devport-output-test-${suffix}`, plan: [{ repository: 'backend', args: ['/usr/bin/mvn', '-B', '-ntp', '-o', '-Dstyle.color=always', 'validate'] }] };
  const project = { agent: 'codex', repositories: [{ name: 'backend', url: 'https://example.invalid/backend.git' }] };
  let created = false;
  context.after(async () => {
    if (created) { await runtime.inspect(workspace); await execute('docker', ['rm', '--force', workspace.container]); }
    await rm(directory, { recursive: true, force: true });
  });
  await execute('docker', ['image', 'inspect', config.image]);
  await mkdir(join(runtime.root(workspace), 'files', 'repos', 'backend'), { recursive: true });
  await mkdir(join(runtime.root(workspace), 'codex'));
  await writeFile(join(runtime.root(workspace), 'files', 'repos', 'backend', 'pom.xml'), '<project><modelVersion>4.0.0</modelVersion></project>');
  await runtime.createContainer(workspace, project); created = true;
  await assert.rejects(runtime.initialize(workspace, project), error => {
    assert.match(error.message, /backend · 安装依赖失败/);
    assert.match(error.message, /\[ERROR\]/);
    assert.match(error.message, /'(groupId|artifactId|version)' is missing/);
    assert.doesNotMatch(error.message, /\u001b/);
    return true;
  });
  assert.equal((await runtime.inspect(workspace)).running, true);
});
