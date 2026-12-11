import { lstat, mkdtemp, rename, rm } from 'node:fs/promises';
import { basename, isAbsolute, join } from 'node:path';
import { repositoryReader } from './toolchains.mjs';

const conflict = message => Object.assign(new Error(message), { status: 409 });

export async function checkoutBranches(runtime, workspace, project, next, commit) {
  if (runtime.config.mode === 'docker' && !(await runtime.inspect(workspace)).running) throw conflict('请先启动环境，再切换分支。');
  const changes = [];
  const temporary = [];
  let stage = '检查代码库';
  try {
    await repositoryReader(join(runtime.root(workspace), 'files', 'repos'), runtime.root(workspace));
    for (const repository of next.repositories) {
      const directory = join(runtime.root(workspace), 'files', 'repos', repository.name);
      const cwd = join(runtime.cwd(workspace), repository.name);
      const source = runtime.config.mode === 'docker' && isAbsolute(repository.url) ? `/seed/${repository.name}` : repository.url;
      const existing = await lstat(directory).catch(error => { if (error.code !== 'ENOENT') throw error; return null; });
      const previous = project.repositories.find(entry => entry.name === repository.name);
      const git = (args, options = {}) => runtime.git(workspace, repository, args, { cwd: existing ? cwd : runtime.cwd(workspace), ...options });
      stage = `检查 ${repository.name}`;
      if (existing) {
        await repositoryReader(directory, runtime.root(workspace));
        const metadata = await lstat(join(directory, '.git')).catch(() => null);
        if (!metadata?.isDirectory() || metadata.isSymbolicLink()) throw conflict(`${repository.name} 不是完整的代码库，请先检查该目录；不会覆盖已有文件。`);
        await git(['rev-parse', '--verify', 'HEAD']);
        if (previous.branch === repository.branch) continue;
      }
      let original;
      if (existing) {
        const dirty = await git(['status', '--porcelain', '--untracked-files=all']);
        if (dirty.stdout.trim()) throw conflict(`${repository.name} 有未提交修改，请先提交或暂存（git stash），再切换分支。`);
        for (const marker of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply', 'sequencer', 'index.lock']) {
          if (await lstat(join(directory, '.git', marker)).catch(() => null)) throw conflict(`${repository.name} 有未结束的 Git 操作，请先完成或取消。`);
        }
        const symbolic = await git(['symbolic-ref', '--quiet', '--short', 'HEAD'], { acceptCodes: [0, 1] });
        original = { branch: symbolic.stdout.trim(), head: (await git(['rev-parse', '--verify', 'HEAD'])).stdout.trim() };
      }
      let branch = repository.branch;
      if (!branch) {
        stage = `读取 ${repository.name} 默认分支`;
        const remote = await git(['ls-remote', '--symref', '--', source, 'HEAD'], { timeout: 180000 });
        branch = remote.stdout.match(/^ref: refs\/heads\/(.+)\tHEAD$/m)?.[1];
        if (!branch) throw conflict(`${repository.name} 无法确定默认分支，请填写分支名。`);
      }
      if (branch.startsWith('-')) throw conflict('无效的分支名称。');
      await git(['check-ref-format', `refs/heads/${branch}`]);
      const change = { repository, directory, cwd, git, original, branch };
      changes.push(change);
      if (existing) {
        const local = await git(['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], { acceptCodes: [0, 1] });
        change.local = local.code === 0;
        if (!change.local) {
          stage = `拉取 ${repository.name} 分支 ${branch}`;
          await git(['fetch', '--no-tags', '--no-recurse-submodules', '--', source, `refs/heads/${branch}:refs/remotes/origin/${branch}`], { timeout: 180000 });
        }
      } else {
        stage = `拉取 ${repository.name} 分支 ${branch}`;
        const folder = await mkdtemp(join(runtime.root(workspace), 'files', '.checkout-'));
        temporary.push(folder);
        change.staged = join(folder, 'repository');
        const destination = join(runtime.cwd(workspace), '..', basename(folder), 'repository');
        await git(['clone', '--no-hardlinks', '--single-branch', '--branch', branch, '--', source, destination], { timeout: 180000 });
      }
    }
    for (const change of changes) {
      stage = `切换 ${change.repository.name} 到 ${change.branch}`;
      workspace.step = stage;
      runtime.onProgress?.();
      if (change.staged) {
        await rename(change.staged, change.directory);
        change.published = true;
      } else {
        change.attempted = true;
        await change.git(['switch', '--no-guess', '--no-overwrite-ignore', '--no-recurse-submodules', ...(change.local ? [change.branch] : ['--create', change.branch, `refs/remotes/origin/${change.branch}`])]);
      }
    }
    stage = '更新环境计划';
    await commit({ restoredRepositories: changes.filter(change => change.published).map(change => change.repository.name) });
  } catch (error) {
    const rollbackErrors = [];
    for (const change of [...changes].reverse()) {
      try {
        if (change.published) await rename(change.directory, change.staged);
        else if (change.attempted) await change.git(['switch', '--no-guess', '--no-overwrite-ignore', '--no-recurse-submodules', ...(change.original.branch ? [change.original.branch] : ['--detach', change.original.head])]);
      } catch { rollbackErrors.push(change.repository.name); }
    }
    const failure = new Error(`${stage}失败：${error.message}${rollbackErrors.length ? `；${rollbackErrors.join('、')} 未能退回原分支，请检查代码库后重试。` : ''}`);
    failure.status = error.status || 409;
    failure.rollbackFailed = rollbackErrors.length > 0;
    throw failure;
  } finally {
    for (const folder of temporary) await rm(folder, { recursive: true, force: true }).catch(() => {});
  }
}
