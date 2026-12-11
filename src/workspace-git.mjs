import { randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { execute } from './process.mjs';

const workspaceGitPaths = Object.freeze({
  credentials: '/workspace/.devport/git-credentials.json',
  helper: '/opt/devport/git-credential.mjs',
});

const helperCommand = `!/usr/local/bin/node ${workspaceGitPaths.helper} --file ${workspaceGitPaths.credentials}`;
const repositoryName = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;

function gitEnvironment() {
  const env = { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0', LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' };
  for (const name of ['PATH', 'HOME']) if (process.env[name]) env[name] = process.env[name];
  return env;
}

function safeOrigin(value) {
  if (typeof value !== 'string' || value.length > 2000) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.origin === value && !url.username && !url.password && !url.pathname.slice(1) && !url.search && !url.hash;
  } catch { return false; }
}

function checkedConnection(connection) {
  if (!connection || !safeOrigin(connection.origin) || typeof connection.username !== 'string' || !/^[^\s:\x00-\x1f]{1,100}$/.test(connection.username) || typeof connection.token !== 'string' || !connection.token || connection.token.length > 8192 || /[\s\x00-\x1f]/.test(connection.token)) throw new Error('项目 Git 凭证格式无效，请重新选择并保存。');
  return { origin: connection.origin, username: connection.username, token: connection.token };
}

function selectedConnection(settings, repository) {
  if (!repository.gitConnectionId) return null;
  try { return checkedConnection(settings.gitFor(repository)); }
  catch (error) {
    if (Array.isArray(settings.value?.git) && !settings.value.git.some(record => record.id === repository.gitConnectionId)) return null;
    throw error;
  }
}

function configKey(kind, origin, name) { return `${kind}.${origin}.${name}`; }

async function setConfig(run, config, key, value) {
  await run('git', ['-c', 'core.hooksPath=/dev/null', 'config', '--file', config, '--replace-all', key, value], { env: gitEnvironment(), timeout: 15000 });
}

async function unsetConfig(run, config, key) {
  await run('git', ['-c', 'core.hooksPath=/dev/null', 'config', '--file', config, '--unset-all', key], { env: gitEnvironment(), timeout: 15000, acceptCodes: [0, 5] });
}

async function clearOrigin(run, config, origin) {
  for (const name of ['helper', 'username']) await unsetConfig(run, config, configKey('credential', origin, name));
  await unsetConfig(run, config, configKey('http', origin, 'followRedirects'));
}

async function applyOrigin(run, config, connection) {
  await setConfig(run, config, configKey('credential', connection.origin, 'username'), connection.username);
  await setConfig(run, config, configKey('credential', connection.origin, 'helper'), helperCommand);
  await setConfig(run, config, configKey('http', connection.origin, 'followRedirects'), 'false');
}

async function repositoryConfig(workspaceRoot, name) {
  if (!repositoryName.test(name)) throw new Error('工作区仓库目录名称无效。');
  const metadata = await lstat(join(workspaceRoot, 'files', 'repos', name, '.git')).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!metadata) return null;
  if (metadata.isSymbolicLink() || !metadata.isDirectory()) throw new Error(`${name} 的 Git 目录异常，拒绝写入项目 Git 凭证。`);
  const config = join(workspaceRoot, 'files', 'repos', name, '.git', 'config');
  const info = await lstat(config).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!info || info.isSymbolicLink() || !info.isFile()) throw new Error(`${name} 的 Git 配置异常，拒绝写入项目 Git 凭证。`);
  return config;
}

async function readManifest(filename) {
  let contents;
  try { contents = await readFile(filename, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return { repositories: {} }; throw error; }
  let value;
  try { value = JSON.parse(contents); } catch { throw new Error('工作区 Git 配置记录损坏，拒绝覆盖。'); }
  if (!value || value.version !== 1 || !value.repositories || typeof value.repositories !== 'object' || Array.isArray(value.repositories)) throw new Error('工作区 Git 配置记录损坏，拒绝覆盖。');
  const repositories = {};
  for (const [name, origins] of Object.entries(value.repositories)) {
    if (!repositoryName.test(name) || !Array.isArray(origins) || origins.some(origin => !safeOrigin(origin))) throw new Error('工作区 Git 配置记录损坏，拒绝覆盖。');
    repositories[name] = [...new Set(origins)];
  }
  return { repositories };
}

async function privateDirectory(directory) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const info = await lstat(directory);
  if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('工作区 Git 凭证目录异常，拒绝写入。');
  await chmod(directory, 0o700);
}

async function replacePrivateFile(filename, contents) {
  const temporary = `${filename}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, contents, { mode: 0o600, flag: 'wx' });
    await rename(temporary, filename);
  } finally {
    await rm(temporary, { force: true }).catch(() => {});
  }
}

async function writeHelper(filename, source) {
  const info = await lstat(filename).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (info && (info.isSymbolicLink() || !info.isFile())) throw new Error('工作区 Git 凭证组件路径异常，拒绝覆盖。');
  await writeFile(filename, await readFile(source), { mode: 0o600 });
  await chmod(filename, 0o600);
}

export async function syncWorkspaceGitConfig({ workspaceRoot, project, settings, helperSource, run = execute }) {
  const current = new Map();
  const connections = new Map();
  for (const repository of project.repositories || []) {
    const connection = selectedConnection(settings, repository);
    current.set(repository.name, connection);
    if (!connection) continue;
    const key = `${connection.origin}\0${connection.username}`;
    const existing = connections.get(key);
    if (existing && existing.token !== connection.token) throw new Error('同一 Git 主机和用户名绑定了不同凭证，请为仓库选择一致的凭证。');
    connections.set(key, connection);
  }

  const directory = join(workspaceRoot, 'files', '.devport');
  const credentialsFile = join(directory, 'git-credentials.json');
  const manifestFile = join(directory, 'git-config.json');
  let directoryExists = false;
  try {
    const info = await lstat(directory);
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('工作区 Git 凭证目录异常，拒绝写入。');
    directoryExists = true;
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const previous = directoryExists ? await readManifest(manifestFile) : { repositories: {} };
  if (connections.size === 0 && Object.keys(previous.repositories).length === 0) {
    if (directoryExists) {
      await rm(credentialsFile, { force: true });
      await rm(manifestFile, { force: true });
    }
    return;
  }
  await privateDirectory(directory);
  const applied = {};
  const used = new Map();

  for (const name of new Set([...Object.keys(previous.repositories), ...current.keys()])) {
    const config = await repositoryConfig(workspaceRoot, name);
    if (!config) continue;
    const connection = current.get(name) || null;
    const wanted = connection?.origin;
    const old = previous.repositories[name] || [];
    for (const origin of old) if (origin !== wanted) await clearOrigin(run, config, origin);
    if (connection) {
      await applyOrigin(run, config, connection);
      applied[name] = [connection.origin];
      used.set(`${connection.origin}\0${connection.username}`, connection);
    }
  }

  const credentials = [...used.values()];
  if (credentials.length) {
    await writeHelper(join(workspaceRoot, 'git-credential.mjs'), helperSource);
    await replacePrivateFile(credentialsFile, JSON.stringify(credentials));
  } else await rm(credentialsFile, { force: true });

  if (Object.keys(applied).length) await replacePrivateFile(manifestFile, JSON.stringify({ version: 1, repositories: applied }));
  else await rm(manifestFile, { force: true });
}
