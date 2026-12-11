import test from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startPersonal } from '../src/personal.mjs';
import { seedRepositories } from '../scripts/sample.mjs';
import { startWechat, WechatApi } from '../src/wechat.mjs';
import { finishTask, waitFor } from './helpers.mjs';

const appId = 'wxdevporttest123456';
const encodingAESKey = randomBytes(32).toString('base64').slice(0, 43);

function sign(token, timestamp, nonce, encrypted = '') {
  return createHash('sha1').update([token, timestamp, nonce, encrypted].sort().join('')).digest('hex');
}

function encryptPayload(record, value) {
  const key = Buffer.from(`${record.encodingAESKey}=`, 'base64');
  const random = randomBytes(16);
  const message = Buffer.from(value);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(message.length);
  const raw = Buffer.concat([random, length, message, Buffer.from(record.appId)]);
  const padding = 32 - raw.length % 32;
  const padded = Buffer.concat([raw, Buffer.alloc(padding, padding)]);
  const cipher = createCipheriv('aes-256-cbc', key, key.subarray(0, 16));
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(padded), cipher.final()]).toString('base64');
}

function xml(fields) {
  return `<xml>${Object.entries(fields).map(([key, value]) => `<${key}><![CDATA[${value}]]></${key}>`).join('')}</xml>`;
}

function query(record, extra = {}) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = randomUUID().replaceAll('-', '');
  const encrypted = extra.encrypted || '';
  const parameters = {
    timestamp,
    nonce,
    signature: sign(record.token, timestamp, nonce),
    ...(encrypted ? { encrypt_type: 'aes', msg_signature: sign(record.token, timestamp, nonce, encrypted) } : {}),
    ...(extra.echostr ? { echostr: extra.echostr } : {}),
    ...(extra.badSignature ? { msg_signature: '0'.repeat(40) } : {}),
  };
  return new URLSearchParams(parameters);
}

