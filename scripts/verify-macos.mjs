import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, cp, rm, access, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { execute } from '../src/process.mjs';

const archive = resolve(process.argv[2] || '');
if (process.platform !== 'darwin' || !archive.endsWith('.dmg')) throw new Error('用法：node scripts/verify-macos.mjs /绝对路径/DevPort-版本-macOS-架构.dmg [--static-only]');
const staticOnly = process.argv.includes('--static-only');
const digest = createHash('sha256').update(await readFile(archive)).digest('hex');
assert.equal(digest, (await readFile(`${archive}.sha256`, 'utf8')).split(' ')[0]);
const temporary = await mkdtemp(join(tmpdir(), 'devport-app-check-'));
const mount = join(temporary, 'mounted');
const children = [];
let mounted = false;
const checks = ['DMG SHA-256'];

async function waitFor(operation, description) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    const value = await operation().catch(() => null);
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`等待超时：${description}`);
}

function launch(command, args, cwd) {
  const child = spawn(command, args, { cwd, stdio: 'ignore' });
  const closed = once(child, 'exit');
  const entry = { child, closed };
  children.push(entry);
  return entry;
}

async function stop(entry) {
  if (entry.child.exitCode === null && entry.child.signalCode === null) entry.child.kill('SIGTERM');
  let timeout;
  try {
    const result = await Promise.race([entry.closed, new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('App 未正常退出')), 30000); })]);
    assert.deepEqual(result, [0, null]);
  } finally { clearTimeout(timeout); }
}

