import test from 'node:test';
import assert from 'node:assert/strict';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { setup, waitFor, finishTask } from './helpers.mjs';

test('HTTP → queue → App Server protocol → Codex events → resume', async context => {
  const { api, message } = await setup(context);
  const input = message('修复两个仓库');
  const created = await api('/api/messages', input);
  assert.equal(created.status, 202);
  const duplicate = await api('/api/messages', input);
  assert.equal(duplicate.body.duplicate, true);
  assert.equal(duplicate.body.task.id, created.body.task.id);
  const first = await finishTask(api, created.body.task.id);
  assert.equal(first.status, 'completed', first.error);
  assert.equal(first.repositories.length, 0);
  const changes = first.items.find(item => item.type === 'fileChange');
  assert.equal(changes.changes.length, 2);
  assert.ok(changes.changes.every(change => change.diff.startsWith('diff --git')));
  assert.ok(changes.changes.every(change => !change.diff.includes('.test.mjs')));
  const followup = await api('/api/messages', message('只解释上一次修改'));
  const second = await finishTask(api, followup.body.task.id);
  assert.equal(second.status, 'completed', second.error);
  assert.equal(second.threadId, first.threadId);
  assert.equal(second.resumed, true);
  assert.equal(second.repositories.length, 0);
});

test('authentication, membership, path validation and one-shot owner-bound approvals', async context => {
  const { api, app, message } = await setup(context);
  assert.equal((await api('/api/state', undefined, false)).status, 401);
  assert.equal((await api('/api/messages', { ...message('test'), userId: 'stranger' })).status, 403);
  assert.equal((await api('/api/projects', { name: 'bad', allowedUsers: ['developer'], repositories: [{ name: '../escape', url: 'https://github.com/example/repo' }] })).status, 400);
  assert.equal((await api('/api/projects', { name: 'bad', allowedUsers: ['developer'], repositories: [{ name: 'repo', url: 'https://token@example.com/repo' }] })).status, 400);
  const created = await api('/api/messages', message('修复两个仓库'));
  const approval = await waitFor(async () => (await api('/api/state')).body.approvals.find(item => item.taskId === created.body.task.id), Boolean);
  await assert.rejects(app.platform.decide(approval.id, 'accept', 'reviewer'), error => error.status === 403);
  assert.equal((await api(`/api/approvals/${approval.id}`, { decision: 'invalid' })).status, 400);
  assert.equal((await api(`/api/approvals/${approval.id}`, { decision: 'acceptForSession' })).status, 200);
  assert.equal((await api(`/api/approvals/${approval.id}`, { decision: 'accept' })).status, 409);
  assert.equal((await finishTask(api, created.body.task.id)).status, 'completed');
});

test('workspace mutations are serialized; queued and active tasks can be cancelled', async context => {
  const { api, message } = await setup(context);
  const first = await api('/api/messages', message('first'));
  await waitFor(async () => (await api(`/api/tasks/${first.body.task.id}`)).body, task => task.status === 'waiting_approval');
  const second = await api('/api/messages', message('second'));
  assert.equal((await api(`/api/tasks/${second.body.task.id}`)).body.status, 'queued');
  await api(`/api/tasks/${second.body.task.id}/cancel`, {});
  assert.equal((await api(`/api/tasks/${second.body.task.id}`)).body.status, 'cancelled');
  await api(`/api/tasks/${first.body.task.id}/cancel`, {});
  const cancelled = await waitFor(async () => (await api(`/api/tasks/${first.body.task.id}`)).body, task => task.status === 'cancelled');
  assert.equal(cancelled.status, 'cancelled');
  assert.equal((await api('/api/state')).body.approvals[0].status, 'expired');
});

