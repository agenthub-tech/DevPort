import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { desktopApps, computerView, conversationEntries, mergeTaskDetail, transcriptOnlyDelta, isWecomRecord } from '../client/desktop.mjs';
import { surfacePlacement } from '../client/spatial.mjs';
import { shouldAnimateCamera } from '../client/motion.mjs';

test('所有电脑应用使用同一个屏幕，不再导航到文件或机房', () => {
  for (const app of desktopApps) {
    const next = computerView(app.id);
    assert.equal(next.kind, 'monitor');
    assert.deepEqual(surfacePlacement(next.kind, 3), surfacePlacement('monitor', 3));
    assert.equal(shouldAnimateCamera({ visible: true, hidden: false, immediate: false, unchanged: true, reducedMotion: false }), false);
    assert.equal(next.composer, app.id === 'tasks');
  }
  assert.equal(computerView('unknown').id, 'desktop');
  assert.equal(desktopApps.some(app => app.id === 'history' || app.label === '对话'), false);
  assert.equal(isWecomRecord(), false);
  assert.equal(isWecomRecord('task'), false);
  assert.equal(isWecomRecord('task', { id: 'task', source: 'wecom' }), true);
  assert.equal(isWecomRecord('task', { id: 'task', source: 'console' }), false);
});

test('Codex 工作记录只使用已有事件，不伪造命令或进度', () => {
  assert.deepEqual(conversationEntries(), []);
  const task = { text: '<img src=x onerror=alert(1)>', events: [{ kind: 'status', text: 'Codex turn private-id' }, { kind: 'command', text: 'npm test' }, { kind: 'assistant', text: '完成' }], summary: '完成' };
  const transcript = conversationEntries(task);
  assert.equal(transcript.length, 3);
  assert.equal(transcript[0].text, task.text);
  assert.equal(transcript[1].status, 'unknown');
  assert.equal(transcript[1].aggregatedOutput, undefined);
  assert.equal(transcript.at(-1).text, '完成');
  assert.ok(!JSON.stringify(transcript).includes('private-id'));
  assert.equal(task.events.length, 3);
  task.transcriptVersion = 1;
  task.items = [{ id: 'answer', type: 'agentMessage', text: '完成', revision: 3 }];
  assert.deepEqual(conversationEntries(task).slice(1), task.items);
  task.items = [];
  assert.equal(conversationEntries(task).length, 1);
});

test('原生用户消息解析后保留追加指令，空白占位和首条重复不生成气泡', () => {
  const task = {
    text: '你好', transcriptVersion: 1, items: [
      { id: 'native-prompt', type: 'userMessage', text: '你好\n', status: 'completed' },
      { id: 'empty-placeholder', type: 'userMessage', text: '', status: 'completed' },
      { id: 'steer', type: 'userMessage', text: '继续检查边界', status: 'completed' },
      { id: 'reply', type: 'agentMessage', text: '收到', status: 'completed' },
    ],
  };
  assert.deepEqual(conversationEntries(task).map(item => item.text), ['你好', '继续检查边界', '收到']);
  task.items.unshift({ id: 'blank-first', type: 'userMessage', text: '  ' });
  assert.deepEqual(conversationEntries(task).map(item => item.text), ['你好', '继续检查边界', '收到']);
});

test('增量会话合并去重与删除，流式变更无需重建场景', () => {
  const previous = { id: 'task', transcriptRevision: 1, status: 'running', items: [{ id: 'a', text: '旧' }, { id: 'b', text: '保留' }] };
  const next = { id: 'task', transcriptRevision: 2, itemsDelta: true, itemIds: ['a', 'b'], items: [{ id: 'a', text: '新' }] };
  assert.deepEqual(mergeTaskDetail(previous, next).items.map(item => item.text), ['新', '保留']);
  assert.equal(mergeTaskDetail(previous, { ...next, itemIds: ['a'] }).items.length, 1);
  const summary = { id: 'task', status: 'running', transcriptRevision: 1 };
  assert.equal(transcriptOnlyDelta({ tasks: [summary] }, { tasks: { upsert: [{ ...summary, transcriptRevision: 2 }], remove: [] } }), true);
  assert.equal(transcriptOnlyDelta({ tasks: [summary] }, { tasks: { upsert: [{ ...summary, status: 'completed' }], remove: [] } }), false);
});

test('项目入口与任务表单归入电脑，废弃的机房和桌面文件入口移除', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const app = await readFile(new URL('../client/app.mjs', import.meta.url), 'utf8');
  const scene = await readFile(new URL('../client/scene.mjs', import.meta.url), 'utf8');
  assert.match(html, /id="computerDesktop"/);
  assert.match(html, /id="computerDock"/);
  assert.ok(html.indexOf('id="taskForm"') > html.indexOf('id="computerDesktop"'));
  assert.ok(html.indexOf('id="taskForm"') < html.indexOf('id="computerDock"'));
  assert.doesNotMatch(html, /data-view="server"|id="deskDocument"/);
  assert.doesNotMatch(app, /openSurface\([^\n]+, '(document|server)'/);
  assert.doesNotMatch(scene, /function chassis\(|addPlace\('机房'|documentButton/);
});
