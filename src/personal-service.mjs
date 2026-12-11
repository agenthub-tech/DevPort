import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { HttpError } from './platform.mjs';
import { startWecom } from './wecom.mjs';
import { startWechat } from './wechat.mjs';
import { ClawbotLoginManager, startClawbot } from './clawbot.mjs';
import { checkoutBranches } from './branch-checkout.mjs';

const active = new Set(['queued', 'running', 'waiting_approval', 'cancelling']);

export class PersonalService {
  constructor(platform, settings) {
    this.platform = platform; this.settings = settings; this.pending = Promise.resolve();
    this.gateways = new Map(); this.wechatGateways = new Map(); this.clawbotGateways = new Map(); this.statuses = new Map(); this.changing = new Set();
    this.startGateway = startWecom;
    this.startWechatGateway = startWechat;
    this.startClawbotGateway = startClawbot;
    this.clawbotLogins = new ClawbotLoginManager();
    platform.personal = this;
    this.taskListener = task => {
      this.gateways.get(task.projectId)?.taskListener(task);
      this.wechatGateways.get(task.projectId)?.taskListener(task);
      this.clawbotGateways.get(task.projectId)?.taskListener(task);
    };
    platform.on('task', this.taskListener);
    this.retryTimer = setInterval(() => {
      for (const task of platform.state.tasks) {
        this.gateways.get(task.projectId)?.retry(task);
        this.wechatGateways.get(task.projectId)?.retry(task);
        this.clawbotGateways.get(task.projectId)?.retry(task);
      }
    }, 10000);
    this.retryTimer.unref();
  }

  async reconcile() {
    for (const workspace of this.platform.state.workspaces) {
      const project = this.platform.state.projects.find(entry => entry.workspaceId === workspace.id);
      if (!project || project.archived || workspace.restoreRequired || workspace.rebuildRequired) continue;
      try {
        await this.platform.runtime.syncGitCredentials?.(workspace, project);
        await this.platform.runtime.ensureInstructions?.(workspace);
      }
      catch (error) { console.error(this.platform.clean(error.message)); }
      if (workspace.status === 'stopped' && this.platform.config.mode === 'docker') await this.refreshImageUpgrade(workspace, project);
      const legacySetup = workspace.status === 'awaiting_setup' || workspace.status === 'failed' && workspace.setupFailed;
      if (workspace.status !== 'ready' && !legacySetup) continue;
      if (legacySetup) {
        workspace.setupStatus = workspace.setupFailed || workspace.error ? 'failed' : 'pending';
        workspace.setupError = workspace.error || '';
      }
      try {
        if (this.platform.config.mode === 'docker' && !(await this.platform.runtime.inspect(workspace)).running) workspace.status = 'stopped';
        else this.ready(workspace);
        await this.refreshImageUpgrade(workspace, project);
      }
      catch (error) { workspace.status = 'failed'; workspace.error = this.platform.clean(error.message); }
    }
    await this.platform.persist();
  }

  ready(workspace) {
    workspace.status = 'ready';
    workspace.step = '';
    workspace.setupStatus ||= workspace.initialized ? 'complete' : workspace.plan?.length ? 'pending' : 'none';
    if (workspace.setupError) workspace.setupError = this.platform.clean(workspace.setupError);
    delete workspace.error;
  }

  async refreshImageUpgrade(workspace, project) {
    try { workspace.imageUpgrade = await this.platform.runtime.imageUpgradeStatus?.(workspace, project) || null; }
    catch { workspace.imageUpgrade = null; }
    if (!workspace.imageUpgrade) delete workspace.imageUpgrade;
  }

  wecom(projectId) {
    const record = this.settings.wecomMetadata(projectId);
    const archived = this.platform.state.projects.find(project => project.id === projectId)?.archived;
    return { ...record, ...(this.statuses.get(projectId) || {}), status: archived ? 'archived' : !record.botId ? 'not_configured' : !record.enabled ? 'disabled' : this.statuses.get(projectId)?.status || 'disconnected' };
  }