test('expired approvals fail closed and do not modify code', async context => {
  const { api, message } = await setup(context, { approvalTimeout: 100 });
  const created = await api('/api/messages', message('never approved'));
  const finished = await waitFor(async () => (await api(`/api/tasks/${created.body.task.id}`)).body, task => task.status === 'failed');
  assert.match(finished.error, /未获批准/);
  assert.equal((await api('/api/state')).body.approvals[0].status, 'expired');
});

test('completed code and explanation turns never execute platform-side test commands', async context => {
  const { app, api, project, workspace, message } = await setup(context);
  const configured = app.platform.state.projects.find(item => item.id === project.id);
  const command = [process.execPath, '-e', "require('node:fs').writeFileSync('unexpected-test-run', 'ran'); process.exit(1)"];
  for (const repository of configured.repositories) repository.testCommand = [...command];
  await app.platform.persist();
  for (const prompt of ['[fixture:tests-fail]', '只解释']) {
    const created = await api('/api/messages', message(prompt));
    const finished = await finishTask(api, created.body.task.id);
    assert.equal(finished.status, 'completed', finished.error);
    assert.equal(finished.repositories.length, 0);
    for (const repository of configured.repositories) {
      assert.deepEqual(repository.testCommand, command);
      await assert.rejects(stat(join(app.runtime.cwd(workspace), repository.name, 'unexpected-test-run')), { code: 'ENOENT' });
    }
  }
});

test('Codex plan, token usage, native diff, reasoning summary and tool events reach the client intact', async context => {
  const { api, message } = await setup(context);
  const created = await api('/api/messages', message('只解释 [fixture:capabilities]'));
  const task = await finishTask(api, created.body.task.id);
  assert.equal(task.status, 'completed', task.error);
  assert.equal(task.codex.threadName, '协议能力验证');
  assert.deepEqual(task.codex.plan.steps.map(step => step.status), ['completed', 'inProgress']);
  assert.equal(task.codex.tokenUsage.total.totalTokens, 1234);
  assert.match(task.codex.turnDiff, /^diff --git/);
  assert.ok(task.codex.notices.some(notice => notice.level === 'warning'));
  for (const type of ['reasoning', 'mcpToolCall', 'webSearch']) assert.ok(task.items.some(item => item.type === type), type);
  assert.equal(task.items.find(item => item.type === 'reasoning').text, '已确认事件结构。');
  assert.ok(!JSON.stringify(task).includes('PRIVATE REASONING'));
});

test('Codex user input requests wait for submitted answers and do not persist secret answers', async context => {
  const { api, message } = await setup(context);
  const created = await api('/api/messages', message('只解释 [fixture:user-input]'));
  const approval = await waitFor(async () => (await api('/api/state')).body.approvals.find(item => item.taskId === created.body.task.id), item => item?.kind === 'item/tool/requestUserInput');
  assert.equal(approval.details.questions[0].id, 'choice');
  assert.equal((await api(`/api/approvals/${approval.id}`, { decision: 'submit', answers: { choice: ['不存在'] } })).status, 400);
  assert.equal((await api(`/api/approvals/${approval.id}`, { decision: 'submit', answers: { choice: ['继续'] } })).status, 200);
  const task = await finishTask(api, created.body.task.id);
  assert.equal(task.status, 'completed', task.error);
  assert.ok(task.items.some(item => item.type === 'agentMessage' && item.text === '收到回答：继续'));
  assert.equal((await api('/api/state')).body.approvals.find(item => item.id === approval.id).answers, undefined);
});

test('hung model turns time out and release the workspace queue', async context => {
  const { api, message, config } = await setup(context, { taskTimeout: 1500 });
  const created = await api('/api/messages', message('[fixture:hang]'));
  const finished = await finishTask(api, created.body.task.id);
  assert.equal(finished.status, 'timed_out');
  assert.match(finished.error, /时限/);
  config.taskTimeout = 10000;
  const next = await api('/api/messages', message('修复两个仓库'));
  assert.equal((await finishTask(api, next.body.task.id)).status, 'completed');
});
