import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RepositoryBranches, parseBranches } from '../src/repository-branches.mjs';
import { validateRepositoryLocation, validBranchName } from '../src/repository-location.mjs';
import { repositoryName, matchingCredentials, branchChoices, branchSource } from '../client/repository-editor.mjs';
import { startPersonal } from '../src/personal.mjs';
import { seedRepositories } from '../scripts/sample.mjs';
import { execute } from '../src/process.mjs';

const output = `ref: refs/heads/main\tHEAD\n${'a'.repeat(40)}\tHEAD\n${'b'.repeat(40)}\trefs/heads/main\n${'c'.repeat(64)}\trefs/heads/feature/中文\n${'a'.repeat(40)}\trefs/tags/v1\n`;
const settings = { value: { version: 1 }, gitFor() { return null; } };

test('解析全部远端分支、默认分支和 Unicode，不包含标签或伪 HEAD', () => {
  assert.deepEqual(parseBranches(output), { defaultBranch: 'main', branches: ['feature/中文', 'main'] });
  assert.deepEqual(parseBranches(''), { defaultBranch: null, branches: [] });
  assert.equal(parseBranches(output.replace('refs/heads/main\tHEAD', 'refs/heads/missing\tHEAD')).defaultBranch, null);
  assert.equal(parseBranches(Array.from({ length: 5000 }, (_, index) => `${'a'.repeat(40)}\trefs/heads/topic-${index}`).join('\n')).branches.length, 5000);
});

test('分支名称遵循 Git 安全规则，合法中文、斜线和版本名称可选', () => {
  for (const name of ['main', 'feature/中文', 'release/v1.2', 'team+fix']) assert.equal(validBranchName(name), true, name);
  for (const name of ['', '-force', '../main', 'main.lock', '.hidden/name', 'a//b', 'name@{1}', 'a\\b', 'a b', 'a:', 'name\nother', 'main.']) assert.equal(validBranchName(name), false, name);
  for (const url of ['file:///etc/passwd', 'http://example.com/a', 'https://name:password@example.com/a', 'https://example.com/a?secret=1', 'https://127.0.0.1/a', 'https://[::1]/a']) assert.throws(() => validateRepositoryLocation({ url }, {}, settings));
  assert.throws(() => validateRepositoryLocation({ url: '/tmp/repository' }, {}, settings));
});

test('读取分支去重、短缓存、显式刷新，凭证版本变化不复用旧缓存', async () => {
  let calls = 0;
  const localSettings = { ...settings, value: { version: 1 } };
  const reader = new RepositoryBranches({ mode: 'fixture' }, localSettings, async () => { calls += 1; return { stdout: output }; });
  const repository = { url: 'https://example.com/repo.git' };
  await Promise.all([reader.list(repository), reader.list(repository)]);
  await reader.list(repository); assert.equal(calls, 1);
  await reader.list({ ...repository, refresh: true }); assert.equal(calls, 2);
  localSettings.value.version += 1; await reader.list(repository); assert.equal(calls, 3);
});

test('分支探测不挂载代码或使用模型，密钥不进入参数；超时仅清理自有临时容器', async () => {
  const calls = [];
  const config = { mode: 'docker', image: 'fixture:image', installationId: 'test-installation' };
  const reader = new RepositoryBranches(config, { ...settings, gitFor() { return { username: 'git', token: 'private-test-key' }; } }, async (command, args, options) => {
    calls.push({ command, args, options });
    if (args[0] === 'run') throw new Error('命令已取消或超时');
    if (args[0] === 'inspect') return { stdout: JSON.stringify({ 'devport.installation': config.installationId, 'devport.branch-query': 'true' }) };
    return {};
  });
  await assert.rejects(reader.list({ url: 'https://example.com/repo.git', gitConnectionId: 'fixture' }), /读取分支超时/);
  assert.deepEqual(calls.map(call => call.args[0]), ['run', 'inspect', 'rm']);
  assert.equal(JSON.stringify(calls[0].args).includes('private-test-key'), false);
  assert.equal(calls[0].options.env.DEVPORT_GIT_PASSWORD, 'private-test-key');
  assert.ok(calls[0].args.includes('--pull=never'));
  assert.ok(!calls[0].args.includes('--mount'));
  assert.equal(calls[0].options.env.CODEX_API_KEY, undefined);
  calls.length = 0;
  reader.invoke = async (command, args) => { calls.push(args); if (args[0] === 'run') throw new Error('error'); return { stdout: '{}' }; };
  await assert.rejects(reader.list({ url: 'https://example.com/other.git' }));
  assert.equal(calls.some(args => args[0] === 'rm'), false);
});

