import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setup, waitFor, finishTask } from './helpers.mjs';

test('Codex 能力目录透传模型、技能、MCP、账号、配置与最近线程', async context => {
  const { api, project } = await setup(context);
  const response = await api(`/api/projects/${project.id}/codex/catalog`);
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.models.map(model => model.model), ['fixture-default', 'fixture-deep']);
  assert.equal(response.body.models[0].supportedReasoningEfforts.length, 2);
  assert.equal(response.body.skills[0].name, 'fixture-skill');
  assert.equal(response.body.mcpServers[0].toolCount, 1);
  assert.equal(response.body.account.type, 'apiKey');
  assert.equal(response.body.config.modelProvider, 'fixture');
  assert.equal(response.body.threads.length, 1);
  assert.deepEqual(response.body.errors, {});
});

test('单轮模型与推理强度覆盖会传到 App Server，不修改项目连接', async context => {
  const { api, project, message } = await setup(context);
  const created = await api('/api/messages', { ...message('[fixture:connection] 只解释'), codex: { model: 'fixture-deep', effort: 'high' } });
  const task = await finishTask(api, created.body.task.id);
  assert.equal(task.status, 'completed', task.error);
  assert.deepEqual(task.codexOptions, { model: 'fixture-deep', effort: 'high' });
  const connection = JSON.parse(task.items.find(item => item.type === 'agentMessage').text);
  assert.equal(connection.model, 'fixture-deep');
  assert.equal(connection.effort, 'high');
  assert.equal((await api('/api/state')).body.projects.find(item => item.id === project.id).modelConnectionId, null);
});

test('开发指令允许 Git 操作，并在已有 Codex 线程续聊时刷新', async context => {
  const { app, api, workspace, message } = await setup(context);
  const firstCreated = await api('/api/messages', message('[fixture:connection] 只解释'));
  const first = await finishTask(api, firstCreated.body.task.id);
  const initial = JSON.parse(first.items.find(item => item.type === 'agentMessage').text);
  assert.match(initial.developerInstructions, /You may commit, push, deploy/);
  assert.doesNotMatch(initial.developerInstructions, /Do not commit/);

  const filename = join(app.runtime.root(workspace), 'codex', `${first.threadId}.json`);
  const thread = JSON.parse(await readFile(filename, 'utf8'));
  thread.developerInstructions = 'Old Git restriction';
  await writeFile(filename, JSON.stringify(thread));

  const continued = await api('/api/messages', message('[fixture:connection] 只解释续接'));
  const second = await finishTask(api, continued.body.task.id);
  assert.equal(second.threadId, first.threadId);
  assert.equal(second.resumed, true);
  const refreshed = JSON.parse(second.items.find(item => item.type === 'agentMessage').text);
  assert.match(refreshed.developerInstructions, /You may commit, push, deploy/);
  assert.doesNotMatch(refreshed.developerInstructions, /Old Git restriction/);
});

test('线程重命名、归档、恢复、删除与新线程创建遵守 Codex 原生状态', async context => {
  const { api, message } = await setup(context);
  const created = await api('/api/messages', message('只解释'));
  const first = await finishTask(api, created.body.task.id);

  const renamed = await api(`/api/tasks/${first.id}/codex/thread`, { action: 'rename', name: '线程集成验证' });
  assert.equal(renamed.status, 200);
  let detail = (await api(`/api/tasks/${first.id}`)).body;
  assert.equal(detail.thread.name, '线程集成验证');
  assert.equal(detail.codex.threadName, '线程集成验证');

  assert.equal((await api(`/api/tasks/${first.id}/codex/thread`, { action: 'archive' })).status, 200);
  detail = (await api(`/api/tasks/${first.id}`)).body;
  assert.equal(detail.thread.archived, true);
  const blocked = await api('/api/messages', message('归档后不应发送'));
  assert.equal(blocked.status, 409);
  assert.match(blocked.body.error, /已归档/);

  assert.equal((await api(`/api/tasks/${first.id}/codex/thread`, { action: 'unarchive' })).status, 200);
  const continued = await api('/api/messages', message('恢复后继续'));
  assert.equal(continued.status, 202);
  const second = await finishTask(api, continued.body.task.id);
  assert.equal(second.threadId, first.threadId);
  assert.equal(second.resumed, true);

  assert.equal((await api(`/api/tasks/${second.id}/codex/thread`, { action: 'delete', confirmed: true })).status, 200);
  detail = (await api(`/api/tasks/${second.id}`)).body;
  assert.ok(detail.thread.deletedAt);

  const fresh = await api('/api/messages', message('删除后开启新线程'));
  assert.equal(fresh.status, 202);
  const third = await finishTask(api, fresh.body.task.id);
  assert.notEqual(third.threadId, second.threadId);
  detail = (await api(`/api/tasks/${third.id}`)).body;
  assert.equal(detail.thread.deletedAt, null);
  assert.equal(detail.thread.id, third.threadId);
});

