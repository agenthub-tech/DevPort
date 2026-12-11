import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm, mkdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { credentialFor } from '../runtime/git-credential.mjs';
import { installationConnections, installationGitEnvironment, installationFailure } from '../src/installation-git.mjs';
import { PersonalRuntime } from '../src/personal-runtime.mjs';
import { PersonalSettings } from '../src/settings.mjs';
import { Runtime } from '../src/runtime.mjs';
import { execute } from '../src/process.mjs';

const connection = { id: 'git_test', origin: 'https://git.example.test:8443', username: 'developer', token: 'test-only-token' };

test('依赖凭证严格匹配 HTTPS 主机端口与用户，不向重定向主机或 HTTP 提供密钥', () => {
  const query = 'protocol=https\nhost=git.example.test:8443\npath=team/dependency.git\n\n';
  assert.equal(credentialFor(query, [connection]), 'username=developer\npassword=test-only-token\n\n');
  for (const [protocol, host] of [['http', 'git.example.test:8443'], ['https', 'git.example.test'], ['https', 'git.example.test.evil:8443'], ['https', 'git.example.test:8443@evil.test'], ['https', 'evil.test'], ['https', 'git.example.test:8443/path'], ['ssh', 'git.example.test:8443']]) assert.equal(credentialFor(`protocol=${protocol}\nhost=${host}\n\n`, [connection]), null);
  assert.equal(credentialFor(query.replace('path=', 'username=other\npath='), [connection]), null);
  assert.equal(credentialFor(query.replace('path=', 'host=evil.test\npath='), [connection]), null);
  assert.equal(credentialFor(query, [connection, connection]), null);
  assert.equal(credentialFor(query, [{ ...connection, token: 'bad\nextra=field' }]), null);
});

test('依赖按主机自动匹配公共凭证，项目显式选择优先，不猜测同主机多身份', () => {
  const other = { ...connection, id: 'git_other', token: 'other-project-token', username: 'another' };
  const external = { ...connection, id: 'git_external', origin: 'https://other.example.test' };
  const repositories = [{ name: 'front', gitConnectionId: connection.id }, { name: 'back', gitConnectionId: other.id }, { name: 'external', gitConnectionId: external.id }, { name: 'public' }];
  const settings = { gitFor: repository => [connection, other, external].find(entry => entry.id === repository.gitConnectionId) || null };
  assert.deepEqual(installationConnections(settings, { repositories }, repositories[0]).map(entry => entry.token), [external.token, connection.token]);
  assert.deepEqual(installationConnections(settings, { repositories }, repositories[3]).map(entry => entry.origin), [external.origin]);
  assert.deepEqual(installationConnections(settings, { repositories: [] }, repositories[3]), []);
  settings.value = { git: [connection, external] };
  assert.deepEqual(installationConnections(settings, { repositories: [] }, repositories[3]).map(entry => entry.origin), [connection.origin, external.origin]);
  settings.value.git.push(other);
  assert.deepEqual(installationConnections(settings, { repositories: [] }, repositories[3]).map(entry => entry.origin), [external.origin]);
  assert.equal(installationConnections(settings, { repositories }, repositories[1]).find(entry => entry.origin === connection.origin).token, other.token);
});

test('安装环境关闭 Git/SSH 交互，清除凭证存储助手，禁止 HTTP 重定向', () => {
  const env = installationGitEnvironment([connection]);
  const config = Array.from({ length: Number(env.GIT_CONFIG_COUNT) }, (_, index) => [env[`GIT_CONFIG_KEY_${index}`], env[`GIT_CONFIG_VALUE_${index}`]]);
  assert.deepEqual(config[0], ['credential.helper', '']);
  assert.equal(env.GIT_TERMINAL_PROMPT, '0'); assert.equal(env.GIT_ASKPASS, '/bin/false');
  assert.match(env.GIT_SSH_COMMAND, /BatchMode=yes/);
  assert.ok(config.some(([key, value]) => key === 'http.followRedirects' && value === 'false'));
  assert.equal(JSON.stringify(config).includes(connection.token), false);
  assert.ok(config.some(([key, value]) => key === 'url.https://git.example.test:8443/.insteadOf' && value === 'git@git.example.test:'));
  assert.ok(config.some(([key, value]) => key === 'url.https://git.example.test:8443/.insteadOf' && value === 'ssh://git@git.example.test/'));
  assert.equal(config.some(([, value]) => value === 'ssh://git@git.example.test:2222/'), false);
  const ambiguous = installationGitEnvironment([connection, { ...connection, origin: 'https://git.example.test:9443' }]);
  assert.equal(Object.values(ambiguous).some(value => value.endsWith?.('.insteadOf')), false);
});

