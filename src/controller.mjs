import { createHash, randomUUID } from 'node:crypto';
import { HttpError } from './platform.mjs';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export class DevelopmentController {
  constructor(platform) { this.platform = platform; }

  context(access) {
    if (!access || !/^[a-z][a-z0-9_-]{0,31}$/.test(access.source || '') || typeof access.userId !== 'string' || !access.userId || access.userId.length > 128) throw new HttpError(403, '接入身份无效。');
    if (access.administrator && access.source !== 'console') throw new HttpError(403, '消息渠道不能声明管理员权限。');
    if (access.channelId && ![access.projectId, access.channelId, access.recipient].every(value => typeof value === 'string' && value.length > 0 && value.length <= 200)) throw new HttpError(403, '渠道归属不完整。');
    if ([access.senderId, access.externalUserId, access.chatId].some(value => value !== undefined && (typeof value !== 'string' || !value || value.length > 200))) throw new HttpError(403, '接入发送者身份无效。');
    return access;
  }

  project(access, projectId) {
    this.context(access);
    if (access.projectId && access.projectId !== projectId) throw new HttpError(403, '此接入不能操作其他项目。');
    return this.platform.projectFor(projectId, access.userId);
  }

  projects(access) {
    this.context(access);
    return this.platform.state.projects.filter(project => !project.archived && project.allowedUsers.includes(access.userId) && (!access.projectId || project.id === access.projectId));
  }

  owns(access, task) {
    this.context(access);
    if (access.administrator) return true;
    if (task.userId !== access.userId || task.source !== access.source || access.projectId && task.projectId !== access.projectId) return false;
    const channel = task.channel || { id: task.wecomChannelId, recipient: task.deliveryRecipient };
    if (!access.channelId) return !channel.id;
    if (channel.id !== access.channelId || channel.recipient !== access.recipient) return false;
    if (access.senderId && channel.senderId && channel.senderId !== access.senderId) return false;
    return true;
  }

  tasks(access) {
    this.context(access);
    const projects = access.administrator ? null : new Set(this.projects(access).map(project => project.id));
    return this.platform.state.tasks.filter(task => (!projects || projects.has(task.projectId)) && this.owns(access, task));
  }

  task(access, taskId) {
    this.context(access);
    const task = this.platform.state.tasks.find(item => item.id === taskId);
    if (!task) throw new HttpError(404, '任务不存在');
    if (!access.administrator) {
      this.project(access, task.projectId);
      if (!this.owns(access, task)) throw new HttpError(403, '只能查看或取消自己的任务，且必须来自当前渠道。');
    }
    return task;
  }

  pendingApprovals(access) {
    const tasks = new Set(this.tasks(access).map(task => task.id));
    return this.platform.state.approvals.filter(approval => approval.status === 'pending' && tasks.has(approval.taskId));
  }

  bindingFor(access, create = false) {
    this.context(access);
    if (!access.channelId) return null;
    this.project(access, access.projectId);
    const route = access.group === true
      ? [access.projectId, access.channelId, access.recipient, access.senderId || access.userId, true]
      : [access.projectId, access.channelId, access.recipient];
    const id = `${access.source}_${digest(route)}`;
    let binding = this.platform.state.bindings.find(item => item.id === id);
    if (!binding && !create) return null;
    if (!binding) {
      binding = { id, userId: access.userId, projectId: access.projectId, conversationId: randomUUID() };
      this.platform.state.bindings.push(binding);
    } else if (binding.userId !== access.userId) throw new HttpError(403, '渠道会话身份已变更，请重新绑定。');
    return binding;
  }

  async conversation(access, reset = false) {
    if (this.platform.maintenance) throw new HttpError(409, '工作室正在维护，请稍后重试。');
    const binding = this.bindingFor(access, true);
    if (!binding) throw new HttpError(400, '此接入没有项目会话路由。');
    if (reset) binding.conversationId = randomUUID();
    await this.platform.persist();
    return binding.conversationId;
  }

  async selectConversation(access, conversationId) {
    const binding = this.bindingFor(access, true);
    if (!binding) throw new HttpError(400, '此接入没有项目会话路由。');
    const conversation = this.platform.state.conversations.find(item => item.id === conversationId
      && item.projectId === access.projectId
      && item.userId === access.userId
      && item.source === access.source);
    if (!conversation) throw new HttpError(404, '对话不存在或不属于当前机器人。');
    binding.conversationId = conversation.externalId;
    await this.platform.persist();
    return conversation;
  }

  async submit(access, input) {
    this.context(access);
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new HttpError(400, '消息必须是对象');
    const projectId = access.projectId || input.projectId;
    this.project(access, input.projectId || projectId);
    if (typeof input.messageId !== 'string' || !input.messageId.trim() || input.messageId.length > 200) throw new HttpError(400, '消息 ID 无效。');
    if (input.parts !== undefined && input.attachments !== undefined) throw new HttpError(400, '消息部件与附件不能同时提供。');
    if (input.parts === undefined && (typeof input.text !== 'string' || input.text.length > 16000)) throw new HttpError(400, '消息内容过长。');
    if (input.parts !== undefined && (!Array.isArray(input.parts) || !input.parts.length)) throw new HttpError(400, '消息内容为空。');
    if (input.parts === undefined && !input.text.trim() && !(Array.isArray(input.attachments) && input.attachments.length)) throw new HttpError(400, '消息内容为空。');
    if (input.collaborationMode !== undefined && !['plan', 'default'].includes(input.collaborationMode)) throw new HttpError(400, '协作模式无效。');
    const route = JSON.stringify(access.group === true
      ? [projectId, access.channelId, access.recipient, access.senderId || access.userId, true]
      : [projectId, access.channelId, access.recipient]);
    const messageId = access.channelId ? `${access.source}_${digest([route, input.messageId])}` : input.messageId;
    const conversationId = access.channelId ? await this.conversation(access) : input.conversationId;
    return this.platform.receive({
      messageId, projectId, conversationId, text: input.text ?? '', userId: access.userId, codex: input.codex,
      parts: input.parts,
      attachments: input.attachments, collaborationMode: input.collaborationMode,
    }, access.source, {
      recipient: access.recipient, channelId: access.channelId,
      senderId: access.senderId, group: access.group === true,
    });
  }

  async uploadAttachment(access, projectId, input) {
    this.context(access);
    const project = this.platform.state.projects.find(item => item.id === projectId);
    if (!project) throw new HttpError(404, '项目不存在');
    if (!access.administrator) this.project(access, projectId);
    if ((project.agent || 'codex') !== 'codex') throw new HttpError(400, '消息附件仅支持 Codex。');
    const workspace = this.platform.state.workspaces.find(item => item.id === project.workspaceId);
    if (!workspace || workspace.status !== 'ready') throw new HttpError(409, '工作区尚未就绪。');
    return this.platform.saveAttachment(workspace, input);
  }

  attachment(access, taskId, attachmentId) {
    const task = this.task(access, taskId);
    return this.platform.readTaskAttachment(task, attachmentId);
  }

  workspaceFiles(access, projectId, input = {}) {
    this.context(access);
    const project = this.platform.state.projects.find(item => item.id === projectId);
    if (!project) throw new HttpError(404, '项目不存在');
    if (!access.administrator) this.project(access, projectId);
    return this.platform.codex.workspaceFiles(projectId, input);
  }

  workspaceFile(access, projectId, input = {}) {
    this.context(access);
    const project = this.platform.state.projects.find(item => item.id === projectId);
    if (!project) throw new HttpError(404, '项目不存在');
    if (!access.administrator) this.project(access, projectId);
    return this.platform.codex.readWorkspaceFile(projectId, input.path);
  }

  cancel(access, taskId) { return this.platform.cancel(this.task(access, taskId).id); }

  catalog(access, projectId) {
    this.context(access);
    const project = this.platform.state.projects.find(item => item.id === projectId);
    if (!project) throw new HttpError(404, '项目不存在');
    if (!access.administrator) this.project(access, projectId);
    return this.platform.codex.catalog(projectId);
  }

  searchThreads(access, projectId, input = {}) {
    this.context(access);
    const project = this.platform.state.projects.find(item => item.id === projectId);
    if (!project) throw new HttpError(404, '项目不存在');
    if (!access.administrator) this.project(access, projectId);
    return this.platform.codex.searchThreads(projectId, input);
  }

  thread(access, taskId, action, payload = {}) {
    const task = this.task(access, taskId);
    return this.platform.codex.threadAction(task, action, payload);
  }

  async conversationMeta(access, taskId, input = {}) {
    const task = this.task(access, taskId);
    const conversation = this.platform.state.conversations.find(item => item.id === task.conversationId);
    if (!conversation) throw new HttpError(404, '对话记录不存在');
    const action = input.action;
    if (!['pin', 'unpin', 'mark-read', 'mark-unread'].includes(action)) throw new HttpError(400, '不支持的对话设置操作。');
    if (action === 'pin' || action === 'unpin') conversation.pinned = action === 'pin';
    if (action === 'mark-read' || action === 'mark-unread') {
      conversation.unread = action === 'mark-unread';
      conversation.lastReadAt = new Date().toISOString();
    }
    await this.platform.persist();
    this.platform.emit('change');
    return {
      conversationId: conversation.id,
      pinned: conversation.pinned === true,
      unread: conversation.unread === true,
    };
  }

  steer(access, taskId, textValue) {
    const task = this.task(access, taskId);
    return this.platform.steer(task, textValue);
  }

  review(access, taskId, target) {
    const task = this.task(access, taskId);
    return this.platform.review(task, target);
  }

  decide(access, approvalId, decision, payload = {}) {
    this.context(access);
    const approval = this.platform.state.approvals.find(item => item.id === approvalId);
    if (!approval) throw new HttpError(404, '审批不存在');
    const task = this.platform.state.tasks.find(item => item.id === approval.taskId);
    if (!task || !this.owns(access, task)) throw new HttpError(403, '只有任务发起人可以审批，且必须来自当前渠道。');
    this.task(access, task.id);
    return this.platform.decide(approvalId, decision, access.administrator ? undefined : access.userId, payload);
  }
}
