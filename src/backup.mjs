import { mkdir, mkdtemp, cp, writeFile, readFile, readdir, stat, rm, rmdir, rename, chmod } from 'node:fs/promises';
import { join, resolve, relative, sep, isAbsolute, dirname } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import * as tar from 'tar';
import { HttpError } from './platform.mjs';

const includes = ['platform.sqlite', 'installation.json', 'secrets.key', 'workspaces', 'archives'];
const active = new Set(['queued', 'running', 'waiting_approval', 'cancelling']);

export async function listBackups(dataDir) {
  const directory = join(dataDir, 'backups');
  const entries = await readdir(directory).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
  return Promise.all(entries.filter(name => /^backup-[\dT_-]+\.tgz$/.test(name)).sort().reverse().map(async name => ({ name, bytes: (await stat(join(directory, name))).size })));
}

export async function backupPersonal(platform) {
  if (platform.terminals?.hasActive()) throw new HttpError(409, '请先结束终端，再备份工作区。');
  if (platform.maintenance || platform.state.tasks.some(task => active.has(task.status)) || platform.provisions.size || platform.runtime.building) throw new HttpError(409, '请等待任务和环境准备结束后备份。');
  if (platform.state.workspaces.some(workspace => ['initializing', 'changing', 'provisioning'].includes(workspace.status))) throw new HttpError(409, '工作区正在维护。');
  platform.maintenance = true;
  const directory = join(platform.config.dataDir, 'backups');
  let staging;
  try {
    await platform.wecomGateway?.drain();
    await platform.personal?.drain();
    await mkdir(directory, { recursive: true, mode: 0o700 });
    staging = await mkdtemp(join(directory, '.snapshot-'));
    for (const workspace of platform.state.workspaces) {
      if (workspace.status === 'stopped') continue;
      if (platform.config.mode === 'docker') {
        let actual;
        try { actual = await platform.runtime.inspect(workspace); }
        catch (error) { if (/No such (object|container)/i.test(error.message)) continue; throw error; }
        if (actual.running) await platform.runtime.lifecycle(workspace, platform.state.projects.find(project => project.id === workspace.projectId), 'stop');
      }
      if (['ready', 'awaiting_setup'].includes(workspace.status)) workspace.status = 'stopped';
    }
    await platform.persist();
    await platform.settings.pending;
    await platform.connections.pending;
    await platform.store.database.backup(join(staging, 'platform.sqlite'));
    for (const name of includes.slice(1)) {
      const filename = join(platform.config.dataDir, name);
      if (await stat(filename).catch(error => { if (error.code === 'ENOENT') return null; throw error; })) await cp(filename, join(staging, name), { recursive: true, dereference: false, verbatimSymlinks: true, errorOnExist: true, force: false, filter: source => !/\/files\/(?:repos\/[^/]+\/\.venv|\.toolchains|\.cache)(?:\/|$)/.test(source.replaceAll('\\', '/')) });
    }
    const manifest = { format: 1, createdAt: new Date().toISOString(), installationId: platform.config.installationId, databaseSha256: createHash('sha256').update(await readFile(join(staging, 'platform.sqlite'))).digest('hex'), excluded: ['各仓库根目录 .venv、工具链安装目录与构建缓存（按锁定版本和已确认计划重新安装）'], notice: 'Contains secrets and source code. Protect this archive.' };
    await writeFile(join(staging, 'backup.json'), JSON.stringify(manifest), { mode: 0o600 });
    const filename = join(directory, `backup-${manifest.createdAt.replace(/[:.Z]/g, '_')}.tgz`);
    await tar.c({ gzip: true, file: `${filename}.partial`, cwd: staging, portable: true, noMtime: true }, await readdir(staging));
    await chmod(`${filename}.partial`, 0o600);
    await rename(`${filename}.partial`, filename);
    return { filename, note: '工作区已安全停止；需要开发时在系统中启动。备份含密钥，请加密保管。' };
  } finally { if (staging) await rm(staging, { recursive: true, force: true }); platform.maintenance = false; platform.emit('change'); }
}