test('大输出不会静默返回部分分支，失败不缓存且不泄露原始错误', async () => {
  const reader = new RepositoryBranches({ mode: 'fixture' }, settings, async () => ({ stdout: output, stdoutTruncated: true }));
  await assert.rejects(reader.list({ url: 'https://example.com/repo' }), /读取不完整/);
  reader.invoke = async () => { throw new Error('Authentication failed: private-test-key'); };
  await assert.rejects(reader.list({ url: 'https://example.com/repo' }), error => !error.message.includes('private-test-key') && error.message.includes('Git 凭证'));
  reader.invoke = async () => ({ stdout: output });
  assert.equal((await reader.list({ url: 'https://example.com/repo' })).branches.length, 2);
  const result = await execute(process.execPath, ['-e', "process.stdout.write('x'.repeat(100))"], { maxOutputLength: 50 });
  assert.equal(result.stdoutTruncated, true); assert.equal(result.stdout.length, 50);
});

test('未建项目也能读取真实 Git 分支；接口验证登录且不创建工作区', async context => {
  const directory = await mkdtemp(join(tmpdir(), 'devport-branch-list-'));
  const repositories = await seedRepositories(join(directory, 'repos'));
  await execute('git', ['-C', repositories[0].url, 'branch', 'feature/中文']);
  const app = await startPersonal({ dataDir: join(directory, 'data'), mode: 'fixture', port: 0 });
  context.after(async () => { await app.close(); await rm(directory, { recursive: true, force: true }); });
  const headers = { 'Content-Type': 'application/json', 'X-DevPort-Client': 'studio' };
  const request = path => fetch(`${app.url}${path}`, { method: 'POST', headers, body: JSON.stringify({ url: repositories[0].url }) });
  assert.equal((await request('/api/repositories/branches')).status, 401);
  const login = await fetch(`${app.url}/api/session/setup`, { method: 'POST', headers, body: JSON.stringify({ code: app.session.bootstrap, password: 'branch-list-test-password' }) });
  headers.Cookie = login.headers.get('set-cookie').split(';')[0];
  const response = await request('/api/repositories/branches');
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { defaultBranch: 'main', branches: ['feature/中文', 'main'] });
  assert.equal(app.platform.state.projects.length, 0);
  assert.equal(app.platform.state.workspaces.length, 0);
  assert.equal(app.platform.state.tasks.length, 0);
});

test('自动目录名与凭证匹配只减少输入，不猜分支、不越主机使用凭证', () => {
  assert.equal(repositoryName('https://example.com/team/frontend.git'), 'frontend');
  assert.equal(repositoryName('https://example.com/team/frontend.git', ['frontend', 'frontend-2']), 'frontend-3');
  assert.equal(repositoryName('https://example.com/中文.git'), 'repository');
  assert.equal(repositoryName('invalid'), '');
  const credentials = [{ id: 'first', origin: 'https://example.com' }, { id: 'second', origin: 'https://example.com:444' }];
  assert.deepEqual(matchingCredentials('https://example.com/repo', credentials), [credentials[0]]);
  assert.deepEqual(matchingCredentials('https://other.com/repo', credentials), []);
  assert.equal(branchChoices({ defaultBranch: 'trunk', branches: ['trunk', 'fix'] })[0].label, '默认分支 · trunk');
  assert.equal(branchChoices({ defaultBranch: 'trunk', branches: ['trunk'] }, 'local-work')[1].value, 'local-work');
});

test('快速改地址、换凭证或离开表单，旧请求不能覆盖新列表', async () => {
  const requests = []; const states = [];
  const source = branchSource((path, input) => new Promise((resolve, reject) => requests.push({ input, resolve, reject })), state => states.push(state));
  const first = source.load({ url: 'https://example.com/first' });
  const second = source.load({ url: 'https://example.com/second' });
  await Promise.resolve(); requests[1].resolve({ branches: ['new'], defaultBranch: 'new' }); await second;
  requests[0].resolve({ branches: ['old'], defaultBranch: 'old' }); await first;
  assert.deepEqual(states.at(-1).data.branches, ['new']);
  const third = source.load({ url: 'https://example.com/third' }); await Promise.resolve();
  source.clear(); const count = states.length; requests[2].reject(new Error('stale failure')); await third;
  assert.equal(states.length, count);
});
