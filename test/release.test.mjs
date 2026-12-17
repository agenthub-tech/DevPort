import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildNotices } from '../scripts/notices.mjs';
import { prepareRelease, checkRelease, assembleRelease } from '../scripts/release.mjs';

const hash = text => createHash('sha256').update(text).digest('hex');
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'devport-release-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const write = (name, value) => writeFile(join(root, name), typeof value === 'string' ? value : JSON.stringify(value));
  const read = name => readFile(join(root, name), 'utf8');
  await mkdir(join(root, 'node_modules/dep'), { recursive: true });
  const manifest = { version: '0.1.0', dependencies: { dep: '1.2.3' } };
  const dep = { name: 'dep', version: '1.2.3', license: 'MIT' };
  const lock = { version: manifest.version, packages: { '': manifest, 'node_modules/dep': dep } };
  await write('package.json', manifest);
  await write('package-lock.json', lock);
  await write('node_modules/dep/package.json', dep);
  await write('THIRD_PARTY_NOTICES.md', '# 组件\n\n| 组件 | 许可证 |\n| --- | --- |\n| dep | MIT |\n\n## 素材\n');
  await write('README.md', '**个人版 0.1.0 · Apache-2.0**');
  await write('CHANGELOG.md', '# 更新记录\n\n## 未发布\n\n- 修复\n\n## 0.1.0 — 2026-01-01\n\n- 首版\n');
  return { root, write, read, dep, manifest, lock };
}

test('依赖仅升级版本时自动生成声明，许可证变更和声明缺项仍会失败', async t => {
  const { root, write, read, dep, manifest, lock } = await fixture(t);
  dep.version = manifest.dependencies.dep = '1.2.4';
  await write('package.json', manifest);
  await write('package-lock.json', lock);
  await assert.rejects(buildNotices(root), /安装版本/);
  await write('node_modules/dep/package.json', dep);
  const notices = await buildNotices(root);
  assert.ok(notices.includes('| dep | 1.2.4 | MIT |') && notices.endsWith('## 素材\n'));
  await write('node_modules/dep/package.json', { ...dep, license: 'ISC' });
  await assert.rejects(buildNotices(root), /许可证/);
  await write('node_modules/dep/package.json', dep);
  const source = await read('THIRD_PARTY_NOTICES.md');
  await write('THIRD_PARTY_NOTICES.md', source.replace('| dep | MIT |', '| dep | MIT |\n| dep | MIT |'));
  await assert.rejects(buildNotices(root), /重复/);
  await write('THIRD_PARTY_NOTICES.md', source);
  await write('package.json', { ...manifest, devDependencies: { other: '1.0.0' } });
  await assert.rejects(buildNotices(root), /缺少依赖 other/);
});

test('准备版本只接受递增的稳定版本，保留旧记录并核对标签与锁文件', async t => {
  const { root, read, write, lock } = await fixture(t);
  assert.match((await checkRelease(root)).notes, /演练/);
  await assert.rejects(checkRelease(root, 'v0.1.0'), /未发布/);
  for (const next of ['0.1.0', '0.0.9', 'v0.2.0', '0.2.0-rc', '01.0.0', '0.2.0+build']) {
    await assert.rejects(prepareRelease(root, next), /稳定版本/);
  }
  await prepareRelease(root, '0.2.0');
  assert.deepEqual(await checkRelease(root, 'v0.2.0'), { version: '0.2.0', notes: '- 修复' });
  assert.ok((await read('CHANGELOG.md')).endsWith('## 0.1.0 — 2026-01-01\n\n- 首版\n'));
  await assert.rejects(prepareRelease(root, '0.2.1'), /填写更新说明/);
  await assert.rejects(checkRelease(root, 'v0.1.0'), /标签/);
  await write('package-lock.json', lock);
  await assert.rejects(checkRelease(root), /锁文件/);
});

test('发布只收录匹配的源码和双架构原生验证产物，拒绝校验失败、静态验证和跨架构报告', async t => {
  const { root, write, read } = await fixture(t);
  await prepareRelease(root, '0.2.0');
  const tag = 'v0.2.0';
  const input = '.data/releases/';
  const output = '.data/candidate/';
  await mkdir(join(root, input), { recursive: true });
  const archive = async name => {
    await write(input + name, name);
    await write(input + name + '.sha256', hash(name) + '  ' + name + '\n');
  };
  const source = 'devport-source-0.2.0.tgz';
  await archive(source);
  await write(input + 'private.log', 'secret');
  for (const arch of ['x64', 'arm64']) {
    const name = `DevPort-0.2.0-macOS-${arch}.dmg`;
    const runtime = { arch, platform: 'darwin', version: '24.14.0' };
    await archive(name);
    await write(input + name + '.json', { version: '0.2.0', sha256: hash(name), runtime, signing: 'ad-hoc', notarized: false, includesUserData: false });
    await write(input + `macos-${arch}-verification.json`, { archive: name, sha256: hash(name), runtime, status: 'passed' });
  }
  await write(input + source, 'corrupt');
  await assert.rejects(assembleRelease(root, tag), /SHA-256/);
  await archive(source);
  const file = input + 'macos-arm64-verification.json';
  const report = JSON.parse(await read(file));
  await write(file, { ...report, status: 'static-only; target runtime not tested' });
  await assert.rejects(assembleRelease(root, tag), /原生验证/);
  await write(file, { ...report, runtime: { ...report.runtime, arch: 'x64' } });
  await assert.rejects(assembleRelease(root, tag), /原生验证/);
  await write(file, report);
  await assembleRelease(root, tag);
  assert.match(await read(output + 'RELEASE_NOTES.md'), /未经 Apple 公证/);
  await assert.rejects(read(output + 'private.log'), { code: 'ENOENT' });
  const sums = (await read(output + 'SHA256SUMS')).trim().split('\n');
  assert.equal(sums.length, 5);
  for (const line of sums) {
    const [sha256, name] = line.split('  ');
    assert.equal(sha256, hash(await read(output + name)));
  }
});
