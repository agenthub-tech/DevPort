import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { bindWecomClientEvents, WecomGateway, wecomClientOptions } from '../src/wecom.mjs';
import { setup, waitFor } from './helpers.mjs';

function frame(text, options = {}) {
  return {
    headers: { req_id: randomUUID() },
    body: {
      msgid: options.msgid || randomUUID(), aibotid: 'test-bot', chattype: 'single',
      from: { userid: options.userId || 'developer' }, msgtype: 'text', text: { content: text },
    },
  };
}

function fakeClient(replies, messages, { fail = false } = {}) {
  return {
    reply: async (input, body) => {
      if (fail) throw { errcode: 40014, errmsg: 'ack rejected' };
      replies.push({ frame: input, ...body.stream });
      return { errcode: 0, headers: { req_id: randomUUID() } };
    },
    sendMessage: async (userId, body) => {
      if (fail) throw { errcode: 40014, errmsg: 'ack rejected' };
      messages.push({ userId, body });
      return { errcode: 0, headers: { req_id: randomUUID() } };
    },
    disconnect() {},
  };
}

async function connect(context, options = {}) {
  const environment = await setup(context);
  const replies = [];
  const messages = [];
  const client = fakeClient(replies, messages, options);
  const gateway = new WecomGateway(client, environment.app.platform, environment.app.url);
  context.after(() => gateway.close());
  await gateway.handle(frame('/use ' + environment.project.id));
  return { ...environment, gateway, replies, messages, client };
}

test('WeCom streams native Codex progress and final text in one bubble without task acknowledgement noise', async context => {
  const { app, api, gateway, replies, messages } = await connect(context);
  await gateway.handle(frame('/whoami', { userId: 'stranger' }));
  assert.match(replies.at(-1).content, /userid：stranger/);
  assert.ok(app.store.state.bindings.every(binding => binding.userId === 'developer'));

  const input = frame('修复两个仓库 [fixture:stream]');
  await gateway.handle(input);
  const initial = replies.at(-1);
  assert.equal(initial.content, '');
  assert.equal(initial.finish, false);
  const beforeDuplicate = app.store.state.messages.length;
  const repliesBeforeDuplicate = replies.length;
  await gateway.handle(input);
  assert.equal(app.store.state.messages.length, beforeDuplicate);
  assert.equal(app.store.state.tasks.length, 1);
  assert.equal(replies.length, repliesBeforeDuplicate);
  assert.doesNotMatch(replies.map(reply => reply.content).join('\n'), /任务已接收|进度和结果将在此/);

  const task = app.store.state.tasks[0];
  const approval = await waitFor(async () => (await api('/api/state')).body.approvals.find(item => item.taskId === task.id && item.status === 'pending'), Boolean);
  await waitFor(() => messages, items => items.some(item => item.body.markdown.content.includes('/approve 1')));
  const approvalText = messages.find(item => item.body.markdown.content.includes('/approve 1')).body.markdown.content;
  assert.match(approvalText, /需要确认|需要回答/);
  assert.match(approvalText, /\/approve 1/);
  assert.doesNotMatch(approvalText, /"itemId"|"reason"/);

  await gateway.handle(frame('/approve 1'));
  await waitFor(async () => (await api('/api/state')).body.tasks[0], item => item.status === 'completed');
  await waitFor(() => task, item => item.wecomDelivery?.status === 'completed');
  const sameBubble = replies.filter(reply => reply.id === initial.id);
  const progress = sameBubble.filter(reply => !reply.finish && reply.content);
  assert.ok(progress.length >= 1, 'expected at least one native progress update');
  assert.ok(progress.some(reply => /执行命令|修改文件|计划|变更/.test(reply.content)));
  const final = sameBubble.find(reply => reply.finish);
  assert.ok(final);
  assert.equal(final.content, '已修复后端加法和前端金额格式。此消息来自确定性测试替身，不是真实模型。');
  assert.doesNotMatch(final.content, new RegExp(task.id));
  assert.doesNotMatch(final.content, /任务已接收|完整过程保存在工作室/);
  assert.equal(task.wecomDelivery.errcode, 0);
  assert.equal(approval.userId, 'developer');
});

