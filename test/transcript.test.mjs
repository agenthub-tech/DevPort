import test from 'node:test';
import assert from 'node:assert/strict';
import { TranscriptCapture, cleanStream, settleTranscript } from '../src/transcript.mjs';
import { setup, waitFor, finishTask } from './helpers.mjs';
import { taskSummary } from '../src/studio.mjs';

function capture(secret = 'private-test-key') {
  const task = { items: [], transcriptRevision: 0 };
  const clean = value => value.split(secret).join('[REDACTED]');
  const stream = new TranscriptCapture(task, { clean, secrets: () => [secret], changed() {} });
  return { task, stream, clean };
}

test('真实 item ID 合并流式消息与权威完成快照，不接收推理内容', () => {
  const { task, stream } = capture();
  stream.accept('item/started', { item: { id: 'reply', type: 'agentMessage', text: '' } });
  stream.accept('item/agentMessage/delta', { itemId: 'reply', delta: '你好' });
  stream.flush();
  assert.equal(task.items[0].text, '你好');
  const revision = task.transcriptRevision;
  stream.accept('item/agentMessage/delta', { itemId: 'reply', delta: '世界' });
  stream.accept('item/completed', { item: { id: 'reply', type: 'agentMessage', text: '你好，世界' } });
  stream.accept('item/agentMessage/delta', { itemId: 'reply', delta: '迟到的重复' });
  stream.accept('item/completed', { item: { id: 'reason', type: 'reasoning', content: ['PRIVATE REASONING'] } });
  stream.close('interrupted');
  assert.equal(task.items.length, 1);
  assert.equal(task.items[0].text, '你好，世界');
  assert.equal(task.summary, '你好，世界');
  assert.equal(task.items[0].status, 'completed');
  assert.ok(task.transcriptRevision > revision);
});

test('原生用户消息从 content 提取文本，不从空白占位生成消息', () => {
  const { task, stream } = capture();
  stream.accept('item/completed', { item: { id: 'prompt', type: 'userMessage', content: [{ type: 'text', text: '你好\n' }], status: 'completed' } });
  stream.accept('item/completed', { item: { id: 'blank', type: 'userMessage', content: [], status: 'completed' } });
  stream.accept('item/completed', { item: { id: 'steer', type: 'userMessage', text: '追加指令', status: 'completed' } });
  stream.close('completed');
  assert.equal(task.items[0].text, '你好');
  assert.equal(task.items[0].detail, undefined);
  assert.equal(task.items[1].text, '');
  assert.equal(task.items[2].text, '追加指令');
});

test('跨 delta 的密钥及未完成前缀不会进入状态或流式回包', () => {
  const secret = 'private-test-key';
  const { task, stream, clean } = capture(secret);
  stream.accept('item/agentMessage/delta', { itemId: 'reply', delta: '内容：private-test-' });
  stream.flush();
  assert.equal(task.items[0].text, '内容：');
  stream.accept('item/agentMessage/delta', { itemId: 'reply', delta: 'key 继续' });
  stream.flush();
  assert.equal(task.items[0].text, '内容：[REDACTED] 继续');
  assert.ok(!JSON.stringify(task).includes(secret));
  assert.equal(cleanStream('sk-partial', clean, []), '');
  assert.equal(cleanStream('abcabc', value => value.replaceAll('abcabc', '[REDACTED]'), ['abcabc']), '[REDACTED]');
  stream.close('interrupted');
});

test('命令输出、退出码和文件变更使用协议数据，中断不冒充成功', () => {
  const { task, stream } = capture();
  stream.accept('item/started', { item: { id: 'cmd', type: 'commandExecution', command: 'npm test', cwd: '/project', status: 'inProgress' } });
  stream.accept('item/commandExecution/outputDelta', { itemId: 'cmd', delta: 'failed' });
  stream.accept('item/completed', { item: { id: 'cmd', type: 'commandExecution', command: 'npm test', status: 'failed', aggregatedOutput: 'failed\n', exitCode: 1 } });
  stream.accept('item/completed', { item: { id: 'file', type: 'fileChange', status: 'declined', changes: [{ path: 'src/main.mjs', kind: { type: 'update', move_path: null }, diff: '-old\n+new' }] } });
  stream.accept('item/agentMessage/delta', { itemId: 'unfinished', delta: '正在处理' });
  stream.close('interrupted');
  assert.equal(task.items[0].exitCode, 1);
  assert.equal(task.items[0].aggregatedOutput, 'failed\n');
  assert.equal(task.items[1].status, 'declined');
  assert.equal(task.items[1].changes[0].diff, '-old\n+new');
  assert.equal(task.items[2].status, 'interrupted');
  const restored = { transcriptRevision: 4, items: [{ status: 'inProgress' }] };
  settleTranscript(restored);
  assert.equal(restored.items[0].status, 'interrupted');
  assert.equal(restored.transcriptRevision, 5);
});