  wechat(projectId) {
    const record = this.settings.wechatMetadata(projectId);
    const archived = this.platform.state.projects.find(project => project.id === projectId)?.archived;
    const runtime = this.statuses.get(projectId) || {};
    return {
      ...record, ...runtime,
      status: archived ? 'archived' : !record.appId ? 'not_configured' : !record.enabled ? 'disabled' : 'webhook_ready',
    };
  }

  clawbot(projectId) {
    const record = this.settings.clawbotMetadata(projectId);
    const archived = this.platform.state.projects.find(project => project.id === projectId)?.archived;
    const runtime = this.statuses.get(projectId) || {};
    return {
      ...record, ...runtime,
      status: archived ? 'archived' : !record.configured ? 'not_configured' : !record.enabled ? 'disabled' : runtime.status || 'disconnected',
    };
  }

  assertRobotIdle(projectId) {
    if (this.platform.maintenance || this.platform.state.tasks.some(task => task.projectId === projectId && ['wecom', 'wechat', 'clawbot'].includes(task.source) && active.has(task.status))) throw new HttpError(409, '请等待此项目消息任务结束或维护完成后修改连接或重新绑定。');
  }

  async connect(projectId) {
    if (!projectId) { for (const project of this.platform.state.projects) await this.connect(project.id); return; }
    await this.gateways.get(projectId)?.close();
    this.gateways.delete(projectId);
    await this.wechatGateways.get(projectId)?.close();
    this.wechatGateways.delete(projectId);
    await this.clawbotGateways.get(projectId)?.close();
    this.clawbotGateways.delete(projectId);
    this.statuses.delete(projectId);
    const record = this.settings.value.projectWecom[projectId];
    const project = this.platform.state.projects.find(item => item.id === projectId);
    if (record?.enabled && project && !project.archived) {
      try {
        if (this.platform.config.mode === 'fixture' && this.startGateway === startWecom) throw new HttpError(409, '协议替身模式不能连接真实企微。');
        const gateway = await this.startGateway({ wecomBotId: record.botId, wecomBotSecret: record.secret }, this.platform, '', { projectId, channelId: record.channelId, botId: record.botId });
        this.gateways.set(projectId, gateway);
      } catch (error) { this.statuses.set(projectId, { status: 'error' }); console.error(this.platform.clean(error.message)); }
    }
    const wechatRecord = this.settings.value.projectWechat[projectId];
    if (wechatRecord?.enabled && project && !project.archived) {
      try {
        const gateway = await this.startWechatGateway(this.platform, { projectId, channelId: wechatRecord.channelId });
        this.wechatGateways.set(projectId, gateway);
      } catch (error) { this.statuses.set(projectId, { status: 'error' }); console.error(this.platform.clean(error.message)); }
    }
    const clawbotRecord = this.settings.value.projectClawbot[projectId];
    if (clawbotRecord?.enabled && project && !project.archived) {
      try {
        const gateway = this.startClawbotGateway(this.platform, { projectId, channelId: clawbotRecord.channelId });
        this.clawbotGateways.set(projectId, gateway);
      } catch (error) { this.statuses.set(projectId, { status: 'error', lastError: this.platform.clean(error.message) }); console.error(this.platform.clean(error.message)); }
    }
    this.platform.emit('change');
  }

  changeRobot(projectId, operation) {
    const result = this.pending.then(async () => {
      this.platform.projectFor(projectId, 'owner');
      const gateway = this.gateways.get(projectId);
      const wechatGateway = this.wechatGateways.get(projectId);
      const clawbotGateway = this.clawbotGateways.get(projectId);
      this.changing.add(projectId);
      if (gateway) gateway.paused = true;
      if (wechatGateway) wechatGateway.paused = true;
      if (clawbotGateway) clawbotGateway.paused = true;
      try {
        await gateway?.drain();
        await wechatGateway?.drain();
        await clawbotGateway?.drain();
        this.assertRobotIdle(projectId);
        return await operation();
      } finally {
        this.changing.delete(projectId);
        if (gateway) gateway.paused = false;
        if (wechatGateway) wechatGateway.paused = false;
        if (clawbotGateway) clawbotGateway.paused = false;
      }
    });
    this.pending = result.catch(() => {});
    return result;
  }

