import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, chmod, readFile, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { request, createServer } from 'node:http';
import { startPersonal } from '../src/personal.mjs';
import { localAccess } from '../src/personal-access.mjs';
import { execute } from '../src/process.mjs';
import { passwordView } from '../client/auth.mjs';
import { seedRepositories } from '../scripts/sample.mjs';

const originalPassword = 'original-admin-password';
const replacementPassword = 'replacement-admin-password';
const headers = { 'Content-Type': 'application/json', 'X-DevPort-Client': 'studio' };

async function setup(context) {
  const dataDir = await mkdtemp(join(tmpdir(), "devport-password's space-"));
  let app = await startPersonal({ dataDir, mode: 'fixture', port: 0 });
  const api = async (path, input, cookie = '', extra = {}) => {
    const response = await fetch(`${app.url}${path}`, { method: input === undefined ? 'GET' : 'POST', headers: { ...headers, Cookie: cookie, ...extra }, ...(input === undefined ? {} : { body: JSON.stringify(input) }) });
    return { status: response.status, body: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] || '', cookieHeader: response.headers.get('set-cookie') };
  };
  const initialize = () => api('/api/session/setup', { code: app.session.bootstrap, password: originalPassword });
  const recover = async () => new URL((await api('/api/session/recovery', { key: app.session.launchKey })).body.url).hash.slice(7);
  context.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  return { dataDir, get app() { return app; }, api, initialize, recover,
    async restart() { const port = app.server.address().port; await app.close(); app = await startPersonal({ dataDir, mode: 'fixture', port }); },
  };
}

test('first password requires local proof; stored hash survives restart without exposing secrets', async context => {
  const environment = await setup(context);
  const { api, initialize } = environment;
  assert.equal((await api('/api/session')).body.passwordConfigured, false);
  assert.equal((await api('/api/session/setup', { password: originalPassword })).status, 401);
  const code = environment.app.session.bootstrap;
  assert.equal((await api('/api/session/setup', { code, password: 'short' })).status, 400);
  assert.equal((await api('/api/session/setup', null)).status, 400);
  const created = await initialize();
  assert.equal(created.status, 200);
  assert.match(created.cookieHeader, /HttpOnly; SameSite=Strict/);
  assert.equal((await api('/api/session', undefined, created.cookie)).body.authenticated, true);
  assert.equal((await api('/api/session/setup', { code, password: replacementPassword })).status, 401);
  assert.equal((await api('/api/session', { code })).status, 400);
  const record = structuredClone(environment.app.settings.value.password);
  assert.equal(record.algorithm, 'scrypt-32768-8-3');
  assert.notEqual(record.hash, originalPassword);
  for (const value of [(await api('/api/settings', undefined, created.cookie)).body, (await api('/api/session')).body, await environment.app.database.loadSettings()]) {
    const serialized = JSON.stringify(value);
    for (const secret of [originalPassword, record.hash, record.salt]) assert.ok(!serialized.includes(secret));
  }
  await environment.restart();
  assert.deepEqual(environment.app.settings.value.password, record);
  assert.equal((await api('/api/session', undefined, created.cookie)).body.authenticated, true);
  assert.equal((await api('/api/session', { password: originalPassword })).status, 200);
  const launch = await api('/api/session/launch', { key: environment.app.session.launchKey });
  assert.equal(launch.body.url, `${environment.app.url}/`);
  assert.equal((await api('/api/studio')).status, 401);
});