export async function restorePersonal(archive, destination) {
  const target = resolve(destination);
  const existing = await readdir(target).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
  if (existing?.length) throw new Error('恢复目标必须为空；不会覆盖已有数据。');
  if (target === resolve('/') || relative(target, resolve(archive)).split(sep)[0] !== '..' && !isAbsolute(relative(target, resolve(archive)))) throw new Error('备份文件不能位于恢复目标内。');
  let entries = 0;
  let bytes = 0;
  const seen = new Set();
  const allowed = new Set([...includes, 'backup.json']);
  await tar.list({ file: archive, strict: true, onEntry(entry) {
    const path = entry.path.replace(/\/$/, '');
    const parts = path.split('/');
    if (++entries > 300000 || (bytes += entry.size) > 50 * 1024 ** 3) throw new Error('备份超出恢复保护上限。');
    if (!allowed.has(parts[0]) || parts.some(part => part === '..' || part === '.' || !part) || path.includes('\\') || isAbsolute(path) || seen.has(path) || !['File', 'Directory', 'SymbolicLink'].includes(entry.type)) throw new Error('备份包含不安全或重复路径。');
    if (parts.length === 1 && !['workspaces', 'archives'].includes(path) && entry.type !== 'File') throw new Error('备份核心文件必须是普通文件。');
    if (entry.type === 'SymbolicLink') {
      if (typeof entry.linkpath !== 'string') throw new Error('备份符号链接缺少目标。');
      const resolved = resolve('/backup', dirname(path), entry.linkpath);
      if (isAbsolute(entry.linkpath) || !resolved.startsWith('/backup/workspaces/') && !resolved.startsWith('/backup/archives/')) throw new Error('备份含指向工作区外的符号链接，请先清理后重新备份。');
    }
    for (let depth = 1; depth < parts.length; depth += 1) if (seen.has(`symlink:${parts.slice(0, depth).join('/')}`)) throw new Error('备份试图穿过符号链接写文件。');
    if (entry.type === 'SymbolicLink') seen.add(`symlink:${path}`);
    seen.add(path);
  } });
  for (const name of ['platform.sqlite', 'installation.json', 'secrets.key', 'backup.json']) if (!seen.has(name)) throw new Error('备份缺少数据库、安装信息或主密钥。');
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  const staging = await mkdtemp(join(dirname(target), '.devport-restore-'));
  try {
    await tar.x({ file: archive, cwd: staging, strict: true, preservePaths: false, noChmod: true });
    const manifest = JSON.parse(await readFile(join(staging, 'backup.json'), 'utf8'));
    if (manifest.format !== 1 || manifest.databaseSha256 !== createHash('sha256').update(await readFile(join(staging, 'platform.sqlite'))).digest('hex')) throw new Error('备份数据库校验失败。');
    const installation = JSON.parse(await readFile(join(staging, 'installation.json'), 'utf8'));
    if (installation.id !== manifest.installationId || installation.storage !== 'sqlite') throw new Error('备份安装信息不匹配。');
    installation.id = randomUUID();
    await writeFile(join(staging, 'installation.json'), JSON.stringify(installation), { mode: 0o600 });
    for (const name of ['platform.sqlite', 'installation.json', 'secrets.key', 'backup.json']) await chmod(join(staging, name), 0o600);
    const { SqliteDatabase } = await import('./sqlite.mjs');
    const { ModelConnections } = await import('./connections.mjs');
    const { PersonalSettings } = await import('./settings.mjs');
    const database = await new SqliteDatabase({ dataDir: staging }).open();
    try {
      const connections = await new ModelConnections({ dataDir: staging }, database).open();
      const settings = await new PersonalSettings(database, connections).open();
      await settings.mutate(next => {
        next.sessionEpoch += 1; next.wecom.enabled = false;
        for (const record of Object.values(next.projectWecom)) record.enabled = false;
        for (const record of Object.values(next.projectWechat || {})) record.enabled = false;
        for (const record of Object.values(next.projectClawbot || {})) record.enabled = false;
      });
      const state = await database.loadState();
      for (const project of state.projects) {
        if (!Array.isArray(project.repositories) || project.repositories.some(repository => !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(repository.name))) throw new Error('备份仓库目录名称无效。');
      }
      if (state.workspaces.some(workspace => !/^ws_[a-f0-9]{12}$/.test(workspace.id))) throw new Error('备份工作区标识无效。');
      for (const workspace of state.workspaces) { workspace.container = `devport-${workspace.id}-${installation.id.slice(0, 8)}`; workspace.status = 'stopped'; workspace.initialized = false; workspace.error = '从备份恢复：请重建容器以挂载当前目录，代码和 Codex 状态保留。'; workspace.restoreRequired = true; }
      await database.saveState(JSON.stringify(state));
    } finally { await database.close(); }
    if (existing) await rmdir(target);
    await rename(staging, target);
    return { directory: target, note: '恢复完成。企微、公众号和微信 ClawBot 已停用以避免双实例收消息；请确认旧实例退出，再重建环境并重新启用消息通道。' };
  } catch (error) { await rm(staging, { recursive: true, force: true }); throw error; }
}