  saveWecom(projectId, input) {
    return this.changeRobot(projectId, async () => {
      if (input.enabled && this.platform.config.mode === 'fixture' && this.startGateway === startWecom) throw new HttpError(409, '协议替身模式不能连接真实企微。');
      await this.settings.saveWecom(projectId, input);
      await this.connect(projectId);
      return { version: this.settings.value.version, wecom: this.wecom(projectId) };
    });
  }

  saveWechat(projectId, input) {
    return this.changeRobot(projectId, async () => {
      await this.settings.saveWechat(projectId, input);
      await this.connect(projectId);
      return { version: this.settings.value.version, wechat: this.wechat(projectId) };
    });
  }

  beginClawbotLogin(projectId) {
    return this.changeRobot(projectId, async () => {
      const project = this.platform.projectFor(projectId, 'owner');
      if (project.archived) throw new HttpError(409, '项目已归档，请先恢复。');
      if (this.settings.value.projectWecom[projectId]?.enabled || this.settings.value.projectWechat[projectId]?.enabled) throw new HttpError(409, '请先停用此项目的企微或公众号，再连接微信 ClawBot。');
      const existing = this.settings.value.projectClawbot[projectId];
      if (!existing?.enabled) this.statuses.set(projectId, { status: 'waiting_login', lastError: '' });
      this.platform.emit('change');
      try { return await this.clawbotLogins.begin(projectId); }
      catch (error) {
        if (!existing?.enabled) this.statuses.delete(projectId);
        this.platform.emit('change');
        throw error;
      }
    });
  }

  async pollClawbotLogin(projectId, input) {
    this.platform.projectFor(projectId, 'owner');
    const result = await this.clawbotLogins.poll(projectId, input.loginId, input.verifyCode);
    if (result.status !== 'confirmed') return result;
    return this.changeRobot(projectId, async () => {
      await this.settings.saveClawbotLogin(projectId, result.credentials);
      await this.connect(projectId);
      return { status: 'connected', clawbot: this.clawbot(projectId) };
    });
  }

  setClawbotEnabled(projectId, input) {
    return this.changeRobot(projectId, async () => {
      this.platform.projectFor(projectId, 'owner');
      await this.settings.setClawbotEnabled(projectId, input);
      await this.connect(projectId);
      return { version: this.settings.value.version, clawbot: this.clawbot(projectId) };
    });
  }

  logoutClawbot(projectId) {
    return this.changeRobot(projectId, async () => {
      this.platform.projectFor(projectId, 'owner');
      await this.settings.clearClawbot(projectId);
      this.statuses.delete(projectId);
      await this.connect(projectId);
      return { version: this.settings.value.version, clawbot: this.clawbot(projectId) };
    });
  }

  async refreshGitConfig(projectId) {
    const projects = projectId ? [this.platform.projectFor(projectId, 'owner')] : this.platform.state.projects;
    const failures = [];
    for (const project of projects) {
      const workspace = this.platform.state.workspaces.find(item => item.id === project.workspaceId);
      if (!workspace) continue;
      try { await this.platform.runtime.syncGitCredentials?.(workspace, project); }
      catch (error) { failures.push(`${project.name}：${this.platform.clean(error.message)}`); }
    }
    if (failures.length) throw new HttpError(500, `项目 Git 凭证已保存，但部分工作区配置更新失败。${failures.join('；')}`);
  }

  async saveGit(input) {
    const result = await this.settings.saveGit(input);
    await this.refreshGitConfig();
    return result;
  }

