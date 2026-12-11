import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loadEnv, readConfig, redact } from '../src/config.mjs';
import { Runtime } from '../src/runtime.mjs';
import { execute } from '../src/process.mjs';
import { validWecomUserId } from '../src/wecom-user-id.mjs';
import { seedRepositories, samplePrompt } from './sample.mjs';

const userId = process.argv[2];
assert.ok(validWecomUserId(userId), '请传入明确授权的企微 userid，不要传入 Bot ID 或 Secret');
await loadEnv();
const config = await readConfig();
const runtime = new Runtime(config);
const report = { startedAt: new Date().toISOString(), mode: 'wecom-task', realCodex: true, realContainer: true, realWecom: true, status: 'running', checks: [] };
const directory = join(config.dataDir, 'verifications', `${report.startedAt.replaceAll(':', '-')}-wecom-task`);
await mkdir(directory, { recursive: true, mode: 0o700 });
const save = () => writeFile(join(directory, 'report.json'), redact(config, JSON.stringify(report, null, 2)), { mode: 0o600 });
const request = async (path, input) => {
  const response = await fetch(`http://${config.host === '::1' ? '[::1]' : config.host}:${config.port}${path}`, {
    method: input === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json' },
    ...(input === undefined ? {} : { body: JSON.stringify(input) }),
    signal: AbortSignal.timeout(180000),
  });
  const result = await response.json();
  assert.ok(response.ok, result.error || `HTTP ${response.status}`);
  return result;
};
try {
  const initial = await request('/api/state');
  assert.equal(initial.runtime.mode, 'docker');
  assert.equal(initial.runtime.wecomStatus, 'authenticated');
  assert.equal(initial.runtime.modelKeyConfigured, true);
  report.checks.push('真实平台以 Docker 模式运行，企微已认证且模型密钥已加载');
  const created = await request('/api/projects', {
    name: '企微真实端到端验证 · 双仓库',
    allowedUsers: [userId],
    repositories: await seedRepositories(join(directory, 'samples')),
  });
  assert.equal(created.workspace.status, 'ready', created.workspace.error);
  report.projectId = created.project.id;
  report.workspaceId = created.workspace.id;
  report.container = created.workspace.container;
  const inspected = JSON.parse((await execute('docker', ['inspect', report.container])).stdout)[0];
  assert.equal(inspected.State.Running, true);
  const baselineHeads = {};
  for (const repository of created.project.repositories) {
    const cwd = join(runtime.cwd(created.workspace), repository.name);
    baselineHeads[repository.name] = (await runtime.run(created.workspace, 'git', ['rev-parse', 'HEAD'], { cwd })).stdout.trim();
    const baseline = await runtime.run(created.workspace, 'node', ['--test'], { cwd, acceptCodes: [0, 1] });
    assert.equal(baseline.code, 1);
    assert.match(baseline.stdout, /# tests 2\b/);
    assert.match(baseline.stdout, /# fail [1-9]\d*\b/);
  }
  report.checks.push('仅授权指定 userid；真实容器已克隆双仓库，原始测试均失败');
  report.status = 'waiting_message';
  await save();
  console.log(`企微测试项目：${created.project.id}\n请在机器人单聊依次发送：\n/use ${created.project.id}\n${samplePrompt}\n报告：${join(directory, 'report.json')}\n不会使用 /api/messages 伪造入站消息，也不会自动批准命令。`);
  const deadline = Date.now() + 15 * 60 * 1000;
  const shown = new Set();
  let verified = false;
  while (Date.now() < deadline) {
    const state = await request('/api/state');
    const task = state.tasks.find(item => item.projectId === report.projectId && item.userId === userId && item.source === 'wecom');
    if (task) {
      report.task = task;
      if (!shown.has(task.status)) { console.log(`${task.id}: ${task.status}`); shown.add(task.status); }
      if (task.status === 'waiting_approval') {
        const approval = state.approvals.find(item => item.taskId === task.id && item.status === 'pending');
        if (approval && !shown.has(approval.id)) { console.log(`请由任务发起人在企微单次审批：/approve ${approval.id}`); shown.add(approval.id); }
      }
      if (!['queued', 'running', 'waiting_approval', 'cancelling'].includes(task.status)) {
        assert.equal(task.status, 'completed', task.error || task.status);
        assert.ok(state.messages.some(message => message.taskId === task.id && message.source === 'wecom' && message.userId === userId));
        assert.equal(task.repositories.length, 2);
        for (const repository of task.repositories) {
          assert.equal(repository.test.status, 'not_run');
          assert.equal(repository.head, baselineHeads[repository.name]);
          assert.deepEqual(repository.changedFiles, [repository.name === 'frontend' ? 'format-total.mjs' : 'calculator.mjs']);
          assert.ok(repository.diff.includes('diff --git'));
        }
        if (task.deliveryError) throw new Error(`企微结果发送失败：${task.deliveryError}`);
        if (task.wecomDelivery?.status === 'completed' && task.wecomDelivery.sentAt) {
          assert.equal(task.wecomDelivery.errcode, 0);
          assert.ok(task.wecomDelivery.requestId);
          report.verificationTests = [];
          for (const repository of task.repositories) {
            const test = await runtime.run(created.workspace, 'node', ['--test'], { cwd: join(runtime.cwd(created.workspace), repository.name) });
            report.verificationTests.push({ repository: repository.name, output: test.stdout + test.stderr, status: 'passed' });
          }
          report.checks.push('从真实企微收到已授权成员的任务消息，非 HTTP 模拟输入');
          report.checks.push('容器内真实 Codex 仅修复两处实现，验收脚本显式重跑原始测试全通过，未改测试或提交代码');
          report.checks.push('采集逐仓库 Diff，企微结果主动推送已获成功回执');
          verified = true;
          break;
        }
      }
    }
    await new Promise(resolve => setTimeout(resolve, 2000));
  }
  assert.ok(verified, '等待真实企微任务或结果回执超时；项目与容器保留供排查');
  report.status = 'passed';
} catch (error) {
  report.status = 'failed';
  report.error = redact(config, error.message);
  process.exitCode = 1;
} finally {
  report.finishedAt = new Date().toISOString();
  await save();
  console.log(`${report.status.toUpperCase()}: ${report.checks.length} 项真实企微开发闭环检查\n报告：${join(directory, 'report.json')}`);
  if (report.error) console.error(report.error);
  if (report.status === 'passed') console.log('真实企微 → 容器 → Codex → 测试 / Diff → 企微结果回执已通过；项目和容器保留供继续使用。');
}
