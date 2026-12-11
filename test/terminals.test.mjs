import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { startPersonal } from '../src/personal.mjs';
import { seedRepositories } from '../scripts/sample.mjs';
import { waitFor } from './helpers.mjs';
import { backupPersonal } from '../src/backup.mjs';

async function setup(context) {
  const directory = await mkdtemp(join(tmpdir(), 'devport-terminal-test-'));
  const app = await startPersonal({ dataDir: join(directory, 'data'), mode: 'fixture', port: 0 });
  context.after(async () => { await app.close(); await rm(directory, { recursive: true, force: true }); });
  const model = await app.platform.connections.save({ name: 'fixture', model: 'fixture', baseUrl: 'https://example.invalid/v1', apiKey: 'test-model-key' });
  const { project, workspace } = await app.platform.createProject({ name: 'Terminal fixture', repositories: await seedRepositories(join(directory, 'repos')), modelConnectionId: model.id, allowedUsers: ['owner'] });
  const response = await fetch(`${app.url}/api/session/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-DevPort-Client': 'studio' }, body: JSON.stringify({ code: app.session.bootstrap, password: 'test-terminal-password' }) });
  const cookie = response.headers.get('set-cookie').split(';')[0];
  const children = [];
  app.runtime.inspect = async () => ({ running: true });
  app.terminals.spawn = (command, args, options) => {
    assert.equal(command, 'docker'); assert.ok(args.includes('/usr/bin/python3')); assert.ok(args.includes(workspace.container));
    assert.ok(!Object.hasOwn(options.env, 'CODEX_API_KEY')); assert.ok(!JSON.stringify(args).includes('test-model-key'));
    const child = new EventEmitter();
    child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
    child.input = ''; child.stdin.on('data', data => { child.input += data; });
    child.stdin.once('finish', () => { child.stdout.end(); child.stderr.end(); child.emit('close', 0); });
    child.kill = () => child.stdin.end(); children.push(child); return child;
  };
  const connect = (headers = { Cookie: cookie, Origin: app.url }, id = project.id) => {
    const socket = new WebSocket(`${app.url.replace('http:', 'ws:')}/api/projects/${id}/terminal`, { headers });
    const messages = [];
    socket.on('message', (data, binary) => messages.push(binary ? data : JSON.parse(data.toString())));
    const opened = new Promise((resolve, reject) => {
      socket.once('open', () => resolve({ socket, messages }));
      socket.once('unexpected-response', (_, result) => { result.resume(); socket.terminate(); reject(Object.assign(new Error('rejected'), { status: result.statusCode })); });
      socket.once('error', reject);
    });
    return opened;
  };
  return { app, project, workspace, cookie, children, connect };
}

test('终端拒绝无登录、跨域、伪造 Host 和非 Docker；不创建宿主机 shell', async context => {
  const env = await setup(context);
  await assert.rejects(env.connect({ Origin: env.app.url }), error => error.status === 401);
  await assert.rejects(env.connect({ Cookie: env.cookie, Origin: 'https://attacker.invalid' }), error => error.status === 403);
  await assert.rejects(env.connect({ Cookie: env.cookie, Origin: env.app.url, Host: 'attacker.invalid' }), error => error.status === 403);
  await assert.rejects(env.connect({ Cookie: env.cookie }), error => error.status === 403);
  await assert.rejects(env.connect(), error => error.status === 409);
  env.app.platform.config.mode = 'docker';
  await assert.rejects(env.connect(undefined, 'prj_deadbeef'), error => error.status === 404);
  assert.equal(env.children.length, 0);
});

test('终端双向传输、尺寸、中断字符与多字节输出；活动连接阻止重建和备份', async context => {
  const env = await setup(context); env.app.platform.config.mode = 'docker';
  const { socket, messages } = await env.connect();
  await waitFor(() => messages, value => value.some(item => item.type === 'ready'));
  socket.send(JSON.stringify({ type: 'input', data: '你好\u0003' }));
  socket.send(JSON.stringify({ type: 'resize', cols: 103, rows: 31 }));
  await waitFor(() => env.children[0].input, value => value.includes('resize'));
  const input = env.children[0].input.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(Buffer.from(input[0].data, 'base64').toString(), '你好\u0003');
  assert.equal(input[1].cols, 103);
  env.children[0].stdout.write('\u001b[32m终端\u001b[0m');
  await waitFor(() => messages, value => value.some(Buffer.isBuffer));
  assert.equal(messages.find(Buffer.isBuffer).toString(), '\u001b[32m终端\u001b[0m');
  await assert.rejects(env.app.personal.workspaceAction(env.project.id, { action: 'rebuild', confirm: true }), /结束.*终端/);
  await assert.rejects(backupPersonal(env.app.platform), /结束终端/);
  socket.close();
  await waitFor(() => env.app.terminals.count(env.workspace.id), value => value === 0);
  assert.equal(env.children[0].stdin.writableEnded, true);
});

test('会话注销立即关闭终端，不让已连接的 WebSocket 绕过登录失效', async context => {
  const env = await setup(context); env.app.platform.config.mode = 'docker';
  const { messages } = await env.connect();
  await waitFor(() => messages, value => value.some(item => item.type === 'ready'));
  await env.app.session.logout({ setHeader() {} });
  await waitFor(() => env.app.terminals.hasActive(), value => !value);
  assert.equal(env.children[0].stdin.writableEnded, true);
});

test('输出等待浏览器完成解析后才继续读取，避免终端渲染队列无界增长', async context => {
  const env = await setup(context); env.app.platform.config.mode = 'docker';
  const { socket, messages } = await env.connect();
  await waitFor(() => messages, value => value.some(item => item.type === 'ready'));
  const output = env.children[0].stdout;
  output.write(Buffer.alloc(262144, 65));
  await waitFor(() => messages, value => value.some(Buffer.isBuffer));
  assert.equal(output.isPaused(), true);
  output.write(Buffer.from('AFTER_ACK'));
  assert.equal(messages.filter(Buffer.isBuffer).length, 1);
  socket.send(JSON.stringify({ type: 'ack', bytes: 262144 }));
  await waitFor(() => messages, value => value.filter(Buffer.isBuffer).length === 2);
  assert.equal(messages.filter(Buffer.isBuffer)[1].toString(), 'AFTER_ACK');
  socket.send(JSON.stringify({ type: 'ack', bytes: 999999 }));
  await waitFor(() => env.app.terminals.hasActive(), value => !value);
});

test('终端限额、无效控制消息和归档/维护边界', async context => {
  const env = await setup(context); env.app.platform.config.mode = 'docker';
  const first = await env.connect(); const second = await env.connect();
  await assert.rejects(env.connect(), error => error.status === 409);
  await waitFor(() => first.messages, value => value.some(item => item.type === 'ready'));
  first.socket.send(JSON.stringify({ type: 'resize', cols: 99999, rows: 20 }));
  second.socket.close();
  await waitFor(() => env.app.terminals.hasActive(), value => !value);
  env.project.archived = true;
  await assert.rejects(env.connect(), error => error.status === 409);
  env.project.archived = false; env.workspace.setupStatus = 'running';
  await assert.rejects(env.connect(), error => error.status === 409);
  env.workspace.setupStatus = 'failed';
  const recovered = await env.connect(); recovered.socket.close();
  await waitFor(() => env.app.terminals.hasActive(), value => !value);
});

test('连接检查期间注销不启动容器进程，服务关闭会等待终端回收', async context => {
  const env = await setup(context); env.app.platform.config.mode = 'docker';
  let resume;
  env.app.runtime.inspect = () => new Promise(resolve => { resume = resolve; });
  const { socket } = await env.connect(); socket.close();
  await waitFor(() => [...env.app.terminals.entries][0]?.ended, Boolean);
  resume({ running: true });
  await waitFor(() => env.app.terminals.hasActive(), value => !value);
  assert.equal(env.children.length, 0);
  env.app.runtime.inspect = async () => ({ running: true });
  const next = await env.connect();
  await waitFor(() => next.messages, value => value.some(item => item.type === 'ready'));
  await env.app.close(); assert.equal(env.app.terminals.hasActive(), false);
});