  issueBinding(projectId) {
    return this.changeRobot(projectId, () => {
      if (this.platform.projectFor(projectId, 'owner').archived) throw new HttpError(409, '项目已归档，请先恢复。');
      return this.settings.issueBinding(projectId);
    });
  }

  issueWechatBinding(projectId) {
    return this.changeRobot(projectId, () => {
      if (this.platform.projectFor(projectId, 'owner').archived) throw new HttpError(409, '项目已归档，请先恢复。');
      return this.settings.issueWechatBinding(projectId);
    });
  }

  gatewayFor(task) {
    const gateway = task.source === 'wechat'
      ? this.wechatGateways.get(task.projectId)
      : task.source === 'clawbot'
        ? this.clawbotGateways.get(task.projectId)
        : this.gateways.get(task.projectId);
    const connected = task.source === 'wechat'
      ? this.wechat(task.projectId).status === 'webhook_ready'
      : task.source === 'clawbot'
        ? this.clawbot(task.projectId).status === 'connected'
        : this.wecom(task.projectId).status === 'authenticated';
    if (!gateway?.owns(task) || !gateway.available() || !connected) throw new HttpError(409, '原项目机器人未连接、已更换或本人绑定已改变；不能转发旧任务通知。');
    return gateway;
  }

  wechatRecordByChannel(channelId) {
    const entry = Object.entries(this.settings.value.projectWechat || {}).find(([, record]) => record.channelId === channelId && record.enabled);
    if (!entry) throw new HttpError(404, '公众号通道不存在或已停用。');
    return { projectId: entry[0], record: entry[1] };
  }

  wechatGatewayByChannel(channelId) {
    const { projectId, record } = this.wechatRecordByChannel(channelId);
    const project = this.platform.state.projects.find(item => item.id === projectId);
    if (!project || project.archived) throw new HttpError(409, '项目已归档。');
    let gateway = this.wechatGateways.get(projectId);
    if (!gateway || gateway.closed) {
      gateway = this.startWechatGateway(this.platform, { projectId, channelId: record.channelId });
      this.wechatGateways.set(projectId, gateway);
    }
    return gateway;
  }

  async updateProject(id, input) {
    const project = this.platform.projectFor(id, 'owner');
    if ((project.revision || 1) !== input.revision) throw new HttpError(409, '项目已更新，请重新打开。');
    const workspace = this.platform.state.workspaces.find(item => item.id === project.workspaceId);
    this.assertIdle(workspace);
    const next = this.platform.validateProject({ ...project, ...input, allowedUsers: ['owner'] });
    const checkout = repositories => JSON.stringify(repositories.map(({ name, url }) => ({ name, url })).sort((first, second) => first.name.localeCompare(second.name)));
    if (input.replaceWorkspace === true || checkout(project.repositories) !== checkout(next.repositories)) {
      if (input.replaceWorkspace !== true) throw new HttpError(409, '仓库地址或目录已改变，请在“新建工作区”中确认；仅切换分支无需新建。');
      const fresh = { id: `ws_${randomUUID().replaceAll('-', '').slice(0, 12)}`, projectId: id, status: 'provisioning', createdAt: new Date().toISOString() };
      fresh.container = `devport-${fresh.id}`;
      const previous = workspace.status;
      workspace.status = 'changing';
      try {
        await this.platform.persist();
        if (this.platform.config.mode === 'docker' && ['ready', 'awaiting_setup'].includes(previous)) await this.platform.runtime.lifecycle(workspace, project, 'stop');
      } catch (error) { workspace.status = previous; await this.platform.persist(); throw error; }
      workspace.status = 'retained';
      Object.assign(project, next, { revision: (project.revision || 1) + 1, workspaceId: fresh.id });
      for (const conversation of this.platform.state.conversations.filter(item => item.projectId === id)) { conversation.threadId = null; delete conversation.connectionVersion; delete conversation.agentVersion; }
      this.platform.state.workspaces.push(fresh);
      await this.platform.persist();
      const provisioning = this.platform.provisionProject(fresh, project);
      this.platform.provisions.add(provisioning);
      provisioning.finally(() => this.platform.provisions.delete(provisioning)).catch(() => {});
      return project;
    }
    const environment = value => JSON.stringify([value.agent || 'codex', value.runtimes || {}, value.repositories.map(repository => repository.runtimes || {})]);
    const branchesChanged = next.repositories.some(repository => project.repositories.find(entry => entry.name === repository.name).branch !== repository.branch);
    if (branchesChanged || workspace.status === 'failed' && environment(project) === environment(next)) {
      if (environment(project) !== environment(next)) throw new HttpError(409, '请先保存运行环境设置并重建容器，再切换分支。');
      if (workspace.rebuildRequired || workspace.restoreRequired) throw new HttpError(409, '请先重建容器，再切换分支。');
      const switching = this.switchBranches(workspace, project, next);
      this.platform.provisions.add(switching);
      try { return await switching; } finally { this.platform.provisions.delete(switching); }
    }
    const environmentChanged = environment(project) !== environment(next);
    if (environmentChanged) {
      workspace.rebuildRequired = true;
      workspace.initialized = false;
      workspace.plan = null;
      workspace.status = 'awaiting_setup';
    }
    Object.assign(project, next, { revision: (project.revision || 1) + 1 });
    await this.platform.persist();
    await this.platform.runtime.syncGitCredentials?.(workspace, project);
    if (environmentChanged) {
      const rebuilding = this.workspaceAction(project.id, { action: 'rebuild', confirm: true });
      rebuilding.catch(() => {});
    }
    return project;
  }

