import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { conversationGroups, conversationPage, conversationList } from '../src/conversations.mjs';
import { mergeConversation, mergeTaskDetail } from '../client/desktop.mjs';
import { studioEvents } from '../src/studio.mjs';
import { setup, finishTask } from './helpers.mjs';

function task(index, overrides = {}) {
  return { id: `task_${String(index).padStart(12, '0')}`, projectId: 'project', workspaceId: 'workspace', conversationId: 'conversation', source: 'console', userId: 'developer', threadId: 'thread', modelConnection: { id: 'model', version: 1 }, text: `消息 ${index}`, createdAt: new Date(index * 1000).toISOString(), status: 'completed', transcriptVersion: 1, transcriptRevision: 1, items: [{ id: 'reply', type: 'agentMessage', text: '回复', revision: 1 }], events: [], repositories: [], ...overrides };
}

function state(tasks) { return { tasks, projects: [], workspaces: [], approvals: [], conversations: [{ id: 'conversation', externalId: 'browser-conversation' }] }; }

test('连续对话按项目、成员、来源、环境、模型版本和真实线程隔离', () => {
  const first = task(0);
  const queued = task(1, { threadId: undefined, status: 'queued' });
  assert.equal(conversationGroups([first, queued]).length, 1);
  assert.equal(conversationGroups([first, { ...queued, threadId: 'thread' }])[0].id, first.id);
  for (const change of [{ projectId: 'other' }, { userId: 'other' }, { source: 'wecom' }, { conversationId: 'other' }, { workspaceId: 'other' }, { modelConnection: { id: 'model', version: 2 } }, { threadId: 'other' }]) assert.equal(conversationGroups([first, task(1, change)]).length, 2);
  assert.equal(conversationGroups([task(0, { conversationId: undefined }), task(1, { conversationId: undefined })]).length, 2);
  assert.equal(conversationGroups([first, task(1, { threadId: 'other' }), task(2)]).length, 3);
});

test('从任一轮打开完整会话尾部，向上分页无重复并保留续接目标', () => {
  const records = state(Array.from({ length: 29 }, (_, index) => task(index)));
  const first = conversationPage(records, records.tasks[0].id);
  assert.equal(first.id, records.tasks[0].id);
  assert.equal(first.tasks.length, 12);
  assert.equal(first.latest.id, records.tasks.at(-1).id);
  assert.equal(first.latest.continuationId, 'browser-conversation');
  const second = conversationPage(records, records.tasks[0].id, first.next);
  const third = conversationPage(records, records.tasks[0].id, second.next);
  assert.equal(third.next, null);
  assert.equal(third.tasks.length, 5);
  assert.equal(second.latest, undefined);
  const merged = mergeConversation(mergeConversation(first, second), third);
  assert.deepEqual(merged.tasks.map(item => item.id), records.tasks.map(item => item.id));
  assert.equal(merged.next, null);
  assert.equal(mergeConversation(merged, first).tasks.length, 29);
  assert.equal(mergeConversation(merged, first).next, null);
  assert.equal(conversationList(records, 'project').conversations[0].turns, 29);
  assert.throws(() => conversationPage(records, 'missing'), /不存在/);
  assert.throws(() => conversationPage(records, records.tasks[0].id, 'missing'), /失效/);
  const separate = conversationPage(state([task(50, { conversationId: 'other' })]), task(50).id);
  assert.equal(mergeConversation(merged, separate).tasks.length, 1);
  const simultaneous = state(Array.from({ length: 15 }, (_, index) => task(index, { createdAt: 'same-time' })));
  const tail = conversationPage(simultaneous, task(0).id);
  const head = conversationPage(simultaneous, task(0).id, tail.next);
  assert.deepEqual(mergeConversation(tail, head).tasks.map(item => item.id), simultaneous.tasks.map(item => item.id));
  const afterLongAbsence = { id: merged.id, tasks: [task(99)], next: task(99).id, latest: task(99) };
  assert.deepEqual(mergeConversation(merged, afterLongAbsence), afterLongAbsence);
});

test('对话分页限制传输量，记录列表按对话而不是按轮分页', () => {
  const records = state(Array.from({ length: 40 }, (_, index) => task(index, { conversationId: `conversation-${index}` })));
  const first = conversationList(records, 'project');
  const second = conversationList(records, 'project', first.next);
  assert.equal(first.conversations.length, 30);
  assert.equal(second.conversations.length, 10);
  assert.equal(second.next, null);
  assert.equal(new Set([...first.conversations, ...second.conversations].map(item => item.id)).size, 40);
  assert.throws(() => conversationList(records, 'project', 'missing'), /失效/);
  const large = state(Array.from({ length: 20 }, (_, index) => task(index, { items: [{ id: 'large', text: '文'.repeat(24000) }], repositories: [{ diff: 'not in history' }] })));
  const page = conversationPage(large, large.tasks[0].id);
  assert.ok(page.tasks.length < 12);
  assert.ok(Buffer.byteLength(JSON.stringify(page.tasks)) < 512 * 1024);
  assert.ok(page.tasks.every(item => item.repositories === undefined && item.resultCount === 1));
});