function jsonResponse(value) {
  return new Response(JSON.stringify(value), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

function fakeNetwork(media = []) {
  const calls = { tokens: 0, sent: [], media: [] };
  return {
    calls,
    fetch: async (input, init = {}) => {
      const url = new URL(String(input));
      if (url.pathname === '/cgi-bin/token') {
        calls.tokens += 1;
        return jsonResponse({ access_token: `wechat-token-${calls.tokens}`, expires_in: 7200 });
      }
      if (url.pathname === '/cgi-bin/message/custom/send') {
        calls.sent.push(JSON.parse(init.body));
        return jsonResponse({ errcode: 0, errmsg: 'ok' });
      }
      if (url.pathname === '/cgi-bin/media/get') {
        const item = media.shift();
        assert.ok(item, `unexpected media download: ${url.searchParams.get('media_id')}`);
        calls.media.push(url.searchParams.get('media_id'));
        return new Response(item.buffer, {
          status: 200,
          headers: { 'Content-Type': item.type, ...(item.filename ? { 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(item.filename)}` } : {}) },
        });
      }
      throw new Error(`unexpected WeChat API request: ${url.pathname}`);
    },
  };
}

async function setup(context) {
  const directory = await mkdtemp(join(tmpdir(), 'devport-wechat-'));
  const dataDir = join(directory, 'app');
  const app = await startPersonal({ dataDir, port: 0, mode: 'fixture' });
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
  await api('/api/session/setup', { code: app.session.bootstrap, password: 'wechat-test-password' });
  const model = (await api('/api/model-connections', {
    name: '微信模型', model: 'fixture', baseUrl: 'https://example.invalid/v1', apiKey: 'wechat-test-model-key',
  })).body;
  const created = await api('/api/projects', {
    name: '微信项目', modelConnectionId: model.id, repositories: await seedRepositories(join(directory, 'repos')),
  });
  assert.equal(created.status, 201, created.body.error);
  context.after(async () => { await app.close(); await rm(directory, { recursive: true, force: true }); });
  return { app, api, project: created.body.project, endpoint: `/api/projects/${created.body.project.id}/wechat` };
}

async function save(environment, input = {}) {
  return environment.api(environment.endpoint, {
    version: environment.app.settings.value.version,
    appId,
    appSecret: 'wechat-test-app-secret',
    token: 'wechat-server-token',
    encodingAESKey,
    enabled: true,
    ...input,
  });
}

async function useFakeNetwork(environment, network) {
  environment.app.personal.startWechatGateway = (platform, scope) => startWechat(platform, scope, { fetch: network.fetch });
  await environment.app.personal.connect(environment.project.id);
}

function record(environment) {
  return environment.app.settings.value.projectWechat[environment.project.id];
}

async function sendMessage(environment, fields, { encrypted = false } = {}) {
  const current = record(environment);
  const encryptedBody = encrypted ? encryptPayload(current, xml(fields)) : '';
  const body = encrypted
    ? `<xml><ToUserName><![CDATA[gh_test]]></ToUserName><Encrypt><![CDATA[${encryptedBody}]]></Encrypt></xml>`
    : xml(fields);
  return fetch(`${environment.app.url}/api/wechat/${current.channelId}?${query(current, { encrypted: encryptedBody })}`, {
    method: 'POST', headers: { 'Content-Type': 'text/xml' }, body,
  });
}

async function bind(environment, openId) {
  const issued = await environment.api(`${environment.endpoint}/bind`, {});
  assert.equal(issued.status, 200, issued.body.error);
  const response = await sendMessage(environment, {
    ToUserName: 'gh_test', FromUserName: openId, CreateTime: String(Date.now()), MsgType: 'text',
    Content: issued.body.command, MsgId: randomUUID(),
  });
  assert.equal(response.status, 200);
  await waitFor(() => record(environment).ownerOpenId, value => value === openId);
}

test('WeChat saves keys without self-invalidating, verifies plain and AES webhooks, binds and runs a text task', async context => {
  const environment = await setup(context);
  let saved = await save(environment);
  assert.equal(saved.status, 200, saved.body.error);
  const channelId = record(environment).channelId;
  assert.equal(saved.body.wechat.encryptionConfigured, true);
  saved = await environment.api(environment.endpoint, {
    version: environment.app.settings.value.version,
    appId, appSecret: '', token: '', encodingAESKey: '', enabled: true,
  });
  assert.equal(saved.status, 200, saved.body.error);
  assert.equal(record(environment).channelId, channelId);
  assert.equal(record(environment).encodingAESKey, encodingAESKey);

  const plain = 'plain-echo';
  const plainResponse = await fetch(`${environment.app.url}/api/wechat/${channelId}?${query(record(environment), { echostr: plain })}`);
  assert.equal(plainResponse.status, 200);
  assert.equal(await plainResponse.text(), plain);

  const echo = 'encrypted-echo';
  const encryptedEcho = encryptPayload(record(environment), echo);
  const aesResponse = await fetch(`${environment.app.url}/api/wechat/${channelId}?${query(record(environment), { encrypted: encryptedEcho, echostr: encryptedEcho })}`);
  assert.equal(aesResponse.status, 200);
  assert.equal(await aesResponse.text(), echo);
  const badResponse = await fetch(`${environment.app.url}/api/wechat/${channelId}?${query(record(environment), { encrypted: encryptedEcho, echostr: encryptedEcho, badSignature: true })}`);
  assert.equal(badResponse.status, 403);

  const network = fakeNetwork();
  await useFakeNetwork(environment, network);
  const openId = 'wechat-openid-001';
  let response = await sendMessage(environment, {
    ToUserName: 'gh_test', FromUserName: openId, CreateTime: String(Date.now()), MsgType: 'text', Content: '/whoami', MsgId: randomUUID(),
  });
  assert.equal(response.status, 200);
  await waitFor(() => network.calls.sent, sent => sent.some(message => message.text.content.includes(openId)));

  await bind(environment, openId);
  const before = environment.app.platform.state.tasks.length;
  response = await sendMessage(environment, {
    ToUserName: 'gh_test', FromUserName: openId, CreateTime: String(Date.now()), MsgType: 'text', Content: '只解释 微信任务', MsgId: randomUUID(),
  }, { encrypted: true });
  assert.equal(response.status, 200);
  const task = await waitFor(() => environment.app.platform.state.tasks.length > before && environment.app.platform.state.tasks.at(-1), Boolean);
  assert.equal(task.source, 'wechat');
  assert.equal(task.channel.recipient, openId);
  assert.equal(task.channel.senderId, openId);
  assert.equal(task.text, '只解释 微信任务');
  const completed = await finishTask(environment.api, task.id);
  assert.equal(completed.status, 'completed', completed.error);
});

test('WeChat turns images and files into Codex inputs and refreshes an expired access token', async context => {
  const environment = await setup(context);
  assert.equal((await save(environment)).status, 200);
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  const network = fakeNetwork([
    { buffer: png, type: 'image/png', filename: '截图.png' },
    { buffer: Buffer.from('hello from a text file'), type: 'text/plain', filename: '说明.txt' },
  ]);
  await useFakeNetwork(environment, network);
  const openId = 'wechat-openid-002';
  await bind(environment, openId);

  let before = environment.app.platform.state.tasks.length;
  await sendMessage(environment, {
    ToUserName: 'gh_test', FromUserName: openId, CreateTime: String(Date.now()), MsgType: 'image', MediaId: 'media-image', MsgId: randomUUID(),
  });
  const imageTask = await waitFor(() => environment.app.platform.state.tasks.length > before && environment.app.platform.state.tasks.at(-1), Boolean);
  assert.deepEqual(imageTask.messageParts.map(part => part.type), ['image']);
  assert.equal(imageTask.attachments[0].name, '截图.png');
  assert.equal(imageTask.attachments[0].mediaType, 'image/png');
  const completedImage = await finishTask(environment.api, imageTask.id);
  assert.equal(completedImage.status, 'completed', completedImage.error);
  const imageInput = JSON.parse(completedImage.items.findLast(item => item.type === 'agentMessage' && item.text.trim().startsWith('{')).text).input;
  assert.deepEqual(imageInput.map(item => item.type), ['localImage']);

  before = environment.app.platform.state.tasks.length;
  await sendMessage(environment, {
    ToUserName: 'gh_test', FromUserName: openId, CreateTime: String(Date.now()), MsgType: 'file', MediaId: 'media-file', MsgId: randomUUID(),
  });
  const fileTask = await waitFor(() => environment.app.platform.state.tasks.length > before && environment.app.platform.state.tasks.at(-1), Boolean);
  assert.deepEqual(fileTask.messageParts.map(part => part.type), ['file']);
  assert.equal(fileTask.attachments[0].name, '说明.txt');
  assert.equal(fileTask.attachments[0].type, 'file');
  const completedFile = await finishTask(environment.api, fileTask.id);
  assert.equal(completedFile.status, 'completed', completedFile.error);
  const fileInput = JSON.parse(completedFile.items.findLast(item => item.type === 'agentMessage' && item.text.trim().startsWith('{')).text).input;
  assert.deepEqual(fileInput.map(item => item.type), ['mention']);

  let tokenCalls = 0;
  let sends = 0;
  const retrying = new WechatApi(record(environment), environment.app.platform, {
    fetch: async input => {
      const url = new URL(String(input));
      if (url.pathname === '/cgi-bin/token') {
        tokenCalls += 1;
        return jsonResponse({ access_token: `refresh-token-${tokenCalls}`, expires_in: 7200 });
      }
      sends += 1;
      return url.searchParams.get('access_token') === 'refresh-token-1'
        ? jsonResponse({ errcode: 40001, errmsg: 'invalid credential' })
        : jsonResponse({ errcode: 0, errmsg: 'ok' });
    },
  });
  assert.deepEqual(await retrying.sendText(openId, 'retry'), { errcode: 0, errmsg: 'ok' });
  assert.equal(tokenCalls, 2);
  assert.equal(sends, 2);
});
