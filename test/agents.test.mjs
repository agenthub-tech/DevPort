import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { AcpClient } from '../src/agents/acp.mjs';
import { codingAgent, compatibleConnection } from '../src/agents/catalog.mjs';
import { Runtime } from '../src/runtime.mjs';
import { PersonalRuntime } from '../src/personal-runtime.mjs';
import { setup, finishTask, waitFor } from './helpers.mjs';
import { conversationGroups } from '../src/conversations.mjs';
import { agentConnections, agentName } from '../client/environment.mjs';

const fixture = { command: process.execPath, args: [fileURLToPath(new URL('./fixtures/acp-agent.mjs', import.meta.url))], env: {} };

test('工具白名单和模型协议匹配；进程使用固定运行时，密钥不进入 argv', () => {
  assert.throws(() => codingAgent('custom;command'));
  assert.throws(() => compatibleConnection('claude-code', { protocol: 'responses' }), /不兼容/);
  assert.throws(() => compatibleConnection('codex', { protocol: 'anthropic' }), /不兼容/);
  assert.equal(agentName({ agent: 'kimi-code' }), 'Kimi Code');
  assert.equal(agentName({ agent: 'codebuddy-code' }), 'WorkBuddy Code');
  assert.deepEqual(agentConnections([{ id: 'old' }, { id: 'claude', protocol: 'anthropic' }], 'claude-code').map(entry => entry.id), ['claude']);
  assert.deepEqual(agentConnections([{ id: 'wb', protocol: 'codebuddy' }, { id: 'claude', protocol: 'anthropic' }], 'codebuddy-code').map(entry => entry.id), ['wb']);
  const runtime = new Runtime({ mode: 'docker' });
  const connection = { apiKey: 'test-provider-secret', baseUrl: 'https://example.invalid', model: 'fixture' };
  for (const id of ['claude-code', 'kimi-code']) {
    const spec = runtime.agentServer({ container: 'test-only' }, connection, codingAgent(id));
    assert.ok(spec.args.includes('/usr/local/bin/node'));
    assert.ok(Object.values(spec.env).includes(connection.apiKey));
    assert.ok(!JSON.stringify(spec.args).includes(connection.apiKey));
    assert.equal(spec.env.WECOM_BOT_SECRET, undefined);
    assert.equal(spec.env.HOME, process.env.HOME);
    assert.notEqual(new PersonalRuntime({ image: 'test:1' }, {}).imageFor(id), 'test:1');
  }
  const codebuddy = runtime.agentServer({ container: 'test-only' }, { apiKey: 'test-workbuddy-secret', region: 'internal', model: 'hy3' }, codingAgent('codebuddy-code'));
  assert.ok(codebuddy.args.includes('--acp'));
  assert.ok(codebuddy.args.includes('--model'));
  assert.ok(codebuddy.args.includes('hy3'));
  assert.equal(codebuddy.env.CODEBUDDY_API_KEY, 'test-workbuddy-secret');
  assert.ok(codebuddy.args.includes('CODEBUDDY_INTERNET_ENVIRONMENT=internal'));
  assert.ok(!JSON.stringify(codebuddy.args).includes('test-workbuddy-secret'));
  assert.notEqual(new PersonalRuntime({ image: 'test:1' }, {}).imageFor('codebuddy-code'), 'test:1');
});

test('ACP 流式输出、仅单次审批、拒绝未知RPC、加载历史不重复写入', async context => {
  const client = new AcpClient(fixture, codingAgent('claude-code'));
  context.after(() => client.close());
  const notifications = [];
  client.on('failure', () => {});
  client.on('notification', message => notifications.push(message));
  client.on('request', request => client.respond(request.id, { decision: 'accept' }));
  await client.start();
  const session = await client.request('thread/start', { cwd: '/tmp', developerInstructions: 'Initial instructions' });
  assert.equal(client.instructions, 'Initial instructions');
  await client.request('turn/start', { input: [{ text: 'hello' }] });
  await waitFor(() => notifications.find(message => message.method === 'turn/completed'), Boolean);
  assert.equal(notifications.filter(message => message.method === 'item/agentMessage/delta').length, 3);
  assert.ok(notifications.some(message => message.params.item?.aggregatedOutput === 'APPROVED_ONCE'));
  const count = notifications.length;
  await client.request('thread/resume', { cwd: '/tmp', threadId: session.thread.id, developerInstructions: 'Updated instructions' });
  assert.equal(client.instructions, 'Updated instructions');
  assert.equal(notifications.length, count);
  const responses = [];
  client.wire.send = message => responses.push(message);
  client.permission({ id: 999, method: 'fs/write_text_file', params: { sessionId: client.sessionId } });
  assert.equal(responses[0].error.code, -32601);
});

