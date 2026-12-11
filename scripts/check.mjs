import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { execute } from '../src/process.mjs';

async function check(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const filename = join(directory, entry.name);
    if (entry.isDirectory()) await check(filename);
    else if (filename.endsWith('.mjs')) await execute(process.execPath, ['--check', filename]);
  }
}
for (const directory of ['src', 'scripts', 'test', 'client', 'runtime']) await check(directory);
for (const name of ['LICENSE', 'NOTICE', 'THIRD_PARTY_NOTICES.md', 'SECURITY.md', 'CONTRIBUTING.md', 'CODE_OF_CONDUCT.md']) await readFile(name);
const manifest = JSON.parse(await readFile('package.json', 'utf8'));
const lock = JSON.parse(await readFile('package-lock.json', 'utf8'));
if (manifest.license !== 'Apache-2.0' || lock.packages[''].license !== manifest.license) throw new Error('项目许可证与锁文件不一致。');
if (manifest.private !== true) throw new Error('package.json 必须保持 private，避免误发布 npm。');
const notices = await readFile('THIRD_PARTY_NOTICES.md', 'utf8');
for (const name of Object.keys({ ...manifest.dependencies, ...manifest.devDependencies })) {
  const dependency = JSON.parse(await readFile(join('node_modules', name, 'package.json'), 'utf8'));
  if (!dependency.license) throw new Error(`${name} 缺少许可证元数据。`);
  if (!notices.includes(`| ${name} | ${dependency.version} | ${dependency.license} |`)) throw new Error(`${name} 未与 THIRD_PARTY_NOTICES.md 对齐。`);
}
console.log('JavaScript syntax and release metadata checks passed');