test('复制线程保留模型连接版本、名称并从副本继续会话', async context => {
  const { app, api, project, message } = await setup(context);
  const connection = (await api('/api/model-connections', { name: 'Fork fixture', model: 'fixture-model', baseUrl: 'https://example.invalid/v1', apiKey: 'test-fork-private-key' })).body;
  assert.equal((await api(`/api/projects/${project.id}/model-connection`, { modelConnectionId: connection.id, previousId: null })).status, 200);

  const created = await api('/api/messages', message('只解释'));
  const source = await finishTask(api, created.body.task.id);
  await api(`/api/tasks/${source.id}/codex/thread`, { action: 'rename', name: '待复制线程' });
  const forked = await api(`/api/tasks/${source.id}/codex/thread`, { action: 'fork' });
  assert.equal(forked.status, 200);
  assert.ok(forked.body.continuationId);
  assert.notEqual(forked.body.threadId, source.threadId);

  const conversation = app.platform.state.conversations.find(item => item.externalId === forked.body.continuationId);
  assert.equal(conversation.connectionVersion, `${connection.id}:1`);
  assert.equal(conversation.threadName, '待复制线程');
  assert.ok(conversation.agentVersion);

  const followup = await api('/api/messages', { ...message('只解释副本'), conversationId: forked.body.continuationId });
  const resumed = await finishTask(api, followup.body.task.id);
  assert.equal(resumed.status, 'completed', resumed.error);
  assert.equal(resumed.resumed, true);
  assert.equal(resumed.threadId, forked.body.threadId);
  const detail = (await api(`/api/tasks/${resumed.id}`)).body;
  assert.equal(detail.thread.forkedFromThreadId, source.threadId);
  assert.equal(detail.thread.name, '待复制线程');
});

test('企微来源的已结束 Codex 对话也可以创建独立分支', async context => {
  const { app, api, message } = await setup(context);
  const received = await app.platform.receive(message('只解释企微分支'), 'wecom');
  const source = await finishTask(api, received.task.id);
  assert.equal(source.source, 'wecom');
  assert.ok(source.threadId);

  const forked = await api(`/api/tasks/${source.id}/codex/thread`, { action: 'fork' });
  assert.equal(forked.status, 200);
  assert.ok(forked.body.continuationId);
  assert.notEqual(forked.body.threadId, source.threadId);
  assert.equal(forked.body.forkedFromThreadId, source.threadId);
  assert.match(forked.body.continuationId, /^wecom-fork-/);

  const conversation = app.platform.state.conversations.find(item => item.externalId === forked.body.continuationId);
  assert.equal(conversation.source, 'wecom');
  assert.equal(conversation.threadId, forked.body.threadId);
  assert.equal(conversation.forkedFromThreadId, source.threadId);

  const followup = await app.platform.receive({ ...message('只在企微分支继续'), conversationId: forked.body.continuationId }, 'wecom', { recipient: 'developer' });
  const resumed = await finishTask(api, followup.task.id);
  assert.equal(resumed.status, 'completed', resumed.error);
  assert.equal(resumed.threadId, forked.body.threadId);
});

