import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, readFile, writeFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCipheriv, createDecipheriv } from 'node:crypto';
import { personalDataDirectory } from '../src/personal-directory.mjs';
import { ownsWorkspace } from '../src/personal-runtime.mjs';
import { PersonalSession } from '../src/personal-session.mjs';
import { PersonalSettings } from '../src/settings.mjs';
import { defaultWorkspaceImage } from '../src/config.mjs';
import { sourceFiles } from '../scripts/package-source.mjs';

test('发行源码统一 DevPort 命名，不携带旧品牌或本机绝对路径', async () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const read = file => readFile(join(root, file), 'utf8');
  const manifest = JSON.parse(await read('package.json'));
  const lock = JSON.parse(await read('package-lock.json'));
  assert.equal(manifest.name, 'devport');
  assert.equal(lock.name, manifest.name); assert.equal(lock.packages[''].name, manifest.name);
  assert.equal(manifest.license, 'Apache-2.0'); assert.equal(manifest.private, true);
  assert.equal(defaultWorkspaceImage, 'devport-workspace:0.5.0');
  for (const file of ['public/index.html', 'client/surface-atlas.mjs', 'client/scene.mjs', 'NOTICE']) assert.match(await read(file), /DevPort/i);
  const formerBrand = new RegExp(['digital', 'twin'].join('[ _-]?'), 'i');
  for (const file of await sourceFiles(root)) {
    const contents = await read(file);
    assert.doesNotMatch(contents, formerBrand, file);
    assert.ok(!contents.includes(root), `${file} 不应包含构建机路径`);
  }
  assert.match(await read('Dockerfile'), /\/opt\/devport\/toolchain-exec\.mjs/);
  assert.match(await read('compose.yaml'), /name: devport-development/);
  assert.match(await read('scripts/package-personal.mjs'), /devport-personal-/);
});

test('个人目录默认 .devport，不搜索或创建其他安装目录，支持显式覆盖', async context => {
  const home = await mkdtemp(join(tmpdir(), 'devport-home-'));
  context.after(() => rm(home, { recursive: true, force: true }));
  const current = join(home, '.devport');
  assert.equal(await personalDataDirectory(undefined, home), current);
  await assert.rejects(stat(current), { code: 'ENOENT' });
  const custom = join(home, 'custom');
  await mkdir(custom);
  await writeFile(join(custom, 'retained.txt'), 'original data');
  assert.equal(await personalDataDirectory(custom, home), custom);
  assert.equal(await readFile(join(custom, 'retained.txt'), 'utf8'), 'original data');
  await mkdir(current);
  assert.equal(await personalDataDirectory(undefined, home), current);
});

test('默认与显式数据路径都必须是目录', async context => {
  const home = await mkdtemp(join(tmpdir(), 'devport-home-path-'));
  context.after(() => rm(home, { recursive: true, force: true }));
  const current = join(home, '.devport');
  await writeFile(current, 'not a directory');
  await assert.rejects(personalDataDirectory(undefined, home), /数据路径不是目录/);
  await assert.rejects(personalDataDirectory(current, home), /数据路径不是目录/);
});

test('容器必须完整匹配 DevPort 安装与工作区标签', () => {
  const current = { 'devport.installation': 'install', 'devport.workspace': 'workspace' };
  assert.equal(ownsWorkspace(current, 'install', 'workspace'), true);
  for (const labels of [undefined, {}, { 'devport.installation': 'install' }, { 'devport.workspace': 'workspace' }, { 'other.installation': 'install', 'other.workspace': 'workspace' }]) assert.equal(ownsWorkspace(labels, 'install', 'workspace'), false);
  assert.equal(ownsWorkspace(current, 'foreign', 'workspace'), false);
  assert.equal(ownsWorkspace(current, 'install', 'foreign'), false);
  assert.equal(ownsWorkspace({}, undefined, undefined), false);
});

test('仅接受 DevPort 同源头和 Cookie，跨站请求与不同命名空间被拒绝', () => {
  const session = new PersonalSession(Buffer.alloc(32, 7), { value: { password: { hash: 'test-only' }, sessionEpoch: 2 } });
  session.origin = 'http://127.0.0.1:12345';
  const request = { method: 'POST', headers: { host: '127.0.0.1:12345', 'x-devport-client': 'studio' } };
  assert.doesNotThrow(() => session.checkRequest(request));
  assert.throws(() => session.checkRequest({ ...request, headers: { ...request.headers, origin: 'https://attacker.invalid' } }), /跨站/);
  assert.throws(() => session.checkRequest({ method: 'POST', headers: { host: '127.0.0.1:12345', 'x-other-client': 'studio' } }), /同源/);
  let cookie;
  session.issue({ setHeader(name, value) { assert.equal(name, 'Set-Cookie'); cookie = value.split(';')[0]; } });
  assert.match(cookie, /^devport_session=/);
  assert.equal(session.valid({ headers: { cookie } }), true);
  assert.equal(session.valid({ headers: { cookie: cookie.replace('devport_session', 'other_session') } }), false);
});

test('个人设置使用 DevPort AAD 加密，拒绝其他命名空间', async () => {
  const key = Buffer.alloc(32, 9);
  const iv = Buffer.alloc(12, 4);
  const original = { version: 1, sessionEpoch: 3, projectWecom: {}, projectWechat: {}, projectClawbot: {}, wecom: {}, git: [], password: { hash: 'test-saved-password-hash' } };
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from('devport:personal-settings:1'));
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(original)), cipher.final()]);
  let record = { iv: iv.toString('base64'), value: encrypted.toString('base64'), tag: cipher.getAuthTag().toString('base64') };
  const database = { loadSettings: async () => record, saveSettings: async next => { record = next; } };
  const settings = await new PersonalSettings(database, { key: async () => key }).open();
  assert.deepEqual(settings.value, original);
  await settings.mutate(next => { next.sessionEpoch += 1; });
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(record.iv, 'base64'));
  decipher.setAAD(Buffer.from('devport:personal-settings:1'));
  decipher.setAuthTag(Buffer.from(record.tag, 'base64'));
  const restored = JSON.parse(Buffer.concat([decipher.update(Buffer.from(record.value, 'base64')), decipher.final()]).toString());
  assert.deepEqual(restored.password, original.password);
  assert.equal(restored.sessionEpoch, 4);
  const foreign = createCipheriv('aes-256-gcm', key, iv);
  foreign.setAAD(Buffer.from('other:personal-settings:1'));
  record = { iv: iv.toString('base64'), value: Buffer.concat([foreign.update(JSON.stringify(original)), foreign.final()]).toString('base64'), tag: foreign.getAuthTag().toString('base64') };
  await assert.rejects(new PersonalSettings(database, { key: async () => key }).open());
});
