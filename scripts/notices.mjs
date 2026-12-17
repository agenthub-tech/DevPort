import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export async function buildNotices(root) {
  const readJson = async name => JSON.parse(await readFile(join(root, name), 'utf8'));
  const manifest = await readJson('package.json');
  const { packages } = await readJson('package-lock.json');
  const document = await readFile(join(root, 'THIRD_PARTY_NOTICES.md'), 'utf8');
  const table = document.match(/^\| 组件 \| 许可证 \|\n\| --- \| --- \|\n([^\n]+(?:\n[^\n]+)*)/m);
  if (!table) throw new Error('THIRD_PARTY_NOTICES.md 缺少依赖表。');

  const pending = new Map(Object.entries({ ...manifest.dependencies, ...manifest.devDependencies }));
  const rows = ['| 组件 | 锁定版本 | 许可证 |', '| --- | --- | --- |'];
  for (const row of table[1].split('\n')) {
    const [, name, license] = row.match(/^\| ([^ |]+) \| ([^|]+) \|$/) || [];
    if (!pending.has(name)) throw new Error(`第三方声明存在未知或重复的依赖行 ${row}`);
    const version = pending.get(name);
    const key = Object.hasOwn(manifest.dependencies || {}, name) ? 'dependencies' : 'devDependencies';
    const locked = packages[`node_modules/${name}`];
    const installed = await readJson(`node_modules/${name}/package.json`);
    if (installed.name !== name || installed.version !== version || locked?.version !== version || packages[''][key]?.[name] !== version) {
      throw new Error(`${name} 的声明、锁定版本或安装版本不一致。`);
    }
    if (installed.license !== license || (locked.license !== undefined && locked.license !== license)) {
      throw new Error(`${name} 许可证与 THIRD_PARTY_NOTICES.md 不一致，请审核。`);
    }
    pending.delete(name);
    rows.push(`| ${name} | ${version} | ${license} |`);
  }
  if (pending.size) throw new Error(`第三方声明缺少依赖 ${[...pending.keys()].join(', ')}`);
  return document.replace(table[0], () => rows.join('\n'));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const notices = await buildNotices('.');
  const file = '.data/reports/THIRD_PARTY_NOTICES.md';
  await mkdir('.data/reports', { recursive: true });
  await writeFile(file, notices);
  console.log(file);
}
