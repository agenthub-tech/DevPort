import { mkdir, cp, readdir, readFile, writeFile, chmod, rm } from 'node:fs/promises';
import { dirname, join, delimiter } from 'node:path';
import { execute } from '../src/process.mjs';
import { sourceFiles } from './package-source.mjs';
import { buildNotices } from './notices.mjs';

// better-sqlite3 13 ships every platform in one package. Only the target
// binary can be included in the architecture checks and signed app.
export async function selectSqlitePrebuild(directory, { platform, arch }) {
  const target = `${platform}-${arch}.node`;
  const files = await readdir(directory, { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  for (const file of files) {
    if (file.name.endsWith('.node') && file.name !== target) await rm(join(directory, file.name));
  }
  return files.some(file => file.name === target && file.isFile());
}

export async function stagePersonal(root, directory, { node, runtime, cross = false }) {
  const app = join(directory, 'app');
  await mkdir(app, { recursive: true });
  const sources = await sourceFiles(root);
  const appRoots = ['src', 'migrations', 'runtime', 'Dockerfile', 'Dockerfile.agent', '.dockerignore', 'package.json', 'package-lock.json', 'LICENSE', 'NOTICE'];
  const notices = await buildNotices(root);
  for (const target of [directory, app]) await writeFile(join(target, 'THIRD_PARTY_NOTICES.md'), notices);
  for (const name of sources.filter(name => appRoots.includes(name.split('/')[0]))) {
    await mkdir(dirname(join(app, name)), { recursive: true });
    await cp(join(root, name), join(app, name));
  }
  for (const name of ['client/diff.mjs']) {
    await mkdir(dirname(join(app, name)), { recursive: true });
    await cp(join(root, name), join(app, name));
  }
  await mkdir(join(app, 'public', 'assets'), { recursive: true });
  await cp(join(root, 'public/index.html'), join(app, 'public/index.html'));
  const build = JSON.parse(await readFile(join(root, '.data/reports/studio-build.json'), 'utf8'));
  for (const file of build.files) await cp(join(root, file.path), join(app, file.path));
  await mkdir(join(app, 'scripts'));
  for (const name of ['personal.mjs', 'desktop.mjs', 'restore-personal.mjs', 'reset-password.mjs']) await cp(join(root, 'scripts', name), join(app, 'scripts', name));
  await mkdir(join(directory, 'bin'));
  await mkdir(join(directory, 'docs'));
  for (const name of ['LICENSE', 'NOTICE', 'SECURITY.md', 'README.md', 'CONTRIBUTING.md', 'CODE_OF_CONDUCT.md', 'CHANGELOG.md']) await cp(join(root, name), join(directory, name));
  for (const name of sources.filter(name => name.startsWith('docs/'))) {
    await mkdir(dirname(join(directory, name)), { recursive: true });
    await cp(join(root, name), join(directory, name));
  }
  const executable = runtime.platform === 'win32' ? 'node.exe' : 'node';
  await cp(node, join(directory, 'bin', executable));
  await cp(join(dirname(node), '..', 'LICENSE'), join(directory, 'NODE-LICENSE'));
  await chmod(join(directory, 'bin', executable), 0o755);
  const installer = cross ? process.execPath : node;
  const env = { ...process.env, PATH: `${dirname(installer)}${delimiter}${process.env.PATH}` };
  await execute(installer, [join(dirname(node), '../lib/node_modules/npm/bin/npm-cli.js'), 'ci', '--omit=dev', '--no-audit', '--no-fund', ...(cross ? ['--ignore-scripts'] : [])], { cwd: app, env, timeout: 300000 });
  if (cross) {
    const lock = JSON.parse(await readFile(join(app, 'package-lock.json'), 'utf8'));
    const unexpected = Object.entries(lock.packages).filter(([, info]) => info.hasInstallScript && !info.dev);
    if (unexpected.length) throw new Error(`跨架构打包遇到未审查的安装脚本：${unexpected.map(([name]) => name).join(', ')}`);
    const sqlite = join(app, 'node_modules/better-sqlite3');
    if (await selectSqlitePrebuild(join(sqlite, 'prebuilds'), runtime)) return;
    console.log(`Building SQLite from locked sources for ${runtime.platform}/${runtime.arch}, Node ${runtime.version}`);
    await execute(installer, [join(dirname(node), '../lib/node_modules/npm/node_modules/node-gyp/bin/node-gyp.js'), 'rebuild', '--release', '--force_build=1', `--arch=${runtime.arch}`, `--target=${runtime.version}`], { cwd: sqlite, env, timeout: 600000 });
    const buildDirectory = join(sqlite, 'build');
    const binary = await readFile(join(buildDirectory, 'Release/better_sqlite3.node'));
    await rm(buildDirectory, { recursive: true, force: true });
    await mkdir(join(buildDirectory, 'Release'), { recursive: true });
    await writeFile(join(buildDirectory, 'Release/better_sqlite3.node'), binary, { mode: 0o755 });
  }
}
