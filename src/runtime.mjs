import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { join, resolve, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execute } from './process.mjs';
import { environmentFor } from '../runtime/toolchain-exec.mjs';

const fixturePath = fileURLToPath(new URL('../test/fixtures/app-server.mjs', import.meta.url));

export const workspaceShellEnvironment = {
  PATH: '/opt/devport/shims:/usr/local/bin:/usr/bin:/bin',
  LANG: 'C.UTF-8',
  LC_ALL: 'C.UTF-8',
  JAVA_HOME: '/opt/java',
  MAVEN_USER_HOME: '/workspace/.cache/maven',
  GRADLE_USER_HOME: '/workspace/.cache/gradle',
  MAVEN_OPTS: '-Duser.home=/workspace/.cache/java -Dmaven.repo.local=/workspace/.cache/maven/repository',
  npm_config_cache: '/workspace/.cache/npm',
  PIP_CACHE_DIR: '/workspace/.cache/pip',
};

export class Runtime {
  constructor(config) { this.config = config; }

  root(workspace) { return join(this.config.dataDir, 'workspaces', workspace.id); }
  cwd(workspace) { return this.config.mode === 'docker' ? '/workspace/repos' : join(this.root(workspace), 'files', 'repos'); }

  async provision(workspace, project) {
    const root = this.root(workspace);
    await mkdir(join(root, 'files', 'repos'), { recursive: true, mode: 0o700 });
    await mkdir(join(root, 'codex'), { recursive: true, mode: 0o700 });
    if (this.config.mode === 'docker') {
      await execute('docker', ['image', 'inspect', this.config.image]);
      const mounts = project.repositories.filter(repository => isAbsolute(repository.url)).flatMap(repository => ['--mount', `type=bind,src=${repository.url},dst=/seed/${repository.name},readonly`]);
      await execute('docker', ['run', '--init', '--detach', '--name', workspace.container, '--label', 'devport.poc=true', '--user', `${process.getuid?.() || 1000}:${process.getgid?.() || 1000}`, '--cap-drop=ALL', '--security-opt=no-new-privileges', '--read-only', '--tmpfs', '/tmp:rw,nosuid,nodev,size=256m', '--memory', '2g', '--cpus', '2', '--pids-limit', '256', '--mount', `type=bind,src=${join(root, 'files')},dst=/workspace`, '--mount', `type=bind,src=${join(root, 'codex')},dst=/home/node/.codex`, ...mounts, this.config.image], { timeout: 60000 });
    }
    for (const repository of project.repositories) {
      const args = ['-c', 'core.hooksPath=/dev/null', 'clone', '--no-hardlinks', '--single-branch'];
      if (repository.branch) args.push('--branch', repository.branch);
      const source = this.config.mode === 'docker' && isAbsolute(repository.url) ? `/seed/${repository.name}` : repository.url;
      args.push('--', source, join(this.cwd(workspace), repository.name));
      await this.run(workspace, 'git', args, { timeout: 120000 });
    }
    const instructions = `# Workspace\n\n${project.repositories.map(repository => `- ${repository.name}: ${repository.testCommand.join(' ') || 'no configured test command'}`).join('\n')}\n\nOnly edit repositories in this workspace. You may commit, push, deploy, and modify git remotes when the task requires it. Do not read or print stored credentials or create subagents.\n`;
    await writeFile(join(root, 'files', 'repos', 'AGENTS.md'), instructions);
  }

  run(workspace, command, args, options = {}) {
    const { cwd: workingDirectory, containerEnv = {}, ...executionOptions } = options;
    const cwd = workingDirectory || this.cwd(workspace);
    if (this.config.mode === 'docker') {
      const variables = workspace.toolchains ? environmentFor(workspace.toolchains, cwd, { PATH: workspaceShellEnvironment.PATH, JAVA_HOME: '/opt/devport/java' }).env : {};
      return execute('docker', ['exec', '--workdir', cwd, ...Object.entries(variables).flatMap(([name, value]) => ['--env', `${name}=${value}`]), ...Object.keys(containerEnv).flatMap(name => ['--env', name]), workspace.container, command, ...args], { ...executionOptions, env: { ...(executionOptions.env || process.env), ...containerEnv } });
    }
    return execute(command, args, { ...executionOptions, cwd });
  }