test('读取原生历史与压缩上下文会等待 Codex 完成对应操作', async context => {
  const { api, message } = await setup(context);
  const created = await api('/api/messages', message('只解释'));
  const task = await finishTask(api, created.body.task.id);

  const read = await api(`/api/tasks/${task.id}/codex/thread`, { action: 'read' });
  assert.equal(read.status, 200);
  assert.equal(read.body.thread.id, task.threadId);
  assert.equal(read.body.turns[0].status, 'completed');

  const compact = await api(`/api/tasks/${task.id}/codex/thread`, { action: 'compact' });
  assert.equal(compact.status, 200);
  assert.equal(compact.body.started, true);
  assert.equal(compact.body.completed, true);
});

test('Codex 原生目标可读取、保存和清除，非法状态不会发往 App Server', async context => {
  const { api, message } = await setup(context);
  const created = await api('/api/messages', message('只解释'));
  const task = await finishTask(api, created.body.task.id);

  const empty = await api(`/api/tasks/${task.id}/codex/thread`, { action: 'goal-get' });
  assert.equal(empty.status, 200);
  assert.equal(empty.body.goal, null);

  const saved = await api(`/api/tasks/${task.id}/codex/thread`, { action: 'goal-set', objective: '完成账号模块迁移', status: 'paused', tokenBudget: 12000 });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.goal.objective, '完成账号模块迁移');
  assert.equal(saved.body.goal.status, 'paused');
  assert.equal(saved.body.goal.tokenBudget, 12000);

  const current = await api(`/api/tasks/${task.id}/codex/thread`, { action: 'goal-get' });
  assert.equal(current.body.goal.objective, '完成账号模块迁移');
  assert.equal((await api(`/api/tasks/${task.id}/codex/thread`, { action: 'goal-set', objective: '预算无效', tokenBudget: 0 })).status, 400);
  assert.equal((await api(`/api/tasks/${task.id}/codex/thread`, { action: 'goal-set', objective: '状态无效', status: 'unknown' })).status, 400);

  assert.equal((await api(`/api/tasks/${task.id}/codex/thread`, { action: 'goal-clear' })).status, 200);
  assert.equal((await api(`/api/tasks/${task.id}/codex/thread`, { action: 'goal-get' })).body.goal, null);
});

test('分页线程使用原生 revert 回退最近轮次，DevPort 审计记录保留并从剩余上下文续聊', async context => {
  const { api, message } = await setup(context);
  const firstCreated = await api('/api/messages', message('只解释第一轮'));
  const first = await finishTask(api, firstCreated.body.task.id);
  const secondCreated = await api('/api/messages', message('只解释第二轮'));
  const second = await finishTask(api, secondCreated.body.task.id);
  assert.equal(second.threadId, first.threadId);

  const before = await api(`/api/tasks/${second.id}/codex/thread`, { action: 'read' });
  assert.equal(before.body.turns.length, 2);
  const reverted = await api(`/api/tasks/${second.id}/codex/thread`, { action: 'revert' });
  assert.equal(reverted.status, 200);
  assert.equal(reverted.body.reverted, true);
  assert.equal(reverted.body.historyMode, 'paginated');
  assert.equal(reverted.body.beforeTurnId, second.turnId);

  const detail = (await api(`/api/tasks/${second.id}`)).body;
  assert.ok(detail.thread.revertedAt);
  const after = await api(`/api/tasks/${second.id}/codex/thread`, { action: 'read' });
  assert.equal(after.body.turns.length, 1);
  assert.equal(after.body.turns[0].id, first.turnId);

  const continued = await api('/api/messages', message('只解释回退后继续'));
  const third = await finishTask(api, continued.body.task.id);
  assert.equal(third.threadId, first.threadId);
  assert.equal(third.resumed, true);
  assert.equal((await api(`/api/tasks/${third.id}/codex/thread`, { action: 'read' })).body.turns.length, 2);
});