  assertIdle(workspace) {
    if (this.platform.terminals?.hasWorkspace(workspace.id)) throw new HttpError(409, '请先结束此项目的终端，再修改环境。');
    if (this.platform.maintenance || workspace.setupStatus === 'running' || ['provisioning', 'initializing', 'changing'].includes(workspace.status) || this.platform.state.tasks.some(task => task.workspaceId === workspace.id && active.has(task.status))) throw new HttpError(409, '工作区有活动任务或正在维护，请稍后再试。');
  }

  async switchBranches(workspace, project, next) {
    const previousWorkspace = structuredClone(workspace);
    const previousProject = structuredClone(project);
    const conversations = this.platform.state.conversations.filter(item => item.projectId === project.id).map(item => [item, structuredClone(item)]);
    const restore = (target, value) => { for (const key of Object.keys(target)) delete target[key]; Object.assign(target, value); };
    workspace.status = 'changing';
    workspace.step = '检查分支';
    try {
      await this.platform.persist();
      await checkoutBranches(this.platform.runtime, workspace, project, next, async () => {
        await this.platform.runtime.ensureInstructions(workspace);
        await this.platform.runtime.refreshPlan(workspace, next);
        await this.platform.runtime.saveToolchains(workspace);
        workspace.initialized = false;
        workspace.status = 'changing';
        workspace.step = '';
        delete workspace.error;
        Object.assign(project, next, { revision: (project.revision || 1) + 1 });
        await this.platform.runtime.syncGitCredentials?.(workspace, project);
        for (const [conversation] of conversations) { conversation.threadId = null; delete conversation.connectionVersion; delete conversation.agentVersion; }
        await this.platform.persist();
      });
    } catch (error) {
      restore(project, previousProject);
      restore(workspace, previousWorkspace);
      for (const [conversation, previous] of conversations) restore(conversation, previous);
      try { await this.platform.runtime.saveToolchains(workspace); } catch { error.rollbackFailed = true; }
      if (error.rollbackFailed) workspace.status = 'failed';
      workspace.error = this.platform.clean(error.message);
      await this.platform.persist();
      throw error;
    }
    this.ready(workspace);
    await this.platform.persist();
    return project;
  }

