import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import semver from 'semver';
import { buildNotices } from './notices.mjs';

const readJson = async file => JSON.parse(await readFile(file, 'utf8'));
const stable = version => typeof version === 'string' && /^\d+\.\d+\.\d+$/.test(version) && semver.valid(version) === version;

async function metadata(root) {
  const manifest = await readJson(join(root, 'package.json'));
  const lock = await readJson(join(root, 'package-lock.json'));
  const { version } = manifest;
  if (!stable(version) || version !== lock.version || version !== lock.packages[''].version) {
    throw new Error('项目版本必须为 X.Y.Z 并与锁文件一致。');
  }
  const readme = await readFile(join(root, 'README.md'), 'utf8');
  if (!readme.includes(`**个人版 ${version} ·`)) throw new Error('README 版本不一致。');
  const changelog = await readFile(join(root, 'CHANGELOG.md'), 'utf8');
  const [intro, pending, current, ...older] = changelog.split(/^## /m);
  if (!pending?.startsWith('未发布\n') || !current?.startsWith(`${version} — `)) {
    throw new Error('CHANGELOG 必须依次包含未发布和当前版本。');
  }
  const [heading, ...body] = current.split('\n');
  const date = heading.split(' — ')[1];
  if (heading !== `${version} — ${date}` || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date || !body.join('\n').trim()) {
    throw new Error('CHANGELOG 缺少有效日期或更新说明。');
  }
  return { manifest, lock, version, readme, previous: '## ' + [current, ...older].join('## '),
    intro, pending: pending.slice('未发布\n'.length).trim(), notes: body.join('\n').trim() };
}

export async function prepareRelease(root, next) {
  const { manifest, lock, version, readme, intro, pending, previous } = await metadata(root);
  if (!stable(next) || !semver.gt(next, version)) throw new Error(`请输入高于 ${version} 的稳定版本 X.Y.Z。`);
  if (!pending) throw new Error('请先在 CHANGELOG 的未发布区填写更新说明。');
  const date = new Date().toISOString().slice(0, 10);
  manifest.version = lock.version = lock.packages[''].version = next;
  const write = (name, text) => writeFile(join(root, name), text);
  await write('package.json', JSON.stringify(manifest, null, 2) + '\n');
  await write('package-lock.json', JSON.stringify(lock, null, 2) + '\n');
  await write('README.md', readme.replace(`**个人版 ${version} ·`, `**个人版 ${next} ·`));
  await write('CHANGELOG.md', `${intro}## 未发布\n\n## ${next} — ${date}\n\n${pending}\n\n${previous}`);
}

export async function checkRelease(root, tag) {
  const { version, pending, notes } = await metadata(root);
  if (tag !== undefined) {
    if (tag !== `v${version}`) throw new Error(`标签必须是 v${version}。`);
    if (pending) throw new Error('存在未发布内容，请先准备新版本。');
  }
  return { version, notes: tag ? notes : `**演练，禁止发布**\n\n${pending || notes}` };
}

export async function assembleRelease(root, tag) {
  const { version, notes } = await checkRelease(root, tag);
  const input = join(root, '.data/releases');
  const output = join(root, '.data/candidate');
  const sums = [];
  async function verify(name) {
    const file = join(input, name);
    const digest = createHash('sha256').update(await readFile(file)).digest('hex');
    const line = `${digest}  ${name}\n`;
    if (await readFile(file + '.sha256', 'utf8') !== line) throw new Error(`${name} SHA-256 不一致。`);
    sums.push(line);
    return digest;
  }

  const files = [`devport-source-${version}.tgz`];
  await verify(files[0]);
  for (const arch of ['x64', 'arm64']) {
    const image = `DevPort-${version}-macOS-${arch}.dmg`;
    const digest = await verify(image);
    const info = await readJson(join(input, image + '.json'));
    const report = await readJson(join(input, `macos-${arch}-verification.json`));
    if (info.version !== version || info.sha256 !== digest || info.signing !== 'ad-hoc' || info.notarized !== false ||
        info.includesUserData !== false || !info.runtime?.version || info.runtime.platform !== 'darwin' || info.runtime.arch !== arch ||
        report.status !== 'passed' || report.sha256 !== digest || basename(report.archive) !== image ||
        report.runtime?.arch !== arch || report.runtime.platform !== 'darwin' || report.runtime.version !== info.runtime.version) {
      throw new Error(`${image} 元数据或原生验证报告不匹配。`);
    }
    files.push(image);
  }
  const notices = await buildNotices(root);
  const warning = '> macOS 安装包仅供测试，使用 ad-hoc 签名，未经 Apple 公证。请勿关闭系统安全保护。';
  const releaseNotes = `${warning}\n\n${notes}\n\n下载附件后可运行 \`shasum -a 256 -c SHA256SUMS\` 校验完整性。\n`;
  for (const [name, content] of [['THIRD_PARTY_NOTICES.md', notices], ['RELEASE_NOTES.md', releaseNotes]]) {
    sums.push(`${createHash('sha256').update(content).digest('hex')}  ${name}\n`);
  }
  // An existing candidate must never contribute stale files to a new upload.
  await mkdir(output);
  for (const name of files) await copyFile(join(input, name), join(output, name));
  await writeFile(join(output, 'THIRD_PARTY_NOTICES.md'), notices);
  await writeFile(join(output, 'RELEASE_NOTES.md'), releaseNotes);
  await writeFile(join(output, 'SHA256SUMS'), sums.join(''));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, value, ...extra] = process.argv.slice(2);
  if (extra.length) throw new Error('参数过多。');
  if (command === 'prepare') await prepareRelease('.', value);
  else if (command === 'check') await checkRelease('.', value);
  else if (command === 'assemble') await assembleRelease('.', value);
  else throw new Error('用法：node scripts/release.mjs prepare X.Y.Z | check [vX.Y.Z] | assemble [vX.Y.Z]');
  console.log(`Release ${command} OK (${value ?? 'dry run'})`);
}
