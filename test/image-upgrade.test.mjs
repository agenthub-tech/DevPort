import test from 'node:test';
import assert from 'node:assert/strict';
import { PersonalRuntime, parseDockerBuildProgress, describeImageUpgrade } from '../src/personal-runtime.mjs';
import { codingAgent } from '../src/agents/catalog.mjs';

test('Docker 构建进度只提取步骤，不把命令内容带到界面', () => {
  assert.deepEqual(parseDockerBuildProgress('#12 [3/8] RUN npm install secret-value'), { current: 3, total: 8, percent: 25 });
  assert.deepEqual(parseDockerBuildProgress('Step 2/5 : FROM node:22'), { current: 2, total: 5, percent: 20 });
  assert.deepEqual(parseDockerBuildProgress('Step 1/5'), { current: 1, total: 5, percent: 0 });
  assert.equal(parseDockerBuildProgress('#12 [0/8] RUN npm install'), null);
  assert.equal(parseDockerBuildProgress('#7 [internal] load metadata'), null);
  assert.equal(parseDockerBuildProgress('npm install secret-value'), null);
});

test('镜像升级判断比较容器实际镜像 ID，并区分镜像尚未准备', () => {
  const agent = codingAgent('codebuddy-code');
  const current = { id: 'sha256:old', version: '2.189.0' };
  assert.equal(describeImageUpgrade({ agent, container: current, target: { id: 'sha256:old' } }).available, false);
  assert.equal(describeImageUpgrade({ agent, container: current, target: { id: 'sha256:new' } }).available, true);
  assert.deepEqual(describeImageUpgrade({ agent, container: current, target: null }), {
    available: true, prepared: false, currentVersion: '2.189.0', targetVersion: agent.version, reason: '新版本运行镜像尚未准备。',
  });
  assert.equal(describeImageUpgrade({ agent, container: null, target: null }).available, false);
});

test('运行环境升级检查使用期望编码工具镜像，不依赖容器名称或挂载推断', async () => {
  class RuntimeFixture extends PersonalRuntime {
    constructor(container, target, base = { id: 'sha256:base', version: codingAgent('codex').version }) { super({ mode: 'docker', image: 'devport-workspace:test' }, {}); this.container = container; this.target = target; this.base = base; this.requested = ''; }
    async containerImageDetails() { return this.container; }
    async dockerImageDetails(image) { if (image === 'devport-workspace:test') return this.base; this.requested = image; return this.target; }
  }
  const workspace = { container: 'devport-ws_test' };
  const project = { agent: 'codebuddy-code' };
  const oldRuntime = new RuntimeFixture({ id: 'sha256:old', version: '2.189.0' }, { id: 'sha256:current', version: '2.189.0', baseImage: 'sha256:base' });
  const old = await oldRuntime.imageUpgradeStatus(workspace, project);
  assert.equal(old.available, true);
  assert.equal(old.prepared, false);
  assert.equal(oldRuntime.requested, 'devport-workspace:test-codebuddy-code-2.190.0');
  const currentRuntime = new RuntimeFixture({ id: 'sha256:current' }, { id: 'sha256:current', version: '2.190.0', baseImage: 'sha256:base' });
  assert.equal((await currentRuntime.imageUpgradeStatus(workspace, project)).available, false);
  const rebuiltBaseRuntime = new RuntimeFixture({ id: 'sha256:current' }, { id: 'sha256:current', version: '2.190.0', baseImage: 'sha256:old-base' });
  assert.equal((await rebuiltBaseRuntime.imageUpgradeStatus(workspace, project)).prepared, false);
});

test('镜像准备状态在成功和失败时都结束 active，不把构建输出暴露到界面状态', async () => {
  const runtime = new PersonalRuntime({ mode: 'fixture', image: 'devport-workspace:test' }, {});
  let changes = 0;
  runtime.onProgress = () => { changes += 1; };
  await runtime.prepareImage('codebuddy-code');
  const status = runtime.imageBuildStatus();
  assert.equal(changes > 0, true);
  assert.equal(status.active, false);
  assert.equal(status.agentId, 'codebuddy-code');
  assert.equal(status.percent, 100);
  assert.equal('log' in status, false);
  assert.equal('command' in status, false);
});