test('ACP 拒绝持久授权、错误会话与多选问题，不自动猜测审批答案', () => {
  const client = new AcpClient(fixture, codingAgent('kimi-code'));
  client.active = true; client.sessionId = 'expected';
  const replies = [];
  client.wire.send = message => replies.push(message);
  client.permission({ id: 1, method: 'session/request_permission', params: { sessionId: 'expected', options: [{ kind: 'allow_always', optionId: 'always' }] } });
  assert.equal(replies[0].result.outcome.outcome, 'cancelled');
  client.permission({ id: 2, method: 'session/request_permission', params: { sessionId: 'wrong', options: [{ kind: 'allow_once', optionId: 'once' }] } });
  assert.ok(replies[1].error);
  client.permission({ id: 3, method: 'session/request_permission', params: { sessionId: 'expected', options: [{ kind: 'allow_once', optionId: 'one' }, { kind: 'allow_once', optionId: 'two' }] } });
  assert.equal(replies[2].result.outcome.outcome, 'cancelled');
});

test('ACP 取消当前任务并报告中断，不伪造完成', async context => {
  const client = new AcpClient(fixture, codingAgent('kimi-code'));
  context.after(() => client.close()); client.on('failure', () => {});
  let result;
  client.on('notification', message => { if (message.method === 'turn/completed') result = message.params.turn; });
  await client.start();
  await client.request('thread/start', { cwd: '/tmp' });
  await client.request('turn/start', { input: [{ text: '[fixture:hang]' }] });
  await client.request('turn/interrupt', {});
  await waitFor(() => result, Boolean);
  assert.equal(result.status, 'failed'); assert.match(result.error.message, /cancelled/);
});

test('HTTP→Controller→ACP→审批→连续会话，切换工具不串会话', async context => {
  const { app, api, project, message } = await setup(context);
  const connection = await app.platform.connections.save({ name: 'ACP fixture', protocol: 'anthropic', apiKey: 'test-acp-only-key', baseUrl: 'https://example.invalid', model: 'fixture' });
  const actual = app.platform.state.projects.find(entry => entry.id === project.id);
  actual.agent = 'claude-code'; actual.modelConnectionId = connection.id;
  app.runtime.agentServer = () => fixture;
  const first = (await api('/api/messages', message('只解释'))).body.task;
  const completed = await finishTask(api, first.id);
  assert.equal(completed.status, 'completed', completed.error);
  assert.ok(completed.repositories.every(repository => repository.test.status === 'not_run'));
  assert.ok(completed.items.some(item => item.type === 'toolCall' && item.aggregatedOutput === 'APPROVED_ONCE'));
  const second = (await api('/api/messages', message('只解释'))).body.task;
  const continued = await finishTask(api, second.id);
  assert.equal(continued.resumed, true);
  assert.ok(!JSON.stringify(continued.items).includes('HISTORY_REPLAY'));
  actual.agent = 'kimi-code';
  const third = (await api('/api/messages', message('只解释'))).body.task;
  const switched = await finishTask(api, third.id);
  assert.equal(switched.resumed, false);
  assert.notEqual(switched.threadId, completed.threadId);
  assert.equal(conversationGroups(app.platform.state.tasks).length, 2);
  await assert.rejects(app.platform.setModelConnection(project.id, { previousId: connection.id, modelConnectionId: null }).then(() => app.platform.receive(message('hello'))), /不兼容/);
});

test('连接协议加密持久化且不能原地改变，旧 Responses 连接保持兼容', async context => {
  const { app, api } = await setup(context);
  const input = { name: 'Claude', protocol: 'anthropic', apiKey: 'test-claude-key', baseUrl: 'https://example.invalid', model: 'fixture' };
  const saved = (await api('/api/model-connections', input)).body;
  assert.equal(saved.protocol, 'anthropic');
  assert.equal(app.platform.connections.resolve(saved).protocol, 'anthropic');
  assert.equal((await api(`/api/model-connections/${saved.id}`, { ...input, version: 1, protocol: 'responses' })).status, 400);
});