test('WeCom exposes live status, tools, diff, plan, links, usage and workspace files', async context => {
  const { app, gateway, replies } = await connect(context);
  await gateway.handle(frame('只解释 [fixture:capabilities]'));
  const task = await waitFor(() => app.store.state.tasks[0], Boolean);
  await waitFor(() => task, item => item.status === 'completed');

  await gateway.handle(frame('/status'));
  assert.match(replies.at(-1).content, /【已完成】/);
  assert.match(replies.at(-1).content, /变更：1 个文件/);
  await gateway.handle(frame('/tools'));
  assert.match(replies.at(-1).content, /执行命令 node --version/);
  await gateway.handle(frame('/tool 1'));
  assert.match(replies.at(-1).content, /退出码：0/);
  assert.match(replies.at(-1).content, /v\d+/);
  await gateway.handle(frame('/diff'));
  assert.match(replies.at(-1).content, /【Diff/);
  assert.match(replies.at(-1).content, /README\.md/);
  await gateway.handle(frame('/diff README.md'));
  assert.match(replies.at(-1).content, /```diff/);
  assert.match(replies.at(-1).content, /\+Codex diff/);
  await gateway.handle(frame('/plan'));
  assert.match(replies.at(-1).content, /读取协议/);
  await gateway.handle(frame('/links'));
  assert.match(replies.at(-1).content, /没有可发送的链接/);
  await gateway.handle(frame('/usage'));
  assert.match(replies.at(-1).content, /1234 tokens/);
  await gateway.handle(frame('/files backend'));
  assert.match(replies.at(-1).content, /calculator\.mjs/);
  await gateway.handle(frame('/file backend/calculator.mjs'));
  assert.match(replies.at(-1).content, /export function add/);
});

test('WeCom user-input approvals can be answered and do not accept implicit approval', async context => {
  const { app, gateway, replies, messages } = await connect(context);
  await gateway.handle(frame('需要选择 [fixture:user-input]'));
  const task = await waitFor(() => app.store.state.tasks[0], Boolean);
  await waitFor(() => messages, items => items.some(item => item.body.markdown.content.includes('【需要回答】')));
  const question = messages.find(item => item.body.markdown.content.includes('【需要回答】')).body.markdown.content;
  assert.match(question, /\/answer 1/);
  assert.match(question, /继续/);
  await gateway.handle(frame('/approve 1'));
  assert.match(replies.at(-1).content, /请使用 \/answer 或 \/skip/);
  await gateway.handle(frame('/answer 1 继续'));
  await waitFor(() => task, item => item.status === 'completed');
  await waitFor(() => replies, items => items.some(reply => reply.finish && reply.content.includes('收到回答')));
  const final = [...replies].reverse().find(reply => reply.finish && reply.content.includes('收到回答'));
  assert.equal(final.content, '收到回答：继续');
});

test('WeCom stops a running turn, finishes its stream and reports only real completion', async context => {
  const { app, gateway, replies } = await connect(context);
  await gateway.handle(frame('等待 [fixture:hang]'));
  const task = await waitFor(() => app.store.state.tasks[0], item => item.status === 'running');
  await waitFor(() => task.items || [], items => items.some(item => item.type === 'agentMessage'));
  await gateway.handle(frame('/stop'));
  assert.ok(replies.some(reply => reply.content === '正在停止当前轮次。'), JSON.stringify(replies));
  await waitFor(() => task, item => item.status === 'cancelled');
  await waitFor(() => replies, items => items.some(reply => reply.finish && reply.content.includes('已停止当前轮次')));
  const finalTaskBubble = await waitFor(() => replies, items => items.find(reply => reply.finish && reply.content.includes('确定性替身：等待中。') && reply.content.includes('本轮已停止。')));
  assert.ok(finalTaskBubble);
});

test('WeCom conversation sidebar actions, plan mode, models, goals and queue use Codex native state', async context => {
  const { app, gateway, replies } = await connect(context);
  const sendTask = async text => {
    await gateway.handle(frame(text));
    const task = await waitFor(() => app.store.state.tasks.find(item => item.text === text), Boolean);
    await waitFor(() => task, item => item.status === 'completed');
    return task;
  };
  await sendTask('只解释 第一轮');
  await gateway.handle(frame('/new'));
  await gateway.handle(frame('/threads'));
  assert.match(replies.at(-1).content, /只解释 第一轮/);
  await sendTask('只解释 第二轮');
  await gateway.handle(frame('/threads'));
  assert.match(replies.at(-1).content, /▶ 1\. 只解释 第二轮/);
  assert.match(replies.at(-1).content, /2\. 只解释 第一轮/);
  await gateway.handle(frame('/rename 第二轮对话'));
  await gateway.handle(frame('/threads'));
  assert.match(replies.at(-1).content, /第二轮对话/);
  await gateway.handle(frame('/switch 2'));
  assert.match(replies.at(-1).content, /已切换对话：只解释 第一轮/);
  await gateway.handle(frame('/switch 1'));
  await gateway.handle(frame('/fork'));
  assert.equal(app.store.state.conversations.filter(item => item.source === 'wecom').length, 3);
  assert.match(app.store.state.bindings[0].conversationId, /^wecom-fork-/);

  await gateway.handle(frame('/mode plan'));
  assert.equal(app.store.state.bindings[0].collaborationMode, 'plan');
  const planned = await sendTask('只解释 计划模式');
  assert.equal(planned.collaborationMode, 'plan');
  await gateway.handle(frame('/execute 继续'));
  const execution = await waitFor(() => app.store.state.tasks.find(item => item.text.startsWith('执行当前计划。')), Boolean);
  await waitFor(() => app.store.state.approvals.find(item => item.taskId === execution.id && item.status === 'pending'), Boolean);
  await gateway.handle(frame('/approve 1'));
  await waitFor(() => execution, item => item.status === 'completed');
  await gateway.handle(frame('/models'));
  assert.match(replies.at(-1).content, /fixture-default/);
  assert.match(replies.at(-1).content, /fixture-deep/);
  await gateway.handle(frame('/model fixture-deep'));
  await gateway.handle(frame('/effort high'));
  assert.deepEqual(app.store.state.bindings[0].codex, { model: 'fixture-deep', effort: 'high' });
  const modeled = await sendTask('只解释 模型选择');
  assert.equal(modeled.codexOptions.model, 'fixture-deep');
  assert.equal(modeled.codexOptions.effort, 'high');

  await gateway.handle(frame('/goal set 完成企微兼容'));
  assert.match(replies.at(-1).content, /完成企微兼容/);
  await gateway.handle(frame('/goal pause'));
  assert.match(replies.at(-1).content, /已暂停/);
  await gateway.handle(frame('/goal clear'));
  assert.match(replies.at(-1).content, /目标已清除/);

  await gateway.handle(frame('/queue add 后续消息'));
  assert.match(replies.at(-1).content, /已加入待发送队列/);
  await gateway.handle(frame('/queue'));
  assert.match(replies.at(-1).content, /后续消息/);
  await gateway.handle(frame('/queue delete 1'));
  assert.match(replies.at(-1).content, /当前没有排队的消息/);

  await gateway.handle(frame('/review'));
  const review = await waitFor(() => app.store.state.tasks.find(item => item.operation === 'review'), Boolean);
  await waitFor(() => review, item => item.status === 'completed');
  await waitFor(() => replies, items => items.some(reply => reply.finish && reply.content.includes('审查完成')));
});

test('WeCom splits long UTF-8 replies without losing content and records failed acknowledgements', async context => {
  const { app, project } = await setup(context);
  const replies = [];
  const messages = [];
  const client = fakeClient(replies, messages);
  const gateway = new WecomGateway(client, app.platform, app.url);
  const longText = Array.from({ length: 500 }, (_, index) => `第${index}行：金额🙂与代码`).join('\n');
  const task = {
    id: 'task_long_reply', source: 'wecom', status: 'completed', userId: 'developer', projectId: project.id,
    createdAt: new Date().toISOString(), transcriptVersion: 1, items: [{ type: 'agentMessage', text: longText }],
  };
  app.store.state.tasks.push(task);
  await gateway.notify(task);
  const chunks = messages.map(message => message.body.markdown.content);
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every(chunk => Buffer.byteLength(chunk, 'utf8') <= 3500));
  assert.equal(chunks.join(''), longText);
  assert.equal(task.delivery.status, 'sent');
  assert.equal(task.wecomDelivery.status, 'completed');

  const failing = new WecomGateway(fakeClient([], [], { fail: true }), app.platform, app.url);
  const failedTask = { ...task, id: 'task_failed_reply', delivery: undefined, wecomDelivery: undefined };
  app.store.state.tasks.push(failedTask);
  await assert.rejects(failing.notify(failedTask));
  assert.equal(failedTask.wecomDelivery, undefined);
  await failing.deliveryFailure(failedTask, { errcode: 40014, errmsg: 'ack rejected' });
  assert.match(failedTask.deliveryError, /ack rejected.*40014/);
  await gateway.close();
  await failing.close();
});

test('WeCom persisted delivery retries after restart and maintenance blocks mutations', async context => {
  const { app, project } = await setup(context);
  const task = {
    id: 'task_retry', source: 'wecom', status: 'completed', userId: 'developer', projectId: project.id,
    createdAt: new Date().toISOString(), transcriptVersion: 1, items: [{ type: 'agentMessage', text: '可重试结果' }],
    delivery: { signature: 'completed:', status: 'failed', attempts: 1, nextAt: 0 },
  };
  app.store.state.tasks.push(task);
  await app.platform.persist();
  const replies = [];
  const messages = [];
  const client = fakeClient(replies, messages);
  const gateway = new WecomGateway(client, app.platform, '');
  app.platform.maintenance = true;
  await gateway.notify(task);
  await gateway.handle(frame('/use ' + project.id));
  assert.equal(app.store.state.bindings.length, 0);
  assert.match(replies.at(-1).content, /维护/);
  assert.equal(messages.length, 0);
  app.platform.maintenance = false;
  await gateway.notify(task);
  assert.equal(task.delivery.status, 'sent');
  assert.equal(task.delivery.attempts, 2);
  await gateway.close();
  const restarted = new WecomGateway(client, app.platform, '');
  await restarted.notify(task);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].body.markdown.content, '可重试结果');
  await restarted.close();
});

test('WeCom client reconnects without an attempt limit and keeps reconnect state through socket errors', async context => {
  const { app } = await setup(context);
  const options = wecomClientOptions({ wecomBotId: 'reconnect-bot', wecomBotSecret: 'reconnect-secret' }, null);
  assert.equal(options.maxReconnectAttempts, -1);
  assert.equal(options.maxAuthFailureAttempts, -1);
  assert.equal(options.reconnectInterval, 1000);

  const client = new EventEmitter();
  client.disconnect = () => {};
  const logs = [];
  const gateway = new WecomGateway(client, app.platform, app.url);
  bindWecomClientEvents(client, gateway, app.platform, message => logs.push(message));
  client.emit('reconnecting', 7);
  assert.equal(gateway.connectionStatus, 'reconnecting');
  assert.equal(app.platform.wecomReconnectAttempt, 7);
  client.emit('error', new Error('socket reset'));
  assert.equal(gateway.connectionStatus, 'reconnecting');
  assert.match(app.platform.wecomLastError, /socket reset/);
  assert.deepEqual(logs, ['socket reset']);

  client.emit('authenticated');
  assert.equal(gateway.connectionStatus, 'authenticated');
  assert.equal(app.platform.wecomReconnectAttempt, 0);
  assert.equal(app.platform.wecomLastError, '');
  client.emit('error', Object.assign(new Error('Authentication failed'), { code: 'WS_AUTH_FAILURE_EXHAUSTED' }));
  assert.equal(gateway.connectionStatus, 'error');
  await gateway.close();
});

test('WeCom keeps mixed text and media order and reads quoted text, images and files', async context => {
  const { app } = await setup(context);
  const replies = [];
  const messages = [];
  const client = fakeClient(replies, messages);
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  client.downloadFile = async url => ({
    buffer: url.endsWith('.png') ? png : Buffer.from('attachment body'),
    filename: url.endsWith('.png') ? 'diagram.png' : 'notes.txt',
  });
  const gateway = new WecomGateway(client, app.platform, app.url);
  const mixed = await gateway.partsForMessage({
    msgid: 'mixed-message', msgtype: 'mixed',
    mixed: { msg_item: [
      { msgtype: 'text', text: { content: '先看这一段' } },
      { msgtype: 'image', image: { url: 'https://files.example/diagram.png', aeskey: 'image-key' } },
      { msgtype: 'text', text: { content: '再看结论' } },
    ] },
  });
  assert.deepEqual(mixed.map(part => part.type), ['text', 'image', 'text']);
  assert.equal(mixed[1].name, 'diagram.png');
  assert.equal(mixed[1].mediaType, 'image/png');

  const quoted = await gateway.partsForMessage({
    msgid: 'quoted-message', msgtype: 'text', text: { content: '当前问题' },
    quote: {
      msgtype: 'mixed', mixed: { msg_item: [
        { msgtype: 'text', text: { content: '引用说明' } },
        { msgtype: 'image', image: { url: 'https://files.example/quoted.png', aeskey: 'quoted-image-key' } },
      ] },
    },
  });
  assert.deepEqual(quoted.map(part => part.type), ['text', 'image', 'text']);
  assert.match(quoted[0].text, /^\[引用\] 引用说明/);
  assert.equal(quoted[2].text, '当前问题');

  const fileOnly = await gateway.partsForMessage({
    msgid: 'file-message', msgtype: 'file', file: { url: 'https://files.example/notes.txt', aeskey: 'file-key' },
  });
  assert.equal(fileOnly.length, 1);
  assert.equal(fileOnly[0].type, 'file');
  assert.equal(fileOnly[0].name, 'notes.txt');
  assert.deepEqual(fileOnly[0].data, Buffer.from('attachment body'));
  await gateway.close();
});
