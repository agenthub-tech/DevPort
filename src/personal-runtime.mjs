import { mkdir, readFile, writeFile, lstat, rename } from 'node:fs/promises';
import { join, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { Runtime } from './runtime.mjs';
import { execute } from './process.mjs';
import { detectToolchains, repositoryReader, toolSpec, matchingBaseNode, miseEnvironment } from './toolchains.mjs';
import { codingAgent } from './agents/catalog.mjs';
import { checkoutBranches } from './branch-checkout.mjs';
import { toolchainCatalog } from './toolchain-catalog.mjs';
import { installationConnections, installationGitEnvironment, installationFailure, containerFailure } from './installation-git.mjs';
import { syncWorkspaceGitConfig } from './workspace-git.mjs';

const rootDirectory = fileURLToPath(new URL('../', import.meta.url));
const workspaceInstructions = '# Workspace\n\nWork only in the configured repositories. You may commit, push, deploy, and modify Git remotes when the task requires it. Do not read or print stored credentials or create subagents. Git commands may use the configured project helper.\n';
const legacyWorkspaceInstructions = '# Workspace\n\nWork only in the configured repositories. Do not commit, push, deploy, modify remotes, read or print stored credentials, or create subagents. Git fetch/pull may use the configured project helper.\n';

export function parseDockerBuildProgress(line) {
  const plain = stripVTControlCharacters(String(line || '')).trim();
  let match = plain.match(/^#\d+\s+\[\s*(\d+)\/(\d+)\s*\]/);
  if (!match) match = plain.match(/^Step\s+(\d+)\/(\d+)\b/i);
  if (!match) return null;
  const current = Number(match[1]);
  const total = Number(match[2]);
  if (!Number.isInteger(current) || !Number.isInteger(total) || current < 1 || total < 1 || current > total) return null;
  return { current, total, percent: Math.min(99, Math.max(0, Math.round(((current - 1) / total) * 100))) };
}

export function describeImageUpgrade({ agent, container, target }) {
  const targetVersion = agent?.version || '未知版本';
  if (!container) return { available: false, prepared: Boolean(target), currentVersion: '', targetVersion, reason: '开发容器尚未创建。' };
  const currentVersion = container.version || '旧版容器';
  if (!target) return { available: true, prepared: false, currentVersion, targetVersion, reason: '新版本运行镜像尚未准备。' };
  const available = !container.id || container.id !== target.id;
  return {
    available,
    prepared: true,
    currentVersion,
    targetVersion,
    reason: available ? '开发容器仍在使用旧镜像。' : '运行环境已是最新版本。',
  };
}

export function ownsWorkspace(labels, installationId, workspaceId) {
  return Boolean(installationId && workspaceId && labels?.['devport.installation'] === installationId && labels?.['devport.workspace'] === workspaceId);
}

export class PersonalRuntime extends Runtime {
  constructor(config, settings) {
    super(config);
    this.settings = settings;
    this.imageBuild = null;
    this.lastImageBuildEmit = 0;
  }

  root(workspace) {
    if (!/^(?:ws|check)_[a-f0-9]{12}$/.test(workspace.id)) throw new Error('工作区标识无效，拒绝访问文件。');
    return super.root(workspace);
  }

  async diagnose() {
    if (this.config.mode === 'fixture') return { docker: 'fixture', image: 'fixture', note: '协议测试替身，不代表 Docker 就绪。' };
    try {
      const info = JSON.parse((await execute('docker', ['info', '--format', '{{json .}}'], { timeout: 15000 })).stdout);
      let image = 'missing';
      try {
        const details = await this.dockerImageDetails(this.config.image);
        if (details) image = details.version === codingAgent('codex').version ? 'ready' : 'outdated';
      } catch {}
      const note = image === 'ready' ? 'Docker 和开发镜像已就绪。'
        : image === 'outdated' ? '开发镜像需要更新，会下载基础镜像和依赖。'
          : '首次需要准备开发镜像，会下载基础镜像和依赖。';
      return { docker: 'ready', image, architecture: info.Architecture, cpus: info.NCPU, memoryBytes: info.MemTotal, note };
    } catch { return { docker: 'unavailable', image: 'unknown', note: '请安装并启动 Docker Desktop（Linux 可用 Docker Engine），然后重新检查。' }; }
  }

  imageFor(agentId = 'codex') {
    const agent = codingAgent(agentId);
    return agent.id === 'codex' ? this.config.image : `${this.config.image}-${agent.id}-${agent.version}`;
  }

  imageBuildStatus() {
    return this.imageBuild ? { ...this.imageBuild } : null;
  }

  updateImageBuild(patch, force = false) {
    this.imageBuild = { ...(this.imageBuild || {}), ...patch, updatedAt: new Date().toISOString() };
    const now = Date.now();
    if (force || now - this.lastImageBuildEmit >= 250) {
      this.lastImageBuildEmit = now;
      this.onProgress?.();
    }
  }

  buildLineReader(phase, label) {
    let pending = '';
    return chunk => {
      pending += stripVTControlCharacters(String(chunk || ''));
      const lines = pending.split(/\r?\n/);
      pending = lines.pop() || '';
      if (pending.length > 20000) pending = pending.slice(-20000);
      for (const line of lines) {
        const progress = parseDockerBuildProgress(line);
        if (!progress) continue;
        this.updateImageBuild({ phase, label, detail: `构建步骤 ${progress.current}/${progress.total}`, ...progress });
      }
    };
  }

  async dockerImageDetails(image) {
    if (this.config.mode !== 'docker') return null;
    try {
      const result = JSON.parse((await execute('docker', ['image', 'inspect', image], { timeout: 15000 })).stdout)[0];
      return {
        id: result.Id,
        ref: image,
        version: result.Config?.Labels?.['devport.agent-version'] || '',
        baseImage: result.Config?.Labels?.['devport.base-image'] || '',
      };
    } catch (error) {
      if (/No such (image|object)/i.test(error.message)) return null;
      throw error;
    }
  }

  async containerImageDetails(workspace) {
    if (this.config.mode !== 'docker') return null;
    try {
      const result = JSON.parse((await execute('docker', ['inspect', workspace.container], { timeout: 10000 })).stdout)[0];
      return { id: result.Image, ref: result.Config?.Image || '', version: result.Config?.Labels?.['devport.agent-version'] || '' };
    } catch (error) {
      if (/No such (object|container)/i.test(error.message)) return null;
      throw error;
    }
  }

  async imageUpgradeStatus(workspace, project) {
    if (this.config.mode !== 'docker') return null;
    const agent = codingAgent(project.agent || 'codex');
    const [container, target] = await Promise.all([
      this.containerImageDetails(workspace),
      this.dockerImageDetails(this.imageFor(agent.id)),
    ]);
    const base = agent.id === 'codex' ? target : target ? await this.dockerImageDetails(this.config.image) : null;
    const targetReady = Boolean(
      target
      && target.version === agent.version
      && base?.version === codingAgent('codex').version
      && (agent.id === 'codex' || target.baseImage === base.id),
    );
    return describeImageUpgrade({ agent, container, target: targetReady ? target : null });
  }

  async prepareImage(agentId = 'codex') {
    if (this.building) { await this.building; return this.prepareImage(agentId); }
    const agent = codingAgent(agentId);
    const image = this.imageFor(agent.id);
    const startedAt = new Date().toISOString();
    this.imageBuild = {
      active: true, agentId: agent.id, agent: agent.name, image,
      phase: 'checking', label: '检查运行镜像', detail: '检查本地镜像',
      percent: null, current: 0, total: 0, startedAt, updatedAt: startedAt,
    };
    this.updateImageBuild({}, true);
    this.building = (async () => {
      if (this.config.mode === 'fixture') return this.diagnose();
      const codex = codingAgent('codex');
      const base = await this.dockerImageDetails(this.config.image);
      if (!base || base.version !== codex.version) {
        const progress = this.buildLineReader('base-build', '准备基础镜像');
        this.updateImageBuild({ phase: 'base-build', label: '准备基础镜像', detail: '下载并构建基础镜像', percent: null, current: 0, total: 0 }, true);
        await execute('docker', [
          'build', '--progress=plain', '--tag', this.config.image,
          '--label', `devport.agent-version=${codex.version}`,
          '--build-arg', `CODEX_VERSION=${codex.version}`,
          '--file', join(rootDirectory, 'Dockerfile'), rootDirectory,
        ], { timeout: 1800000, onStdout: progress, onStderr: progress });
      }
      if (agent.id !== 'codex') {
        const currentBase = await this.dockerImageDetails(this.config.image);
        if (!currentBase) throw new Error('基础运行镜像未就绪，无法准备编码工具镜像。');
        const installed = await this.dockerImageDetails(image);
        if (!installed || installed.version !== agent.version || installed.baseImage !== currentBase.id) {
          const progress = this.buildLineReader('agent-build', `准备 ${agent.name} 镜像`);
          this.updateImageBuild({ phase: 'agent-build', label: `准备 ${agent.name} 镜像`, detail: '下载并安装编码工具', percent: null, current: 0, total: 0 }, true);
          await execute('docker', [
            'build', '--progress=plain', '--tag', image,
            '--label', `devport.base-image=${currentBase.id}`,
            '--label', `devport.agent=${agent.id}`,
            '--label', `devport.agent-version=${agent.version}`,
            '--build-arg', `BASE_IMAGE=${this.config.image}`,
            '--build-arg', `AGENT=${agent.id}`,
            '--file', join(rootDirectory, 'Dockerfile.agent'), rootDirectory,
          ], { timeout: 1800000, onStdout: progress, onStderr: progress });
        }
      }
      this.updateImageBuild({ phase: 'complete', label: '运行镜像已就绪', detail: '正在检查 Docker 状态', percent: 100 }, true);
      return this.diagnose();
    })();
    try {
      const result = await this.building;
      this.updateImageBuild({ active: false, phase: 'complete', label: '运行镜像已就绪', detail: '镜像准备完成', percent: 100, finishedAt: new Date().toISOString() }, true);
      return result;
    } catch (error) {
      this.updateImageBuild({ active: false, phase: 'failed', label: '运行镜像准备失败', detail: '请检查 Docker 与网络连接后重试', finishedAt: new Date().toISOString() }, true);
      console.error(this.clean ? this.clean(error.message) : error.message);
      throw Object.assign(new Error(error.timedOut ? '运行镜像准备超时，请检查 Docker 与网络连接后重试；详细错误见 desktop.log。' : '运行镜像准备失败，请检查 Docker 与网络连接后重试；详细错误见 desktop.log。'), { cause: error });
    } finally {
      this.building = null;
      this.onProgress?.();
    }
  }

  async git(workspace, repository, args, options = {}) {
    const connection = this.settings.gitFor(repository);
    const flags = ['-c', 'core.hooksPath=/dev/null', '-c', 'credential.helper=', '-c', 'http.followRedirects=false', ...args];
    const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
    for (const name of ['DATABASE_URL', 'PGPASSWORD', 'CODEX_API_KEY', 'OPENAI_API_KEY', 'WECOM_BOT_SECRET', 'PLATFORM_TOKEN']) delete env[name];
    if (connection) Object.assign(env, { DEVPORT_GIT_USER: connection.username, DEVPORT_GIT_PASSWORD: connection.token, GIT_ASKPASS: this.config.mode === 'docker' ? '/usr/local/bin/devport-git-askpass' : join(rootDirectory, 'runtime/git-askpass.sh') });
    if (this.config.mode === 'docker') return execute('docker', ['exec', '--workdir', options.cwd || this.cwd(workspace), '--env', 'GIT_TERMINAL_PROMPT', ...(connection ? ['--env', 'DEVPORT_GIT_USER', '--env', 'DEVPORT_GIT_PASSWORD', '--env', 'GIT_ASKPASS'] : []), workspace.container, 'git', ...flags], { ...options, cwd: undefined, env });
    return execute('git', flags, { ...options, cwd: options.cwd || this.cwd(workspace), env });
  }

  async syncGitCredentials(workspace, project) {
    if (this.config.mode !== 'docker') return;
    await syncWorkspaceGitConfig({
      workspaceRoot: this.root(workspace),
      project,
      settings: this.settings,
      helperSource: join(rootDirectory, 'runtime/git-credential.mjs'),
    });
  }

  async createContainer(workspace, project) {
    if (this.config.mode !== 'docker') return;
    const agent = codingAgent(project.agent || 'codex');
    workspace.step = `准备 ${agent.name} 运行镜像`;
    this.onProgress?.();
    await this.prepareImage(agent.id);
    const root = this.root(workspace);
    await mkdir(join(root, 'agents'), { recursive: true, mode: 0o700 });
    await this.saveToolchains(workspace);
    const helper = join(root, 'git-credential.mjs');
    const existing = await lstat(helper).catch(error => { if (error.code !== 'ENOENT') throw error; return null; });
    if (existing && (!existing.isFile() || existing.isSymbolicLink())) throw new Error('Git 凭证组件路径异常，拒绝覆盖。');
    await writeFile(helper, await readFile(join(rootDirectory, 'runtime/git-credential.mjs')), { mode: 0o600 });
    const seeds = project.repositories.filter(repository => isAbsolute(repository.url)).flatMap(repository => ['--mount', `type=bind,src=${repository.url},dst=/seed/${repository.name},readonly`]);
    await execute('docker', ['run', '--init', '--detach', '--name', workspace.container, '--label', `devport.installation=${this.config.installationId}`, '--label', `devport.workspace=${workspace.id}`, '--label', `devport.agent=${agent.id}`, '--label', `devport.agent-version=${agent.version}`, '--label', `devport.image=${this.imageFor(agent.id)}`, '--user', `${process.getuid?.() || 1000}:${process.getgid?.() || 1000}`, '--cap-drop=ALL', '--security-opt=no-new-privileges', '--read-only', '--tmpfs', '/tmp:rw,nosuid,nodev,size=512m', '--memory', '2g', '--cpus', '2', '--pids-limit', '256', '--mount', `type=bind,src=${join(root, 'files')},dst=/workspace`, '--mount', `type=bind,src=${join(root, 'codex')},dst=/home/node/.codex`, '--mount', `type=bind,src=${join(root, 'agents')},dst=/home/agent`, '--mount', `type=bind,src=${join(root, 'runtime.json')},dst=/opt/devport/runtime.json,readonly`, '--mount', `type=bind,src=${helper},dst=/opt/devport/git-credential.mjs,readonly`, '--env', 'PATH=/opt/devport/shims:/usr/local/bin:/usr/bin:/bin', '--env', 'npm_config_cache=/workspace/.cache/npm', '--env', 'PIP_CACHE_DIR=/workspace/.cache/pip', ...seeds, this.imageFor(agent.id)], { timeout: 60000 });
    workspace.step = '';
    this.onProgress?.();
  }

  async inspect(workspace) {
    if (this.config.mode !== 'docker') return { running: workspace.status === 'ready' };
    const result = JSON.parse((await execute('docker', ['inspect', workspace.container], { timeout: 10000 })).stdout)[0];
    if (!ownsWorkspace(result.Config.Labels, this.config.installationId, workspace.id)) throw new Error('容器归属不匹配，拒绝操作。');
    return { running: result.State.Running, init: result.HostConfig.Init === true, credentialHelper: result.Mounts.some(mount => mount.Destination === '/opt/devport/git-credential.mjs' && mount.Source === join(this.root(workspace), 'git-credential.mjs') && mount.RW === false) };
  }

  async provision(workspace, project) {
    const root = this.root(workspace);
    await mkdir(join(root, 'files', 'repos'), { recursive: true, mode: 0o700 });
    await mkdir(join(root, 'codex'), { recursive: true, mode: 0o700 });
    await this.createContainer(workspace, project);
    for (const repository of project.repositories) {
      workspace.step = `拉取 ${repository.name}`;
      this.onProgress?.();
      const source = this.config.mode === 'docker' && isAbsolute(repository.url) ? `/seed/${repository.name}` : repository.url;
      const destination = join(root, 'files', 'repos', repository.name);
      const existing = await lstat(destination).catch(error => { if (error.code !== 'ENOENT') throw error; return null; });
      if (existing) throw new Error(`目录 ${repository.name} 已有代码，不会覆盖；请检查后重试或保留归档重建。`);
      await this.git(workspace, repository, ['clone', '--no-hardlinks', '--single-branch', ...(repository.branch ? ['--branch', repository.branch] : []), '--', source, join(this.cwd(workspace), repository.name)], { timeout: 180000 });
      await this.git(workspace, repository, ['switch', '-c', `devport/${workspace.id}`], { cwd: join(this.cwd(workspace), repository.name) });
    }
    await this.syncGitCredentials(workspace, project);
    await this.ensureInstructions(workspace);
    await this.refreshPlan(workspace, project);
    await this.saveToolchains(workspace);
    workspace.step = '';
  }

  async detect(workspace, project) {
    const toolchains = {};
    const errors = [];
    for (const repository of project.repositories) {
      try {
        const directory = join(this.root(workspace), 'files', 'repos', repository.name);
        toolchains[repository.name] = await detectToolchains(await repositoryReader(directory, this.root(workspace)), project.runtimes, repository.runtimes, { tolerant: true });
        for (const entry of Object.values(toolchains[repository.name])) if (entry.error) errors.push(`${repository.name}: ${entry.error}`);
      } catch (error) { errors.push(`${repository.name}: ${error.message}`); }
    }
    return { toolchains, errors };
  }

  async refreshPlan(workspace, project, scope = 'dependencies') {
    workspace.initialized = false;
    workspace.setupCompleted = 0;
    workspace.setupFailed = false;
    delete workspace.setupError;
    try {
      workspace.plan = await this.plan(workspace, project, scope);
      workspace.setupStatus = workspace.plan.length ? 'pending' : 'none';
    } catch (error) {
      workspace.plan = [];
      workspace.setupStatus = 'failed';
      workspace.setupFailed = true;
      workspace.setupError = this.clean ? this.clean(error.message) : error.message;
    }
  }

  async plan(workspace, project, scope = 'dependencies') {
    const commands = [];
    const previousToolchains = workspace.toolchains;
    const { toolchains, errors } = await this.detect(workspace, project);
    workspace.toolchains = toolchains;
    if (errors.length) throw new Error(errors.join('\n'));
    for (const repository of project.repositories) {
      const directory = join(this.root(workspace), 'files', 'repos', repository.name);
      const versions = toolchains[repository.name];
      if (this.config.mode === 'docker') for (const [language, entry] of Object.entries(versions)) {
        const previous = previousToolchains?.[repository.name]?.[language];
        if (previous?.requested === entry.requested && previous.resolved) Object.assign(entry, { resolved: previous.resolved, home: previous.home });
        commands.push({ repository: repository.name, kind: 'toolchain', language, args: ['mise', 'install', entry.resolved || toolSpec(language, entry.requested)], reason: `${language} ${entry.requested} · ${entry.source}；准备并锁定版本，优先复用匹配的安装。` });
      }
      if (scope === 'tools') continue;
      const read = async name => {
        const filename = join(directory, name);
        const info = await lstat(filename).catch(error => { if (error.code !== 'ENOENT') throw error; return null; });
        if (!info?.isFile() || info.isSymbolicLink() || info.size > 1048576) return null;
        return readFile(filename, 'utf8');
      };
      const packageFile = await read('package.json');
      if (packageFile) {
        const manifest = JSON.parse(packageFile);
        commands.push({ repository: repository.name, args: ['npm', await read('package-lock.json') ? 'ci' : 'install'], reason: '安装 Node.js 依赖；可能执行仓库安装脚本。' });
        if (!repository.testCommand.length && manifest.scripts?.test) repository.testCommand = ['npm', 'test'];
      }
      if (await read('requirements.txt') !== null) {
        commands.push({ repository: repository.name, args: ['python3', '-m', 'venv', '.venv'], reason: '创建项目 Python 虚拟环境。' }, { repository: repository.name, args: ['.venv/bin/python', '-m', 'pip', 'install', '-r', 'requirements.txt'], reason: '安装 Python 依赖；可能执行依赖构建代码。' });
      }
      if (await read('pom.xml') !== null) {
        const maven = await read('mvnw') !== null ? ['sh', 'mvnw'] : ['mvn'];
        commands.push({ repository: repository.name, args: [...maven, '-B', '-ntp', '-DskipTests', 'test-compile'], reason: '准备 Maven 依赖并编译；可能下载 Wrapper、插件并执行项目构建代码。' });
        if (!repository.testCommand.length) repository.testCommand = [...maven, '-B', '-ntp', 'test'];
      } else if (await read('build.gradle') !== null || await read('build.gradle.kts') !== null) {
        if (await read('gradlew') === null) throw new Error(`${repository.name} 缺少 Gradle Wrapper，请将 gradlew 和 gradle/wrapper 提交到仓库后重试。`);
        commands.push({ repository: repository.name, args: ['sh', 'gradlew', '--no-daemon', 'testClasses'], reason: '准备 Gradle Wrapper、依赖并编译；可能执行项目构建代码。' });
        if (!repository.testCommand.length) repository.testCommand = ['sh', 'gradlew', '--no-daemon', 'test'];
      }
    }
    workspace.toolchains = toolchains;
    return commands;
  }

  async ensureInstructions(workspace) {
    const filename = join(this.root(workspace), 'files', 'repos', 'AGENTS.md');
    const existing = await lstat(filename).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
    if (!existing) { await writeFile(filename, workspaceInstructions, { mode: 0o600, flag: 'wx' }); return; }
    if (!existing.isFile() || existing.isSymbolicLink()) throw new Error('AGENTS.md 路径异常，拒绝覆盖。');
    const contents = await readFile(filename, 'utf8');
    if (contents !== legacyWorkspaceInstructions) return;
    await writeFile(filename, workspaceInstructions, { mode: 0o600 });
  }

  async saveToolchains(workspace) {
    await writeFile(join(this.root(workspace), 'runtime.json'), JSON.stringify(workspace.toolchains || {}), { mode: 0o600 });
  }

  async installToolchain(workspace, step) {
    const entry = workspace.toolchains?.[step.repository]?.[step.language];
    if (!entry) throw new Error('语言版本计划缺失，请重新生成环境计划。');
    if (step.language === 'node') {
      const current = await execute('docker', ['exec', workspace.container, '/usr/local/bin/node', '--version'], { timeout: 15000 });
      const reusable = matchingBaseNode(current.stdout, entry);
      if (reusable) {
        Object.assign(entry, reusable);
        step.args = ['/usr/local/bin/node', '--version'];
        step.reason = `复用镜像 ${entry.resolved}，已锁定版本。`;
        await this.saveToolchains(workspace);
        return;
      }
    }
    const spec = entry.resolved || toolSpec(step.language, entry.requested);
    const invoke = args => execute('docker', ['exec', '--workdir', '/opt/devport/empty', ...Object.entries(miseEnvironment).flatMap(([name, value]) => ['--env', `${name}=${value}`]), workspace.container, '/usr/local/bin/mise', ...args], { timeout: 600000 });
    try { await invoke(['install', spec]); }
    catch (error) { throw new Error(`安装 ${spec} 失败：${error.message}。请检查磁盘空间和下载网络后重试；不会回退到镜像自带版本。`); }
    const home = (await invoke(['where', spec])).stdout.trim();
    const match = home.match(/^\/workspace\/\.toolchains\/installs\/(node|python|java)\/([a-zA-Z0-9._+-]+)$/);
    if (!match || match[1] !== step.language) throw new Error('语言安装路径无效，拒绝启用。');
    entry.home = home;
    entry.resolved = `${step.language}@${match[2]}`;
    step.args = ['mise', 'install', entry.resolved];
    await this.saveToolchains(workspace);
  }

  async initialize(workspace, project, scope = 'dependencies') {
    const steps = () => (workspace.plan || []).filter(step => scope !== 'tools' || step.kind === 'toolchain');
    if (this.config.mode === 'fixture') { workspace.setupCompleted = steps().length; workspace.step = ''; return; }
    if (this.config.mode !== 'docker') throw new Error('自动安装仅支持隔离容器。');
    const container = await this.inspect(workspace);
    if (!container.init || !container.credentialHelper) {
      workspace.rebuildRequired = true;
      if (!project) throw new Error('容器需升级，请在项目中重试准备。');
      await this.lifecycle(workspace, project, 'rebuild');
      workspace.rebuildRequired = false;
    }
    workspace.setupCompleted = 0;
    try {
      for (const step of steps()) {
        workspace.step = `${step.repository} · ${step.kind === 'toolchain' ? `准备 ${toolchainCatalog[step.language].name}` : '安装依赖'}`;
        this.onProgress?.();
        if (step.kind === 'toolchain') await this.installToolchain(workspace, step);
        else {
          const repository = project?.repositories.find(entry => entry.name === step.repository);
          if (!repository) throw new Error('安装步骤的仓库配置缺失，请重新准备环境。');
          const containerEnv = installationGitEnvironment(installationConnections(this.settings, project, repository));
          await this.run(workspace, step.args[0], step.args.slice(1), { cwd: join(this.cwd(workspace), step.repository), timeout: 600000, containerEnv });
        }
        workspace.setupCompleted += 1;
        this.onProgress?.();
      }
    } catch (error) {
      let resetError = '';
      try { await this.resetExecution(workspace); }
      catch (failure) { workspace.rebuildRequired = true; resetError = `；${containerFailure(failure).message}`; }
      throw new Error(`${workspace.step}失败：${installationFailure(error)}${resetError}`);
    }
    workspace.step = '';
  }

  async lifecycle(workspace, project, action) {
    if (action === 'rebuild') {
      await repositoryReader(join(this.root(workspace), 'files', 'repos'), this.root(workspace));
      workspace.step = '准备运行镜像';
      this.onProgress?.();
      await this.prepareImage(project.agent);
      workspace.step = '重建开发容器';
      this.onProgress?.();
      try { await this.inspect(workspace); } catch (error) { if (!/No such (object|container)/i.test(error.message) && this.config.mode === 'docker') throw error; }
      if (this.config.mode === 'docker') {
        try { await execute('docker', ['rm', '--force', workspace.container]); } catch (error) { if (!/No such (object|container)/i.test(error.message)) throw containerFailure(error); }
      }
      await this.createContainer(workspace, project);
      await checkoutBranches(this, workspace, project, project, async ({ restoredRepositories }) => {
        const prepared = structuredClone(workspace);
        const next = structuredClone(project);
        await this.syncGitCredentials(workspace, next);
        if (restoredRepositories.length || !prepared.plan || !prepared.toolchains) {
          await this.refreshPlan(prepared, next);
        }
        await this.ensureInstructions(workspace);
        await this.saveToolchains(prepared);
        Object.assign(workspace, { plan: prepared.plan, toolchains: prepared.toolchains, initialized: prepared.initialized, setupStatus: workspace.setupStatus === 'running' ? 'running' : prepared.setupStatus, setupFailed: prepared.setupFailed, setupError: prepared.setupError, setupCompleted: prepared.setupCompleted, step: '' });
        project.repositories = next.repositories;
      });
      return;
    }
    await this.inspect(workspace);
    if (this.config.mode === 'docker') {
      await execute('docker', [action === 'stop' ? 'stop' : 'start', workspace.container], { timeout: 60000 });
      if (action === 'start') await this.syncGitCredentials(workspace, project);
    }
  }

  async resetExecution(workspace) {
    await this.inspect(workspace);
    return super.resetExecution(workspace);
  }

  async archiveFiles(workspace) {
    const directory = join(this.config.dataDir, 'archives');
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await rename(this.root(workspace), join(directory, `${workspace.id}-${Date.now()}`));
  }
}