  async prepare(workspace, scope = 'dependencies') {
    workspace.setupStatus = 'running';
    workspace.setupScope = scope;
    workspace.initialized = false;
    workspace.setupFailed = false;
    workspace.setupCompleted = 0;
    delete workspace.tests;
    delete workspace.setupError;
    await this.platform.persist();
    try {
      if (workspace.plan?.length) await this.platform.runtime.initialize(workspace, this.platform.state.projects.find(project => project.id === workspace.projectId), scope);
      if (scope === 'dependencies' && this.platform.config.mode === 'docker') await this.verifyEnvironment(workspace);
      workspace.initialized = scope === 'dependencies';
      workspace.setupStatus = scope === 'tools' && workspace.plan?.some(step => step.kind !== 'toolchain') ? 'pending' : 'complete';
      workspace.step = '';
    } catch (error) {
      workspace.setupStatus = 'failed';
      workspace.setupFailed = true;
      workspace.setupError = this.platform.clean(error.message);
      if (this.platform.config.mode === 'docker') {
        try { if (!(await this.platform.runtime.inspect(workspace)).running) workspace.status = 'stopped'; }
        catch (failure) { workspace.status = 'failed'; workspace.error = this.platform.clean(failure.message); }
      }
      if (workspace.rebuildRequired) { workspace.status = 'failed'; workspace.error = workspace.setupError; }
      throw error;
    } finally { await this.platform.persist(); }
  }

  async verifyEnvironment(workspace) {
    const project = this.platform.state.projects.find(item => item.id === workspace.projectId);
    const results = [];
    for (const repository of project?.repositories || []) {
      if (!repository.testCommand?.length) {
        results.push({ name: repository.name, status: 'not_configured', exitCode: null, output: '' });
        continue;
      }
      workspace.step = `${repository.name} · 自动测试`;
      this.onProgress?.();
      const startedAt = Date.now();
      try {
        const result = await this.platform.runtime.run(workspace, repository.testCommand[0], repository.testCommand.slice(1), {
          cwd: join(this.platform.runtime.cwd(workspace), repository.name),
          timeout: 600000,
          maxOutputLength: 200000,
        });
        results.push({ name: repository.name, status: 'passed', exitCode: result.code, output: this.platform.clean([result.stdout, result.stderr].filter(Boolean).join('\n')).slice(-12000), durationMs: Date.now() - startedAt });
      } catch (error) {
        results.push({ name: repository.name, status: 'failed', exitCode: Number.isInteger(error.exitCode) ? error.exitCode : null, output: this.platform.clean(error.message).slice(-12000), durationMs: Date.now() - startedAt });
      }
    }
    const configured = results.filter(result => result.status !== 'not_configured');
    workspace.tests = {
      status: configured.some(result => result.status === 'failed') ? 'failed' : configured.length ? 'passed' : 'not_configured',
      checkedAt: new Date().toISOString(),
      repositories: results,
    };
    workspace.step = '';
    this.onProgress?.();
  }

  async workspaceAction(projectId, input) {
    const operation = !['archive', 'restore'].includes(input.action) ? this.applyWorkspaceAction(projectId, input) : this.changeRobot(projectId, async () => {
      const result = await this.applyWorkspaceAction(projectId, input);
      await this.connect(projectId);
      return result;
    });
    this.platform.provisions.add(operation);
    try { return await operation; } finally { this.platform.provisions.delete(operation); }
  }

