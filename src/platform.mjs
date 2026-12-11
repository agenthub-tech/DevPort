import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { lstat, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createAgentClient } from './agents/client.mjs';
import { redact } from './config.mjs';
import { TranscriptCapture } from './transcript.mjs';
import { languageVersions } from './toolchains.mjs';
import { codingAgent, compatibleConnection, agentVersion } from './agents/catalog.mjs';
import { validateRepositoryLocation, validBranchName } from './repository-location.mjs';
import { CodexService, normalizeCodexOptions, normalizeReviewTarget, reviewLabel } from './codex-service.mjs';

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const now = () => new Date().toISOString();
const identifier = prefix => `${prefix}_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
const activeStatuses = ['queued', 'running', 'waiting_approval', 'cancelling'];
const codexDeveloperInstructions = 'Work only in the repositories under the working directory. Project-bound Git credentials may be used by Git for fetch, pull, commit, push, and remote updates, but never print, copy, or inspect stored credentials. You may commit, push, deploy, and modify Git remotes when the task requires it. Do not access unrelated files or create subagents. Keep changes minimal. Explain the result in Chinese.';
const imageAttachments = new Map([
  ['image/png', 'png'], ['image/jpeg', 'jpg'], ['image/gif', 'gif'], ['image/webp', 'webp'],
]);
const mediaTypeExtensions = new Map([
  ['application/pdf', '.pdf'], ['application/json', '.json'], ['application/zip', '.zip'],
  ['text/plain', '.txt'], ['text/markdown', '.md'], ['text/csv', '.csv'], ['text/html', '.html'],
  ['application/xml', '.xml'], ['text/xml', '.xml'],
  ['application/msword', '.doc'], ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.docx'],
  ['application/vnd.ms-excel', '.xls'], ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.xlsx'],
  ['application/vnd.ms-powerpoint', '.ppt'], ['application/vnd.openxmlformats-officedocument.presentationml.presentation', '.pptx'],
  ['application/gzip', '.gz'], ['application/x-tar', '.tar'], ['application/x-7z-compressed', '.7z'],
]);
const attachmentIdPattern = /^att_[a-f0-9]{24}$/;
const imageMaximum = 8 * 1024 * 1024;
const fileMaximum = 25 * 1024 * 1024;
const attachmentBatchMaximum = 100 * 1024 * 1024;

function pathInside(root, candidate) {
  const location = relative(root, candidate);
  return location === '' || (!location.startsWith('..') && !isAbsolute(location));
}

function attachmentName(value, fallback) {
  const name = typeof value === 'string' ? value.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 200) : '';
  return name || fallback;
}

function imageMatches(mediaType, data) {
  if (mediaType === 'image/png') return data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47;
  if (mediaType === 'image/jpeg') return data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
  if (mediaType === 'image/gif') return data.subarray(0, 4).toString('ascii') === 'GIF8';
  if (mediaType === 'image/webp') return data.subarray(0, 4).toString('ascii') === 'RIFF' && data.subarray(8, 12).toString('ascii') === 'WEBP';
  return false;
}

function imageMediaType(data) {
  for (const mediaType of imageAttachments.keys()) if (imageMatches(mediaType, data)) return mediaType;
  return '';
}

function safeExtension(value, fallback = '.bin') {
  const extension = extname(attachmentName(value, '')).toLowerCase();
  return /^\.[a-z0-9]{1,10}$/.test(extension) ? extension : fallback;
}

function prepareAttachment(input) {
  const declaredType = String(input.mediaType || '').split(';', 1)[0].trim().toLowerCase();
  const data = Buffer.from(input.data || []);
  if (!data.length) throw new HttpError(400, '附件内容为空。');
  if (data.length > fileMaximum) throw new HttpError(413, '单个附件不能超过 25 MiB。');
  const detectedImageType = imageMediaType(data);
  const imageType = imageAttachments.has(declaredType) ? declaredType : declaredType.startsWith('image/') ? '' : detectedImageType;
  if (declaredType.startsWith('image/') && !imageType) throw new HttpError(415, '图片仅支持 PNG、JPEG、GIF 或 WebP。');
  if (imageType && !imageMatches(imageType, data)) throw new HttpError(400, '图片内容与文件类型不匹配。');
  const id = `att_${randomUUID().replaceAll('-', '').slice(0, 24)}`;
  if (imageType) {
    if (data.length > imageMaximum) throw new HttpError(413, '单张图片不能超过 8 MiB。');
    const extension = imageAttachments.get(imageType);
    return {
      data,
      filename: `${id}.${extension}`,
      attachment: { type: 'image', id, name: attachmentName(input.name, `图片.${extension}`), mediaType: imageType, size: data.length },
    };
  }
  const extension = safeExtension(input.name, mediaTypeExtensions.get(declaredType) || '.bin');
  return {
    data,
    filename: `${id}${extension}`,
    attachment: {
      type: 'file', id, name: attachmentName(input.name, `附件${extension}`),
      mediaType: declaredType && /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(declaredType) ? declaredType : 'application/octet-stream',
      size: data.length, extension,
    },
  };
}

export class Platform extends EventEmitter {
  constructor(config, store, runtime, connections) {
    super();
    this.config = config;
    this.store = store;
    this.runtime = runtime;
    this.connections = connections;
    this.queues = new Map();
    this.controllers = new Map();
    this.approvalWaiters = new Map();
    this.clients = new Map();
    this.provisions = new Set();
    this.executionTail = Promise.resolve();
    this.codex = new CodexService(this);
  }

  get state() { return this.store.state; }
  clean(value) { return redact(this.config, this.settings ? this.settings.redact(this.connections.redact(value)) : this.connections ? this.connections.redact(value) : value); }
  streamingSecrets() {
    return [this.config.apiKey, this.config.wecomBotSecret, this.config.token, this.config.databaseUrl, ...(this.connections?.secrets.values() || []), ...(this.settings?.retiredSecrets || []), ...(this.settings?.secrets() || [])];
  }
  async persist() { await this.store.save(); this.emit('change'); }
  publish(task) { this.emit('task', structuredClone(task)); }

  connectionVersion(task) {
    return task.modelConnection ? `${task.modelConnection.id}:${task.modelConnection.version}` : 'legacy';
  }

  log(task, kind, text) {
    task.events.push({ at: now(), kind, text: this.clean(text).slice(0, 4000) });
    task.events = task.events.slice(-300);
    this.emit('change');
  }

  projectFor(projectId, userId) {
    const project = this.state.projects.find(item => item.id === projectId);
    if (!project) throw new HttpError(404, '项目不存在');
    if (!project.allowedUsers.includes(userId)) throw new HttpError(403, '你不是该项目的成员');
    return project;
  }

  validateProject(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new HttpError(400, '项目配置必须是对象');
    if (typeof input.name !== 'string' || !input.name.trim() || input.name.length > 100) throw new HttpError(400, '请填写项目名称');
    if (!Array.isArray(input.allowedUsers) || !input.allowedUsers.length || input.allowedUsers.some(value => typeof value !== 'string' || !value.trim() || value.length > 128)) throw new HttpError(400, '至少配置一个企微用户 ID');
    if (!Array.isArray(input.repositories) || !input.repositories.length || input.repositories.length > 10) throw new HttpError(400, '项目需要 1–10 个仓库');
    const names = new Set();
    const repositories = input.repositories.map(repository => {
      if (!repository || typeof repository !== 'object' || Array.isArray(repository)) throw new HttpError(400, '仓库配置必须是对象');
      if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(repository.name) || names.has(repository.name)) throw new HttpError(400, '仓库目录名称无效或重复');
      names.add(repository.name);
      validateRepositoryLocation(repository, this.config, this.settings);
      const branch = repository.branch || '';
      if (typeof branch !== 'string' || (branch && !validBranchName(branch))) throw new HttpError(400, '无效的分支名称');
      const testCommand = repository.testCommand || [];
      if (!Array.isArray(testCommand) || testCommand.length > 30 || testCommand.some(value => typeof value !== 'string' || !value || value.length > 2000)) throw new HttpError(400, '测试命令必须是参数数组');
      return { name: repository.name, url: repository.url, branch, testCommand, runtimes: languageVersions(repository.runtimes), ...(repository.gitConnectionId ? { gitConnectionId: repository.gitConnectionId } : {}) };
    });
    const modelConnectionId = input.modelConnectionId || null;
    if (this.config.personal && !modelConnectionId) throw new HttpError(400, '请先在设置中保存并选择模型连接。');
    if (modelConnectionId !== null && typeof modelConnectionId !== 'string') throw new HttpError(400, '无效的模型连接');
    const agent = codingAgent(input.agent).id;
    const runtimes = languageVersions(input.runtimes);
    if (!this.config.personal && this.config.mode !== 'fixture' && (Object.keys(runtimes).length || repositories.some(repository => Object.keys(repository.runtimes).length))) throw new HttpError(400, '按项目选择语言版本请使用个人工作室入口；旧 PoC 入口仍使用固定基础镜像。');
    if (modelConnectionId) compatibleConnection(agent, this.connections.reference(modelConnectionId));
    if (agent !== 'codex' && !this.config.personal) throw new HttpError(400, '可替换编码工具目前需要个人工作室容器模式。');
    return { name: input.name.trim(), allowedUsers: [...new Set(input.allowedUsers)], repositories, modelConnectionId, runtimes, agent };
  }

  async setModelConnection(projectId, input) {
    const project = this.state.projects.find(item => item.id === projectId);
    if (!project) throw new HttpError(404, '项目不存在');
    if (!input || (input.modelConnectionId !== null && typeof input.modelConnectionId !== 'string')) throw new HttpError(400, '请选择模型连接');
    if (this.config.personal && !input.modelConnectionId) throw new HttpError(400, '个人工作室需要选择已保存的模型连接。');
    if (!input.modelConnectionId) compatibleConnection(project.agent, null);
    if ((project.modelConnectionId || null) !== input.previousId) throw new HttpError(409, '项目连接已被更新，请重新打开');
    if (input.modelConnectionId) compatibleConnection(project.agent, this.connections.reference(input.modelConnectionId));
    const previousId = project.modelConnectionId;
    const previousRevision = project.revision;
    project.modelConnectionId = input.modelConnectionId;
    project.revision = (project.revision || 1) + 1;
    try { await this.persist(); } catch (error) { project.modelConnectionId = previousId; project.revision = previousRevision; throw error; }
    this.codex?.invalidate(projectId);
    return project;
  }

  async createProject(input, { background = false } = {}) {
    if (this.maintenance) throw new HttpError(409, '正在备份或维护，请稍后创建项目。');
    const project = { ...this.validateProject(input), id: identifier('prj'), createdAt: now() };
    const workspace = { id: identifier('ws'), projectId: project.id, status: 'provisioning', createdAt: now() };
    workspace.container = `devport-${workspace.id}`;
    project.workspaceId = workspace.id;
    this.state.projects.push(project);
    this.state.workspaces.push(workspace);
    await this.persist();
    const provisioning = this.provisionProject(workspace, project);
    this.provisions.add(provisioning);
    provisioning.then(() => this.provisions.delete(provisioning), () => this.provisions.delete(provisioning));
    if (!background) await provisioning;
    else provisioning.catch(error => console.error(this.clean(error.message)));
    return { project, workspace };
  }

  async provisionProject(workspace, project) {
    try {
      await this.runtime.provision(workspace, project);
      if (this.personal) this.personal.ready(workspace);
      else workspace.status = workspace.plan?.length ? 'awaiting_setup' : 'ready';
    } catch (error) {
      workspace.status = 'failed';
      workspace.error = this.clean(error.message);
    }
    await this.persist();
  }

  attachmentPath(workspace, attachment) {
    const filename = this.attachmentFilename(attachment);
    if (this.config.mode === 'docker') return `/workspace/attachments/${filename}`;
    return join(this.runtime.root(workspace), 'files', 'attachments', filename);
  }

  hostAttachmentPath(workspace, attachment) {
    return join(this.runtime.root(workspace), 'files', 'attachments', this.attachmentFilename(attachment));
  }

  attachmentFilename(attachment) {
    if (!attachmentIdPattern.test(attachment?.id || '')) throw new HttpError(400, '附件标识无效。');
    if (attachment.type === 'file') {
      const extension = attachment.extension || mediaTypeExtensions.get(attachment.mediaType) || safeExtension(attachment.name);
      if (!/^\.[a-z0-9]{1,10}$/.test(extension)) throw new HttpError(400, '附件扩展名无效。');
      return `${attachment.id}${extension}`;
    }
    const extension = imageAttachments.get(attachment.mediaType);
    if (!extension) throw new HttpError(400, '图片附件类型无效。');
    return `${attachment.id}.${extension}`;
  }

  async saveAttachment(workspace, input) {
    const prepared = prepareAttachment(input);
    const directory = join(this.runtime.root(workspace), 'files', 'attachments');
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeFile(join(directory, prepared.filename), prepared.data, { mode: 0o600, flag: 'wx' });
    return prepared.attachment;
  }

  async readTaskAttachment(task, attachmentId) {
    const workspace = this.state.workspaces.find(item => item.id === task.workspaceId);
    if (!workspace) throw new HttpError(404, '工作区不存在。');
    const attachment = (task.attachments || []).find(item => ['image', 'file'].includes(item.type) && item.id === attachmentId);
    if (!attachment) throw new HttpError(404, '附件不存在。');
    const data = await readFile(this.hostAttachmentPath(workspace, attachment));
    return { data, mediaType: attachment.mediaType, name: attachment.name, type: attachment.type };
  }

  async normalizeAttachments(input, workspace) {
    if (input === undefined || input === null) return [];
    if (!Array.isArray(input) || input.length > 20) throw new HttpError(400, '附件最多 20 项。');
    const cwd = this.runtime.cwd(workspace);
    const attachments = [];
    for (const value of input) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, '附件格式无效。');
      if (value.type === 'image' || value.type === 'file') {
        const id = typeof value.id === 'string' ? value.id.trim() : '';
        const mediaType = typeof value.mediaType === 'string' ? value.mediaType.trim().toLowerCase() : '';
        if (!attachmentIdPattern.test(id)) throw new HttpError(400, '附件标识无效。');
        if (value.type === 'image' && !imageAttachments.has(mediaType)) throw new HttpError(400, '图片附件无效。');
        const attachment = {
          type: value.type, id, mediaType,
          name: attachmentName(value.name, value.type === 'image' ? '图片' : '附件'),
          ...(value.type === 'file' ? { extension: safeExtension(value.name, mediaTypeExtensions.get(mediaType) || '.bin') } : {}),
        };
        const location = this.hostAttachmentPath(workspace, attachment);
        const metadata = await lstat(location).catch(() => null);
        if (!metadata?.isFile()) throw new HttpError(400, '附件已失效，请重新上传。');
        attachments.push(attachment);
      } else if (value.type === 'mention') {
        const raw = typeof value.path === 'string' ? value.path.trim() : '';
        if (!raw || raw.length > 2000 || raw.includes('\0')) throw new HttpError(400, '文件引用路径无效。');
        const absolute = isAbsolute(raw) ? resolve(raw) : resolve(cwd, raw);
        if (!pathInside(cwd, absolute)) throw new HttpError(400, '只能引用当前工作区中的文件。');
        const relativePath = relative(cwd, absolute).split(sep).join('/');
        const metadata = await lstat(absolute).catch(() => null);
        if (!metadata || (!metadata.isFile() && !metadata.isDirectory())) throw new HttpError(400, '引用的文件或文件夹不存在。');
        attachments.push({ type: 'mention', path: relativePath || '.', name: attachmentName(value.name, relativePath || '工作区') });
      } else throw new HttpError(400, '不支持的附件类型。');
    }
    return attachments;
  }

  async normalizeParts(input, workspace) {
    if (!Array.isArray(input) || !input.length || input.length > 40) throw new HttpError(400, '消息部件需要 1–40 项。');
    const validated = [];
    let text = '';
    let attachmentCount = 0;
    let attachmentBytes = 0;
    for (const value of input) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, '消息部件格式无效。');
      if (value.type === 'text') {
        if (typeof value.text !== 'string') throw new HttpError(400, '文本部件无效。');
        text += value.text;
        if (text.length > 16000) throw new HttpError(400, '消息内容过长。');
        validated.push({ type: 'text', text: this.clean(value.text) });
      } else if (value.type === 'image' || value.type === 'file') {
        attachmentCount += 1;
        if (attachmentCount > 20) throw new HttpError(400, '附件最多 20 项。');
        const data = value.data ? Buffer.from(value.data) : Buffer.from(value.dataBase64 || '', 'base64');
        attachmentBytes += data.length;
        if (attachmentBytes > attachmentBatchMaximum) throw new HttpError(413, '单条消息的附件总大小不能超过 100 MiB。');
        validated.push({ type: 'attachment', prepared: prepareAttachment({
          name: value.name, mediaType: value.mediaType,
          data,
        }) });
      } else throw new HttpError(400, '不支持的消息部件。');
    }
    const attachments = [];
    const parts = [];
    const written = [];
    try {
      for (const value of validated) {
        if (value.type === 'text') { parts.push({ type: 'text', text: value.text }); continue; }
        const directory = join(this.runtime.root(workspace), 'files', 'attachments');
        await mkdir(directory, { recursive: true, mode: 0o700 });
        const location = join(directory, value.prepared.filename);
        await writeFile(location, value.prepared.data, { mode: 0o600, flag: 'wx' });
        written.push(location);
        attachments.push(value.prepared.attachment);
        parts.push({ type: value.prepared.attachment.type, id: value.prepared.attachment.id });
      }
    } catch (error) {
      await Promise.allSettled(written.map(location => unlink(location)));
      throw error;
    }
    return { text, attachments, parts };
  }

  async receive(input, source = 'console', delivery = {}) {
    if (this.maintenance) throw new HttpError(409, '正在备份或维护，请稍后发送任务。');
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new HttpError(400, '消息必须是对象');
    const { messageId, userId, projectId, conversationId } = input;
    const text = input.parts === undefined ? input.text : '';
    if (![messageId, userId, projectId, conversationId].every(value => typeof value === 'string' && value.trim())) throw new HttpError(400, '消息字段缺失');
    if (typeof text !== 'string') throw new HttpError(400, '消息内容无效');
    if (text.length > 16000 || messageId.length > 200 || conversationId.length > 200 || userId.length > 128) throw new HttpError(400, '消息过长');
    if (input.collaborationMode !== undefined && input.collaborationMode !== null && !['plan', 'default'].includes(input.collaborationMode)) throw new HttpError(400, '协作模式无效。');
    const project = this.projectFor(projectId, userId);
    if (project.archived) throw new HttpError(409, '项目已归档，请先恢复。');
    const duplicate = this.state.messages.find(item => item.source === source && item.messageId === messageId && item.userId === userId);
    if (duplicate) return { task: this.state.tasks.find(item => item.id === duplicate.taskId), duplicate: true };
    const workspace = this.state.workspaces.find(item => item.id === project.workspaceId);
    if (workspace.status !== 'ready') throw new HttpError(409, '工作区尚未就绪');
    if (workspace.setupStatus === 'running') throw new HttpError(409, '正在准备工具或依赖，请稍后发送任务。');
    if (input.parts !== undefined && input.attachments !== undefined) throw new HttpError(400, '消息部件与附件不能同时提供。');
    const normalizedParts = input.parts === undefined ? null : await this.normalizeParts(input.parts, workspace);
    const attachments = normalizedParts?.attachments || await this.normalizeAttachments(input.attachments, workspace);
    const content = normalizedParts?.text ?? text;
    if (!content.trim() && !attachments.length) throw new HttpError(400, '消息内容为空');
    if ((project.agent || 'codex') !== 'codex' && attachments.length) throw new HttpError(400, '当前编码工具尚不支持消息附件。');
    let conversation = this.state.conversations.find(item => item.projectId === projectId && item.userId === userId && item.externalId === conversationId && item.source === source);
    if (!conversation) {
      conversation = { id: identifier('conv'), projectId, userId, externalId: conversationId, source, threadId: null };
      this.state.conversations.push(conversation);
    }
    if (conversation.archived) throw new HttpError(409, '对话已归档，请先在对话选项中恢复。');
    const modelConnection = this.connections?.reference(project.modelConnectionId) || null;
    compatibleConnection(project.agent, modelConnection);
    const task = { id: identifier('task'), projectId, workspaceId: workspace.id, conversationId: conversation.id, userId, source, text: this.clean(content).slice(0, 16000), modelConnection, codexOptions: normalizeCodexOptions(input.codex), status: 'queued', createdAt: now(), events: [], repositories: [], summary: '', transcriptVersion: 1, transcriptRevision: 0, items: [], executionMode: this.config.mode, phase: 'queued' };
    if (attachments.length) task.attachments = attachments;
    if (normalizedParts) task.messageParts = normalizedParts.parts;
    if (input.collaborationMode === 'plan') task.collaborationMode = 'plan';
    task.agent = project.agent || 'codex';
    task.agentVersion = agentVersion(task.agent);
    if (delivery.recipient) task.deliveryRecipient = delivery.recipient;
    if (delivery.channelId || delivery.recipient) task.channel = {
      provider: source, id: delivery.channelId || null, recipient: delivery.recipient || null,
      ...(delivery.senderId ? { senderId: delivery.senderId } : {}),
      ...(delivery.group === true ? { group: true } : {}),
    };
    if (source === 'wecom' && delivery.channelId) task.wecomChannelId = delivery.channelId;
    this.state.tasks.push(task);
    this.state.messages.push({ messageId, userId, source, taskId: task.id });
    await this.persist();
    this.publish(task);
    this.enqueue(task);
    return { task, duplicate: false };
  }

  enqueue(task) {
    const queued = (this.config.personal ? this.executionTail : this.queues.get(task.workspaceId) || Promise.resolve()).then(() => this.runTask(task));
    const guarded = queued.catch(error => { console.error(this.clean(error.message)); });
    if (this.config.personal) this.executionTail = guarded;
    this.queues.set(task.workspaceId, guarded);
    guarded.finally(() => { if (this.queues.get(task.workspaceId) === guarded) this.queues.delete(task.workspaceId); });
  }

  async review(baseTask, targetInput) {
    const project = this.state.projects.find(item => item.id === baseTask.projectId);
    if (!project) throw new HttpError(404, '项目不存在');
    const workspace = this.state.workspaces.find(item => item.id === baseTask.workspaceId);
    if (!workspace || workspace.status !== 'ready') throw new HttpError(409, '工作区尚未就绪。');
    if ((baseTask.agent || 'codex') !== 'codex') throw new HttpError(400, '代码审查由 Codex App Server 提供。');
    const conversation = this.state.conversations.find(item => item.id === baseTask.conversationId);
    if (conversation?.archived) throw new HttpError(409, '对话已归档，请先在对话选项中恢复。');
    const target = normalizeReviewTarget(targetInput);
    const task = {
      id: identifier('task'), projectId: baseTask.projectId, workspaceId: baseTask.workspaceId,
      conversationId: baseTask.conversationId, userId: baseTask.userId, source: baseTask.source,
      text: this.clean(reviewLabel(target)), modelConnection: baseTask.modelConnection,
      codexOptions: baseTask.codexOptions || null, operation: 'review', reviewTarget: target,
      status: 'queued', createdAt: now(), events: [], repositories: [], summary: '',
      transcriptVersion: 1, transcriptRevision: 0, items: [], executionMode: this.config.mode, phase: 'queued',
    };
    task.agent = baseTask.agent || 'codex';
    task.agentVersion = baseTask.agentVersion || agentVersion(task.agent);
    if (baseTask.channel) task.channel = structuredClone(baseTask.channel);
    if (baseTask.deliveryRecipient) task.deliveryRecipient = baseTask.deliveryRecipient;
    if (baseTask.wecomChannelId) task.wecomChannelId = baseTask.wecomChannelId;
    this.state.tasks.push(task);
    await this.persist();
    this.publish(task);
    this.enqueue(task);
    return task;
  }

  async startQueuedSubmission(baseTask, threadId, submission) {
    const project = this.state.projects.find(item => item.id === baseTask.projectId);
    if (!project) throw new HttpError(404, '项目不存在');
    const workspace = this.state.workspaces.find(item => item.id === baseTask.workspaceId);
    if (!workspace || workspace.status !== 'ready') throw new HttpError(409, '工作区尚未就绪。');
    if ((baseTask.agent || 'codex') !== 'codex') throw new HttpError(400, '待发送消息由 Codex 提供。');
    const conversation = this.state.conversations.find(item => item.id === baseTask.conversationId);
    if (!conversation || conversation.threadId !== threadId) throw new HttpError(409, '对话状态已变化，请刷新后重试。');
    if (conversation.archived) throw new HttpError(409, '对话已归档，请先在对话选项中恢复。');
    if ((conversation.connectionVersion || 'legacy') !== this.connectionVersion(baseTask) || (conversation.agentVersion || agentVersion('codex')) !== (baseTask.agentVersion || agentVersion('codex'))) throw new HttpError(409, '模型连接或编码工具已变化，不能启动旧队列中的消息。');
    if (this.state.tasks.some(item => item.threadId === threadId && activeStatuses.includes(item.status))) throw new HttpError(409, '当前对话仍在执行，请先停止或等待本轮结束。');
    if (!submission?.id || typeof submission.id !== 'string' || typeof submission.text !== 'string' || !submission.text.trim()) throw new HttpError(400, '待发送消息无效。');
    const task = {
      id: identifier('task'), projectId: baseTask.projectId, workspaceId: baseTask.workspaceId,
      conversationId: baseTask.conversationId, threadId, userId: baseTask.userId, source: baseTask.source,
      text: this.clean(submission.text.trim()).slice(0, 16000), modelConnection: baseTask.modelConnection,
      codexOptions: baseTask.codexOptions || null, operation: 'queue', queuedSubmissionId: submission.id,
      status: 'queued', createdAt: now(), events: [], repositories: [], summary: '',
      transcriptVersion: 1, transcriptRevision: 0, items: [], executionMode: this.config.mode, phase: 'queued',
    };
    task.agent = baseTask.agent || 'codex';
    task.agentVersion = baseTask.agentVersion || agentVersion(task.agent);
    if (baseTask.channel) task.channel = structuredClone(baseTask.channel);
    if (baseTask.deliveryRecipient) task.deliveryRecipient = baseTask.deliveryRecipient;
    if (baseTask.wecomChannelId) task.wecomChannelId = baseTask.wecomChannelId;
    this.state.tasks.push(task);
    await this.persist();
    this.publish(task);
    this.enqueue(task);
    return task;
  }

  async steer(task, value) {
    if (!activeStatuses.includes(task.status) || task.status !== 'running') throw new HttpError(409, '当前任务没有可追加指令的运行中轮次。');
    if ((task.agent || 'codex') !== 'codex') throw new HttpError(400, '运行中追加指令仅支持 Codex。');
    if (typeof value !== 'string' || !value.trim() || value.length > 16000) throw new HttpError(400, '追加指令不能为空或过长。');
    const client = this.clients.get(task.id);
    if (!client || !task.threadId || !task.turnId) throw new HttpError(409, 'Codex 轮次尚未开始，请稍后再试。');
    const content = this.clean(value.trim());
    await client.request('turn/steer', { threadId: task.threadId, turnId: task.turnId, expectedTurnId: task.turnId, input: [{ type: 'text', text: content, text_elements: [] }] });
    this.log(task, 'status', '已向运行中的 Codex 轮次追加指令');
    await this.persist();
    this.publish(task);
    return { task };
  }

  async waitForInteraction(task, client, request, respond) {
    if (!['running', 'waiting_approval'].includes(task.status)) { client.respond(request.id, respond('decline')); return; }
    const approval = { id: identifier('approval'), taskId: task.id, userId: task.userId, projectId: task.projectId, kind: request.method, details: JSON.parse(this.clean(JSON.stringify(request.params))), status: 'pending', createdAt: now(), expiresAt: new Date(Date.now() + this.config.approvalTimeout).toISOString() };
    this.state.approvals.push(approval);
    task.status = 'waiting_approval';
    this.log(task, 'approval', `等待审批 ${approval.id}`);
    const finish = async (decision, payload = {}) => {
      clearTimeout(timer);
      this.approvalWaiters.delete(approval.id);
      client.respond(request.id, respond(decision, payload));
      if (task.status === 'waiting_approval') task.status = this.state.approvals.some(item => item.taskId === task.id && item.status === 'pending') ? 'waiting_approval' : 'running';
      await this.persist();
      this.publish(task);
    };
    const timer = setTimeout(() => {
      approval.status = 'expired';
      finish('decline').catch(error => console.error(this.clean(error.message)));
    }, this.config.approvalTimeout);
    this.approvalWaiters.set(approval.id, { finish, timer });
    await this.persist();
    this.publish(task);
  }

  requestApproval(task, client, request) {
    return this.waitForInteraction(task, client, request, (decision, payload) => {
      const accepted = decision === 'accept' || decision === 'acceptForSession';
      if (request.method === 'item/permissions/requestApproval') return { permissions: accepted ? request.params.permissions || {} : {}, scope: decision === 'acceptForSession' ? 'session' : 'turn' };
      if (request.method === 'mcpServer/elicitation/request') {
        const action = accepted ? 'accept' : decision === 'cancel' ? 'cancel' : 'decline';
        return { action, content: action === 'accept' ? payload.content ?? null : null, _meta: null };
      }
      if (request.method === 'applyPatchApproval' || request.method === 'execCommandApproval') {
        if (decision === 'accept') return { decision: 'approved' };
        if (decision === 'acceptForSession') return { decision: 'approved_for_session' };
        if (decision === 'cancel') return { decision: 'abort' };
        return { decision: { denied: { rejection: '用户拒绝了此操作' } } };
      }
      return { decision };
    });
  }

  requestUserInput(task, client, request) {
    return this.waitForInteraction(task, client, request, (decision, payload) => {
      if (decision !== 'submit') return { answers: {} };
      const values = payload.answers && typeof payload.answers === 'object' && !Array.isArray(payload.answers) ? payload.answers : {};
      return { answers: Object.fromEntries(Object.entries(values).map(([id, answers]) => [id, { answers }])) };
    });
  }

  async decide(approvalId, decision, userId, payload = {}) {
    const approval = this.state.approvals.find(item => item.id === approvalId);
    if (!approval) throw new HttpError(404, '审批不存在');
    if (userId) {
      this.projectFor(approval.projectId, userId);
      if (approval.userId !== userId) throw new HttpError(403, '只有任务发起人可以审批');
    }
    const waiter = this.approvalWaiters.get(approvalId);
    if (approval.status !== 'pending' || !waiter || Date.now() >= Date.parse(approval.expiresAt)) throw new HttpError(409, '审批已处理或失效');
    if (approval.kind === 'item/tool/requestUserInput') {
      const questions = approval.details?.questions || [];
      if (decision === 'decline') {
        approval.status = 'declined';
        approval.decision = decision;
        approval.decidedAt = now();
        await waiter.finish(decision, { answers: {} });
        return approval;
      }
      if (decision !== 'submit') throw new HttpError(400, '请提交问题答案，或跳过本次提问。');
      const answers = payload.answers;
      if (!answers || typeof answers !== 'object' || Array.isArray(answers)) throw new HttpError(400, '答案必须是问题 ID 到答案数组的映射。');
      for (const question of questions) {
        const value = answers[question.id];
        if (!Array.isArray(value) || value.some(answer => typeof answer !== 'string' || answer.length > 4000)) throw new HttpError(400, `请回答问题：${question.question}`);
        if (!value.length) throw new HttpError(400, `请回答问题：${question.question}`);
        if (!question.isOther && Array.isArray(question.options) && question.options.some(option => !value.includes(option.label))) throw new HttpError(400, `答案不在可选项中：${question.question}`);
      }
      payload = { answers: Object.fromEntries(questions.map(question => [question.id, answers[question.id]])) };
    } else {
      if (!['accept', 'acceptForSession', 'decline', 'cancel'].includes(decision)) throw new HttpError(400, '不支持的审批决定。');
      if (approval.kind === 'mcpServer/elicitation/request' && decision === 'accept') {
        if (payload.content !== undefined && (payload.content === null || typeof payload.content !== 'object' || JSON.stringify(payload.content).length > 65536)) throw new HttpError(400, 'MCP 交互内容必须是 64 KiB 以内的 JSON 对象。');
        payload = { content: payload.content ?? null };
      }
    }
    approval.status = decision === 'cancel' ? 'cancelled' : decision === 'decline' ? 'declined' : 'accepted';
    approval.decision = decision;
    approval.decidedAt = now();
    await waiter.finish(decision, payload);
    return approval;
  }

  async runTask(task) {
    if (task.status !== 'queued') return;
    const workspace = this.state.workspaces.find(item => item.id === task.workspaceId);
    const project = this.state.projects.find(item => item.id === task.projectId);
    const conversation = this.state.conversations.find(item => item.id === task.conversationId);
    const controller = new AbortController();
    this.controllers.set(task.id, controller);
    const timer = setTimeout(() => controller.abort(new Error('任务达到执行时限')), this.config.taskTimeout);
    let client;
    const transcript = new TranscriptCapture(task, { clean: value => this.clean(value), secrets: () => this.streamingSecrets(), changed: () => this.emit('change') });
    let savedRevision = 0;
    let saving = false;
    const checkpoint = setInterval(async () => {
      if (saving || savedRevision === task.transcriptRevision) return;
      saving = true;
      savedRevision = task.transcriptRevision;
      try { await this.persist(); } catch (error) { controller.abort(error); }
      finally { saving = false; }
    }, 1500);
    task.status = 'running';
    task.phase = 'agent';
    task.startedAt = now();
    this.log(task, 'status', `执行模式：${this.config.mode}`);
    try {
      await this.persist();
      this.publish(task);
      if (workspace.status !== 'ready') throw new Error('工作区不可用，请检查或重建环境');
      await this.runtime.syncGitCredentials?.(workspace, project);
      const executionConfig = task.modelConnection ? this.connections.resolve(task.modelConnection) : this.config;
      const connectionVersion = this.connectionVersion(task);
      client = createAgentClient(this.runtime, workspace, executionConfig, task.agent);
      this.clients.set(task.id, client);
      controller.signal.addEventListener('abort', () => {
        if (task.threadId && task.turnId && !client.closed) client.request('turn/interrupt', { threadId: task.threadId, turnId: task.turnId }, 1000).catch(() => {}).finally(() => client.close());
        else client.close();
      }, { once: true });
      await client.start();
      if (controller.signal.aborted) throw controller.signal.reason;
      const cwd = this.runtime.cwd(workspace);
      const selectedModel = task.codexOptions?.model || executionConfig.model;
      const selectedEffort = task.codexOptions?.effort || this.config.effort;
      const options = { cwd, approvalPolicy: 'on-request', approvalsReviewer: 'user', sandbox: 'workspace-write', ...(selectedModel ? { model: selectedModel } : {}) };
      const resuming = Boolean(conversation.threadId) && (conversation.connectionVersion || 'legacy') === connectionVersion && (conversation.agentVersion || agentVersion('codex')) === (task.agentVersion || agentVersion('codex'));
      if (conversation.threadId && !resuming) this.log(task, 'status', '编码工具或模型连接已变更：开启新对话，保留工作区代码。');
      const response = resuming
        ? await client.request('thread/resume', { ...options, developerInstructions: codexDeveloperInstructions, threadId: conversation.threadId })
        : await client.request('thread/start', { ...options, developerInstructions: codexDeveloperInstructions });
      conversation.threadId = response.thread.id;
      conversation.connectionVersion = connectionVersion;
      conversation.agentVersion = task.agentVersion || agentVersion('codex');
      if (!resuming) {
        delete conversation.threadDeletedAt;
        delete conversation.threadName;
        delete conversation.forkedFromThreadId;
      }
      task.threadId = response.thread.id;
      task.resumed = resuming;
      await this.persist();
      let finishTurn;
      let failTurn;
      const completion = new Promise((resolve, reject) => { finishTurn = resolve; failTurn = reject; });
      completion.catch(() => {});
      client.on('failure', failTurn);
      client.on('request', request => {
        if (['item/commandExecution/requestApproval', 'item/fileChange/requestApproval', 'item/permissions/requestApproval', 'mcpServer/elicitation/request', 'agent/tool/requestApproval', 'applyPatchApproval', 'execCommandApproval'].includes(request.method)) {
          this.requestApproval(task, client, request).catch(failTurn);
        } else if (request.method === 'item/tool/requestUserInput') {
          this.requestUserInput(task, client, request).catch(failTurn);
        } else if (request.method === 'currentTime/read') {
          client.respond(request.id, { currentTimeAt: Math.floor(Date.now() / 1000) });
        } else if (request.method === 'item/tool/call') {
          client.respond(request.id, { contentItems: [{ type: 'inputText', text: 'DevPort 尚未注册此客户端工具。' }], success: false });
        } else if (['account/chatgptAuthTokens/refresh', 'attestation/generate'].includes(request.method)) {
          transcript.notice('warning', request.method, '此 Codex 请求需要官方客户端身份，DevPort 不会伪造凭证。');
          client.rejectRequest(request.id, 'DevPort 不提供官方客户端身份或凭证刷新');
        } else client.rejectRequest(request.id, `DevPort 尚未实现 ${request.method}`);
      });
      client.on('notification', notification => {
        const { method, params = {} } = notification;
        if (params.threadId && params.threadId !== task.threadId) return;
        if (task.turnId && (params.turnId || params.turn?.id) && (params.turnId || params.turn?.id) !== task.turnId) return;
        transcript.accept(method, params);
        if (method === 'turn/completed') finishTurn(params.turn);
      });
      const sandboxPolicy = this.config.mode === 'docker'
        ? { type: 'externalSandbox', networkAccess: 'enabled' }
        : { type: 'workspaceWrite', writableRoots: [cwd], networkAccess: false };
      const turnInput = [];
      if (Array.isArray(task.messageParts)) {
        for (const part of task.messageParts) {
          if (part.type === 'text') {
            if (part.text) turnInput.push({ type: 'text', text: part.text, text_elements: [] });
            continue;
          }
          const attachment = (task.attachments || []).find(item => item.id === part.id);
          if (!attachment) throw new Error('消息附件已失效。');
          if (attachment.type === 'image') turnInput.push({ type: 'localImage', path: this.attachmentPath(workspace, attachment) });
          else if (attachment.type === 'file') turnInput.push({ type: 'mention', name: attachment.name, path: this.attachmentPath(workspace, attachment) });
        }
      } else {
        if (task.text) turnInput.push({ type: 'text', text: task.text, text_elements: [] });
        for (const attachment of task.attachments || []) {
          if (attachment.type === 'image') turnInput.push({ type: 'localImage', path: this.attachmentPath(workspace, attachment) });
          else if (attachment.type === 'file') turnInput.push({ type: 'mention', name: attachment.name, path: this.attachmentPath(workspace, attachment) });
          else if (attachment.type === 'mention') turnInput.push({ type: 'mention', name: attachment.name, path: resolve(cwd, attachment.path) });
        }
      }
      if (!turnInput.length) throw new Error('消息没有可发送的内容。');
      let collaborationMode;
      if (task.collaborationMode === 'plan') {
        let planModel = selectedModel;
        let planEffort = selectedEffort;
        if (!planModel) {
          const modes = await client.request('collaborationMode/list', {});
          const preset = (modes.data || []).find(item => item.mode === 'plan');
          planModel = preset?.model || '';
          planEffort = planEffort || preset?.reasoning_effort || null;
        }
        if (!planModel) throw new Error('计划模式需要可用的模型；请先选择模型连接或单轮模型。');
        collaborationMode = { mode: 'plan', settings: { model: planModel, reasoning_effort: planEffort || null } };
      }
      const turn = task.operation === 'review'
        ? await client.request('review/start', { threadId: task.threadId, target: task.reviewTarget, delivery: 'inline' })
        : task.operation === 'queue'
          ? await client.request('thread/queue/start', { threadId: task.threadId, queuedSubmissionId: task.queuedSubmissionId })
          : await client.request('turn/start', { threadId: task.threadId, input: turnInput, cwd, sandboxPolicy, ...(collaborationMode ? { collaborationMode } : { ...(selectedModel ? { model: selectedModel } : {}), ...(selectedEffort ? { effort: selectedEffort } : {}) }) });
      task.turnId = turn.turn.id;
      this.log(task, 'status', `${codingAgent(task.agent).name} turn ${task.turnId}`);
      await this.persist();
      const completed = await completion;
      if (completed.status !== 'completed') throw new Error(completed.error?.message || `编码工具返回 ${completed.status}`);
      transcript.close('incomplete');
      task.status = 'completed';
    } catch (error) {
      task.status = controller.signal.aborted ? (task.cancelRequested ? 'cancelled' : 'timed_out') : 'failed';
      task.error = this.clean(controller.signal.aborted ? controller.signal.reason?.message || '已取消' : error.message);
      this.log(task, 'error', task.error);
      if (this.config.mode === 'docker') {
        client?.close();
        try { await this.runtime.resetExecution(workspace); } catch (resetError) {
          workspace.status = 'failed';
          workspace.error = this.clean(resetError.message);
          this.log(task, 'error', `无法终止容器残留进程：${workspace.error}`);
        }
      }
    } finally {
      clearTimeout(timer);
      clearInterval(checkpoint);
      transcript.close('interrupted');
      task.phase = 'finished';
      for (const approval of this.state.approvals.filter(item => item.taskId === task.id && item.status === 'pending')) {
        approval.status = 'expired';
        const waiter = this.approvalWaiters.get(approval.id);
        if (waiter) clearTimeout(waiter.timer);
        this.approvalWaiters.delete(approval.id);
      }
      client?.close();
      this.clients.delete(task.id);
      this.controllers.delete(task.id);
      task.finishedAt = now();
      await this.persist();
      this.publish(task);
    }
  }

  async cancel(taskId) {
    const task = this.state.tasks.find(item => item.id === taskId);
    if (!task) throw new HttpError(404, '任务不存在');
    if (!activeStatuses.includes(task.status)) throw new HttpError(409, '任务已结束');
    task.cancelRequested = true;
    const controller = this.controllers.get(taskId);
    if (controller) { task.status = 'cancelling'; controller.abort(new Error('用户取消任务')); }
    else { task.status = 'cancelled'; task.finishedAt = now(); }
    await this.persist();
    return task;
  }

  async shutdown() {
    await Promise.allSettled(this.provisions);
    for (const taskId of this.controllers.keys()) await this.cancel(taskId);
    for (const task of this.state.tasks.filter(item => item.status === 'queued')) await this.cancel(task.id);
    await Promise.all(this.queues.values());
    await this.persist();
  }
}
