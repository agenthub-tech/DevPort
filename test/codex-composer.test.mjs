import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setup, finishTask } from './helpers.mjs';

function lastAgentJson(task) {
  const message = task.items.findLast(item => item.type === 'agentMessage' && item.text.trim().startsWith('{'));
  assert.ok(message, 'fixture did not return an agent message');
  return JSON.parse(message.text);
}

async function uploadImage(app, config, project, bytes, name = '截图.png', mediaType = 'image/png') {
  const response = await fetch(`${app.url}/api/projects/${project.id}/attachments?name=${encodeURIComponent(name)}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': mediaType, 'X-DevPort-Client': 'studio' },
    body: bytes,
  });
  return { status: response.status, body: await response.json() };
}

test('图片附件可上传，空文本消息会转为 Codex localImage 输入', async context => {
  const { app, config, api, project, message } = await setup(context);
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  const uploaded = await uploadImage(app, config, project, png);
  assert.equal(uploaded.status, 201, uploaded.body.error);
  assert.match(uploaded.body.id, /^att_[a-f0-9]{24}$/);
  assert.equal(uploaded.body.name, '截图.png');
  assert.equal(uploaded.body.mediaType, 'image/png');

  const created = await api('/api/messages', {
    ...message(''),
    attachments: [{ type: 'image', id: uploaded.body.id, name: uploaded.body.name, mediaType: uploaded.body.mediaType }],
  });
  assert.equal(created.status, 202, created.body.error);
  const task = await finishTask(api, created.body.task.id);
  assert.equal(task.status, 'completed', task.error);
  assert.equal(task.attachments[0].id, uploaded.body.id);
  const input = lastAgentJson(task).input;
  assert.deepEqual(input.map(item => item.type), ['localImage']);
  assert.match(input[0].path.replaceAll('\\', '/'), new RegExp(`/files/attachments/${uploaded.body.id}\\.png$`));

  const preview = await fetch(`${app.url}/api/tasks/${created.body.task.id}/attachments/${uploaded.body.id}`, {
    headers: { Authorization: `Bearer ${config.token}` },
  });
  assert.equal(preview.status, 200);
  assert.equal(preview.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await preview.arrayBuffer()), png);
  const privatePreview = await fetch(`${app.url}/api/tasks/${created.body.task.id}/attachments/${uploaded.body.id}`);
  assert.equal(privatePreview.status, 401);

  const invalid = await uploadImage(app, config, project, Buffer.from('not an image'), 'bad.png');
  assert.equal(invalid.status, 400);
  assert.match(invalid.body.error, /图片内容与文件类型不匹配/);
});

test('工作区文件浏览、模糊搜索、读取与 mention 输入均走 App Server', async context => {
  const { api, project, message } = await setup(context);
  const root = await api(`/api/projects/${project.id}/codex/files?path=`);
  assert.equal(root.status, 200);
  assert.deepEqual(root.body.entries.map(entry => entry.name).sort(), ['AGENTS.md', 'backend', 'frontend']);
  assert.ok(root.body.entries.every(entry => !entry.path.startsWith('/')));

  const found = await api(`/api/projects/${project.id}/codex/files?query=calculator`);
  assert.equal(found.status, 200);
  assert.ok(found.body.entries.some(entry => entry.path === 'backend/calculator.mjs'));

  const file = await api(`/api/projects/${project.id}/codex/file?path=AGENTS.md`);
  assert.equal(file.status, 200);
  assert.match(Buffer.from(file.body.dataBase64, 'base64').toString('utf8'), /# Workspace/);

  const escaped = await api(`/api/projects/${project.id}/codex/files?path=${encodeURIComponent('../outside')}`);
  assert.equal(escaped.status, 400);
  assert.match(escaped.body.error, /当前工作区/);
  const escapedFile = await api(`/api/projects/${project.id}/codex/file?path=${encodeURIComponent('../outside.txt')}`);
  assert.equal(escapedFile.status, 400);

  const created = await api('/api/messages', {
    ...message('[fixture:input] 只解释'),
    attachments: [
      { type: 'mention', path: 'AGENTS.md', name: 'AGENTS.md' },
      { type: 'mention', path: 'frontend', name: 'frontend' },
    ],
  });
  assert.equal(created.status, 202, created.body.error);
  const task = await finishTask(api, created.body.task.id);
  assert.equal(task.status, 'completed', task.error);
  const input = lastAgentJson(task).input;
  assert.deepEqual(input.map(item => item.type), ['text', 'mention', 'mention']);
  assert.equal(input[1].name, 'AGENTS.md');
  assert.match(input[1].path.replaceAll('\\', '/'), /\/repos\/AGENTS\.md$/);
  assert.equal(input[2].name, 'frontend');
  assert.match(input[2].path.replaceAll('\\', '/'), /\/repos\/frontend$/);
});

test('计划模式使用真实 collaborationMode 设置并在输入框中保留模式标记', async context => {
  const { api, message } = await setup(context);
  const created = await api('/api/messages', { ...message('[fixture:input] 只解释'), collaborationMode: 'plan' });
  assert.equal(created.status, 202, created.body.error);
  const task = await finishTask(api, created.body.task.id);
  assert.equal(task.status, 'completed', task.error);
  assert.equal(task.collaborationMode, 'plan');
  assert.deepEqual(lastAgentJson(task).collaborationMode, {
    mode: 'plan',
    settings: { model: 'fixture-default', reasoning_effort: 'low' },
  });
});

test('混合消息会先验证全部附件，再写入任何文件', async context => {
  const { app, project } = await setup(context);
  const workspace = app.store.state.workspaces.find(item => item.id === project.workspaceId);
  const directory = join(app.runtime.root(workspace), 'files', 'attachments');
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  await assert.rejects(app.platform.normalizeParts([
    { type: 'image', name: 'valid.png', mediaType: 'image/png', data: png },
    { type: 'file', name: 'empty.txt', mediaType: 'text/plain', data: Buffer.alloc(0) },
  ], workspace), /附件内容为空/);
  let entries = [];
  try { entries = await readdir(directory); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  assert.deepEqual(entries, []);
});