  appServer(workspace, connection = this.config) {
    const config = { ...this.config, model: connection.model, baseUrl: connection.baseUrl, apiKey: connection.apiKey };
    const env = { ...process.env };
    for (const name of ['CODEX_API_KEY', 'OPENAI_API_KEY', 'WECOM_BOT_ID', 'WECOM_BOT_SECRET', 'PLATFORM_TOKEN', 'SECRETS_KEY_FILE', 'DATABASE_URL', 'PGPASSWORD', 'PGPASSFILE', 'PGSERVICEFILE']) delete env[name];
    if (config.apiKey) env.CODEX_API_KEY = config.apiKey;
    const args = ['app-server', '-c', 'shell_environment_policy.inherit="core"'];
    if (config.mode === 'docker') {
      const environment = { ...workspaceShellEnvironment, ...(workspace.toolchains ? { JAVA_HOME: '/opt/devport/java' } : {}) };
      args.push('-c', `shell_environment_policy.set={${Object.entries(environment).map(([name, value]) => `${name}=${JSON.stringify(value)}`).join(',')}}`);
    }
    if (config.model) args.push('-c', `model=${JSON.stringify(config.model)}`);
    if (config.baseUrl) {
      args.push('-c', 'model_provider="platform"', '-c', 'model_providers.platform.name="Platform gateway"', '-c', `model_providers.platform.base_url=${JSON.stringify(config.baseUrl)}`, '-c', 'model_providers.platform.env_key="CODEX_API_KEY"', '-c', 'model_providers.platform.wire_api="responses"');
    } else if (config.apiKey) {
      args.push('-c', 'model_provider="openai"', '-c', 'model_providers.openai.env_key="CODEX_API_KEY"');
    }
    if (config.mode === 'fixture') {
      env.CODEX_HOME = join(this.root(workspace), 'codex');
      return { command: process.execPath, args: [fixturePath, ...args.slice(1)], cwd: this.cwd(workspace), env };
    }
    if (config.mode === 'docker') {
      if (!config.apiKey) throw new Error('请在项目电脑的系统中选择模型连接；不会自动挂载宿主机 Codex 凭证。');
      return { command: 'docker', args: ['exec', '-i', '--workdir', this.cwd(workspace), '--env', 'CODEX_API_KEY', workspace.container, '/usr/local/bin/node', '/usr/local/lib/node_modules/@openai/codex/bin/codex.js', ...args], env };
    }
    return { command: config.codexBinary, args, cwd: this.cwd(workspace), env };
  }

  async collect(workspace, project, signal) {
    const results = [];
    for (const repository of project.repositories) {
      const cwd = join(this.cwd(workspace), repository.name);
      const git = args => this.run(workspace, 'git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd, signal });
      const head = (await git(['rev-parse', 'HEAD'])).stdout.trim();
      let diff = (await git(['diff', '--no-ext-diff', '--no-textconv', '--binary', 'HEAD', '--'])).stdout;
      const tracked = (await git(['diff', '--name-only', '-z', 'HEAD', '--'])).stdout.split('\0').filter(Boolean);
      const untracked = (await git(['ls-files', '--others', '--exclude-standard', '-z'])).stdout.split('\0').filter(Boolean);
      for (const filename of untracked.slice(0, 50)) {
        const patch = await this.run(workspace, 'git', ['diff', '--no-index', '--no-ext-diff', '--no-textconv', '--', '/dev/null', filename], { cwd, signal, acceptCodes: [0, 1] });
        diff += patch.stdout;
      }
      results.push({ name: repository.name, head, changedFiles: [...tracked, ...untracked], diff: diff.slice(0, 200000), diffTruncated: diff.length > 200000 || untracked.length > 50, test: { status: 'not_run', output: '' } });
    }
    return results;
  }

  agentServer(workspace, connection, agent) {
    if (this.config.mode !== 'docker') throw new Error('Claude Code、Kimi Code 和 WorkBuddy Code 仅在隔离开发容器中运行。');
    if (!connection.apiKey) throw new Error('请先选择已保存的模型连接。');
    const injected = agent.id === 'claude-code'
      ? { HOME: '/home/agent/claude', CLAUDE_CONFIG_DIR: '/home/agent/claude', ANTHROPIC_API_KEY: connection.apiKey, ANTHROPIC_BASE_URL: connection.baseUrl, ANTHROPIC_MODEL: connection.model, CLAUDE_AGENT_ACP_PROTOCOL: 'v1', DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' }
      : agent.id === 'codebuddy-code'
        ? { HOME: '/home/agent/codebuddy', CODEBUDDY_CONFIG_DIR: '/home/agent/codebuddy', CODEBUDDY_API_KEY: connection.apiKey, ...(connection.region && connection.region !== 'global' ? { CODEBUDDY_INTERNET_ENVIRONMENT: connection.region } : {}), DISABLE_AUTOUPDATER: '1' }
        : { HOME: '/home/agent/kimi', KIMI_CODE_HOME: '/home/agent/kimi', KIMI_MODEL_NAME: connection.model, KIMI_MODEL_API_KEY: connection.apiKey, KIMI_MODEL_BASE_URL: connection.baseUrl, KIMI_MODEL_PROVIDER_TYPE: connection.protocol || 'kimi' };
    const env = Object.fromEntries(['PATH', 'HOME', 'DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG', 'DOCKER_TLS_VERIFY', 'DOCKER_CERT_PATH', 'TMPDIR', 'LANG'].filter(name => process.env[name] !== undefined).map(name => [name, process.env[name]]));
    if (workspace.toolchains) injected.JAVA_HOME = '/opt/devport/java';
    for (const [name, value] of Object.entries(injected)) if (name.endsWith('API_KEY')) env[name] = value;
    const modelArgs = agent.id === 'codebuddy-code' && connection.model ? ['--model', connection.model] : [];
    return { command: 'docker', args: ['exec', '-i', '--workdir', this.cwd(workspace), ...Object.entries(injected).flatMap(([name, value]) => ['--env', name.endsWith('API_KEY') ? name : `${name}=${value}`]), workspace.container, '/usr/local/bin/node', agent.executable, ...(agent.args || []), ...modelArgs], env };
  }

  async evidence(workspace, repository, filename) {
    return readFile(resolve(this.root(workspace), 'files', 'repos', repository, filename), 'utf8');
  }

  async resetExecution(workspace) {
    await execute('docker', ['restart', '--time', '2', workspace.container], { timeout: 30000 });
  }
}