  async applyWorkspaceAction(projectId, input) {
    const project = this.platform.projectFor(projectId, 'owner');
    const workspace = this.platform.state.workspaces.find(item => item.id === project.workspaceId);
    this.assertIdle(workspace);
    const { action } = input;
    if (!['start', 'stop', 'rebuild', 'upgrade', 'initialize', 'archive', 'restore'].includes(action)) throw new HttpError(400, '不支持的环境操作。');
    if (['rebuild', 'upgrade', 'archive'].includes(action) && input.confirm !== true) throw new HttpError(400, '请先确认操作范围。');
    if (action === 'restore') { project.archived = false; await this.platform.persist(); return { project, workspace }; }
    if (action === 'initialize' && workspace.status !== 'ready') throw new HttpError(409, '请先启动工作区。');
    if (action === 'initialize' && input.scope !== undefined && !['tools', 'dependencies'].includes(input.scope)) throw new HttpError(400, '不支持的准备范围。');
    if (['initialize', 'start'].includes(action) && workspace.rebuildRequired) throw new HttpError(409, '环境配置已改变，请先重建容器，原代码会保留。');
    if (action === 'start' && workspace.status !== 'stopped') throw new HttpError(409, '工作区未停止。');
    if (action === 'start' && workspace.restoreRequired) throw new HttpError(409, '恢复后的工作区需要先重建容器，不能使用旧挂载。');
    if (action === 'upgrade') {
      workspace.imageUpgrade = await this.platform.runtime.imageUpgradeStatus(workspace, project);
      if (!workspace.imageUpgrade?.available) throw new HttpError(409, '运行环境已是最新版本。');
    }
    const previous = workspace.status;
    if (action === 'rebuild') workspace.setupFailed = false;
    if (action !== 'initialize') workspace.status = 'changing';
    if (action === 'rebuild') delete workspace.tests;
    await this.platform.persist();
    try {
      if (action === 'initialize') {
        workspace.setupFailed = false;
        await this.platform.runtime.refreshPlan(workspace, project, input.scope || 'dependencies');
        workspace.setupError = this.platform.clean(workspace.setupError || '');
        workspace.setupStatus = 'running';
        await this.platform.runtime.saveToolchains(workspace);
        if (workspace.setupFailed) throw new HttpError(409, workspace.setupError);
        await this.prepare(workspace, input.scope || 'dependencies');
      }
      else await this.platform.runtime.lifecycle(workspace, project, action === 'archive' ? 'stop' : action === 'upgrade' ? 'rebuild' : action);
      if (['rebuild', 'upgrade'].includes(action)) { workspace.restoreRequired = false; workspace.rebuildRequired = false; }
      if (['start', 'rebuild', 'upgrade'].includes(action)) this.ready(workspace);
      workspace.status = ['stop', 'archive'].includes(action) ? 'stopped' : 'ready';
      if (action === 'archive') project.archived = true;
      if (['rebuild', 'upgrade'].includes(action)) await this.refreshImageUpgrade(workspace, project);
      delete workspace.error;
    } catch (error) {
      if (action === 'initialize') {
        workspace.setupStatus = 'failed'; workspace.setupFailed = true; workspace.setupError = this.platform.clean(error.message);
      } else if (action === 'upgrade' && this.platform.config.mode === 'docker') {
        let reusable;
        try { reusable = await this.platform.runtime.inspect(workspace); } catch {}
        workspace.status = reusable ? reusable.running ? 'ready' : 'stopped' : 'failed';
        workspace.step = reusable ? '' : workspace.step;
        workspace.error = this.platform.clean(reusable ? `升级未完成，原运行环境仍可用：${error.message}` : error.message);
      } else { workspace.status = ['rebuild', 'upgrade'].includes(action) ? 'failed' : previous; workspace.error = this.platform.clean(error.message); }
      throw error;
    }
    finally { await this.platform.persist(); }
    return { project, workspace };
  }

  async drain() { await this.pending; await Promise.all([...this.gateways.values(), ...this.wechatGateways.values(), ...this.clawbotGateways.values()].map(gateway => gateway.drain())); }

  async close() {
    clearInterval(this.retryTimer);
    this.platform.off('task', this.taskListener);
    await this.pending;
    await Promise.all([...this.gateways.values(), ...this.wechatGateways.values(), ...this.clawbotGateways.values()].map(gateway => gateway.close()));
    this.gateways.clear(); this.wechatGateways.clear(); this.clawbotGateways.clear();
  }
}