test('reset is one-use, revokes all sessions and streams, but preserves settings and project data', async context => {
  const environment = await setup(context);
  const { api, initialize, recover } = environment;
  const first = await initialize();
  const second = await api('/api/session', { password: originalPassword });
  const model = await api('/api/model-connections', { name: 'preserved-model', model: 'fixture', baseUrl: 'https://example.invalid/v1', apiKey: 'preserved-model-secret' }, first.cookie);
  const project = await api('/api/projects', { name: 'preserved-project', modelConnectionId: model.body.id, repositories: await seedRepositories(join(environment.dataDir, 'samples')) }, first.cookie);
  assert.equal(project.status, 201, project.body.error);
  const codeFile = join(environment.dataDir, 'workspaces', project.body.project.workspaceId, 'files', 'repos', 'frontend', 'format-total.mjs');
  const originalCode = await readFile(codeFile);
  await api('/api/settings/git', { version: environment.app.settings.value.version, name: 'private', origin: 'https://git.example.invalid', username: 'git', token: 'preserved-git-secret' }, first.cookie);
  const task = { id: 'task_123456789abc', projectId: project.body.project.id, text: '保留的对话', source: 'console', userId: 'owner', status: 'completed', events: [], repositories: [], items: [], transcriptRevision: 0, transcriptVersion: 1 };
  environment.app.store.state.tasks.push(task);
  const savedSettings = structuredClone(environment.app.settings.value);
  const savedState = structuredClone(environment.app.store.state);
  const masterKey = await readFile(join(environment.dataDir, 'secrets.key'));
  assert.equal((await api('/api/session/recovery', {}, first.cookie)).status, 403);
  assert.equal((await api('/api/session/recovery', { key: {} })).status, 403);
  const abandoned = await recover();
  const code = await recover();
  assert.equal((await api('/api/session/reset', { code: abandoned, password: replacementPassword })).status, 401);
  const stream = await fetch(`${environment.app.url}/api/events`, { headers: { Cookie: second.cookie } });
  const reader = stream.body.getReader();
  await reader.read();
  const taskStream = await fetch(`${environment.app.url}/api/tasks/${task.id}/events`, { headers: { Cookie: second.cookie } });
  const taskReader = taskStream.body.getReader();
  await taskReader.read();
  const reset = await api('/api/session/reset', { code, password: replacementPassword });
  assert.equal(reset.status, 200);
  assert.equal((await reader.read()).done, true);
  assert.equal((await taskReader.read()).done, true);
  assert.equal((await api(`/api/tasks/${task.id}/conversation`, undefined, second.cookie)).status, 401);
  for (const cookie of [first.cookie, second.cookie]) assert.equal((await api('/api/studio', undefined, cookie)).status, 401);
  assert.equal((await api('/api/studio', undefined, reset.cookie)).status, 200);
  assert.equal((await api('/api/session/reset', { code, password: originalPassword })).status, 401);
  assert.equal((await api('/api/session', { password: originalPassword })).status, 401);
  assert.equal((await api('/api/session', { password: replacementPassword })).status, 200);
  assert.notEqual(environment.app.settings.value.password.salt, savedSettings.password.salt);
  const { password, sessionEpoch, version, ...remaining } = environment.app.settings.value;
  const { password: oldPassword, sessionEpoch: oldEpoch, version: oldVersion, ...previous } = savedSettings;
  assert.equal(sessionEpoch, oldEpoch + 1);
  assert.equal(version, oldVersion + 1);
  assert.deepEqual(remaining, previous);
  assert.deepEqual(environment.app.store.state, savedState);
  assert.deepEqual(await readFile(join(environment.dataDir, 'secrets.key')), masterKey);
  assert.deepEqual(await readFile(codeFile), originalCode);
  assert.equal((await api('/api/model-connections', undefined, reset.cookie)).body.connections[0].name, 'preserved-model');
  const nextStream = await fetch(`${environment.app.url}/api/events`, { headers: { Cookie: reset.cookie } });
  assert.equal(nextStream.status, 200);
  await nextStream.body.cancel();
  await environment.restart();
  assert.equal((await api('/api/session', { password: replacementPassword })).status, 200);
});

test('setup and reset tokens expire, rotate and fail after restart; logout revokes cookies', async context => {
  const environment = await setup(context);
  environment.app.session.expiresAt = Date.now() - 1;
  assert.equal((await environment.initialize()).status, 401);
  environment.app.session.relaunch(environment.app.session.launchKey);
  const first = await environment.initialize();
  const expired = await environment.recover();
  environment.app.session.recovery.expiresAt = Date.now() - 1;
  assert.equal((await environment.api('/api/session/reset', { code: expired, password: replacementPassword })).status, 401);
  const beforeRestart = await environment.recover();
  await environment.restart();
  assert.equal((await environment.api('/api/session/reset', { code: beforeRestart, password: replacementPassword })).status, 401);
  assert.equal((await environment.api('/api/session/logout', {}, first.cookie)).status, 200);
  assert.equal((await environment.api('/api/studio', undefined, first.cookie)).status, 401);
});

test('password attempts are throttled; local recovery works during lockout and concurrent hashes are bounded', async context => {
  const environment = await setup(context);
  const setupRequests = await Promise.all([environment.initialize(), environment.initialize()]);
  assert.deepEqual(setupRequests.map(result => result.status).sort(), [200, 429]);
  for (let attempt = 0; attempt < 5; attempt += 1) assert.equal((await environment.api('/api/session', { password: replacementPassword })).status, 401);
  assert.equal((await environment.api('/api/session', { password: originalPassword })).status, 429);
  const code = await environment.recover();
  assert.equal((await environment.api('/api/session/reset', { code, password: replacementPassword })).status, 200);
  assert.equal((await environment.api('/api/session', { password: replacementPassword })).status, 200);
});