test('HTTP 直接推送完成前的多个文本增量，重连提供完整快照，对话接口需要认证', async context => {
  const { app, config, api, message, project } = await setup(context);
  const created = await api('/api/messages', message('[fixture:stream] 只解释'));
  const taskId = created.body.task.id;
  for (const path of [`/api/tasks/${taskId}/events`, `/api/tasks/${taskId}/conversation`, `/api/projects/${project.id}/conversations`]) assert.equal((await api(path, undefined, false)).status, 401);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  const response = await fetch(`${app.url}/api/tasks/${taskId}/events`, { headers: { Authorization: `Bearer ${config.token}` }, signal: controller.signal });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/event-stream/);
  assert.equal(response.headers.get('x-accel-buffering'), 'no');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let detail;
  const texts = [];
  try {
    while (texts.length < 3) {
      const { value, done } = await reader.read(); assert.ok(!done);
      buffer += decoder.decode(value, { stream: true });
      let boundary;
      while ((boundary = buffer.indexOf('\n\n')) >= 0) {
        const packet = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 2);
        if (!packet.startsWith('event: task')) continue;
        const next = JSON.parse(packet.split('\n')[1].slice(6));
        if (detail) assert.equal(next.itemsDelta, true);
        detail = mergeTaskDetail(detail, next);
        const reply = detail.items.find(item => item.type === 'agentMessage');
        if (reply?.text && reply.status === 'inProgress' && texts.at(-1) !== reply.text) { assert.equal(detail.status, 'running'); texts.push(reply.text); }
      }
    }
    assert.ok(texts[1].startsWith(texts[0])); assert.ok(texts[2].startsWith(texts[1]));
  } finally { clearTimeout(timer); controller.abort(); await reader.cancel().catch(() => {}); }
  await finishTask(api, taskId);
  const resumed = await fetch(`${app.url}/api/tasks/${taskId}/events`, { headers: { Authorization: `Bearer ${config.token}` } });
  const resumedReader = resumed.body.getReader();
  const snapshot = new TextDecoder().decode((await resumedReader.read()).value);
  assert.ok(!snapshot.includes('"itemsDelta":true'));
  assert.match(snapshot, /工具结果和 Diff 使用 Codex 原生事件/);
  await resumedReader.cancel();
  const again = await api('/api/messages', message('只解释'));
  await finishTask(api, again.body.task.id);
  const history = await api(`/api/tasks/${taskId}/conversation`);
  assert.equal(history.body.tasks.length, 2);
  assert.equal(history.body.latest.id, again.body.task.id);
  const list = await api(`/api/projects/${project.id}/conversations`);
  assert.equal(list.body.conversations.length, 1);
  assert.equal(list.body.conversations[0].turns, 2);
});

test('排队续聊同时收到前一条尚未结束的文本，不冻结上一条回复', async context => {
  const { app, config, api, message } = await setup(context);
  const first = await api('/api/messages', message('[fixture:stream] 只解释 · 第一条'));
  const second = await api('/api/messages', message('只解释 · 排队的第二条'));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  const response = await fetch(`${app.url}/api/tasks/${second.body.task.id}/events`, { headers: { Authorization: `Bearer ${config.token}` }, signal: controller.signal });
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const replies = new Set();
  let buffer = '';
  try {
    while (replies.size < 2) {
      const { value, done } = await reader.read(); assert.ok(!done);
      buffer += decoder.decode(value, { stream: true });
      let boundary;
      while ((boundary = buffer.indexOf('\n\n')) >= 0) {
        const packet = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 2);
        if (!packet.startsWith('event: task')) continue;
        const detail = JSON.parse(packet.split('\n')[1].slice(6));
        if (detail.items?.some(item => item.type === 'agentMessage' && item.text)) replies.add(detail.id);
      }
    }
    assert.ok(replies.has(first.body.task.id)); assert.ok(replies.has(second.body.task.id));
  } finally { clearTimeout(timer); controller.abort(); await reader.cancel().catch(() => {}); }
  await finishTask(api, second.body.task.id);
});

test('大快照的正常背压不销毁 SSE，失效会话主动关闭独立对话流', () => {
  const platform = Object.assign(new EventEmitter(), { state: state([task(1, { items: [{ id: 'large', text: '文'.repeat(24000) }] })]), config: {}, clean: value => value });
  const events = studioEvents(platform);
  const response = Object.assign(new EventEmitter(), { writableLength: 0, packets: [], writeHead() {}, flushHeaders() {}, write(value) { this.packets.push(value); return false; }, destroy() { this.destroyed = true; }, end() { this.ended = true; } });
  try {
    events.connectTask(response, task(1).id);
    assert.equal(response.destroyed, undefined);
    assert.ok(response.packets[0].length > 16384);
    events.disconnect();
    assert.equal(response.ended, true);
    const invalid = Object.assign(new EventEmitter(), response, { ended: false, packets: [] });
    events.connectTask(invalid, task(1).id, () => false);
    assert.equal(invalid.ended, true);
    assert.equal(invalid.packets.length, 0);
  } finally { events.close(); }
});