test('按项目权限搜索 Codex 原生线程并返回摘要', async context => {
  const { api, message } = await setup(context);
  const created = await api('/api/messages', message('只解释'));
  const task = await finishTask(api, created.body.task.id);
  await api(`/api/tasks/${task.id}/codex/thread`, { action: 'rename', name: '支付链路原生线程' });

  const found = await api(`/api/projects/${task.projectId}/codex/threads?search=${encodeURIComponent('支付链路')}`);
  assert.equal(found.status, 200);
  assert.equal(found.body.threads.length, 1);
  assert.equal(found.body.threads[0].id, task.threadId);
  assert.equal(found.body.threads[0].name, '支付链路原生线程');
  assert.equal(found.body.threads[0].historyMode, 'paginated');
  assert.match(found.body.threads[0].snippet, /协议测试线程/);
  assert.equal((await api(`/api/projects/${task.projectId}/codex/threads`)).status, 400);
});

test('Codex 原生队列可追加、读取、编辑、排序、删除并从队列启动轮次', async context => {
  const { api, message } = await setup(context);
  const created = await api('/api/messages', message('只解释'));
  const task = await finishTask(api, created.body.task.id);

  const first = await api(`/api/tasks/${task.id}/codex/thread`, { action: 'queue-add', text: '第一条原生队列消息' });
  assert.equal(first.status, 200);
  assert.equal(first.body.item.text, '第一条原生队列消息');
  const second = await api(`/api/tasks/${task.id}/codex/thread`, { action: 'queue-add', text: '第二条原生队列消息' });
  assert.equal(second.status, 200);

  let queue = await api(`/api/tasks/${task.id}/codex/thread`, { action: 'queue-list' });
  assert.equal(queue.status, 200);
  assert.deepEqual(queue.body.items.map(item => item.text), ['第一条原生队列消息', '第二条原生队列消息']);
  assert.equal(queue.body.nextCursor, null);

  const updated = await api(`/api/tasks/${task.id}/codex/thread`, { action: 'queue-update', queuedSubmissionId: first.body.item.id, text: '队列启动 只解释' });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.item.text, '队列启动 只解释');
  assert.equal((await api(`/api/tasks/${task.id}/codex/thread`, { action: 'queue-reorder', queuedSubmissionIds: [second.body.item.id, first.body.item.id] })).status, 200);
  queue = await api(`/api/tasks/${task.id}/codex/thread`, { action: 'queue-list' });
  assert.deepEqual(queue.body.items.map(item => item.id), [second.body.item.id, first.body.item.id]);
  assert.equal((await api(`/api/tasks/${task.id}/codex/thread`, { action: 'queue-delete', queuedSubmissionId: second.body.item.id })).body.deleted, true);
  assert.deepEqual((await api(`/api/tasks/${task.id}/codex/thread`, { action: 'queue-list' })).body.items.map(item => item.id), [first.body.item.id]);

  const started = await api(`/api/tasks/${task.id}/codex/thread`, { action: 'queue-start', queuedSubmissionId: first.body.item.id });
  assert.equal(started.status, 200);
  assert.equal(started.body.task.operation, 'queue');
  assert.equal(started.body.task.threadId, task.threadId);
  const queuedTask = await finishTask(api, started.body.task.id);
  assert.equal(queuedTask.status, 'completed', queuedTask.error);
  assert.equal(queuedTask.threadId, task.threadId);
  assert.equal(queuedTask.resumed, true);
  assert.equal(queuedTask.operation, 'queue');
  assert.deepEqual((await api(`/api/tasks/${task.id}/codex/thread`, { action: 'queue-list' })).body.items, []);
  assert.equal((await api(`/api/tasks/${task.id}/codex/thread`, { action: 'queue-start', queuedSubmissionId: 'missing' })).status, 404);
});

test('线程运行中复用当前 App Server 连接管理原生队列', async context => {
  const { api, message } = await setup(context);
  const created = await api('/api/messages', message('[fixture:stream] 只解释'));
  const running = await waitFor(async () => (await api(`/api/tasks/${created.body.task.id}`)).body, task => task.status === 'running' && Boolean(task.turnId));
  const added = await api(`/api/tasks/${running.id}/codex/thread`, { action: 'queue-add', text: '运行中追加的队列项' });
  assert.equal(added.status, 200);
  const listed = await api(`/api/tasks/${running.id}/codex/thread`, { action: 'queue-list' });
  assert.equal(listed.status, 200);
  assert.deepEqual(listed.body.items.map(item => item.text), ['运行中追加的队列项']);
  assert.equal((await api(`/api/tasks/${running.id}/codex/thread`, { action: 'queue-delete', queuedSubmissionId: added.body.item.id })).body.deleted, true);
  assert.deepEqual((await api(`/api/tasks/${running.id}/codex/thread`, { action: 'queue-list' })).body.items, []);
  const task = await finishTask(api, running.id);
  assert.equal(task.status, 'completed', task.error);
});

