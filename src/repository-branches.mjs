import { randomUUID } from 'node:crypto';
import { execute } from './process.mjs';
import { validateRepositoryLocation } from './repository-location.mjs';

export function parseBranches(output) {
  const branches = new Set();
  let defaultBranch = null;
  for (const line of output.split('\n')) {
    const symbolic = line.match(/^ref: refs\/heads\/(.+)\tHEAD$/);
    if (symbolic) defaultBranch = symbolic[1];
    const reference = line.match(/^[a-f0-9]{40}(?:[a-f0-9]{24})?\trefs\/heads\/(.+)$/);
    if (reference) branches.add(reference[1]);
  }
  return { defaultBranch: branches.has(defaultBranch) ? defaultBranch : null, branches: [...branches].sort((first, second) => first.localeCompare(second, 'en', { numeric: true })) };
}

export class RepositoryBranches {
  constructor(config, settings, invoke = execute) {
    this.config = config; this.settings = settings; this.invoke = invoke;
    this.cache = new Map(); this.pending = new Map(); this.tail = Promise.resolve();
  }

  list(input) {
    const repository = { url: input?.url, gitConnectionId: input?.gitConnectionId };
    validateRepositoryLocation(repository, this.config, this.settings);
    const key = JSON.stringify([repository, this.settings?.value.version || 0]);
    if (this.pending.has(key)) return this.pending.get(key);
    const cached = this.cache.get(key);
    if (!input.refresh && cached?.expires > Date.now()) return Promise.resolve(cached.value);
    if (this.pending.size >= 20) throw Object.assign(new Error('分支读取繁忙，请稍后重试。'), { status: 429 });
    const operation = this.tail.then(() => this.read(repository)).then(value => {
      this.cache.delete(key);
      this.cache.set(key, { value, expires: Date.now() + 30000 });
      while (this.cache.size > 32) this.cache.delete(this.cache.keys().next().value);
      return value;
    }).finally(() => this.pending.delete(key));
    this.pending.set(key, operation);
    this.tail = operation.catch(() => {});
    return operation;
  }

  async read(repository) {
    const connection = this.settings?.gitFor(repository);
    const env = { PATH: process.env.PATH, HOME: process.env.HOME, GIT_TERMINAL_PROMPT: '0', LANG: 'C.UTF-8' };
    for (const name of ['DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG', 'DOCKER_CERT_PATH', 'DOCKER_TLS_VERIFY', 'XDG_RUNTIME_DIR', 'SystemRoot']) if (process.env[name]) env[name] = process.env[name];
    if (connection) Object.assign(env, { DEVPORT_GIT_USER: connection.username, DEVPORT_GIT_PASSWORD: connection.token, GIT_ASKPASS: '/usr/local/bin/devport-git-askpass' });
    const args = ['-c', 'core.hooksPath=/dev/null', '-c', 'credential.helper=', '-c', 'http.followRedirects=false', 'ls-remote', '--symref', '--', repository.url, 'HEAD', 'refs/heads/*'];
    const options = { env, timeout: 30000, maxOutputLength: 4000000 };
    const name = `devport-branches-${randomUUID()}`;
    const docker = this.config.mode === 'docker';
    try {
      const result = docker
        ? await this.invoke('docker', ['run', '--rm', '--name', name, '--label', `devport.installation=${this.config.installationId}`, '--label', 'devport.branch-query=true', '--pull=never', '--init', '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--memory=256m', '--cpus=0.5', '--pids-limit=64', '--tmpfs', '/tmp:rw,nosuid,nodev,size=32m', '--env', 'HOME=/tmp', '--env', 'GIT_TERMINAL_PROMPT', ...(connection ? ['--env', 'DEVPORT_GIT_USER', '--env', 'DEVPORT_GIT_PASSWORD', '--env', 'GIT_ASKPASS'] : []), '--entrypoint', 'git', this.config.image, ...args], options)
        : await this.invoke('git', args, { ...options, env: { ...env, HOME: process.env.HOME } });
      if (result.stdoutTruncated) throw new Error('分支列表过大，读取不完整，请联系维护者。');
      return parseBranches(result.stdout);
    } catch (error) {
      const detail = error.message;
      const message = /No such image|Unable to find image/i.test(detail) ? '开发镜像尚未就绪，请先准备环境。'
        : /daemon|docker.sock|ENOENT/i.test(detail) ? 'Docker 未运行，请启动后重试。'
          : /超时|timed? out/i.test(detail) ? '读取分支超时，请检查网络后重试。'
            : /Authentication|not found|could not read Username|403|401/i.test(detail) ? '无法访问仓库，请检查地址和 Git 凭证。'
              : /分支列表过大/.test(detail) ? detail : '读取分支失败，请检查网络、仓库地址和 Git 凭证。';
      throw Object.assign(new Error(message), { status: 502 });
    } finally {
      if (docker) {
        const labels = await this.invoke('docker', ['inspect', '--format', '{{json .Config.Labels}}', name], { timeout: 5000 }).catch(() => null);
        if (labels) {
          const value = JSON.parse(labels.stdout);
          if (value['devport.installation'] === this.config.installationId && value['devport.branch-query'] === 'true') await this.invoke('docker', ['rm', '--force', name], { timeout: 5000 });
        }
      }
    }
  }
}
