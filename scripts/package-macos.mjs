import { mkdir, mkdtemp, readFile, writeFile, cp, rm, symlink, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import * as tar from 'tar';
import { execute } from '../src/process.mjs';
import { stagePersonal } from './personal-bundle.mjs';

export function macOptions(args, host = process.arch) {
  const value = name => args.find(argument => argument.startsWith(`--${name}=`))?.slice(name.length + 3);
  const arch = value('arch') || host;
  const nodeVersion = value('node-version') || '24.14.0';
  if (!['x64', 'arm64'].includes(arch)) throw new Error('macOS 架构只支持 x64（Intel）或 arm64（Apple Silicon）。');
  if (!/^(22|24)\.\d+\.\d+$/.test(nodeVersion)) throw new Error('请指定完整的受支持 Node LTS 版本。');
  if (args.some(argument => !/^--(?:arch|node-version|identity|notary-profile)=.+$/.test(argument))) throw new Error('未知的 macOS 打包参数。');
  const identity = value('identity') || '-';
  const notaryProfile = value('notary-profile');
  if (notaryProfile && identity === '-') throw new Error('公证需要 Developer ID 签名身份。');
  return { arch, nodeVersion, identity, notaryProfile };
}

export function infoPlist(version) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('App 版本须为三段数字。');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>DevPort</string>
  <key>CFBundleDisplayName</key><string>DevPort</string>
  <key>CFBundleIdentifier</key><string>org.devport.desktop</string>
  <key>CFBundleExecutable</key><string>DevPort</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${version}</string>
  <key>CFBundleVersion</key><string>${version}</string>
  <key>CFBundleIconFile</key><string>DevPort</string>
  <key>LSMinimumSystemVersion</key><string>13.5</string>
  <key>LSUIElement</key><true/>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSPrincipalClass</key><string>NSApplication</string>
</dict></plist>\n`;
}

async function download(url) {
  const directory = await mkdtemp(join(tmpdir(), 'devport-download-'));
  const filename = join(directory, 'download');
  try {
    await execute('/usr/bin/curl', ['--fail', '--location', '--silent', '--show-error', '--proto', '=https', '--proto-redir', '=https', '--retry', '2', '--connect-timeout', '20', '--max-time', '240', '--output', filename, url], { timeout: 780000 });
    return await readFile(filename);
  } finally { await rm(directory, { recursive: true, force: true }); }
}

async function nodeDistribution(root, { arch, nodeVersion }) {
  const label = `node-v${nodeVersion}-darwin-${arch}`;
  const directory = join(root, '.data', 'build-cache');
  await mkdir(directory, { recursive: true });
  const base = `https://nodejs.org/dist/v${nodeVersion}`;
  const checksums = (await download(`${base}/SHASUMS256.txt`)).toString('utf8');
  const expected = checksums.split('\n').map(line => line.trim().split(/\s+/)).find(([, name]) => name === `${label}.tar.gz`)?.[0];
  if (!/^[a-f0-9]{64}$/.test(expected || '')) throw new Error('官方清单中缺少目标 Node 归档。');
  const archive = join(directory, `${label}.tar.gz`);
  let bytes = await readFile(archive).catch(() => null);
  if (!bytes || createHash('sha256').update(bytes).digest('hex') !== expected) {
    console.log(`Downloading and verifying ${label}.tar.gz`);
    bytes = await download(`${base}/${label}.tar.gz`);
    if (createHash('sha256').update(bytes).digest('hex') !== expected) throw new Error('Node 归档 SHA-256 校验失败。');
    await writeFile(archive, bytes);
  }
  const extracted = await mkdtemp(join(directory, 'node-'));
  await tar.x({ file: archive, cwd: extracted, strict: true });
  return { node: join(extracted, label, 'bin/node'), extracted, sha256: expected };
}

async function nativeFiles(directory) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const filename = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await nativeFiles(filename));
    else if (entry.isFile() && /\.(node|dylib)$/.test(entry.name)) files.push(filename);
  }
  return files;
}

