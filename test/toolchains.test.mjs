import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { languageVersions, detectToolchains, repositoryReader, toolSpec, matchingBaseNode, resolveVersion } from '../src/toolchains.mjs';
import { versionChoices } from '../src/toolchain-catalog.mjs';
import { projectToolchains } from '../client/environment.mjs';
import { environmentFor, commandFor } from '../runtime/toolchain-exec.mjs';
import { PersonalRuntime } from '../src/personal-runtime.mjs';
import { setup } from './helpers.mjs';

const reader = files => async name => files[name] ?? null;

test('版本配置仅允许数字，拒绝路径、脚本和第三方插件', () => {
  for (const value of ['latest', '22;rm', '../../host', 'https://example.invalid', 'system', 'lts/*', 22]) assert.throws(() => languageVersions({ node: value }));
  assert.throws(() => languageVersions({ rust: '1' }));
  assert.equal(toolSpec('java', '21'), 'java@corretto-21');
});

test('只复用匹配且符合既有锁定的镜像 Node，镜像升级不能改变项目版本', () => {
  const installed = { resolved: 'node@22.14.0', home: '/usr/local' };
  for (const requested of ['22', '22.14', '22.14.0']) assert.deepEqual(matchingBaseNode('v22.14.0\n', { requested }), installed);
  assert.deepEqual(matchingBaseNode('v22.14.0', { requested: '22', resolved: installed.resolved }), installed);
  for (const requested of ['2', '20', '22.1', '22.14.1']) assert.equal(matchingBaseNode('v22.14.0', { requested }), null);
  assert.equal(matchingBaseNode('v22.15.0', { requested: '22', resolved: installed.resolved }), null);
  assert.equal(matchingBaseNode('unexpected output', { requested: '22' }), null);
});

test('版本优先级为仓库设置→项目设置→版本文件→清单→默认，常见范围自动解析', async () => {
  const files = { '.nvmrc': 'v20.19.0\n', '.python-version': '3.11', 'pom.xml': '<java.version>17</java.version>', 'package.json': '{"engines":{"node":">=18"}}' };
  const result = await detectToolchains(reader(files), { node: '22' }, { python: '3.12' });
  assert.equal(result.node.requested, '22'); assert.equal(result.python.requested, '3.12'); assert.equal(result.java.requested, '17');
  assert.equal((await detectToolchains(reader(files))).node.requested, '20.19.0');
  assert.equal((await detectToolchains(reader({ 'package.json': files['package.json'] }))).node.requested, '22');
  assert.equal((await detectToolchains(reader({ 'pyproject.toml': 'requires-python = ">=3.10,<4"' }))).python.requested, '3.12');
  assert.equal((await detectToolchains(reader({ 'build.gradle.kts': 'JavaLanguageVersion.of(21)' }))).java.requested, '21');
  await assert.rejects(detectToolchains(reader({ '.java-version': 'temurin-21' })), /选择版本/);
});

test('识别版本不执行文件内容，不跟随仓库根和版本文件的符号链接', async context => {
  const root = await mkdtemp(join(tmpdir(), 'devport-toolchain-read-')); context.after(() => rm(root, { recursive: true, force: true }));
  const read = await repositoryReader(root);
  await writeFile(join(root, '.nvmrc'), '$(touch /tmp/should-not-exist)');
  await assert.rejects(detectToolchains(read), /无法识别/);
  await symlink('/etc/passwd', join(root, '.python-version'));
  await assert.rejects(read('.python-version'), /普通文件/);
  await symlink(root, join(root, 'linked'));
  await assert.rejects(repositoryReader(join(root, 'linked')), /真实目录/);
  await mkdir(join(root, 'outside'));
  await assert.rejects(repositoryReader(join(root, 'linked', 'outside'), root), /真实目录/);
});

test('仅为仓库实际需要的语言应用版本配置，无法识别时仍提供下拉选择', async () => {
  const project = { node: '20', python: '3.11', java: '17' };
  assert.deepEqual(await detectToolchains(reader({}), project), {});
  const frontend = await detectToolchains(reader({ 'package.json': '{}' }), project);
  assert.deepEqual(Object.keys(frontend), ['node']);
  const backend = await detectToolchains(reader({ 'pom.xml': '<java.version>21</java.version>' }), project);
  assert.deepEqual(Object.keys(backend), ['java']);
  const unknown = await detectToolchains(reader({ '.java-version': 'temurin-21' }), {}, {}, { tolerant: true });
  assert.equal(unknown.java.requested, null);
  assert.match(unknown.java.error, /选择版本/);
  assert.equal((await detectToolchains(reader({ '.java-version': 'temurin-21' }), {}, { java: '21' })).java.requested, '21');
  assert.deepEqual(Object.keys(projectToolchains({ frontend, backend })), ['node', 'java']);
  const options = versionChoices('node', '20.19.0', { requested: '22' });
  assert.equal(options[0].label, '自动');
  assert.ok(options.some(entry => entry.value === '20.19.0'));
  assert.equal(new Set(options.map(entry => entry.value)).size, options.length);
});

