import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, access, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { launchPersonal } from '../src/personal-launcher.mjs';
import { macOptions, infoPlist } from '../scripts/package-macos.mjs';
import { selectSqlitePrebuild } from '../scripts/personal-bundle.mjs';

async function temporary(context) {
  const directory = await mkdtemp(join(tmpdir(), 'devport-desktop-test-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

function desktop(context, directory, port = 0) {
  const child = spawn(process.execPath, [new URL('../scripts/desktop.mjs', import.meta.url).pathname, `--data=${directory}`, `--port=${port}`], { stdio: ['pipe', 'pipe', 'pipe'] });
  const events = [];
  const lines = createInterface({ input: child.stdout });
  lines.on('line', line => { if (line.startsWith('DEVPORT_DESKTOP:')) events.push(JSON.parse(line.slice(16))); });
  child.stderr.resume();
  const closed = once(child, 'exit');
  context.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await closed;
  });
  return {
    child, closed, send: command => child.stdin.write(`${JSON.stringify({ command })}\n`),
    async next(kind) {
      const deadline = Date.now() + 10000;
      while (Date.now() < deadline) {
        const index = events.findIndex(event => event.event === kind);
        if (index !== -1) return events.splice(index, 1)[0];
        if (child.exitCode !== null || child.signalCode !== null) throw new Error(`desktop exited before ${kind}`);
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      throw new Error(`desktop timed out waiting for ${kind}`);
    },
  };
}

test('macOS 服务启动器退出仅关闭自己启动的服务，重复接入不删除运行凭证', async context => {
  const directory = await temporary(context);
  const owner = await launchPersonal({ directory, port: 0, mode: 'fixture' });
  context.after(() => owner.close());
  assert.equal(owner.owned, true);
  const attached = await launchPersonal({ directory });
  assert.equal(attached.owned, false);
  assert.equal(new URL(attached.url).origin, new URL(owner.url).origin);
  await attached.close();
  assert.equal((await fetch(new URL('/api/health', owner.url))).status, 200);
  await access(join(directory, 'runtime.json'));
  await Promise.all([owner.close(), owner.close()]);
  await assert.rejects(access(join(directory, 'runtime.json')), { code: 'ENOENT' });
  await access(join(directory, 'platform.sqlite'));
});

test('桌面协议支持首次设密、打开、恢复、健康检查和保留数据退出', { timeout: 30000 }, async context => {
  const directory = await temporary(context);
  const first = desktop(context, directory);
  const ready = await first.next('ready');
  assert.equal(ready.owned, true);
  const url = new URL(ready.url);
  const setup = await fetch(`${url.origin}/api/session/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-DevPort-Client': 'studio' }, body: JSON.stringify({ code: new URLSearchParams(url.hash.slice(1)).get('setup'), password: 'desktop-test-password' }) });
  assert.equal(setup.status, 200);
  first.send('open');
  assert.equal((await first.next('open')).url, `${url.origin}/`);
  first.send('recovery');
  assert.match((await first.next('open')).url, /\/#reset=[\w-]+$/);
  first.send('ping');
  assert.equal((await first.next('health')).ok, true);
  const installation = await readFile(join(directory, 'installation.json'), 'utf8');
  first.send('stop');
  assert.deepEqual(await first.closed, [0, null]);
  await assert.rejects(access(join(directory, 'runtime.json')), { code: 'ENOENT' });
  const second = desktop(context, directory);
  const reopened = await second.next('ready');
  assert.equal(new URL(reopened.url).hash, '');
  assert.equal(await readFile(join(directory, 'installation.json'), 'utf8'), installation);
  second.child.stdin.end();
  assert.deepEqual(await second.closed, [0, null]);
});

test('桌面父进程退出不停止其他启动器的服务', { timeout: 20000 }, async context => {
  const directory = await temporary(context);
  const owner = await launchPersonal({ directory, port: 0, mode: 'fixture' });
  context.after(() => owner.close());
  const attached = desktop(context, directory);
  assert.equal((await attached.next('ready')).owned, false);
  attached.child.kill('SIGTERM');
  assert.deepEqual(await attached.closed, [0, null]);
  assert.equal((await fetch(new URL('/api/health', owner.url))).status, 200);
  await access(join(directory, 'runtime.json'));
});

test('端口冲突返回明确错误，不覆盖正在使用的端口', { timeout: 20000 }, async context => {
  const directory = await temporary(context);
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  context.after(() => new Promise(resolve => server.close(resolve)));
  const launcher = desktop(context, directory, server.address().port);
  assert.match((await launcher.next('error')).message, /端口/);
  assert.deepEqual(await launcher.closed, [1, null]);
  assert.equal(server.listening, true);
});

test('macOS 打包只保留目标架构的 SQLite 预构建文件，缺失时回退到源码编译', async context => {
  for (const arch of ['arm64', 'x64']) {
    const directory = await temporary(context);
    for (const name of ['darwin-x64.node', 'darwin-arm64.node', 'linux-x64.node', 'LICENSE']) {
      await writeFile(join(directory, name), name);
    }
    const target = `darwin-${arch}.node`;
    assert.equal(await selectSqlitePrebuild(directory, { platform: 'darwin', arch }), true);
    assert.deepEqual((await readdir(directory)).sort(), ['LICENSE', target]);
    assert.equal(await readFile(join(directory, target), 'utf8'), target);
    await rm(join(directory, target));
    assert.equal(await selectSqlitePrebuild(directory, { platform: 'darwin', arch }), false);
  }
});

test('macOS 打包严格区分芯片、版本和签名，原生 App 常驻菜单栏', () => {
  assert.equal(macOptions([], 'arm64').arch, 'arm64');
  assert.equal(macOptions(['--arch=x64']).arch, 'x64');
  assert.throws(() => macOptions(['--arch=universal']), /架构/);
  assert.throws(() => macOptions(['--node-version=../../bad']), /LTS/);
  assert.throws(() => macOptions(['--notary-profile=release']), /Developer ID/);
  assert.throws(() => macOptions(['--unknown=true']), /未知/);
  const plist = infoPlist('0.1.0');
  assert.match(plist, /<key>LSUIElement<\/key><true\/>/);
  assert.match(plist, /org\.devport\.desktop/);
  assert.match(plist, /<key>LSMinimumSystemVersion<\/key><string>13\.5<\/string>/);
  assert.throws(() => infoPlist('<xml>'), /版本/);
});