export async function packageMacos(root, options) {
  if (process.platform !== 'darwin' || Number(process.versions.node.split('.')[0]) < 22) throw new Error('请在 macOS 使用 Node 22+ 和 Xcode Command Line Tools 打包。');
  const version = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).version;
  const plist = infoPlist(version);
  const output = join(root, '.data/releases');
  await mkdir(output, { recursive: true });
  const temporary = await mkdtemp(join(tmpdir(), 'devport-dmg-'));
  const bundle = join(temporary, 'image', 'DevPort.app');
  const contents = join(bundle, 'Contents');
  const resources = join(contents, 'Resources');
  const payload = join(resources, 'payload');
  let distribution;
  try {
    console.log(`Building DevPort ${version} for macOS ${options.arch}`);
    distribution = await nodeDistribution(root, options);
    await mkdir(join(contents, 'MacOS'), { recursive: true });
    const runtime = { version: options.nodeVersion, platform: 'darwin', arch: options.arch };
    console.log('Preparing runtime and production dependencies');
    await stagePersonal(root, payload, { node: distribution.node, runtime, cross: true });
    await writeFile(join(contents, 'Info.plist'), plist);
    await writeFile(join(contents, 'PkgInfo'), 'APPL????');
    const target = `${options.arch === 'x64' ? 'x86_64' : 'arm64'}-apple-macosx13.5`;
    const compiler = ['-O', '-swift-version', '5', '-module-cache-path', join(root, '.data/build-cache/swift-modules')];
    console.log(`Compiling native menu-bar App (${target})`);
    await execute('xcrun', ['swiftc', ...compiler, '-target', target, join(root, 'scripts/macos/DevPort.swift'), '-o', join(contents, 'MacOS/DevPort')], { timeout: 600000 });
    const iconTool = join(temporary, 'make-icon');
    console.log('Rendering App icon');
    await execute('xcrun', ['swiftc', ...compiler, join(root, 'scripts/macos/Icon.swift'), '-o', iconTool], { timeout: 600000 });
    const iconset = join(temporary, 'DevPort.iconset');
    await execute(iconTool, [iconset]);
    await execute('iconutil', ['-c', 'icns', iconset, '-o', join(resources, 'DevPort.icns')]);
    const binaries = [join(contents, 'MacOS/DevPort'), join(payload, 'bin/node'), ...await nativeFiles(join(payload, 'app/node_modules'))];
    console.log('Verifying architectures and signing bundle');
    const nativeArch = options.arch === 'x64' ? 'x86_64' : 'arm64';
    const binaryChecksums = {};
    const signed = options.identity !== '-';
    const signArgs = ['--force', '--sign', options.identity, ...(signed ? ['--options', 'runtime', '--timestamp'] : [])];
    for (const filename of binaries) {
      await execute('lipo', [filename, '-verify_arch', nativeArch]);
      if (filename === join(contents, 'MacOS/DevPort')) continue;
      const entitlements = filename.endsWith('/bin/node') ? ['--entitlements', join(root, 'scripts/macos/node-entitlements.plist')] : [];
      await execute('codesign', [...signArgs, ...entitlements, filename]);
      binaryChecksums[filename.slice(bundle.length + 1)] = createHash('sha256').update(await readFile(filename)).digest('hex');
    }
    const manifest = { format: 1, version, runtime, minimumMacOS: '13.5', createdAt: new Date().toISOString(), nodeArchiveSHA256: distribution.sha256, binaries: binaryChecksums, signing: signed ? 'developer-id' : 'ad-hoc', notarizationRequested: Boolean(options.notaryProfile), includesUserData: false };
    await writeFile(join(payload, 'release.json'), JSON.stringify(manifest, null, 2));
    await execute('codesign', [...signArgs, bundle]);
    await execute('codesign', ['--verify', '--deep', '--strict', bundle]);
    const label = `DevPort-${version}-macOS-${options.arch}`;
    const archive = join(output, `${label}.dmg`);
    await symlink('/Applications', join(temporary, 'image', 'Applications'));
    await writeFile(join(temporary, 'image', '安装说明.txt'), `DevPort ${version} · macOS 13.5+ · ${options.arch === 'x64' ? 'Intel' : 'Apple Silicon (M 系列)'}\n\n将 DevPort 拖到 Applications，推出磁盘映像，然后在应用程序中打开 DevPort。\n菜单栏图标可打开网页、启停/重启服务、重设密码和退出。\n已包含 Node 与 SQLite；项目开发另需安装并启动 Docker Desktop。\n数据保存在 ~/.devport，升级替换 App 不会删除数据。升级前请备份并退出旧版。\n\n${signed ? '此包使用 Developer ID 签名；公证状态以发行记录为准。' : '本地开发包：仅 ad-hoc 签名，未经 Apple 公证。下载后可能被 Gatekeeper 阻止；不要关闭系统安全保护。正式分发须先签名并公证。'}\n\n许可证、完整文档位于 DevPort.app/Contents/Resources/payload。\n`);
    console.log('Creating DMG');
    await execute('hdiutil', ['create', '-volname', `DevPort ${version}`, '-srcfolder', join(temporary, 'image'), '-format', 'UDZO', '-fs', 'HFS+', '-ov', '-nospotlight', archive], { timeout: 600000 });
    if (signed) await execute('codesign', ['--force', '--sign', options.identity, '--timestamp', archive]);
    if (options.notaryProfile) {
      const result = JSON.parse((await execute('xcrun', ['notarytool', 'submit', archive, '--keychain-profile', options.notaryProfile, '--wait', '--output-format', 'json'], { timeout: 1800000 })).stdout);
      if (result.status !== 'Accepted') throw new Error('Apple 公证未通过，不能发布此 DMG。');
      await execute('xcrun', ['stapler', 'staple', archive]);
      await execute('xcrun', ['stapler', 'validate', archive]);
    }
    const checksum = createHash('sha256').update(await readFile(archive)).digest('hex');
    await writeFile(`${archive}.sha256`, `${checksum}  ${label}.dmg\n`);
    await writeFile(`${archive}.json`, JSON.stringify({ ...manifest, sha256: checksum, notarized: Boolean(options.notaryProfile) }, null, 2));
    const unpacked = join(output, `${label}-${Date.now()}`);
    await mkdir(unpacked);
    await cp(bundle, join(unpacked, 'DevPort.app'), { recursive: true, verbatimSymlinks: true });
    return { archive, bundle: join(unpacked, 'DevPort.app'), sha256: checksum, runtime, signing: manifest.signing, notarized: Boolean(options.notaryProfile) };
  } finally {
    await rm(temporary, { recursive: true, force: true });
    if (distribution) await rm(distribution.extracted, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) console.log(JSON.stringify(await packageMacos(resolve('.'), macOptions(process.argv.slice(2))), null, 2));
