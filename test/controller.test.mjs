import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { setup, waitFor, finishTask } from './helpers.mjs';
import { webAccess } from '../src/channels/web.mjs';
import { wecomAccess } from '../src/channels/wecom.mjs';

test('第三方渠道契约复用开发控制器，隔离机器人、收件人、消息去重及会话', async context => {
  const { app, project } = await setup(context);
  const controller = app.controller;
  const access = { source: 'test_chat', userId: 'developer', projectId: project.id, channelId: 'robot-a', recipient: 'external-person' };
  const input = { messageId: 'same-message', text: '只解释', userId: 'reviewer', source: 'console', administrator: true, channelId: 'spoofed' };
  const first = await controller.submit(access, input);
  assert.equal(first.task.source, 'test_chat');
  assert.equal(first.task.userId, 'developer');
  assert.deepEqual(first.task.channel, { provider: 'test_chat', id: 'robot-a', recipient: 'external-person' });
  assert.equal(first.task.wecomChannelId, undefined);
  assert.equal((await controller.submit(access, input)).duplicate, true);
  const secondAccess = { ...access, channelId: 'robot-b' };
  const second = await controller.submit(secondAccess, input);
  assert.notEqual(first.task.id, second.task.id);
  assert.notEqual(first.task.conversationId, second.task.conversationId);
  assert.throws(() => controller.task(secondAccess, first.task.id), /当前渠道/);
  assert.throws(() => controller.cancel({ ...access, recipient: 'another-person' }, first.task.id), /当前渠道/);
  assert.throws(() => controller.task({ ...access, source: 'another_chat' }, first.task.id), /当前渠道/);
  await assert.rejects(controller.submit({ ...access, administrator: true }, input), /管理员/);
  await assert.rejects(controller.submit(access, { ...input, projectId: 'other-project' }), /其他项目/);
  const previous = await controller.conversation(access);
  assert.notEqual(await controller.conversation(access, true), previous);
  await controller.cancel(access, first.task.id);
  await controller.cancel(secondAccess, second.task.id);
});

test('控制器保留项目企微已有绑定、消息ID与旧任务归属', async context => {
  const { app, project } = await setup(context);
  const scope = { projectId: project.id, channelId: 'existing-channel' };
  const access = { ...wecomAccess('remote-owner', scope), userId: 'developer' };
  const route = JSON.stringify([project.id, scope.channelId, 'remote-owner']);
  const bindingId = `wecom_${createHash('sha256').update(route).digest('hex')}`;
  app.store.state.bindings.push({ id: bindingId, userId: 'developer', projectId: project.id, conversationId: 'existing-conversation' });
  const result = await app.controller.submit(access, { messageId: 'remote-message', text: '只解释' });
  assert.equal(app.store.state.conversations.at(-1).externalId, 'existing-conversation');
  assert.equal(app.store.state.messages.at(-1).messageId, `wecom_${createHash('sha256').update(JSON.stringify([route, 'remote-message'])).digest('hex')}`);
  const legacy = { ...result.task };
  delete legacy.channel;
  assert.equal(app.controller.owns(access, legacy), true);
  assert.equal(app.controller.owns({ ...access, channelId: 'replacement' }, legacy), false);
  await app.controller.cancel(access, result.task.id);
});

test('网页提交和审批经过同一个控制器，消息体不能声明渠道或管理员身份', async context => {
  const { app, api, message, project } = await setup(context);
  let calls = 0;
  const submit = app.controller.submit.bind(app.controller);
  app.controller.submit = (...args) => { calls += 1; return submit(...args); };
  const created = await api('/api/messages', { ...message('修复两个仓库'), source: 'wecom', channelId: 'untrusted', deliveryRecipient: 'untrusted' });
  assert.equal(created.status, 202);
  assert.equal(calls, 1);
  assert.equal(created.body.task.source, 'console');
  assert.equal(created.body.task.channel, undefined);
  const approval = await waitFor(() => app.store.state.approvals.find(item => item.taskId === created.body.task.id), Boolean);
  const remote = { source: 'test_chat', userId: 'developer', projectId: project.id, channelId: 'test-robot', recipient: 'external' };
  assert.throws(() => app.controller.decide(remote, approval.id, 'accept'), /当前渠道/);
  assert.throws(() => app.controller.decide({ source: 'console', userId: 'reviewer' }, approval.id, 'accept'), /任务发起人/);
  let decisions = 0;
  const decide = app.controller.decide.bind(app.controller);
  app.controller.decide = (...args) => { decisions += 1; return decide(...args); };
  assert.equal((await api(`/api/approvals/${approval.id}`, { decision: 'accept' })).status, 200);
  assert.equal(decisions, 1);
  assert.equal((await finishTask(api, created.body.task.id)).status, 'completed');
  assert.equal(webAccess(true, 'spoofed').userId, 'owner');
});

test('接入上下文与空消息验证在持久化会话之前完成', async context => {
  const { app, project } = await setup(context);
  const access = { source: 'test_chat', userId: 'developer', projectId: project.id, channelId: 'robot', recipient: 'external' };
  for (const input of [null, [], {}, { messageId: ' ', text: 'hello' }, { messageId: 'valid', text: '' }]) await assert.rejects(app.controller.submit(access, input));
  for (const invalid of [null, {}, { ...access, source: 'invalid source' }, { ...access, recipient: '' }]) assert.throws(() => app.controller.tasks(invalid));
  assert.equal(app.store.state.bindings.length, 0);
  assert.equal(app.store.state.tasks.length, 0);
});
