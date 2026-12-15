import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startPersonal } from '../src/personal.mjs';
import { seedRepositories } from '../scripts/sample.mjs';
import { ClawbotApiError, ClawbotLoginManager, isClawbotAuthError, parseClawbotJson, startClawbot } from '../src/clawbot.mjs';
import { waitFor } from './helpers.mjs';

const owner = 'owner@im.wechat';
const botId = 'bot@im.bot';
const botToken = 'clawbot-secret-token-001';
const contextToken = 'clawbot-context-token-001';
const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

function json(value) {
  return new Response(JSON.stringify(value), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

function fakeNetwork({ pollStatuses = ['wait', 'scaned', 'confirmed'], updateFailures = 0, updateAuthFailure = false } = {}) {
  const calls = { qr: 0, polls: 0, updates: 0, cursors: [], media: 0, sent: [], typing: [], notifications: [] };
  const statuses = [...pollStatuses];
  let failures = updateFailures;
  let cursor = 0;
  const fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    if (url.pathname === '/ilink/bot/get_bot_qrcode') {
      calls.qr += 1;
      return json({ qrcode: 'qr-login-001', qrcode_img_content: 'https://weixin.qq.com/clawbot-login-001' });
    }
    if (url.pathname === '/ilink/bot/get_qrcode_status') {
      calls.polls += 1;
      const status = statuses.shift() || 'wait';
      if (status === 'confirmed') return json({ status, bot_token: botToken, ilink_bot_id: botId, ilink_user_id: owner, baseurl: 'https://ilinkai.weixin.qq.com' });
      return json({ status });
    }
    if (url.pathname === '/ilink/bot/getupdates') {
      calls.updates += 1;
      calls.cursors.push(JSON.parse(init.body || '{}').get_updates_buf || '');
      if (updateAuthFailure) return json({ ret: -14, errmsg: 'session expired' });
      if (failures > 0) { failures -= 1; throw new TypeError('network temporarily unavailable'); }
      await new Promise(resolve => setTimeout(resolve, 80));
      cursor += 1;
      return json({ ret: 0, msgs: [], get_updates_buf: `sync-${cursor}`, longpolling_timeout_ms: 1000 });
    }
    if (url.pathname === '/ilink/bot/sendmessage') {
      calls.sent.push(JSON.parse(init.body));
      return json({ ret: 0, message_id: '9223372036854775807' });
    }
    if (url.pathname === '/ilink/bot/getconfig') return json({ ret: 0, typing_ticket: 'typing-ticket-001' });
    if (url.pathname === '/ilink/bot/sendtyping') { calls.typing.push(JSON.parse(init.body)); return json({ ret: 0 }); }
    if (url.pathname === '/ilink/bot/msg/notifystart' || url.pathname === '/ilink/bot/msg/notifystop') {
      calls.notifications.push(url.pathname);
      return json({ ret: 0 });
    }
    if (url.hostname === 'media.test') {
      calls.media += 1;
      if (url.pathname.endsWith('.png')) return new Response(png, { status: 200, headers: { 'Content-Type': 'image/png' } });
      return new Response(Buffer.from('ClawBot attachment'), { status: 200, headers: { 'Content-Type': 'application/octet-stream' } });
    }
    throw new Error(`unexpected ClawBot request: ${url}`);
  };
  return { calls, fetch };
}

async function setup(context) {
  const directory = await mkdtemp(join(tmpdir(), 'devport-clawbot-'));
  const dataDir = join(directory, 'app');
  let app = await startPersonal({ dataDir, port: 0, mode: 'fixture' });
  let cookie;
  const api = async (path, input) => {
    const response = await fetch(`${app.url}${path}`, {
      method: input === undefined ? 'GET' : 'POST',
      headers: { Cookie: cookie || '', 'X-DevPort-Client': 'studio', 'Content-Type': 'application/json' },
      ...(input === undefined ? {} : { body: JSON.stringify(input) }),
    });
    if (response.headers.get('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
    return { status: response.status, body: await response.json() };
  };
  await api('/api/session/setup', { code: app.session.bootstrap, password: 'clawbot-test-password' });
  const model = (await api('/api/model-connections', {
    name: 'ClawBot 模型', model: 'fixture', baseUrl: 'https://example.invalid/v1', apiKey: 'clawbot-test-model-key',
  })).body;
  const created = await api('/api/projects', {
    name: 'ClawBot 项目', modelConnectionId: model.id, repositories: await seedRepositories(join(directory, 'repos')),
  });
  assert.equal(created.status, 201, created.body.error);
  context.after(async () => { await app.close(); await rm(directory, { recursive: true, force: true }); });
  return {
    get app() { return app; }, api, directory, dataDir, project: created.body.project,
    endpoint: `/api/projects/${created.body.project.id}/clawbot`,
    async restart(network) {
      await app.close();
      const realFetch = globalThis.fetch;
      globalThis.fetch = (input, init) => {
        const url = new URL(String(input));
        if (url.pathname.startsWith('/ilink/') || url.hostname === 'media.test') return network.fetch(input, init);
        return realFetch(input, init);
      };
      try { app = await startPersonal({ dataDir, port: 0, mode: 'fixture' }); }
      finally { globalThis.fetch = realFetch; }
      const response = await fetch(`${app.url}/api/session`, {
        method: 'POST', headers: { 'X-DevPort-Client': 'studio', 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: 'clawbot-test-password' }),
      });
      assert.equal(response.status, 200);
      cookie = response.headers.get('set-cookie').split(';')[0];
    },
  };
}

function useFakeNetwork(environment, network) {
  environment.app.personal.clawbotLogins = new ClawbotLoginManager({ fetch: network.fetch });
  environment.app.personal.startClawbotGateway = (platform, scope) => startClawbot(platform, scope, { fetch: network.fetch });
}

async function login(environment, network) {
  useFakeNetwork(environment, network);
  const started = await environment.api(environment.endpoint, { action: 'login' });
  assert.equal(started.status, 200, started.body.error);
  assert.match(started.body.qrDataUrl, /^data:image\/svg\+xml;base64,/);
  let result;
  for (let index = 0; index < 4; index += 1) {
    result = await environment.api(environment.endpoint, { action: 'poll', loginId: started.body.loginId });
    if (result.body.status === 'connected') break;
  }
  assert.equal(result.status, 200, result.body.error);
  assert.equal(result.body.status, 'connected');
  return started.body;
}

function incoming(fields = {}) {
  return {
    message_id: '9007199254740993', from_user_id: owner, context_token: contextToken,
    message_type: 1, message_state: 2,
    item_list: [{ type: 1, text_item: { text: '只解释 ClawBot 任务' } }],
    ...fields,
  };
}

function sentText(message) {
  return message?.msg?.item_list?.map(item => item.text_item?.text || '').join('') || '';
}

async function finishTask(api, taskId) {
  return waitFor(async () => {
    const state = (await api('/api/state')).body;
    for (const approval of state.approvals.filter(item => item.taskId === taskId && item.status === 'pending')) await api(`/api/approvals/${approval.id}`, { decision: 'accept' });
    return (await api(`/api/tasks/${taskId}`)).body;
  }, task => !['queued', 'running', 'waiting_approval', 'cancelling'].includes(task.status));
}

test('ClawBot QR login stores encrypted credentials, exposes metadata only, starts polling and logs out', async context => {
  const environment = await setup(context);
  const before = await environment.api(environment.endpoint);
  assert.equal(before.body.clawbot.status, 'not_configured');
  const network = fakeNetwork();
  await login(environment, network);
  const record = environment.app.settings.value.projectClawbot[environment.project.id];
  assert.equal(record.botToken, botToken);
  assert.equal(record.ilinkUserId, owner);
  assert.equal(record.enabled, true);
  assert.ok(environment.app.personal.clawbotGateways.has(environment.project.id));
  const metadata = await environment.api(environment.endpoint);
  assert.equal(metadata.body.clawbot.ownerUserId, owner);
  assert.equal(metadata.body.clawbot.contextConfigured, false);
  assert.ok(!JSON.stringify(metadata.body).includes(botToken));
  assert.ok(!JSON.stringify(environment.app.settings.metadata()).includes(botToken));
  assert.equal(environment.app.platform.clean(`token=${botToken}`).includes(botToken), false);
  await waitFor(() => environment.app.personal.clawbot(environment.project.id).status, status => status === 'connected');
  const loggedOut = await environment.api(environment.endpoint, { action: 'logout' });
  assert.equal(loggedOut.status, 200, loggedOut.body.error);
  assert.equal(loggedOut.body.clawbot.status, 'not_configured');
  assert.equal(environment.app.settings.value.projectClawbot[environment.project.id], undefined);
  assert.equal(environment.app.personal.clawbotGateways.has(environment.project.id), false);
});

test('ClawBot handles mixed text, image, voice transcription and file, de-duplicates before download and can inspect the running turn', async context => {
  const environment = await setup(context);
  const network = fakeNetwork();
  await login(environment, network);
  const gateway = await waitFor(() => environment.app.personal.clawbotGateways.get(environment.project.id), value => value && !value.closed);
  const message = incoming({
    item_list: [
      { type: 1, text_item: { text: '分析这张截图' } },
      { type: 2, image_item: { media: { full_url: 'https://media.test/screenshot.png' } } },
      { type: 3, voice_item: { text: '再读取附件' } },
      { type: 4, file_item: { file_name: 'notes.txt', media: { full_url: 'https://media.test/notes.txt' } } },
    ],
  });
  const before = environment.app.platform.state.tasks.length;
  await gateway.accept({ body: message, replyTo: owner });
  const task = await waitFor(() => environment.app.platform.state.tasks.length > before && environment.app.platform.state.tasks.at(-1), Boolean);
  assert.equal(task.source, 'clawbot');
  assert.equal(task.channel.recipient, owner);
  assert.deepEqual(task.messageParts.map(part => part.type), ['text', 'image', 'text', 'file']);
  assert.equal(task.attachments[0].mediaType, 'image/png');
  assert.equal(task.attachments[1].name, 'notes.txt');
  assert.equal(gateway.streams.has(task.id), true);
  task.items.push({ id: 'progress-test', type: 'agentMessage', status: 'completed', text: '自动过程更新', createdAt: new Date().toISOString() });
  gateway.scheduleStream(task.id, 0);
  await waitFor(() => network.calls.sent.map(sentText), values => values.some(text => text.includes('自动过程更新')));
  assert.equal(environment.app.settings.value.projectClawbot[environment.project.id].contexts[owner], contextToken);
  await waitFor(() => network.calls.typing, values => values.some(value => value.status === 1));
  const mediaBeforeDuplicate = network.calls.media;
  await gateway.accept({ body: message, replyTo: owner });
  assert.equal(environment.app.platform.state.tasks.length, before + 1);
  assert.equal(network.calls.media, mediaBeforeDuplicate);
  await gateway.accept({ body: incoming({ message_id: 'status-command', item_list: [{ type: 1, text_item: { text: '/status' } }] }), replyTo: owner });
  await waitFor(() => network.calls.sent.map(sentText), values => values.some(text => text.includes('【运行中】')));
  const sentBeforeFinish = network.calls.sent.length;
  const completed = await finishTask(environment.api, task.id);
  assert.equal(completed.status, 'completed', completed.error);
  await waitFor(() => network.calls.sent.length, count => count > sentBeforeFinish);
  await waitFor(() => gateway.streams.has(task.id), present => present === false);
  assert.ok(network.calls.typing.some(value => value.status === 2));
  assert.equal(gateway.streams.has(task.id), false);
  assert.ok(!network.calls.sent.map(sentText).some(text => text.includes('任务已接收')));
});

test('ClawBot reconnects after network failure and parses uint64 identifiers losslessly', async context => {
  const parsed = parseClawbotJson('{"message_id":9007199254740993,"svr_id":18446744073709551615,"text":"9007199254740993"}');
  assert.equal(parsed.message_id, '9007199254740993');
  assert.equal(parsed.svr_id, '18446744073709551615');
  assert.equal(parsed.text, '9007199254740993');
  const environment = await setup(context);
  const network = fakeNetwork({ updateFailures: 1 });
  await login(environment, network);
  await waitFor(() => environment.app.personal.clawbot(environment.project.id).status, status => status === 'reconnecting');
  assert.ok(environment.app.personal.clawbot(environment.project.id).reconnectAttempt >= 1);
  const connected = await waitFor(() => environment.app.personal.clawbot(environment.project.id), value => value.status === 'connected', 15000);
  assert.equal(connected.reconnectAttempt, 0);
  assert.equal(environment.app.personal.clawbotGateways.get(environment.project.id).closed, undefined);
});

test('ClawBot persists sync cursor and context across restart, resumes polling, and sends without a new inbound message', async context => {
  const environment = await setup(context);
  const network = fakeNetwork();
  await login(environment, network);
  await waitFor(() => environment.app.settings.value.projectClawbot[environment.project.id].syncBuf, Boolean);
  const savedCursor = environment.app.settings.value.projectClawbot[environment.project.id].syncBuf;
  await environment.app.personal.clawbotGateways.get(environment.project.id).accept({ body: incoming(), replyTo: owner });
  const cursorCallsBeforeRestart = network.calls.cursors.length;
  await environment.restart(network);
  assert.equal(environment.app.settings.value.projectClawbot[environment.project.id].contexts[owner], contextToken);
  const gateway = await waitFor(() => environment.app.personal.clawbotGateways.get(environment.project.id), value => value && !value.closed);
  await waitFor(() => network.calls.cursors.slice(cursorCallsBeforeRestart), values => values.includes(savedCursor));
  const sentBefore = network.calls.sent.length;
  await gateway.reply({ replyTo: owner }, '重启后仍可回复');
  assert.equal(network.calls.sent.length, sentBefore + 1);
  assert.equal(network.calls.sent.at(-1).msg.context_token, contextToken);
});

test('ClawBot marks expired credentials for reauthorization and rejects mutual channel enablement', async context => {
  assert.equal(isClawbotAuthError(new ClawbotApiError('expired', { status: 401 })), true);
  assert.equal(isClawbotAuthError(new ClawbotApiError('expired', { code: -14 })), true);
  assert.equal(isClawbotAuthError(new ClawbotApiError('rate limited', { status: 429 })), false);
  const environment = await setup(context);
  const network = fakeNetwork({ updateAuthFailure: true });
  await login(environment, network);
  await waitFor(() => environment.app.personal.clawbot(environment.project.id), value => value.status === 'reauth_required');
  assert.match(environment.app.personal.clawbot(environment.project.id).lastError, /重新扫码/);

  const projectId = environment.project.id;
  await environment.app.settings.setClawbotEnabled(projectId, {
    version: environment.app.settings.value.version, enabled: false,
  });
  await environment.app.settings.saveWechat(projectId, {
    version: environment.app.settings.value.version,
    appId: 'wx-devport-test-app-id', appSecret: 'wechat-app-secret-001', token: 'wechat-token-001', enabled: true,
  });
  await assert.rejects(environment.app.settings.setClawbotEnabled(projectId, {
    version: environment.app.settings.value.version, enabled: true,
  }), /不能同时启用/);
});