test('仅安装命令注入容器凭证，docker 参数和后续普通命令没有密钥', async context => {
  const directory = await mkdtemp(join(tmpdir(), 'devport-git-env-')); context.after(() => rm(directory, { recursive: true, force: true }));
  await mkdir(join(directory, 'bin'));
  await writeFile(join(directory, 'bin', 'docker'), '#!/usr/bin/env node\nconsole.log(JSON.stringify({args:process.argv.slice(2),credential:process.env.DEVPORT_GIT_CREDENTIALS||null}));\n', { mode: 0o755 });
  const runtime = new Runtime({ mode: 'docker' });
  const env = { PATH: `${join(directory, 'bin')}:${dirname(process.execPath)}:${process.env.PATH}` };
  const result = JSON.parse((await runtime.run({ container: 'test' }, 'npm', ['install'], { env, containerEnv: installationGitEnvironment([connection]) })).stdout);
  assert.equal(JSON.stringify(result.args).includes(connection.token), false);
  assert.ok(result.args.includes('DEVPORT_GIT_CREDENTIALS'));
  assert.equal(JSON.parse(result.credential)[0].token, connection.token);
  assert.equal(JSON.parse((await runtime.run({ container: 'test' }, 'node', ['--version'], { env })).stdout).credential, null);
});

test('安装重试自动升级无 init 的容器；进程重置失败转入保留代码重建', async () => {
  const runtime = new PersonalRuntime({ mode: 'docker' }, { gitFor: () => connection });
  const workspace = { plan: [] };
  const project = { repositories: [{ name: 'front' }] };
  runtime.inspect = async () => ({ running: true, init: false, credentialHelper: false });
  let rebuilt = false;
  runtime.lifecycle = async (actual, config, action) => { assert.equal(actual, workspace); assert.equal(config, project); assert.equal(action, 'rebuild'); rebuilt = true; };
  await runtime.initialize(workspace, project);
  assert.equal(rebuilt, true); assert.equal(workspace.rebuildRequired, false);
  runtime.inspect = async () => ({ running: true, init: true, credentialHelper: true });
  workspace.plan = [{ repository: 'front', args: ['npm', 'ci'] }];
  runtime.run = async () => { throw new Error('fatal: Authentication failed'); };
  runtime.resetExecution = async () => { throw new Error('PID is zombie and can not be killed'); };
  await assert.rejects(runtime.initialize(workspace, project), /Git 依赖认证失败[\s\S]*重启 Docker Desktop/);
  assert.equal(workspace.rebuildRequired, true);
});

test('认证错误与超时保留原因，Git Token、URL 编码和 Basic 认证头均脱敏', async () => {
  const settings = new PersonalSettings({}, {});
  const token = 'test-token/:?@';
  settings.value.git = [{ ...connection, token }];
  for (const value of [token, encodeURIComponent(token), Buffer.from(`${connection.username}:${token}`).toString('base64')]) assert.equal(settings.redact(value), '[REDACTED]');
  assert.match(installationFailure(new Error('Permission denied (publickey)')), /SSH/);
  await assert.rejects(execute(process.execPath, ['-e', 'process.stderr.write("fatal: could not read Username");setInterval(()=>{},1000)'], { timeout: 500 }), error => error.timedOut && /could not read Username/.test(error.message));
});