try {
  await mkdir(mount);
  await execute('hdiutil', ['attach', '-readonly', '-nobrowse', '-mountpoint', mount, archive]);
  mounted = true;
  await access(join(mount, 'Applications'));
  await execute('codesign', ['--verify', '--deep', '--strict', join(mount, 'DevPort.app')]);
  const bundle = join(temporary, 'Installed Apps', 'DevPort.app');
  await mkdir(join(temporary, 'Installed Apps'));
  await cp(join(mount, 'DevPort.app'), bundle, { recursive: true, verbatimSymlinks: true });
  await execute('hdiutil', ['detach', mount]);
  mounted = false;
  const contents = join(bundle, 'Contents');
  const payload = join(contents, 'Resources/payload');
  const metadata = JSON.parse(await readFile(join(payload, 'release.json'), 'utf8'));
  await execute('plutil', ['-lint', join(contents, 'Info.plist')]);
  await execute('codesign', ['--verify', '--deep', '--strict', bundle]);
  console.log('Installed bundle signature verified');
  await execute('lipo', [join(contents, 'MacOS/DevPort'), '-verify_arch', metadata.runtime.arch === 'x64' ? 'x86_64' : 'arm64']);
  for (const [name, checksum] of Object.entries(metadata.binaries)) {
    assert.ok(name.startsWith('Contents/') && !name.split('/').includes('..'));
    const filename = join(bundle, name);
    await execute('lipo', [filename, '-verify_arch', metadata.runtime.arch === 'x64' ? 'x86_64' : 'arm64']);
    assert.equal(createHash('sha256').update(await readFile(filename)).digest('hex'), checksum);
  }
  for (const name of ['LICENSE', 'NOTICE', 'THIRD_PARTY_NOTICES.md', 'NODE-LICENSE']) await access(join(payload, name));
  for (const name of ['.env', '.data', 'platform.sqlite', 'secrets.key', 'runtime.json']) await assert.rejects(access(join(payload, 'app', name)), { code: 'ENOENT' });
  checks.push('mount, Applications shortcut, copy and eject', 'bundle signature and binary SHA-256', 'matching launcher/Node/SQLite architectures', 'licenses included; user data excluded');
  if (!staticOnly) {
    assert.equal(metadata.runtime.arch, process.arch, '此步骤必须在目标芯片原生执行；跨架构仅能使用 --static-only，不能标为运行验收。');
    const node = join(payload, 'bin/node');
    const executable = join(contents, 'MacOS/DevPort');
    const app = join(payload, 'app');
    const data = join(temporary, 'user data');
    const args = [`--data=${data}`, '--port=0', '--no-open'];
    await execute(node, ['-e', "const Database=require('better-sqlite3');const database=new Database(':memory:');if(database.prepare('select 42 as value').get().value!==42)process.exit(1);database.close()"], { cwd: app });
    const first = launch(executable, args, temporary);
    console.log('Testing native App startup and first password');
    const runtimeFile = join(data, 'runtime.json');
    const runtime = await waitFor(async () => JSON.parse(await readFile(runtimeFile, 'utf8')), 'App 启动本机服务');
    await waitFor(async () => (await readFile(join(data, 'desktop.log'), 'utf8')).includes('Service ready (owned)'), '菜单栏进入运行状态');
    const headers = { 'Content-Type': 'application/json', 'X-DevPort-Client': 'studio' };
    const linkResponse = await fetch(`${runtime.url}/api/session/launch`, { method: 'POST', headers, body: JSON.stringify({ key: runtime.key }) });
    const link = new URL((await linkResponse.json()).url);
    const setup = await fetch(`${runtime.url}/api/session/setup`, { method: 'POST', headers, body: JSON.stringify({ code: new URLSearchParams(link.hash.slice(1)).get('setup'), password: 'native-app-check-password' }) });
    assert.equal(setup.status, 200);
    headers.Cookie = setup.headers.get('set-cookie').split(';')[0];
    const snapshot = await (await fetch(`${runtime.url}/api/studio`, { headers })).json();
    assert.equal(snapshot.projects.length, 0);
    assert.equal(snapshot.runtime.storage, 'sqlite');
    assert.ok((await fetch(runtime.url)).ok);
    const duplicate = launch(executable, args, temporary);
    const duplicateTimeout = setTimeout(() => duplicate.child.kill('SIGTERM'), 10000);
    try { assert.deepEqual(await duplicate.closed, [0, null]); } finally { clearTimeout(duplicateTimeout); }
    assert.ok((await fetch(`${runtime.url}/api/health`)).ok);
    const installation = await readFile(join(data, 'installation.json'), 'utf8');
    console.log('Testing graceful native App shutdown');
    await stop(first);
    await assert.rejects(access(runtimeFile), { code: 'ENOENT' });
    await assert.rejects(fetch(`${runtime.url}/api/health`));
    const second = launch(executable, args, temporary);
    console.log('Testing relaunch and preserved password');
    const reopened = await waitFor(async () => JSON.parse(await readFile(runtimeFile, 'utf8')), '重新启动 App');
    const login = await fetch(`${reopened.url}/api/session`, { method: 'POST', headers: { ...headers, Cookie: '' }, body: JSON.stringify({ password: 'native-app-check-password' }) });
    assert.equal(login.status, 200);
    assert.equal(await readFile(join(data, 'installation.json'), 'utf8'), installation);
    await stop(second);
    const source = launch(node, [join(app, 'scripts/personal.mjs'), ...args], app);
    console.log('Testing connection to source-owned service');
    const existing = await waitFor(async () => JSON.parse(await readFile(runtimeFile, 'utf8')), '独立脚本启动');
    const attached = launch(executable, args, temporary);
    await waitFor(async () => (await readFile(join(data, 'desktop.log'), 'utf8')).includes('Connected to existing service (not owned)'), 'App 识别已有服务');
    await stop(attached);
    assert.ok((await fetch(`${existing.url}/api/health`)).ok);
    await stop(source);
    assert.ok(!(await readFile(join(data, 'desktop.log'), 'utf8')).includes('#setup='));
    checks.push('bundled Node and native SQLite run', 'native App starts service and reports menu-bar ready', 'first password and authenticated empty workspace', 'duplicate App exits without duplicate writer', 'graceful App shutdown releases port', 'relaunch preserves installation and password', 'attached App does not terminate source service', 'launcher log excludes setup links');
  }
  const report = { measuredAt: new Date().toISOString(), archive, sha256: digest, runtime: metadata.runtime, status: staticOnly ? 'static-only; target runtime not tested' : 'passed', checks };
  await mkdir('.data/reports', { recursive: true });
  await writeFile(`.data/reports/macos-${metadata.runtime.arch}-verification.json`, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  const lifecycle = await readFile(join(temporary, 'user data', 'desktop.log'), 'utf8').catch(() => 'No launcher lifecycle log');
  console.error(lifecycle);
  throw error;
} finally {
  for (const entry of children) {
    if (entry.child.exitCode !== null || entry.child.signalCode !== null) continue;
    try { await stop(entry); } catch { entry.child.kill('SIGKILL'); await entry.closed; }
  }
  if (mounted) await execute('hdiutil', ['detach', mount]);
  await rm(temporary, { recursive: true, force: true });
}
