import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import WebSocket from 'ws';
import { personalConfig } from '../src/personal.mjs';
import { startServer } from '../src/server.mjs';
import { seedRepositories } from '../scripts/sample.mjs';
import { execute } from '../src/process.mjs';
import { waitFor } from './helpers.mjs';

test('真实 Docker PTY：安装失败仍可用、输入/尺寸/Ctrl+C、Maven 自定义设置、断开回收', { timeout: 180000 }, async context => {
  const directory = await mkdtemp(join(tmpdir(), 'devport-terminal-docker-'));
  let app;
  context.after(async () => {
    if (app) {
      await app.close();
      for (const workspace of app.platform.state.workspaces) { await app.runtime.inspect(workspace); await execute('docker', ['rm', '--force', workspace.container]); }
    }
    await rm(directory, { recursive: true, force: true });
  });
  const repositories = await seedRepositories(join(directory, 'repos'));
  await writeFile(join(repositories[0].url, 'package.json'), JSON.stringify({ name: 'terminal-fixture', version: '1.0.0', private: true, engines: { node: '22' }, scripts: { postinstall: 'node install.cjs' } }));
  await writeFile(join(repositories[0].url, 'install.cjs'), "require('node:fs').writeFileSync('.install-attempt', 'attempted'); throw new Error('custom configuration required');\n");
  await execute('git', ['-C', repositories[0].url, 'add', '--all']);
  await execute('git', ['-C', repositories[0].url, '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'Terminal fixture']);
  const config = await personalConfig({ dataDir: join(directory, 'app'), port: 0 }); config.allowLocalRepos = true;
  await execute('docker', ['image', 'inspect', config.image]);
  app = await startServer(config);
  const model = await app.platform.connections.save({ name: 'Not called', model: 'fixture', baseUrl: 'https://example.invalid/v1', apiKey: 'only-test-key' });
  const { project, workspace } = await app.platform.createProject({ name: 'Terminal Docker', repositories, allowedUsers: ['owner'], modelConnectionId: model.id });
  const root = join(app.runtime.root(workspace), 'files', 'repos');
  assert.equal(workspace.status, 'ready', workspace.error);
  await assert.rejects(readFile(join(root, 'frontend', '.install-attempt')), { code: 'ENOENT' });
  await app.personal.workspaceAction(project.id, { action: 'initialize', scope: 'tools' });
  assert.equal(workspace.toolchains.frontend.node.home, '/usr/local');
  await assert.rejects(readFile(join(root, 'frontend', '.install-attempt')), { code: 'ENOENT' });
  await assert.rejects(app.personal.workspaceAction(project.id, { action: 'initialize' }), /custom configuration required/);
  assert.equal(workspace.status, 'ready'); assert.equal(workspace.setupStatus, 'failed');
  const response = await fetch(`${app.url}/api/session/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-DevPort-Client': 'studio' }, body: JSON.stringify({ code: app.session.bootstrap, password: 'test-docker-terminal-password' }) });
  const cookie = response.headers.get('set-cookie').split(';')[0];
  const connect = async () => {
    const messages = []; let output = '';
    const socket = new WebSocket(`${app.url.replace('http:', 'ws:')}/api/projects/${project.id}/terminal`, { headers: { Cookie: cookie, Origin: app.url } });
    socket.on('error', () => {});
    socket.on('message', (data, binary) => { if (binary) output += data.toString(); else messages.push(JSON.parse(data.toString())); });
    await waitFor(() => messages, value => value.some(message => message.type === 'ready'));
    return { socket, messages, output: () => output, input: data => socket.send(JSON.stringify({ type: 'input', data })), wait: pattern => waitFor(() => output, value => pattern.test(value)) };
  };
  const first = await connect();
  first.input("test -t 0 && printf 'REAL_%s\\n' PTY; pwd\n");
  await first.wait(/REAL_PTY[\s\S]*\/workspace\/repos/);
  first.socket.send(JSON.stringify({ type: 'resize', cols: 101, rows: 33 }));
  first.input('stty size\n'); await first.wait(/33 101/);
  first.input("read -r answer; printf 'ANSWER:%s\\n' \"$answer\"\n");
  first.input('中文输入\n'); await first.wait(/ANSWER:中文输入/);
  first.input('cd backend; export SHARED_VALUE=terminal-session; printf \'PERSIST:%s\\n\' "$SHARED_VALUE"\n'); await first.wait(/PERSIST:terminal-session/);
  first.input("printf 'shared-code' > terminal-note.txt\n");
  await waitFor(() => readFile(join(root, 'backend', 'terminal-note.txt'), 'utf8').catch(() => ''), value => value === 'shared-code');
  assert.equal((await app.runtime.run(workspace, 'cat', ['terminal-note.txt'], { cwd: '/workspace/repos/backend' })).stdout, 'shared-code');
  await writeFile(join(root, 'backend', 'pom.xml'), '<project><modelVersion>4.0.0</modelVersion><groupId>test</groupId><artifactId>offline</artifactId><version>1</version><packaging>pom</packaging></project>');
  await writeFile(join(root, 'backend', 'setting.xml'), '<settings><offline>true</offline><localRepository>/workspace/.cache/maven-terminal-test</localRepository></settings>');
  first.input('JAVA_HOME=/opt/java /usr/bin/mvn -s ./setting.xml -B -ntp -o validate\n'); await first.wait(/BUILD SUCCESS/);
  first.input('/usr/bin/python3 -u -c "import time; print(\'LONG_\'+\'RUNNING\', flush=True); time.sleep(60)"\n');
  await first.wait(/LONG_RUNNING/);
  first.input('\u0003'); first.input("printf 'AFTER_%s\\n' INTERRUPT\n"); await first.wait(/AFTER_INTERRUPT/);
  const second = await connect();
  first.input('sleep 120 & echo $! > terminal-background.pid\n');
  const pid = (await waitFor(() => readFile(join(root, 'backend', 'terminal-background.pid'), 'utf8').catch(() => ''), value => /^\d+\s*$/.test(value))).trim();
  first.socket.terminate();
  await waitFor(() => app.terminals.count(workspace.id), value => value === 1);
  await waitFor(async () => (await app.runtime.run(workspace, 'sh', ['-c', `test ! -e /proc/${pid}`], { acceptCodes: [0, 1] })).code, value => value === 0);
  second.input("printf 'SECOND_%s\\n' ALIVE\n"); await second.wait(/SECOND_ALIVE/);
  second.input('exit\n'); await waitFor(() => app.terminals.hasActive(), value => !value);
  assert.equal((await app.runtime.inspect(workspace)).running, true);
  assert.equal(app.platform.state.tasks.length, 0);
});
