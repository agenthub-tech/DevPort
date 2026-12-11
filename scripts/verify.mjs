import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { readConfig, loadEnv, redact } from '../src/config.mjs';
import { startServer } from '../src/server.mjs';
import { execute } from '../src/process.mjs';
import { seedRepositories, samplePrompt } from './sample.mjs';

await loadEnv();
const mode = process.argv[process.argv.indexOf('--mode') + 1];
if (!['fixture', 'local', 'docker'].includes(mode)) throw new Error('请指定 --mode fixture|local|docker');
const dataDir = resolve('.data', 'verifications', `${new Date().toISOString().replaceAll(':', '-')}-${mode}`);
const config = await readConfig({ storage: 'json', mode, dataDir, port: 0, allowLocal: true, allowLocalRepos: true, wecomBotId: '', wecomBotSecret: '' });
const report = { startedAt: new Date().toISOString(), mode, realCodex: mode !== 'fixture', realContainer: mode === 'docker', realWecom: false, status: 'running', checks: [] };
let app;
let workspace;
try {
  app = await startServer(config);
  console.log(`验证入口: ${app.url}\n令牌文件: ${join(dataDir, 'admin-token')}\n执行模式: ${mode}`);
  const request = async (path, input) => {
    const response = await fetch(`${app.url}${path}`, { method: input === undefined ? 'GET' : 'POST', headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json' }, ...(input === undefined ? {} : { body: JSON.stringify(input) }) });
    const result = await response.json();
    assert.ok(response.ok, result.error);
    return result;
  };
  const created = await request('/api/projects', { name: `双仓库端到端验证 · ${mode}`, allowedUsers: ['developer'], repositories: await seedRepositories(join(dataDir, 'samples')) });
  workspace = created.workspace;
  assert.equal(workspace.status, 'ready', workspace.error);
  report.checks.push('两个仓库已拉取到独立工作区');
  const baselineHeads = {};
  for (const repository of created.project.repositories) {
    baselineHeads[repository.name] = (await app.runtime.run(workspace, 'git', ['rev-parse', 'HEAD'], { cwd: join(app.runtime.cwd(workspace), repository.name) })).stdout.trim();
    await assert.rejects(app.runtime.run(workspace, 'node', ['--test'], { cwd: join(app.runtime.cwd(workspace), repository.name) }));
  }
  report.checks.push('修复前两个仓库的原始测试均失败');
  const message = { messageId: randomUUID(), userId: 'developer', projectId: created.project.id, conversationId: 'e2e-conversation', text: samplePrompt };
  const first = await request('/api/messages', message);
  const duplicate = await request('/api/messages', message);
  assert.equal(duplicate.task.id, first.task.id);
  assert.equal(duplicate.duplicate, true);
  report.checks.push('重复消息未创建重复任务');
  const waitTask = async taskId => {
    const deadline = Date.now() + config.taskTimeout + 30000;
    const shown = new Set();
    while (Date.now() < deadline) {
      const state = await request('/api/state');
      const task = state.tasks.find(item => item.id === taskId);
      if (!shown.has(task.status)) { console.log(`${taskId}: ${task.status}`); shown.add(task.status); }
      for (const approval of state.approvals.filter(item => item.taskId === taskId && item.status === 'pending')) {
        if (mode === 'fixture') await request(`/api/approvals/${approval.id}`, { decision: 'accept' });
        else if (!shown.has(approval.id)) { console.log(`需要人工审批 ${approval.id}：${JSON.stringify(approval.details)}\n请打开验证入口操作；不会自动批准真实命令。`); shown.add(approval.id); }
      }
      if (!['queued', 'running', 'waiting_approval', 'cancelling'].includes(task.status)) return task;
      await new Promise(resolve => setTimeout(resolve, mode === 'fixture' ? 50 : 1000));
    }
    throw new Error('等待任务超时');
  };
  const firstTask = await waitTask(first.task.id);
  report.firstTask = firstTask;
  assert.equal(firstTask.status, 'completed', firstTask.error || '任务未完成');
  assert.equal(firstTask.repositories.length, 2);
  report.verificationTests = [];
  for (const repository of firstTask.repositories) {
    assert.equal(repository.test.status, 'not_run');
    assert.ok(repository.diff.includes('diff --git'));
    assert.equal(repository.head, baselineHeads[repository.name], 'Agent 不应产生提交');
    assert.deepEqual(repository.changedFiles, [repository.name === 'frontend' ? 'format-total.mjs' : 'calculator.mjs'], '只能修改实现，不能修改原始测试或新增无关文件');
    const test = await app.runtime.run(workspace, 'node', ['--test'], { cwd: join(app.runtime.cwd(workspace), repository.name) });
    report.verificationTests.push({ repository: repository.name, output: test.stdout + test.stderr, status: 'passed' });
  }
  report.checks.push('Agent 修改两个仓库；平台仅采集 Diff，验收脚本显式重跑原始测试全部通过');
  const followup = await request('/api/messages', { ...message, messageId: randomUUID(), text: '只解释上一次修改，指出两个修改文件的名称和为什么要改。不再改代码，不提交或推送，也不要创建子代理。' });
  const secondTask = await waitTask(followup.task.id);
  report.secondTask = secondTask;
  assert.equal(secondTask.status, 'completed', secondTask.error);
  assert.equal(secondTask.threadId, firstTask.threadId);
  assert.equal(secondTask.resumed, true);
  assert.deepEqual(secondTask.repositories.map(repository => repository.diff), firstTask.repositories.map(repository => repository.diff));
  report.checks.push('新 App Server 进程恢复同一 Thread，第二轮未产生额外修改');
  report.status = 'passed';
} catch (error) {
  report.status = 'failed';
  report.error = redact(config, error.message);
  process.exitCode = 1;
} finally {
  await app?.close();
  if (mode === 'docker' && workspace) {
    try { await execute('docker', ['rm', '--force', workspace.container]); } catch (error) { report.cleanupError = redact(config, error.message); }
  }
  report.finishedAt = new Date().toISOString();
  await writeFile(join(dataDir, 'report.json'), redact(config, JSON.stringify(report, null, 2)), { mode: 0o600 });
  console.log(`${report.status.toUpperCase()}: ${report.checks.length} 项检查\n报告: ${join(dataDir, 'report.json')}`);
  if (report.error) console.error(report.error);
  if (report.status === 'passed') console.log(mode === 'fixture' ? '仅确定性模拟闭环通过；未验证真实模型、Docker 或企微。' : `真实 Codex ${mode === 'docker' ? '容器' : '宿主机'}闭环通过；未验证真实企微。`);
}
