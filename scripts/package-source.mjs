import { readdir, lstat, readFile, mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import * as tar from 'tar';

const roots = ['LICENSE', 'NOTICE', 'README.md', 'CONTRIBUTING.md', 'SECURITY.md', 'CODE_OF_CONDUCT.md', 'CHANGELOG.md', 'THIRD_PARTY_NOTICES.md', '.gitignore', '.gitattributes', '.dockerignore', '.env.example', '.nvmrc', '.github', 'package.json', 'package-lock.json', 'Dockerfile', 'Dockerfile.agent', 'compose.yaml', 'client', 'src', 'runtime', 'scripts', 'test', 'examples', 'migrations', 'docs', 'public/index.html'];
const privatePaths = new Set(['docs/releasing.md', 'docs/mvp-requirements.md', 'docs/personal-verification.md', 'docs/studio-verification.md', 'docs/naming.md']);
const excluded = name => privatePaths.has(name) || ['.data', '.git', 'node_modules', 'coverage', 'secrets.key', 'admin-token', 'runtime.json', '.DS_Store'].includes(name) || name.startsWith('.env') && name !== '.env.example' || /\.(?:sqlite|db)(?:-|$)|\.(?:log|pem|key|p12|pfx|tgz|zip)$/.test(name);

export async function sourceFiles(directory) {
  const files = [];
  const visit = async name => {
    if (privatePaths.has(name) || name.split('/').some(excluded)) return;
    const info = await lstat(join(directory, name));
    if (info.isSymbolicLink()) throw new Error(`源码归档拒绝符号链接：${name}`);
    if (info.isDirectory()) {
      for (const entry of (await readdir(join(directory, name))).sort()) await visit(`${name}/${entry}`);
    } else if (info.isFile()) files.push(name);
    else throw new Error(`源码归档拒绝特殊文件：${name}`);
  };
  for (const name of roots) await visit(name);
  return files;
}

export async function packageSource(directory) {
  const files = await sourceFiles(directory);
  const manifest = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'));
  if (manifest.license !== 'Apache-2.0' || !/^[0-9]+\.[0-9]+\.[0-9]+(?:-[a-zA-Z0-9.-]+)?$/.test(manifest.version)) throw new Error('发行版本或许可证无效。');
  const output = join(directory, '.data', 'releases');
  await mkdir(output, { recursive: true, mode: 0o700 });
  const filename = join(output, `devport-source-${manifest.version}.tgz`);
  await tar.c({ file: filename, cwd: directory, gzip: true, portable: true, noDirRecurse: true }, files);
  const checksum = createHash('sha256').update(await readFile(filename)).digest('hex');
  await writeFile(`${filename}.sha256`, `${checksum}  devport-source-${manifest.version}.tgz\n`);
  return { filename, files: files.length, sha256: checksum };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) console.log(JSON.stringify(await packageSource(resolve('.')), null, 2));
