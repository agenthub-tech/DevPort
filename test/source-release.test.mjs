import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, cp, mkdir, writeFile, readFile, readdir, rm, symlink } from 'node:fs/promises';
import { join, dirname, resolve, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import * as tar from 'tar';
import { sourceFiles, packageSource } from '../scripts/package-source.mjs';

test('源码发行白名单包含许可证与CI，不读取或携带运行数据和私钥', async context => {
  const root = new URL('../', import.meta.url);
  const directory = await mkdtemp(join(tmpdir(), 'devport-source-release-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const files = await sourceFiles(fileURLToPath(root));
  for (const name of files) {
    const target = join(directory, name);
    await mkdir(join(target, '..'), { recursive: true });
    await cp(new URL(name, root), target);
  }
  await mkdir(join(directory, '.data'), { recursive: true });
  await writeFile(join(directory, '.env'), 'private-value');
  await writeFile(join(directory, '.data', 'platform.sqlite'), 'private-value');
  await writeFile(join(directory, 'src', 'credentials.pem'), 'private-value');
  await writeFile(join(directory, 'src', '.env.production'), 'private-value');
  const privateDocuments = ['releasing.md', 'mvp-requirements.md', 'personal-verification.md', 'studio-verification.md', 'naming.md'];
  for (const name of privateDocuments) await writeFile(join(directory, 'docs', name), 'private-release-record');
  const release = await packageSource(directory);
  const entries = [];
  await tar.t({ file: release.filename, onReadEntry: entry => entries.push(entry.path) });
  assert.ok(entries.includes('LICENSE') && entries.includes('NOTICE') && entries.includes('.github/workflows/ci.yml'));
  assert.ok(entries.includes('.nvmrc'));
  assert.ok(entries.includes('.env.example'));
  for (const name of ['Dockerfile.agent', 'runtime/toolchain-exec.mjs', 'src/agents/acp.mjs', 'docs/project-environments.md', 'scripts/macos/DevPort.swift', 'docs/macos.md', '.github/workflows/macos.yml']) assert.ok(entries.includes(name));
  assert.ok(entries.every(name => !/\.data\/|node_modules\/|public\/assets\/|credentials\.pem|\.env\.production/.test(name) && name !== '.env' && !privateDocuments.some(file => name === `docs/${file}`)));
  assert.match(await readFile(`${release.filename}.sha256`, 'utf8'), new RegExp(`^${release.sha256}  devport-source-`));
  await symlink('/tmp', join(directory, 'src', 'external'));
  await assert.rejects(sourceFiles(directory), /符号链接/);
});

test('项目许可证与锁文件一致，独立发行脚本必须附带授权和第三方声明', async () => {
  const root = new URL('../', import.meta.url);
  const manifest = JSON.parse(await readFile(new URL('package.json', root), 'utf8'));
  const lock = JSON.parse(await readFile(new URL('package-lock.json', root), 'utf8'));
  assert.equal(manifest.license, 'Apache-2.0');
  assert.equal(lock.packages[''].license, manifest.license);
  assert.match(await readFile(new URL('LICENSE', root), 'utf8'), /END OF TERMS AND CONDITIONS/);
  const script = await readFile(new URL('scripts/personal-bundle.mjs', root), 'utf8');
  for (const name of ['LICENSE', 'NOTICE', 'THIRD_PARTY_NOTICES.md']) assert.ok(script.includes(`'${name}'`));
  assert.ok(script.includes("'Dockerfile.agent'"));
  assert.ok(script.includes("'client/diff.mjs'"));
  assert.match(script, /await sourceFiles\(/);
  assert.match(script, /name\.startsWith\('docs\/'\)/);
});

test('源码发行内文档的相对链接都有对应文件', async () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const files = new Set(await sourceFiles(root));
  for (const name of files) {
    if (!name.endsWith('.md')) continue;
    const document = await readFile(join(root, name), 'utf8');
    for (const match of document.matchAll(/\[[^\]]*\]\(([^\s)]+)\)/g)) {
      const link = match[1].split('#')[0];
      if (!link || /^[a-z][a-z\d+.-]*:/i.test(link)) continue;
      const target = relative(root, resolve(root, dirname(name), decodeURIComponent(link)));
      assert.ok(files.has(target), `${name}: ${link} 不在源码发行中`);
    }
  }
});

test('前端构建只保留当前资源图，不累积历史哈希文件', async () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const report = JSON.parse(await readFile(join(root, '.data/reports/studio-build.json'), 'utf8'));
  const expected = report.files.map(file => file.path.split('/').at(-1)).sort();
  const actual = (await readdir(join(root, 'public/assets'))).sort();
  assert.deepEqual(actual, expected);
  assert.ok(report.files.every(file => file.path.startsWith('public/assets/')));
});