test('范围解析不越过上界、不接受命令，Python 兼容范围与 Node LTS 可识别', () => {
  for (const [language, input, expected] of [
    ['node', '^20.19.0', '20.19.0'], ['node', '>=18 <20', '18'], ['node', '>=20.10 <20.11', '20.10.0'],
    ['node', '20 || 22', '22'], ['node', 'lts/*', '22'], ['node', 'lts/iron', '20'],
    ['python', '~=3.11.2', '3.11.2'], ['python', '~=3.10', '3.12'], ['python', '>=3.13,<3.14', '3.13'],
    ['python', '==3.11.*', '3.11'], ['java', '1.8', '8'],
  ]) assert.equal(resolveVersion(language, input), expected, `${language}: ${input}`);
  for (const input of ['$(touch /tmp/no)', '22;exit', 'https://evil.invalid', '>=99', '22.0.0-beta.1']) assert.equal(resolveVersion('node', input), null);
  assert.equal(resolveVersion('python', '>=3.12,<3.12'), null);
});

test('同一仓库同时具有 Node 和 Python 时均生成依赖步骤', async context => {
  const dataDir = await mkdtemp(join(tmpdir(), 'devport-mixed-plan-')); context.after(() => rm(dataDir, { recursive: true, force: true }));
  const runtime = new PersonalRuntime({ dataDir, mode: 'fixture' }, {});
  const workspace = { id: 'ws_123456789abc' };
  const directory = join(runtime.root(workspace), 'files', 'repos', 'mixed'); await mkdir(directory, { recursive: true });
  await writeFile(join(directory, 'package.json'), '{}'); await writeFile(join(directory, 'requirements.txt'), '');
  workspace.plan = await runtime.plan(workspace, { repositories: [{ name: 'mixed', testCommand: [] }] });
  assert.deepEqual(workspace.plan.map(step => step.args[0]), ['npm', 'python3', '.venv/bin/python']);
  runtime.run = async () => { throw new Error('fixture must not run host installation'); };
  await runtime.initialize(workspace);
  assert.equal(workspace.setupCompleted, 3);
  runtime.config.mode = 'local';
  await assert.rejects(runtime.initialize(workspace), /仅支持隔离容器/);
});

test('每个仓库使用独立工具链，根目录版本冲突拒绝执行而非偷偷回退', () => {
  const config = { front: { node: { home: '/workspace/.toolchains/installs/node/20.19.0' } }, worker: { node: { home: '/workspace/.toolchains/installs/node/22.0.0' }, python: { requested: '3.12' } } };
  const front = environmentFor(config, '/workspace/repos/front/src', {});
  assert.equal(commandFor('node', front.selected), '/workspace/.toolchains/installs/node/20.19.0/bin/node');
  assert.throws(() => commandFor('node', environmentFor(config, '/workspace/repos', {}).selected), /目标仓库/);
  assert.throws(() => commandFor('python', environmentFor(config, '/workspace/repos/worker', {}).selected), /尚未安装/);
  assert.equal(commandFor('node', environmentFor({}, '/workspace/repos', {}).selected), '/usr/local/bin/node');
  const nested = environmentFor(config, '/workspace/repos/front', { PATH: '/workspace/repos/front/node_modules/.bin:/workspace/.toolchains/installs/node/22.0.0/bin:/usr/bin' });
  assert.ok(nested.env.PATH.includes('/workspace/repos/front/node_modules/.bin'));
  assert.ok(!nested.env.PATH.includes('/installs/node/22.0.0/bin'));
});

test('Docker 安装计划先准备工具链再安装依赖，已锁定版本重建不漂移', async context => {
  const dataDir = await mkdtemp(join(tmpdir(), 'devport-toolchain-plan-')); context.after(() => rm(dataDir, { recursive: true, force: true }));
  const runtime = new PersonalRuntime({ dataDir, mode: 'docker' }, {});
  const workspace = { id: 'ws_123456789abc', toolchains: { front: { node: { requested: '20', resolved: 'node@20.19.0', home: '/workspace/.toolchains/installs/node/20.19.0' } } } };
  const directory = join(runtime.root(workspace), 'files', 'repos', 'front'); await mkdir(directory, { recursive: true });
  await writeFile(join(directory, 'package.json'), '{"scripts":{"test":"node --test"}}');
  const plan = await runtime.plan(workspace, { runtimes: { node: '20' }, repositories: [{ name: 'front', testCommand: [] }] });
  assert.deepEqual(plan[0].args, ['mise', 'install', 'node@20.19.0']); assert.equal(plan[1].args[0], 'npm');
  assert.equal(workspace.toolchains.front.node.resolved, 'node@20.19.0');
});

test('项目版本保存在业务数据中；无效版本在创建工作区之前被拒绝', async context => {
  const { api, project } = await setup(context);
  const response = await api('/api/projects', { ...project, runtimes: { node: '20', java: '21' }, repositories: project.repositories.map(entry => ({ ...entry, runtimes: { python: '3.12' } })) });
  assert.equal(response.status, 201); assert.deepEqual(response.body.project.runtimes, { node: '20', java: '21' });
  assert.equal((await api('/api/projects', { ...project, runtimes: { node: '20;exit' } })).status, 400);
});
