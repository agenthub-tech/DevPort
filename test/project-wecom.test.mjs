import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { startPersonal } from '../src/personal.mjs';
import { WecomGateway } from '../src/wecom.mjs';
import { restorePersonal } from '../src/backup.mjs';
import { seedRepositories } from '../scripts/sample.mjs';
import { waitFor, finishTask } from './helpers.mjs';
import { personalSettingTabs } from '../client/personal.mjs';

function lastAgentJson(task) {
  const message = task.items.findLast(item => item.type === 'agentMessage' && item.text.trim().startsWith('{'));
  assert.ok(message, 'fixture did not return an agent message');
  return JSON.parse(message.text);
}

async function setup(context) {
  const directory = await mkdtemp(join(tmpdir(), 'devport-project-robots-'));
  const dataDir = join(directory, 'app');
  let app = await startPersonal({ dataDir, port: 0, mode: 'fixture' });
  let cookie;
  const api = async (path, input) => {
    const response = await fetch(`${app.url}${path}`, { method: input === undefined ? 'GET' : 'POST', headers: { Cookie: cookie || '', 'X-DevPort-Client': 'studio', 'Content-Type': 'application/json' }, ...(input === undefined ? {} : { body: JSON.stringify(input) }) });
    if (response.headers.get('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
    return { status: response.status, body: await response.json() };
  };
  await api('/api/session/setup', { code: app.session.bootstrap, password: 'project-wecom-test-password' });
  const replies = [];
  const notifications = [];
  const factory = async (config, platform, url, scope) => {
    const gateway = new WecomGateway({
      reply: async (frame, body) => { replies.push({ projectId: scope.projectId, text: body.stream.content }); },
      sendMessage: async (userId, body) => { notifications.push({ projectId: scope.projectId, channelId: scope.channelId, userId, text: body.markdown.content }); return { errcode: 0 }; },
      disconnect() {},
    }, platform, url, scope);
    gateway.updateStatus({ status: 'authenticated' });
    return gateway;
  };
  app.personal.startGateway = factory;
  const model = (await api('/api/model-connections', { name: '共享模型', model: 'fixture', baseUrl: 'https://example.invalid/v1', apiKey: 'test-project-model-key' })).body;
  const repositories = await seedRepositories(join(directory, 'repos'));
  const projects = [];
  for (const name of ['项目 A', '项目 B']) {
    const created = await api('/api/projects', { name, modelConnectionId: model.id, repositories });
    assert.equal(created.status, 201, created.body.error);
    assert.equal(created.body.workspace.status, 'ready', created.body.workspace.error);
    projects.push(created.body.project);
  }
  const endpoint = project => `/api/projects/${project.id}/wecom`;
  const save = (project, input = {}) => api(endpoint(project), { version: app.settings.value.version, botId: `bot-${project.id}`, secret: `secret-${project.id}`, enabled: true, ...input });
  const send = async (project, text, options = {}) => {
    const record = app.settings.value.projectWecom[project.id];
    const gateway = app.personal.gateways.get(project.id);
    await gateway.accept({ body: { aibotid: record.botId, msgid: randomUUID(), chattype: 'single', from: { userid: 'remote-owner' }, msgtype: 'text', text: { content: text }, ...options } });
    return replies.at(-1)?.text;
  };
  const bind = async (project, userId = 'remote-owner') => {
    const issued = await api(`${endpoint(project)}/bind`, {});
    assert.equal(issued.status, 200, issued.body.error);
    await send(project, issued.body.command, { from: { userid: userId } });
    assert.equal(app.settings.value.projectWecom[project.id].ownerUserId, userId);
    return issued.body.command;
  };
  context.after(async () => { await app.close(); await rm(directory, { recursive: true, force: true }); });
  return { get app() { return app; }, directory, api, projects, model, endpoint, save, send, bind, replies, notifications,
    async restart() {
      await app.close(); app = await startPersonal({ dataDir, port: 0, mode: 'fixture' });
      app.personal.startGateway = factory; await app.personal.connect();
      await api('/api/session', { password: 'project-wecom-test-password' });
    },
  };
}

test('public settings and project tabs expose distinct configuration ownership', () => {
  assert.deepEqual(personalSettingTabs().map(([name]) => name), ['start', 'model', 'git', 'robots', 'backup']);
  assert.deepEqual(personalSettingTabs({}).map(([name]) => name), ['project', 'model', 'wecom', 'wechat', 'clawbot']);
});

test('project robot accepts WeCom userids with punctuation and keeps exact identity binding', async context => {
  const environment = await setup(context);
  const { projects: [project], save, send, api, endpoint, replies } = environment;
  const userId = 'alice.smith@example.com';
  assert.equal((await save(project)).status, 200);

  const whoami = await send(project, '/whoami', { from: { userid: userId } });
  assert.ok(whoami.includes(userId));
  assert.match(whoami, /不会|不授予|绑定码/);
  assert.equal(environment.app.settings.value.projectWecom[project.id].ownerUserId, '');
  assert.ok(environment.app.personal.wecom(project.id).lastMessageAt);

  const issued = await api(`${endpoint(project)}/bind`, {});
  assert.equal(issued.status, 200, issued.body.error);
  const code = issued.body.command.split(/\s+/).at(-1);
  const channelId = environment.app.settings.value.projectWecom[project.id].channelId;
  await assert.rejects(
    environment.app.settings.bind(project.id, channelId, code, 'alice smith@example.com', () => {}),
    error => error.status === 400 && /企微身份格式无效/.test(error.message),
  );

  const replyCount = replies.length;
  const lastMessageAt = environment.app.personal.wecom(project.id).lastMessageAt;
  await send(project, '/whoami', { from: { userid: 'alice smith@example.com' } });
  await send(project, '/whoami', { aibotid: 'another-bot', from: { userid: userId } });
  assert.equal(replies.length, replyCount);
  assert.equal(environment.app.personal.wecom(project.id).lastMessageAt, lastMessageAt);

  assert.match(await send(project, issued.body.command, { from: { userid: userId } }), /已绑定/);
  assert.equal(environment.app.settings.value.projectWecom[project.id].ownerUserId, userId);
  const taskCount = environment.app.platform.state.tasks.length;
  assert.match(await send(project, '修复代码', { from: { userid: 'alice.smith' } }), /生成本人绑定码|不会自动获得/);
  assert.equal(environment.app.platform.state.tasks.length, taskCount);
  assert.match(await send(project, '/projects', { from: { userid: userId } }), /当前项目/);
  assert.match(await send(project, '/help', { from: { userid: userId }, chattype: 'group' }), /仅支持/);
});

test('two project robots isolate binding, conversations, deduplication, approvals, status and delivery', async context => {
  const environment = await setup(context);
  const { api, projects: [first, second], save, send, bind, endpoint, notifications, replies } = environment;
  assert.equal((await save(first)).status, 200);
  assert.equal((await save(second)).status, 200);
  assert.equal((await save(second, { botId: `bot-${first.id}`, enabled: false })).status, 409);
  assert.match(await send(first, '修复代码'), /不会自动获得/);
  const firstCode = (await api(`${endpoint(first)}/bind`, {})).body.command;
  await bind(second);
  assert.match(await send(second, firstCode), /过期/);
  await send(first, firstCode);
  assert.equal(environment.app.settings.value.projectWecom[first.id].ownerUserId, 'remote-owner');
  assert.match(await send(first, firstCode, { from: { userid: 'stranger' } }), /过期/);
  const count = replies.length;
  await send(first, '修复代码', { aibotid: `bot-${second.id}` });
  assert.equal(replies.length, count);
  assert.match(await send(first, `/use ${second.id}`), /不能切换/);
  assert.match(await send(first, '/projects'), /项目 A/);
  assert.doesNotMatch(replies.at(-1).text, /项目 B/);
  assert.match(await send(first, '修复代码', { chattype: 'group', chatid: 'group-a' }), /仅支持|请管理员/);
  const rebinding = (await api(`${endpoint(first)}/bind`, {})).body.command;
  await send(first, '修复两个仓库', { msgid: 'same-remote-id' });
  await send(first, '修复两个仓库', { msgid: 'same-remote-id' });
  assert.equal(environment.app.platform.state.tasks.length, 1);
  assert.match(await send(first, rebinding, { from: { userid: 'stranger' } }), /消息任务结束/);
  assert.equal((await save(first)).status, 409);
  await send(second, '修复两个仓库', { msgid: 'same-remote-id' });
  assert.equal(environment.app.platform.state.tasks.length, 2);
  const [firstTask, secondTask] = environment.app.platform.state.tasks;
  assert.notEqual(firstTask.conversationId, secondTask.conversationId);
  const approval = await waitFor(() => environment.app.platform.state.approvals.find(item => item.taskId === firstTask.id && item.status === 'pending'), Boolean);
  const approvalNotice = (await waitFor(() => notifications, entries => entries.some(entry => entry.text.includes('【需要确认】')))).find(entry => entry.text.includes('【需要确认】'));
  assert.match(approvalNotice.text, /原因：确定性测试替身请求修改/);
  assert.doesNotMatch(approvalNotice.text, /"itemId"|"reason"/);
  assert.ok(!approvalNotice.text.includes(approval.id));
  assert.match(await send(second, `/approve ${approval.id}`), /待确认事项不存在/);
  assert.equal(approval.status, 'pending');
  assert.match(await send(second, `/status ${firstTask.id}`), /只能查看或取消自己的任务|不能操作其他项目/);
  assert.match(await send(second, `/cancel ${firstTask.id}`), /只能查看或取消自己的任务|不能操作其他项目/);
  assert.equal(firstTask.status, 'waiting_approval');
  await send(first, '批准');
  assert.equal((await finishTask(api, firstTask.id)).status, 'completed');
  assert.equal((await finishTask(api, secondTask.id)).status, 'completed');
  await waitFor(() => firstTask.delivery?.status === 'sent' && secondTask.delivery?.status === 'sent', Boolean);
  assert.ok(notifications.every(entry => entry.userId === 'remote-owner' && !entry.text.includes(entry.projectId === first.id ? secondTask.id : firstTask.id)));
  const originalThread = environment.app.platform.state.bindings.find(entry => entry.projectId === first.id).conversationId;
  await send(first, '/new');
  assert.notEqual(environment.app.platform.state.bindings.find(entry => entry.projectId === first.id).conversationId, originalThread);
  const secondThread = environment.app.platform.state.bindings.find(entry => entry.projectId === second.id).conversationId;
  await environment.app.personal.drain();
  secondTask.delivery = { signature: 'completed:', status: 'failed', attempts: 1, nextAt: 0 };
  delete secondTask.wecomDelivery;
  await environment.app.platform.persist();
  await environment.restart();
  assert.equal(environment.app.platform.state.bindings.find(entry => entry.projectId === second.id).conversationId, secondThread);
  const persistedTask = environment.app.platform.state.tasks[0];
  const previousNotifications = notifications.length;
  await environment.app.personal.gateways.get(first.id).notify(persistedTask);
  assert.equal(notifications.length, previousNotifications);
  const retryTask = environment.app.platform.state.tasks[1];
  environment.app.personal.gateways.get(first.id).retry(retryTask);
  await environment.app.personal.drain();
  assert.equal(notifications.length, previousNotifications);
  environment.app.personal.gateways.get(second.id).retry(retryTask);
  await environment.app.personal.drain();
  assert.equal(notifications.length, previousNotifications + 1);
  assert.equal(notifications.at(-1).projectId, second.id);
  assert.equal(retryTask.delivery.attempts, 2);
  await send(first, '修复两个仓库', { msgid: 'same-remote-id' });
  assert.equal(environment.app.platform.state.tasks.length, 2);
  assert.equal((await api(`/api/tasks/${persistedTask.id}/retry-notification`, {})).status, 409);
});

test('rotation, rebinding, archive and restoration cannot redirect historical robot notifications', async context => {
  const environment = await setup(context);
  const { projects: [project, other], save, bind, send, api, endpoint, notifications } = environment;
  await save(project); await bind(project);
  await send(project, '修复两个仓库');
  const task = environment.app.platform.state.tasks[0];
  await finishTask(api, task.id);
  await waitFor(() => task.delivery?.status === 'sent', Boolean);
  const channelId = task.wecomChannelId;
  const version = environment.app.settings.value.version;
  assert.equal((await save(project, { secret: 'rotated-project-secret' })).status, 200);
  assert.equal(environment.app.settings.value.projectWecom[project.id].channelId, channelId);
  assert.equal((await save(project, { version })).status, 409);
  assert.equal(environment.app.platform.clean('rotated-project-secret'), '[REDACTED]');
  await bind(project, 'replacement-owner');
  const previousBindings = environment.app.platform.state.bindings.length;
  await send(project, '/new', { from: { userid: 'replacement-owner' } });
  assert.equal(environment.app.platform.state.bindings.length, previousBindings + 1);
  const gateway = environment.app.personal.gateways.get(project.id);
  assert.equal(gateway.owns(task), false);
  assert.match(await send(project, `/status ${task.id}`, { from: { userid: 'replacement-owner' } }), /只能查看或取消自己的任务/);
  assert.equal((await api(`/api/tasks/${task.id}/retry-notification`, {})).status, 409);
  const staleCode = (await api(`${endpoint(project)}/bind`, {})).body.command;
  assert.equal((await save(project, { botId: 'replacement-bot', secret: '' })).status, 400);
  assert.equal((await save(project, { botId: 'replacement-bot' })).status, 200);
  assert.notEqual(environment.app.settings.value.projectWecom[project.id].channelId, channelId);
  assert.equal(environment.app.settings.value.projectWecom[project.id].ownerUserId, '');
  assert.match(await send(project, staleCode), /过期/);
  await bind(project);
  const count = notifications.length;
  await environment.app.personal.gateways.get(project.id).notify(task);
  assert.equal(notifications.length, count);
  await save(other); await bind(other);
  assert.equal((await api(`/api/projects/${project.id}/workspace`, { action: 'archive', confirm: true })).status, 200);
  assert.equal(environment.app.personal.gateways.has(project.id), false);
  assert.equal((await api(`${endpoint(project)}/bind`, {})).status, 409);
  assert.equal(environment.app.personal.wecom(other.id).status, 'authenticated');
  assert.equal((await api(`/api/projects/${project.id}/workspace`, { action: 'restore' })).status, 200);
  assert.equal(environment.app.personal.wecom(project.id).status, 'authenticated');
  const backup = await api('/api/backups', { confirm: true });
  assert.equal(backup.status, 200, backup.body.error);
  const directory = join(environment.directory, 'restored');
  await restorePersonal(backup.body.filename, directory);
  const restored = await startPersonal({ dataDir: directory, port: 0, mode: 'fixture' });
  try {
    assert.equal(Object.keys(restored.settings.value.projectWecom).length, 2);
    assert.ok(Object.values(restored.settings.value.projectWecom).every(record => !record.enabled));
    assert.equal(restored.personal.gateways.size, 0);
  } finally { await restored.close(); }
});

test('legacy global robot migrates disabled and requires explicit project adoption and new identity binding', async context => {
  const environment = await setup(context);
  const { api, projects: [first, second], endpoint, send, bind } = environment;
  await environment.app.settings.mutate(next => {
    delete next.projectWecom;
    next.wecom = { botId: 'legacy-bot', secret: 'legacy-project-secret', ownerUserId: 'legacy-owner', enabled: true };
  });
  const version = environment.app.settings.value.version;
  environment.app.platform.state.bindings.push({ userId: 'owner', projectId: second.id, conversationId: 'old-global-conversation' });
  await environment.app.platform.persist();
  await environment.restart();
  assert.equal(environment.app.settings.value.version, version + 1);
  assert.equal(environment.app.settings.value.wecom.enabled, false);
  assert.equal(environment.app.personal.gateways.size, 0);
  const metadata = (await api('/api/settings')).body;
  assert.equal(metadata.legacyWecom.botId, 'legacy-bot');
  assert.ok(!JSON.stringify(metadata).includes('legacy-project-secret'));
  await environment.restart();
  assert.equal(environment.app.settings.value.version, version + 1);
  assert.equal((await api(endpoint(first), { version: version + 1, importLegacy: true })).status, 409);
  const imported = await api(endpoint(first), { version: version + 1, importLegacy: true, confirm: true, enabled: true });
  assert.equal(imported.status, 200, imported.body.error);
  assert.equal(imported.body.wecom.ownerUserId, '');
  assert.equal((await api('/api/settings')).body.legacyWecom, null);
  assert.match(await send(first, '/projects', { from: { userid: 'legacy-owner' } }), /不会自动获得/);
  await bind(first);
  await send(first, '/new');
  assert.equal(environment.app.platform.state.bindings.length, 2);
  assert.equal(environment.app.platform.state.bindings.find(record => record.id).projectId, first.id);
  assert.equal((await api(endpoint(second), { version: environment.app.settings.value.version, importLegacy: true, confirm: true })).status, 409);
});

test('robot change pauses inbound handling before checking active tasks and drains old delivery', async context => {
  const environment = await setup(context);
  const { projects: [project], save, bind } = environment;
  await save(project); await bind(project);
  const gateway = environment.app.personal.gateways.get(project.id);
  let release;
  let entered;
  const waiting = new Promise(resolve => { entered = resolve; });
  gateway.client.reply = async () => { entered(); await new Promise(resolve => { release = resolve; }); };
  const handling = gateway.accept({ body: { aibotid: gateway.scope.botId, msgid: 'pending', chattype: 'single', from: { userid: 'remote-owner' }, msgtype: 'text', text: { content: '/projects' } } });
  await waiting;
  const changing = environment.app.personal.saveWecom(project.id, { version: environment.app.settings.value.version, botId: gateway.scope.botId, secret: '', enabled: false });
  await waitFor(() => gateway.paused, Boolean);
  await gateway.accept({ body: { aibotid: gateway.scope.botId, msgid: 'must-not-run', chattype: 'single', from: { userid: 'remote-owner' }, msgtype: 'text', text: { content: '修复代码' } } });
  assert.equal(environment.app.platform.state.tasks.length, 0);
  release(); await handling; await changing;
  assert.equal(gateway.closed, true);
  assert.equal(environment.app.personal.wecom(project.id).status, 'disabled');
});

test('enabled project robot groups work without binding and isolate sender conversations and approvals', async context => {
  const environment = await setup(context);
  const { projects: [project], save, send, api, notifications } = environment;
  assert.equal((await save(project, { groupEnabled: true })).status, 200);
  const fromA = { chattype: 'group', chatid: 'team-room-1', from: { userid: 'group-member-a' } };
  const fromB = { chattype: 'group', chatid: 'team-room-1', from: { userid: 'group-member-b' } };

  assert.match(await send(project, '/whoami', fromA), /群聊 chatid：team-room-1/);
  assert.match(await send(project, '@devport-bot /bind', fromA), /群聊无需绑定/);
  assert.equal('members' in environment.app.settings.value.projectWecom[project.id], false);

  await send(project, '修复两个仓库', { ...fromA, msgid: randomUUID() });
  const taskA = await waitFor(() => environment.app.platform.state.tasks.find(item => item.text === '修复两个仓库'), Boolean);
  await send(project, '只解释 群任务 B', { ...fromB, msgid: randomUUID() });
  const taskB = await waitFor(() => environment.app.platform.state.tasks.find(item => item.text === '只解释 群任务 B'), Boolean);
  assert.notEqual(taskA.conversationId, taskB.conversationId);
  const channelId = environment.app.settings.value.projectWecom[project.id].channelId;
  assert.deepEqual(taskA.channel, { provider: 'wecom', id: channelId, recipient: 'team-room-1', senderId: 'group-member-a', group: true });
  assert.deepEqual(taskB.channel, { provider: 'wecom', id: channelId, recipient: 'team-room-1', senderId: 'group-member-b', group: true });

  const approval = await waitFor(() => environment.app.platform.state.approvals.find(item => item.taskId === taskA.id && item.status === 'pending'), Boolean);
  assert.match(await send(project, '/approvals', fromB), /当前没有待确认事项/);
  assert.match(await send(project, `/approve ${approval.id}`, fromB), /待确认事项不存在|没有待确认/);
  assert.equal(approval.status, 'pending');
  await send(project, '批准', fromA);
  assert.equal((await finishTask(api, taskA.id)).status, 'completed');
  assert.equal((await finishTask(api, taskB.id)).status, 'completed');
  await waitFor(
    () => notifications.filter(entry => entry.projectId === project.id && entry.userId === 'team-room-1'),
    entries => entries.some(entry => entry.text.includes('已修复')) && entries.some(entry => entry.text.includes('协议测试')),
  );
});

test('project robot persists mixed images and files in their original Codex input order', async context => {
  const environment = await setup(context);
  const { projects: [project], save, bind, send, api } = environment;
  await save(project); await bind(project);
  const gateway = environment.app.personal.gateways.get(project.id);
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  gateway.client.downloadFile = async url => url.endsWith('.png')
    ? { buffer: png, filename: '架构图.png' }
    : { buffer: Buffer.from('file attachment'), filename: '说明.txt' };

  const before = environment.app.platform.state.tasks.length;
  await send(project, '', {
    msgid: randomUUID(), msgtype: 'mixed',
    mixed: { msg_item: [
      { msgtype: 'text', text: { content: '先看架构。' } },
      { msgtype: 'image', image: { url: 'https://files.example/architecture.png', aeskey: 'image-key' } },
      { msgtype: 'text', text: { content: '再读说明。' } },
    ] },
  });
  const mixedTask = await waitFor(() => environment.app.platform.state.tasks.length > before && environment.app.platform.state.tasks.at(-1), Boolean);
  assert.deepEqual(mixedTask.messageParts.map(part => part.type), ['text', 'image', 'text']);
  assert.equal(mixedTask.attachments.length, 1);
  assert.equal(mixedTask.attachments[0].type, 'image');
  const completedMixed = await finishTask(api, mixedTask.id);
  assert.equal(completedMixed.status, 'completed', completedMixed.error);
  assert.deepEqual(lastAgentJson(completedMixed).input.map(item => item.type), ['text', 'localImage', 'text']);

  const previous = environment.app.platform.state.tasks.length;
  await send(project, '', {
    msgid: randomUUID(), msgtype: 'file',
    file: { url: 'https://files.example/notes.txt', aeskey: 'file-key' },
  });
  const fileTask = await waitFor(() => environment.app.platform.state.tasks.length > previous && environment.app.platform.state.tasks.at(-1), Boolean);
  assert.deepEqual(fileTask.messageParts, [{ type: 'file', id: fileTask.attachments[0].id }]);
  assert.equal(fileTask.attachments[0].type, 'file');
  assert.equal(fileTask.attachments[0].name, '说明.txt');
  const completedFile = await finishTask(api, fileTask.id);
  assert.equal(completedFile.status, 'completed', completedFile.error);
  const input = lastAgentJson(completedFile).input;
  assert.deepEqual(input.map(item => item.type), ['mention']);
  assert.match(input[0].path.replaceAll('\\', '/'), /\/files\/attachments\/att_[a-f0-9]{24}\.txt$/);
});