test('线程运行中可读取、暂停和清除原生目标，不打断当前轮次', async context => {
  const { api, message } = await setup(context);
  const created = await api('/api/messages', message('[fixture:stream] 只解释'));
  const running = await waitFor(async () => (await api(`/api/tasks/${created.body.task.id}`)).body, task => task.status === 'running' && Boolean(task.turnId));

  assert.equal((await api(`/api/tasks/${running.id}/codex/thread`, { action: 'goal-get' })).status, 200);
  const saved = await api(`/api/tasks/${running.id}/codex/thread`, { action: 'goal-set', objective: '运行中设置目标', status: 'active' });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.goal.status, 'active');
  const paused = await api(`/api/tasks/${running.id}/codex/thread`, { action: 'goal-set', objective: '运行中设置目标', status: 'paused' });
  assert.equal(paused.status, 200);
  assert.equal(paused.body.goal.status, 'paused');
  assert.equal((await api(`/api/tasks/${running.id}/codex/thread`, { action: 'goal-clear' })).status, 200);

  const task = await finishTask(api, running.id);
  assert.equal(task.status, 'completed', task.error);
});

test('运行中追加指令只保留 Codex 原生用户消息，结束后拒绝继续追加', async context => {
  const { api, message } = await setup(context);
  const created = await api('/api/messages', message('[fixture:stream] 只解释'));
  await waitFor(async () => (await api(`/api/tasks/${created.body.task.id}`)).body, task => task.status === 'running' && Boolean(task.turnId));
  const steer = await api(`/api/tasks/${created.body.task.id}/codex/steer`, { text: '先保留现有边界' });
  assert.equal(steer.status, 200);
  const task = await finishTask(api, created.body.task.id);
  assert.equal(task.status, 'completed', task.error);
  const messages = task.items.filter(item => item.type === 'userMessage' && item.text === '先保留现有边界');
  assert.equal(messages.length, 1);
  assert.ok(task.items.some(item => item.type === 'agentMessage' && item.text.includes('先保留现有边界')));
  assert.equal((await api(`/api/tasks/${task.id}/codex/steer`, { text: '已经结束' })).status, 409);
});

test('跳过 Codex 用户提问会返回空答案并让当前轮次继续', async context => {
  const { api, message } = await setup(context);
  const created = await api('/api/messages', message('[fixture:user-input] 需要确认'));
  const approval = await waitFor(async () => (await api('/api/state')).body.approvals.find(item => item.taskId === created.body.task.id), Boolean);
  assert.equal((await api(`/api/approvals/${approval.id}`, { decision: 'decline' })).status, 200);
  const task = await finishTask(api, created.body.task.id);
  assert.equal(task.status, 'completed', task.error);
  assert.ok(task.items.some(item => item.type === 'agentMessage' && item.text === '收到回答：未回答'));
  assert.equal((await api('/api/state')).body.approvals.find(item => item.id === approval.id).status, 'declined');
});

test('代码审查通过 App Server 创建任务并展示原生审查事件', async context => {
  const { api, message } = await setup(context);
  const created = await api('/api/messages', message('只解释'));
  const source = await finishTask(api, created.body.task.id);
  const response = await api(`/api/tasks/${source.id}/codex/review`, { target: { type: 'custom', instructions: '重点检查空值和并发边界' } });
  assert.equal(response.status, 202);
  const review = await finishTask(api, response.body.id);
  assert.equal(review.status, 'completed', review.error);
  assert.equal(review.operation, 'review');
  assert.match(review.text, /空值和并发边界/);
  assert.ok(review.items.some(item => item.type === 'enteredReviewMode'));
  assert.ok(review.items.some(item => item.type === 'exitedReviewMode'));
});
