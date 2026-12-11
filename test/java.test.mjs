import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, symlink, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { PersonalRuntime } from '../src/personal-runtime.mjs';
import { defaultWorkspaceImage } from '../src/config.mjs';
import { Runtime, workspaceShellEnvironment } from '../src/runtime.mjs';

async function environment(context, files, testCommand = []) {
  const dataDir = await mkdtemp(join(tmpdir(), 'devport-java-plan-'));
  context.after(() => rm(dataDir, { recursive: true, force: true }));
  const runtime = new PersonalRuntime({ dataDir, mode: 'fixture' }, {});
  const workspace = { id: 'ws_123456789abc' };
  const directory = join(runtime.root(workspace), 'files', 'repos', 'service');
  await mkdir(directory, { recursive: true });
  for (const [name, content] of Object.entries(files)) await writeFile(join(directory, name), content);
  const project = { repositories: [{ name: 'service', testCommand }] };
  return { runtime, workspace, directory, project };
}

test('Java Maven 和 Wrapper 生成需要确认的初始化计划，保留自定义测试命令', async context => {
  const environmentPlain = await environment(context, { 'pom.xml': '' });
  const plan = await environmentPlain.runtime.plan(environmentPlain.workspace, environmentPlain.project);
  assert.deepEqual(plan[0].args, ['mvn', '-B', '-ntp', '-DskipTests', 'test-compile']);
  assert.deepEqual(environmentPlain.project.repositories[0].testCommand, ['mvn', '-B', '-ntp', 'test']);
  const environmentWrapper = await environment(context, { 'pom.xml': '<project/>', mvnw: 'exit 42' }, ['custom-test']);
  const wrapperPlan = await environmentWrapper.runtime.plan(environmentWrapper.workspace, environmentWrapper.project);
  assert.deepEqual(wrapperPlan[0].args.slice(0, 2), ['sh', 'mvnw']);
  assert.deepEqual(environmentWrapper.project.repositories[0].testCommand, ['custom-test']);
});

test('Java Gradle Kotlin/Groovy Wrapper 计划禁用常驻 daemon，不执行识别到的脚本', async context => {
  for (const name of ['build.gradle', 'build.gradle.kts']) {
    const fixture = await environment(context, { [name]: '', gradlew: 'exit 42' });
    const plan = await fixture.runtime.plan(fixture.workspace, fixture.project);
    assert.deepEqual(plan[0].args, ['sh', 'gradlew', '--no-daemon', 'testClasses']);
    assert.deepEqual(fixture.project.repositories[0].testCommand, ['sh', 'gradlew', '--no-daemon', 'test']);
  }
});

test('缺失或符号链接 Gradle Wrapper 不被当成可用环境', async context => {
  const fixture = await environment(context, { 'build.gradle': '' });
  await assert.rejects(fixture.runtime.plan(fixture.workspace, fixture.project), /缺少 Gradle Wrapper/);
  await symlink('/bin/sh', join(fixture.directory, 'gradlew'));
  await assert.rejects(fixture.runtime.plan(fixture.workspace, fixture.project), /缺少 Gradle Wrapper/);
});

test('开发镜像声明JDK、Maven和可写缓存，升级新标签不覆盖旧镜像', async () => {
  const source = await readFile(new URL('../Dockerfile', import.meta.url), 'utf8');
  assert.match(source, /openjdk-17-jdk-headless maven/);
  assert.match(source, /JAVA_HOME=\/opt\/java/);
  assert.match(source, /GRADLE_USER_HOME=\/workspace\/\.cache\/gradle/);
  assert.match(source, /-Dmaven.repo.local=\/workspace\/\.cache\/maven\/repository/);
  assert.equal(defaultWorkspaceImage, 'devport-workspace:0.5.0');
});

test('Codex shell 显式接收非敏感构建缓存白名单，不放宽凭证继承', () => {
  const runtime = new Runtime({ mode: 'docker' });
  const spec = runtime.appServer({ container: 'test-only' }, { apiKey: 'not-a-real-key' });
  assert.ok(spec.args.includes('shell_environment_policy.inherit="core"'));
  const policy = spec.args.find(value => value.startsWith('shell_environment_policy.set='));
  for (const [name, value] of Object.entries(workspaceShellEnvironment)) assert.ok(policy.includes(`${name}=${JSON.stringify(value)}`));
  assert.doesNotMatch(policy, /API_KEY|SECRET|PASSWORD|TOKEN|not-a-real-key/);
});