test('超长记录明确截断；保持有界容量且摘要不携带完整消息', () => {
  const { task, stream } = capture();
  for (let index = 0; index < 110; index += 1) stream.accept('item/completed', { item: { id: String(index), type: 'agentMessage', text: '字'.repeat(25000) } });
  stream.close('incomplete');
  assert.equal(task.items.length, 100);
  assert.equal(task.itemsTruncated, true);
  assert.equal(task.items[0].text.length, 24000);
  assert.equal(task.items[0].truncated, true);
  const summary = taskSummary({ ...task, text: '任务', events: [], repositories: [] });
  assert.equal(summary.transcriptRevision, task.transcriptRevision);
  assert.equal(summary.items, undefined);
});

test('HTTP 可在完成前读到回复，增量只返回改动项，续轮可回看上一轮', async context => {
  const { api, message } = await setup(context);
  const created = await api('/api/messages', message('[fixture:stream] 只解释'));
  const partial = await waitFor(async () => (await api(`/api/tasks/${created.body.task.id}`)).body, task => task.items?.some(item => item.type === 'agentMessage' && item.text));
  assert.equal(partial.status, 'running');
  const cursor = partial.transcriptRevision;
  const next = await waitFor(async () => (await api(`/api/tasks/${partial.id}?afterItems=${cursor}`)).body, task => task.transcriptRevision > cursor);
  assert.equal(next.itemsDelta, true);
  assert.ok(next.items.every(item => item.revision > cursor));
  assert.ok(!next.items.some(item => item.type === 'commandExecution'));
  const finished = await finishTask(api, partial.id);
  assert.equal(finished.status, 'completed');
  assert.equal(finished.executionMode, 'fixture');
  assert.equal(finished.continuationId, 'same-conversation');
  assert.equal(finished.items.filter(item => item.type === 'agentMessage').length, 1);
  assert.equal(finished.items[0].exitCode, 0);
  assert.equal(finished.items.at(-1).text, finished.summary);
  const again = await api('/api/messages', message('只解释'));
  const second = await finishTask(api, again.body.task.id);
  assert.equal(second.previousTaskId, finished.id);
  const reset = await api('/api/messages', { ...message('只解释'), conversationId: 'another-conversation' });
  assert.equal((await finishTask(api, reset.body.task.id)).previousTaskId, null);
});

test('agent-requested tests retain real tool output and exit code without platform reruns', async context => {
  const { api, message } = await setup(context);
  const created = await api('/api/messages', message('[fixture:run-tests] 只解释'));
  const task = await finishTask(api, created.body.task.id);
  const commands = task.items.filter(item => item.type === 'commandExecution' && item.command === 'node --test');
  assert.equal(task.status, 'completed', task.error);
  assert.equal(commands.length, 1);
  assert.equal(commands[0].status, 'failed');
  assert.equal(commands[0].exitCode, 1);
  assert.match(commands[0].aggregatedOutput, /(?:#|ℹ) fail [1-9]/);
  assert.ok(task.repositories.every(repository => repository.test.status === 'not_run'));
});

test('Codex 原生计划、用量、Diff、警告与全类型 item 均可展示', () => {
  const { task, stream } = capture();
  stream.accept('turn/plan/updated', { explanation: '先验证，再展示。', plan: [{ step: '验证协议', status: 'completed' }, { step: '渲染界面', status: 'inProgress' }] });
  stream.accept('thread/tokenUsage/updated', { tokenUsage: { total: { totalTokens: 12 }, modelContextWindow: 1000 } });
  stream.accept('turn/diff/updated', { diff: 'diff --git a/a b/a\n+new' });
  stream.accept('thread/name/updated', { threadName: '能力展示' });
  stream.accept('item/completed', { item: { id: 'reasoning', type: 'reasoning', summary: ['公开摘要'], content: ['PRIVATE CHAIN OF THOUGHT'] } });
  stream.accept('item/completed', { item: { id: 'mcp', type: 'mcpToolCall', server: 'docs', tool: 'search', status: 'completed', arguments: { query: 'x' }, result: { count: 1 }, durationMs: 9 } });
  stream.accept('item/completed', { item: { id: 'web', type: 'webSearch', query: 'Codex', action: { type: 'search' }, results: [{ title: 'Result' }] } });
  stream.accept('item/completed', { item: { id: 'image', type: 'imageView', path: '/workspace/a.png' } });
  stream.accept('item/completed', { item: { id: 'unknown', type: 'futureTool', status: 'completed', payload: { value: 1 } } });
  stream.accept('warning', { message: '测试警告。' });
  stream.flush();
  assert.deepEqual(task.codex.plan.steps.map(step => step.status), ['completed', 'inProgress']);
  assert.equal(task.codex.tokenUsage.total.totalTokens, 12);
  assert.match(task.codex.turnDiff, /^diff --git/);
  assert.equal(task.codex.threadName, '能力展示');
  assert.equal(task.codex.notices[0].text, '测试警告。');
  assert.equal(task.items.find(item => item.id === 'reasoning').text, '公开摘要');
  assert.match(task.items.find(item => item.id === 'mcp').detail, /服务: docs/);
  assert.match(task.items.find(item => item.id === 'web').detail, /查询: Codex/);
  assert.match(task.items.find(item => item.id === 'image').detail, /路径: \/workspace\/a\.png/);
  assert.match(task.items.find(item => item.id === 'unknown').detail, /payload/);
  assert.ok(!JSON.stringify(task).includes('PRIVATE CHAIN OF THOUGHT'));
});
