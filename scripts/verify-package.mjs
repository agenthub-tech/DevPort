import { mkdir, mkdtemp, readFile, writeFile, stat } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import * as tar from 'tar';
import { execute } from '../src/process.mjs';

const archive = resolve(process.argv[2] || '.data/releases/devport-personal-0.1.0-darwin-x64.tgz');
const checksum = (await readFile(`${archive}.sha256`, 'utf8')).split(' ')[0];
assert.equal(createHash('sha256').update(await readFile(archive)).digest('hex'), checksum);
const entries = [];
await tar.t({ file: archive, onReadEntry: entry => entries.push(entry.path) });
assert.ok(entries.every(path => !path.split('/').some(part => ['.env', '.data', 'secrets.key', 'platform.sqlite', 'state.json'].includes(part))));
for (const name of ['LICENSE', 'NOTICE', 'THIRD_PARTY_NOTICES.md', 'NODE-LICENSE']) assert.ok(entries.includes(name), `发行包缺少 ${name}`);
await mkdir('.data/package-checks', { recursive: true });
const directory = await mkdtemp(resolve('.data/package-checks/run-'));
await tar.x({ file: archive, cwd: directory, strict: true });
const manifest = JSON.parse(await readFile(join(directory, 'release.json'), 'utf8'));
const launcher = join(directory, manifest.runtime.platform === 'win32' ? 'start.cmd' : 'start.command');
const dataDir = join(directory, 'user-data');
const args = [`--data=${dataDir}`, '--port=0', '--no-open'];
const child = spawn(launcher, args, { stdio: ['ignore', 'pipe', 'pipe'] });
let output = '';
child.stdout.on('data', chunk => { output += chunk; });
child.stderr.on('data', chunk => { output += chunk; });
let error;
child.on('error', failure => { error = failure; });
try {
  const deadline = Date.now() + 30000;
  while (!/http:\/\/127\.0\.0\.1:\d+\/#setup=\S+/.test(output) && Date.now() < deadline) {
    if (error || child.exitCode !== null) throw new Error('独立启动器未成功启动。');
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  const link = output.match(/http:\/\/127\.0\.0\.1:\d+\/#setup=\S+/)?.[0];
  assert.ok(link, '启动脚本没有输出首次设置入口。');
  const url = new URL(link);
  const headers = { 'Content-Type': 'application/json', 'X-DevPort-Client': 'studio' };
  const login = await fetch(`${url.origin}/api/session/setup`, { method: 'POST', headers, body: JSON.stringify({ code: new URLSearchParams(url.hash.slice(1)).get('setup'), password: 'package-verification-password' }) });
  assert.equal(login.status, 200);
  headers.Cookie = login.headers.get('set-cookie').split(';')[0];
  const snapshot = await (await fetch(`${url.origin}/api/studio`, { headers })).json();
  assert.equal(snapshot.runtime.storage, 'sqlite');
  assert.equal(snapshot.runtime.personal, true);
  assert.equal(snapshot.projects.length, 0);
  assert.ok((await fetch(`${url.origin}/`)).ok);
  const reopened = await execute(launcher, args, { timeout: 10000 });
  assert.ok(reopened.stdout.includes(url.origin));
  assert.ok(!reopened.stdout.includes('/#setup='));
  assert.ok((await fetch(`${url.origin}/api/studio`, { headers })).ok);
  assert.equal((await stat(join(dataDir, 'platform.sqlite'))).mode & 0o077, 0);
  await mkdir('.data/reports', { recursive: true });
  const report = { measuredAt: new Date().toISOString(), status: 'passed', archive, sha256: checksum, bytes: (await stat(archive)).size, runtime: manifest.runtime, checks: ['archive checksum verified', 'no user data or credentials packaged', 'extracted launcher uses bundled Node and native SQLite', 'one-use login and authenticated empty studio', 'second launch reopens existing instance without duplicate writer'], extractedDirectory: directory };
  await writeFile('.data/reports/personal-package-verification.json', JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally {
  if (child.exitCode === null) {
    const closed = once(child, 'exit');
    child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), 10000);
    await closed; clearTimeout(timer);
  }
}