test('all unauthenticated password endpoints retain origin and CSRF protections', async context => {
  const environment = await setup(context);
  for (const path of ['/api/session', '/api/session/setup', '/api/session/reset', '/api/session/recovery', '/api/session/launch']) {
    for (const extra of [{ Origin: 'https://attacker.invalid' }, { 'Sec-Fetch-Site': 'cross-site' }, { 'X-DevPort-Client': '' }, { Host: 'attacker.invalid' }]) {
      const status = await new Promise((resolve, reject) => {
        const connection = request(`${environment.app.url}${path}`, { method: 'POST', headers: { ...headers, ...extra } }, response => { response.resume(); resolve(response.statusCode); });
        connection.on('error', reject);
        connection.end(JSON.stringify({ password: originalPassword, code: environment.app.session.bootstrap, key: environment.app.session.launchKey }));
      });
      assert.equal(status, 403, `${path}: ${JSON.stringify(extra)}`);
    }
  }
  assert.equal(environment.app.session.passwordConfigured, false);
});

test('local recovery command uses protected runtime file and never sends credentials to redirects or arbitrary hosts', async context => {
  const environment = await setup(context);
  await environment.initialize();
  const filename = join(environment.dataDir, 'runtime.json');
  const runtime = { url: environment.app.url, key: environment.app.session.launchKey };
  await writeFile(filename, JSON.stringify(runtime), { mode: 0o600 });
  assert.equal(await localAccess(environment.dataDir), `${environment.app.url}/`);
  const result = await execute(process.execPath, ['scripts/reset-password.mjs', `--data=${environment.dataDir}`]);
  const link = new URL(result.stdout.trim().split('\n').at(-1));
  assert.equal(link.origin, environment.app.url);
  assert.ok(link.hash.startsWith('#reset='));
  assert.ok(!result.stdout.includes(runtime.key));
  assert.equal((await environment.api('/api/session/reset', { code: link.hash.slice(7), password: replacementPassword })).status, 200);
  const status = (await environment.api('/api/session')).body;
  if (process.platform !== 'win32') {
    const commandResult = await execute('/bin/sh', ['-c', status.recoveryCommand]);
    assert.ok(commandResult.stdout.includes('/#reset='));
  }
  assert.ok(!status.recoveryCommand.includes(runtime.key));
  await chmod(filename, 0o644);
  if (process.platform !== 'win32') await assert.rejects(localAccess(environment.dataDir), /仅本人/);
  await chmod(filename, 0o600);
  await writeFile(filename, JSON.stringify({ ...runtime, url: 'https://example.invalid' }));
  await assert.rejects(localAccess(environment.dataDir), /本机服务信息无效/);
  let redirectedRequests = 0;
  const redirectServer = createServer((incoming, response) => {
    redirectedRequests += 1;
    response.writeHead(307, { Location: '/target' }); response.end();
  });
  await new Promise(resolve => redirectServer.listen(0, '127.0.0.1', resolve));
  try {
    await writeFile(filename, JSON.stringify({ ...runtime, url: `http://127.0.0.1:${redirectServer.address().port}` }));
    await assert.rejects(localAccess(environment.dataDir), /fetch failed/);
    assert.equal(redirectedRequests, 1);
  } finally { redirectServer.closeAllConnections(); await new Promise(resolve => redirectServer.close(resolve)); }
  await rm(filename);
  await symlink(join(environment.dataDir, 'installation.json'), filename);
  if (process.platform !== 'win32') await assert.rejects(localAccess(environment.dataDir));
});

test('password screen distinguishes setup, normal login and recovery', () => {
  assert.equal(passwordView({ configured: false }).action, 'setup');
  assert.equal(passwordView({ configured: true, setupCode: 'obsolete' }).action, 'login');
  assert.equal(passwordView({ configured: true, resetCode: 'proof' }).confirm, true);
});

test('legacy passwordless sessions cannot use protected APIs or claim the administrator without local proof', async context => {
  const environment = await setup(context);
  const value = `${Date.now() + 86400000}.0.legacy-nonce`;
  const cookie = `devport_session=${value}.${environment.app.session.signature(value)}`;
  assert.equal((await environment.api('/api/studio', undefined, cookie)).status, 401);
  assert.equal((await environment.api('/api/session/setup', { password: originalPassword }, cookie)).status, 401);
  const created = await environment.initialize();
  assert.equal(created.status, 200);
  assert.equal((await environment.api('/api/studio', undefined, cookie)).status, 401);
});
