import { createHash, randomUUID } from 'node:crypto';
import { WSClient } from '@wecom/aibot-node-sdk';
import { HttpError } from './platform.mjs';
import { wecomAccess } from './channels/wecom.mjs';
import { validWecomUserId } from './wecom-user-id.mjs';
import {
  activeByteLimit, streamByteLimit, splitByBytes, textHash, cleanText,
  finalReply, progressReply, formatStatus, formatApproval, formatTools, formatTool,
  formatDiff, formatPlan, formatLinks, formatUsage, formatGoal, formatQueue,
  formatThreads, formatModels, formatFiles, formatFile, formatStop, statusLabel,
} from './wecom-format.mjs';

const activeStatuses = new Set(['queued', 'running', 'waiting_approval', 'cancelling']);
const terminalStatuses = new Set(['completed', 'tests_failed', 'failed', 'cancelled', 'timed_out', 'interrupted']);
const streamInterval = 650;
const attachmentBatchMaximum = 100 * 1024 * 1024;
const approvalKinds = {
  approve: 'accept', session: 'acceptForSession', deny: 'decline',
};
const aliases = {
  '帮助': '/help', '项目': '/projects', '状态': '/status', '过程': '/process',
  '取消': '/stop', '停止': '/stop', '新对话': '/new', '批准': '/approve',
  '拒绝': '/deny', '继续': '/execute', '模型': '/models',
};

export const helpText = `直接发送开发任务；普通消息执行中会自动追加到当前轮次。

过程与结果
/status 当前状态、耗时和计划
/process 同 /status
/tools 最近工具调用
/tool <序号> 工具详情
/diff 本轮文件变更
/diff <路径> 单文件 Diff
/plan 当前计划
/links 本轮链接
/usage Token 用量
/stop 停止当前轮次
/approval 待确认事项
/approve [序号] 仅本次批准
/session [序号] 本会话允许
/deny [序号] 拒绝
/answer [序号] <答案> 回答 Codex 提问
/skip [序号] 跳过提问

对话
/new 新建对话
/threads [archived|all] 查看对话
/switch <序号> 切换对话
/search <关键词> 搜索对话
/rename <名称> 重命名
/fork 复制并切换对话
/archive 归档当前对话
/unarchive 恢复当前对话
/delete 删除 Codex 对话（需 /confirm）
/compact 压缩上下文
/undo 回退上一轮上下文
/pin /unpin 置顶或取消置顶
/read /unread 标记已读或未读

执行方式
/mode [plan|default] 查看或设置计划模式
/plan <任务> 仅在本次使用计划模式
/execute [补充要求] 按当前计划继续执行
/queue 查看待发送队列
/queue add <内容> 加入队列
/queue start <序号> 开始队列消息
/queue update <序号> <内容> 修改
/queue delete <序号> 删除
/queue clear 清空
/review 审查未提交变更
/review branch:<分支> 审查分支
/review commit:<SHA> 审查提交
/goal 查看目标
/goal set <目标> 设置目标
/goal pause|resume|block|complete 调整状态
/goal budget <Tokens> 设置预算
/goal clear 清除目标

模型与文件
/models 可用模型
/model <名称|default> 设置当前对话模型
/effort <强度|default> 设置推理强度
/files [目录] 浏览工作区
/file <路径> 查看文本文件

审批和任务只针对当前机器人、项目和已授权成员。企业微信项目可显式开启群聊；开启后群内成员无需绑定即可直接发送任务，单聊仍需绑定本人。微信公众号与微信 ClawBot 当前只支持单聊。群聊回复发送到群，审批仍只能由发起人操作。`;

export function splitCommand(value) {
  const original = String(value || '').trim();
  let commandText = original;
  while (true) {
    const next = commandText.replace(/^(?:<at\b[^>]*>[\s\S]*?<\/at>|@[^\s/@]+|＠[^\s/＠]+)[\s\u200b-\u200d\u2060\ufeff]+/u, '').trim();
    if (next === commandText) break;
    commandText = next;
  }
  if (aliases[commandText]) return { command: aliases[commandText], argument: '', text: original };
  if (!commandText.startsWith('/')) return { command: '', argument: '', text: original };
  const match = commandText.match(/^(\S+)(?:\s+([\s\S]*))?$/);
  return { command: (match?.[1] || '').toLowerCase(), argument: (match?.[2] || '').trim(), text: original };
}

function subcommand(value) {
  const match = String(value || '').trim().match(/^(\S+)(?:\s+([\s\S]*))?$/);
  return { action: (match?.[1] || '').toLowerCase(), value: (match?.[2] || '').trim() };
}

function receiptFailure(receipt) {
  if (receipt === undefined || receipt === null || receipt === 'skipped') return null;
  if (receipt.errcode !== undefined && receipt.errcode !== 0) return receipt;
  return null;
}

function conversationTitle(conversation, task) {
  const title = conversation?.threadName || task?.codex?.threadName || task?.text || '';
  return cleanText(title.split('\n').find(line => line.trim()) || '新对话', 500);
}

function textOf(parts) {
  return parts.filter(part => part.type === 'text').map(part => part.text).join('\n').trim();
}

function attachmentParts(parts) {
  return parts.filter(part => part.type === 'image' || part.type === 'file');
}

export function imageType(data) {
  if (data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) return ['image', 'image/png', 'png'];
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return ['image', 'image/jpeg', 'jpg'];
  if (data.subarray(0, 4).toString('ascii') === 'GIF8') return ['image', 'image/gif', 'gif'];
  if (data.subarray(0, 4).toString('ascii') === 'RIFF' && data.subarray(8, 12).toString('ascii') === 'WEBP') return ['image', 'image/webp', 'webp'];
  return null;
}

export function safeFilename(value, fallback) {
  const name = typeof value === 'string' ? value.replace(/[\x00-\x1f\x7f/\\]/g, '-').trim().slice(0, 180) : '';
  return name || fallback;
}

function wecomRoute(message) {
  const group = message?.chattype === 'group';
  const chatId = typeof message?.chatid === 'string' ? message.chatid.trim() : '';
  if (group && (!chatId || chatId.length > 200 || /[\x00-\x1f\x7f\s]/.test(chatId))) throw new HttpError(400, '仅支持包含有效群聊标识（chatid）的群聊消息。');
  return { group, chatId: group ? chatId : undefined, target: group ? chatId : message?.from?.userid };
}

function applyApprovalAnswer(questions, value) {
  const entries = String(value || '').split(/[;；]\s*/).filter(Boolean);
  const answers = {};
  for (const entry of entries) {
    const match = entry.match(/^(\d+)\s*[=:：]\s*([\s\S]+)$/);
    if (!match) throw new HttpError(400, questions.length === 1 ? '请直接填写答案。' : '多问题格式：1=答案；2=答案');
    const question = questions[Number(match[1]) - 1];
    if (!question) throw new HttpError(400, `问题序号无效：${match[1]}`);
    answers[question.id] = optionAnswer(question, match[2]);
  }
  return answers;
}

function optionAnswer(question, value) {
  const options = question.options || [];
  const textValue = String(value || '').trim();
  if (!textValue) throw new HttpError(400, `请回答问题：${question.question}`);
  if (!options.length) return [textValue];
  if (/^\d+$/.test(textValue)) {
    const option = options[Number(textValue) - 1];
    if (!option) throw new HttpError(400, `选项序号无效：${textValue}`);
    return [option.label];
  }
  const option = options.find(item => item.label === textValue);
  if (option) return [option.label];
  if (question.isOther) return [textValue];
  throw new HttpError(400, `请选择 ${options.map((item, index) => `${index + 1}. ${item.label}`).join(' / ')}`);
}

export class WecomGateway {
  constructor(client, platform, consoleUrl, scope) {
    if (platform.settings && !scope) throw new Error('个人机器人必须指定项目归属。');
    this.scope = scope;
    this.client = client;
    this.platform = platform;
    this.controller = platform.controller;
    this.consoleUrl = consoleUrl;
    this.notified = new Map();
    this.delivering = new Set();
    this.inflight = new Set();
    this.streams = new Map();
    this.confirmations = new Map();
    this.catalogCache = new Map();
    this.inbound = Promise.resolve();
    this.connectionStatus = 'connecting';
    if (!scope) platform.wecomGateway = this;
    this.changeListener = () => this.scheduleStreams();
    this.taskListener = task => {
      if (this.owns(task)) this.track(this.notify(task).catch(error => this.deliveryFailure(task, error)));
      if (task.source === 'wecom') this.scheduleStreams();
    };
    if (!scope) platform.on('task', this.taskListener);
    platform.on('change', this.changeListener);
    if (!scope) {
      this.retryTimer = setInterval(() => { for (const task of platform.state.tasks) this.retry(task); }, 10000);
      this.retryTimer.unref();
    }
  }

  track(operation) {
    this.inflight.add(operation);
    operation.then(() => this.inflight.delete(operation), () => this.inflight.delete(operation));
    return operation;
  }

  retry(task) {
    if (!this.owns(task) || !this.available()) return;
    if (task.status !== 'waiting_approval' && !terminalStatuses.has(task.status)) return;
    const signature = this.signature(task);
    if (task.delivery?.signature !== signature || task.delivery.status !== 'sent' && task.delivery.attempts < 5 && Date.now() >= task.delivery.nextAt) {
      this.attachNotification(task);
    }
  }

  resumeAfterReconnect() {
    for (const [taskId, state] of this.streams) {
      if (!state.failed) continue;
      state.failed = false;
      state.requestedHash = '';
      state.finishing = false;
      this.scheduleStream(taskId, 0);
    }
    for (const task of this.platform.state.tasks) {
      if (!this.owns(task)) continue;
      if (task.delivery?.status === 'failed') {
        task.delivery.status = 'pending';
        task.delivery.attempts = 0;
        task.delivery.nextAt = 0;
      }
      this.retry(task);
    }
  }

  updateStatus(value) {
    if (this.closed) return;
    if (value.status) this.connectionStatus = value.status;
    if (this.scope) this.platform.personal.statuses.set(this.scope.projectId, { ...this.platform.personal.statuses.get(this.scope.projectId), ...value });
    else for (const [key, entry] of Object.entries(value)) this.platform[`wecom${key[0].toUpperCase()}${key.slice(1)}`] = entry;
    this.platform.emit('change');
  }

  available() {
    if (this.closed || this.paused || this.platform.maintenance) return false;
    if (!this.scope) return true;
    const record = this.platform.settings.value.projectWecom[this.scope.projectId];
    const project = this.platform.state.projects.find(item => item.id === this.scope.projectId);
    return Boolean(project && !project.archived && record?.enabled && record.channelId === this.scope.channelId && record.botId === this.scope.botId);
  }

  owns(task) {
    if (task?.source !== 'wecom') return false;
    if (!this.scope) return !task.channel?.id && !task.wecomChannelId;
    const record = this.platform.settings.value.projectWecom[this.scope.projectId];
    if (!record || task.channel?.id !== this.scope.channelId) return false;
    const group = task.channel?.group === true;
    const senderId = task.channel?.senderId || (!group ? task.channel?.recipient || task.deliveryRecipient : '');
    if (!senderId) return false;
    if (!group && senderId !== record.ownerUserId) return false;
    return this.controller.owns(this.accessFor(task), task);
  }

  accessFor(task) {
    const group = task.channel?.group === true;
    const senderId = task.channel?.senderId || task.channel?.recipient || task.deliveryRecipient || task.userId;
    const chatId = group ? task.channel?.recipient || task.deliveryRecipient : undefined;
    return wecomAccess(senderId, this.scope, { group, chatId });
  }

  async bindingFor(access) {
    if (this.scope) return this.controller.bindingFor(access, true);
    return this.platform.state.bindings.find(item => !item.id && item.userId === access.userId && (!access.projectId || item.projectId === access.projectId)) || null;
  }

  async persistBinding(binding) {
    if (binding) await this.platform.persist();
  }

  async replyStream(frame, streamId, content, finish) {
    const response = await this.client.reply(frame, {
      msgtype: 'stream',
      stream: { id: streamId, finish, content: this.platform.clean(content) },
    });
    const failure = receiptFailure(response);
    if (failure) throw Object.assign(new Error(failure.errmsg || '企微未返回成功回执。'), failure);
    this.updateStatus({ lastReplyAt: new Date().toISOString() });
    return response;
  }

  async sendActive(recipient, content) {
    if (typeof this.client.sendMessage !== 'function') throw new Error('当前企微连接不能主动发送消息。');
    const response = await this.client.sendMessage(recipient, { msgtype: 'markdown', markdown: { content: this.platform.clean(content) } });
    const failure = receiptFailure(response);
    if (failure) throw Object.assign(new Error(failure.errmsg || '企微未返回成功回执。'), failure);
    this.updateStatus({ lastReplyAt: new Date().toISOString() });
    return response;
  }

  async reply(frame, content) {
    const chunks = splitByBytes(this.platform.clean(content), streamByteLimit);
    if (!chunks.length) return null;
    const receipt = await this.replyStream(frame, randomUUID(), chunks[0], true);
    let recipient;
    try { recipient = wecomRoute(frame.body).target; }
    catch { recipient = frame.body?.from?.userid; }
    if (!recipient) return receipt;
    for (const chunk of chunks.slice(1).flatMap(value => splitByBytes(value, activeByteLimit))) await this.sendActive(recipient, chunk);
    return receipt;
  }

  async partsForMessage(message) {
    const parts = [];
    let attachmentCount = 0;
    let attachmentBytes = 0;
    const pushText = content => {
      if (typeof content === 'string' && content.trim()) parts.push({ type: 'text', text: content });
    };
    const reserveAttachment = size => {
      attachmentCount += 1;
      attachmentBytes += size;
      if (attachmentCount > 20) throw new HttpError(400, '单条消息最多接收 20 个附件。');
      if (attachmentBytes > attachmentBatchMaximum) throw new HttpError(413, '单条消息的附件总大小不能超过 100 MiB。');
    };
    const download = async descriptor => {
      if (!descriptor?.url || typeof descriptor.url !== 'string') throw new HttpError(400, '附件下载地址缺失。');
      if (typeof this.client.downloadFile !== 'function') throw new Error('当前企微连接不能下载附件。');
      return this.client.downloadFile(descriptor.url, descriptor.aeskey);
    };
    const pushImage = async (image, index, quoted = false) => {
      let result;
      try { result = await download(image); }
      catch (error) {
        if (!quoted) throw error;
        pushText(`[引用图片无法读取：${error.message}]`);
        return;
      }
      reserveAttachment(result.buffer.length);
      if (result.buffer.length > 8 * 1024 * 1024) throw new HttpError(413, '企微图片不能超过 8 MiB。');
      const kind = imageType(result.buffer);
      if (!kind) {
        parts.push({ type: 'file', data: result.buffer, name: safeFilename(result.filename, `图片-${message.msgid}-${index}.bin`), mediaType: 'application/octet-stream' });
        return;
      }
      parts.push({ type: 'image', data: result.buffer, name: safeFilename(result.filename, `图片-${message.msgid}-${index}.${kind[2]}`), mediaType: kind[1] });
    };
    const pushFile = async (file, fallback, quoted = false) => {
      let result;
      try { result = await download(file); }
      catch (error) {
        if (!quoted) throw error;
        pushText(`[引用附件无法读取：${error.message}]`);
        return;
      }
      reserveAttachment(result.buffer.length);
      if (result.buffer.length > 25 * 1024 * 1024) throw new HttpError(413, '企微附件不能超过 25 MiB。');
      parts.push({ type: 'file', data: result.buffer, name: safeFilename(result.filename, fallback), mediaType: 'application/octet-stream' });
    };
    const pushMixed = async (mixed, quoted) => {
      const items = mixed?.msg_item;
      if (!Array.isArray(items) || !items.length) throw new HttpError(400, '图文消息没有内容。');
      for (const [index, item] of items.entries()) {
        if (item.msgtype === 'text') pushText(quoted ? `[引用] ${item.text?.content || ''}` : item.text?.content);
        else if (item.msgtype === 'image') await pushImage(item.image, index, quoted);
      }
    };
    const quote = message.quote;
    if (quote) {
      if (quote.msgtype === 'text' && quote.text?.content) pushText(`[引用] ${quote.text.content}\n`);
      else if (quote.msgtype === 'voice' && quote.voice?.content) pushText(`[引用语音] ${quote.voice.content}\n`);
      else if (quote.msgtype === 'image') await pushImage(quote.image, 0, true);
      else if (quote.msgtype === 'file') await pushFile(quote.file, `引用附件-${message.msgid}.bin`, true);
      else if (quote.msgtype === 'mixed') await pushMixed(quote.mixed, true);
    }
    if (message.msgtype === 'text') pushText(message.text?.content);
    else if (message.msgtype === 'voice') pushText(message.voice?.content);
    else if (message.msgtype === 'image') await pushImage(message.image, 0);
    else if (message.msgtype === 'file') await pushFile(message.file, `附件-${message.msgid}.bin`);
    else if (message.msgtype === 'video') await pushFile(message.video, `视频-${message.msgid}.mp4`);
    else if (message.msgtype === 'mixed') await pushMixed(message.mixed, false);
    if (!parts.length) throw new HttpError(400, '此消息类型暂不支持。');
    return parts;
  }

  async handle(frame) {
    if (this.scope) return this.handleProject(frame);
    const message = frame?.body;
    const externalUserId = message?.from?.userid;
    if (!validWecomUserId(externalUserId) || !['text', 'image', 'mixed', 'voice', 'file', 'video'].includes(message.msgtype)) return;
    this.platform.wecomLastMessageAt = new Date().toISOString();
    this.platform.emit('change');
    if (message.chattype !== 'single') {
      await this.reply(frame, '原公共机器人只支持单聊。请使用项目机器人并在项目设置中显式开启群聊。');
      return;
    }
    try {
      if (this.closed || this.platform.maintenance) throw new HttpError(409, '工作室正在维护，请稍后重试。');
      const parts = await this.partsForMessage(message);
      const messageText = textOf(parts);
      const access = wecomAccess(externalUserId);
      const parsed = splitCommand(messageText);
      const { command, argument, text } = parsed;
      if (command === '/help') { await this.reply(frame, helpText); return; }
      if (command === '/whoami') {
        await this.reply(frame, `你的企微 userid：${externalUserId}\n此命令不会自动授予项目权限。`);
        return;
      }
      if (command === '/projects') {
        const projects = this.controller.projects(access);
        await this.reply(frame, projects.length
          ? ['可访问项目', ...projects.map((project, index) => `${index + 1}. ${project.name}\n/use ${project.id}`)].join('\n')
          : '没有可访问的项目，请管理员添加你的企微 userid。');
        return;
      }
      if (command === '/use') {
        const projects = this.controller.projects(access);
        const matches = projects.filter(project => project.name === argument);
        const selected = /^\d+$/.test(argument) ? projects[Number(argument) - 1] : matches.length === 1 ? matches[0] : null;
        const project = this.controller.project(access, selected?.id || argument);
        let binding = await this.bindingFor(access);
        if (!binding) {
          binding = { userId: externalUserId, projectId: project.id, conversationId: randomUUID() };
          this.platform.state.bindings.push(binding);
        } else {
          binding.projectId = project.id;
          binding.conversationId = randomUUID();
        }
        await this.platform.persist();
        await this.reply(frame, `已选择 ${project.name}。直接发送开发任务。`);
        return;
      }
      let binding = await this.bindingFor(access);
      if (!binding) throw new HttpError(400, '请先发送 /projects，再发送 /use 项目ID。');
      const project = this.controller.project(access, binding.projectId);
      await this.dispatch({ frame, message, access, binding, project, externalUserId, command, argument, text, parts, route: { group: false } });
    } catch (error) {
      await this.reply(frame, `处理失败：${error.message}`);
    }
  }

  async handleProject(frame) {
    const message = frame?.body;
    if (message?.aibotid !== this.scope.botId || !validWecomUserId(message.from?.userid)) return;
    if (!['text', 'image', 'mixed', 'voice', 'file', 'video'].includes(message.msgtype)) return;
    if (!this.available()) return;
    this.updateStatus({ lastMessageAt: new Date().toISOString() });
    const externalUserId = message.from.userid;
    const { projectId, channelId } = this.scope;
    try {
      const route = wecomRoute(message);
      const record = this.platform.settings.value.projectWecom[projectId];
      if (route.group && record?.groupEnabled !== true) throw new HttpError(403, '仅支持已在项目设置中开启的群聊。');
      const parts = await this.partsForMessage(message);
      const messageText = textOf(parts);
      const parsed = splitCommand(messageText);
      const { command, argument, text } = parsed;
      if (command === '/whoami') {
        await this.reply(frame, [
          `你的企微 userid：${externalUserId}`,
          ...(route.group ? [`群聊 chatid：${route.chatId}`] : []),
          route.group
            ? '此群已开启，可直接发送任务，无需绑定。'
            : '请在项目电脑 → 项目设置 → 企微生成本人绑定码；此命令不授予权限。',
        ].join('\n'));
        return;
      }
      if (command === '/bind') {
        if (route.group) {
          await this.reply(frame, '群聊无需绑定，直接发送任务即可。');
          return;
        }
        await this.platform.settings.bind(projectId, channelId, argument, externalUserId, () => {
          if (this.platform.personal.changing.has(projectId) || !this.available()) throw new HttpError(409, '机器人连接正在更新，请稍后重试。');
          this.platform.personal.assertRobotIdle(projectId);
        });
        await this.reply(frame, '已绑定此项目。');
        return;
      }
      if (!route.group && externalUserId !== record?.ownerUserId) {
        throw new HttpError(403, '请在本机“项目设置 → 企微”生成本人绑定码，再向此机器人发送 /bind 绑定码；消息不会自动获得项目权限。');
      }
      const access = wecomAccess(externalUserId, this.scope, route);
      const project = this.controller.project(access, projectId);
      if (command === '/help') { await this.reply(frame, `此机器人只服务 ${project.name}。\n\n${helpText}`); return; }
      if (command === '/projects') {
        await this.reply(frame, `当前项目：${project.name}\n${project.id}\n此机器人仅连接此项目。\n${route.group ? `当前群聊：${route.chatId}` : '当前为单聊。'}`);
        return;
      }
      if (command === '/use') throw new HttpError(403, '此机器人不能切换到其他项目，请使用目标项目的机器人。');
      const binding = await this.controller.bindingFor(access, true);
      await this.dispatch({ frame, message, access, binding, project, externalUserId, command, argument, text, parts, route });
    } catch (error) {
      await this.reply(frame, `处理失败：${error.message}`);
    }
  }

  async dispatch(context) {
    const { frame, message, access, binding, project, externalUserId, command, argument, text, parts = [] } = context;
    const files = attachmentParts(parts);
    if (command === '/approval' || command === '/approvals') {
      const pending = this.pendingApprovals(access);
      if (!pending.length) await this.reply(frame, '当前没有待确认事项。');
      else await this.reply(frame, pending.map((approval, index) => formatApproval(approval, String(index + 1), this.taskForApproval(access, approval))).join('\n\n'));
      return;
    }
    if (command === '/approve' || command === '/session' || command === '/deny') {
      const approval = this.resolveApproval(access, argument);
      if (approval.kind === 'item/tool/requestUserInput') throw new HttpError(400, '这是 Codex 提问，请使用 /answer 或 /skip。');
      await this.controller.decide(access, approval.id, approvalKinds[command.slice(1)]);
      await this.reply(frame, command === '/deny' ? '已拒绝本次请求。' : command === '/session' ? '已允许本会话执行。' : '已批准本次请求。');
      return;
    }
    if (command === '/answer') {
      const parts = argument.match(/^(\S+)\s+([\s\S]+)$/);
      if (!parts) throw new HttpError(400, '格式：/answer <序号> <答案>');
      const approval = this.resolveApproval(access, parts[1]);
      if (approval.kind !== 'item/tool/requestUserInput') throw new HttpError(400, '当前待处理事项不是 Codex 提问。');
      const questions = approval.details?.questions || [];
      const answers = questions.length === 1 ? { [questions[0].id]: optionAnswer(questions[0], parts[2]) } : applyApprovalAnswer(questions, parts[2]);
      if (questions.some(question => !answers[question.id]?.length)) throw new HttpError(400, '请回答全部问题。');
      await this.controller.decide(access, approval.id, 'submit', { answers });
      await this.reply(frame, '已提交回答。');
      return;
    }
    if (command === '/skip') {
      const approval = this.resolveApproval(access, argument);
      if (approval.kind !== 'item/tool/requestUserInput') throw new HttpError(400, '当前待处理事项不是 Codex 提问。');
      await this.controller.decide(access, approval.id, 'decline');
      await this.reply(frame, '已跳过本次提问。');
      return;
    }
    if (command === '/stop' || command === '/cancel') {
      await this.stopTask(access, binding, frame, argument);
      return;
    }
    if (command === '/status' || command === '/process') {
      const task = this.resolveTask(access, binding, argument, true);
      await this.reply(frame, formatStatus(task));
      return;
    }
    if (command === '/tools') {
      await this.reply(frame, formatTools(this.resolveTask(access, binding, '', true)));
      return;
    }
    if (command === '/tool') {
      await this.reply(frame, formatTool(this.resolveTask(access, binding, '', true), argument));
      return;
    }
    if (command === '/diff') {
      await this.reply(frame, formatDiff(this.resolveTask(access, binding, '', true), argument));
      return;
    }
    if (command === '/plan' && !argument) {
      await this.reply(frame, formatPlan(this.resolveTask(access, binding)));
      return;
    }
    if (command === '/links') {
      await this.reply(frame, formatLinks(this.resolveTask(access, binding)));
      return;
    }
    if (command === '/usage') {
      await this.reply(frame, formatUsage(this.resolveTask(access, binding)));
      return;
    }
    if (command === '/new') {
      await this.newConversation(access, binding);
      await this.reply(frame, '已新建对话。');
      return;
    }
    if (command === '/threads') {
      await this.reply(frame, this.renderThreads(access, binding, argument));
      return;
    }
    if (command === '/switch') {
      await this.switchConversation(access, binding, argument);
      await this.reply(frame, `已切换对话：${this.bindingTitle(access, binding)}`);
      return;
    }
    if (command === '/search') {
      await this.reply(frame, this.searchConversations(access, binding, argument));
      return;
    }
    if (command === '/rename') {
      if (!argument) throw new HttpError(400, '请提供新名称。');
      const task = this.resolveTask(access, binding);
      await this.controller.thread(access, task.id, 'rename', { name: argument });
      await this.reply(frame, `已重命名为：${argument}`);
      return;
    }
    if (command === '/fork') {
      const task = this.resolveTask(access, binding);
      const result = await this.controller.thread(access, task.id, 'fork');
      await this.selectConversationId(access, binding, result.conversationId, result.continuationId);
      await this.reply(frame, '已复制对话并切换到新分支。');
      return;
    }
    if (command === '/archive' || command === '/unarchive') {
      const task = this.resolveTask(access, binding);
      await this.controller.thread(access, task.id, command.slice(1));
      await this.reply(frame, command === '/archive' ? '当前对话已归档。需要继续时发送 /unarchive。' : '当前对话已恢复。');
      return;
    }
    if (command === '/delete') {
      const task = this.resolveTask(access, binding);
      this.confirmations.set(this.confirmationKey(access), { action: 'delete', taskId: task.id, conversationId: task.conversationId, expiresAt: Date.now() + 120000 });
      await this.reply(frame, '将删除此对话的 Codex 上下文，本地历史仍可在工作室查看。2 分钟内发送 /confirm 确认。');
      return;
    }
    if (command === '/confirm') {
      const pending = this.confirmations.get(this.confirmationKey(access));
      this.confirmations.delete(this.confirmationKey(access));
      if (!pending || pending.expiresAt < Date.now()) throw new HttpError(409, '没有可确认的操作，或确认已过期。');
      const task = this.controller.tasks(access).find(item => item.id === pending.taskId);
      if (!task || task.conversationId !== pending.conversationId) throw new HttpError(409, '确认对应的任务已变化，请重新发起。');
      await this.controller.thread(access, task.id, 'delete', { confirmed: true });
      await this.newConversation(access, binding);
      await this.reply(frame, 'Codex 对话已删除，并已新建对话。');
      return;
    }
    if (command === '/compact') {
      const task = this.resolveTask(access, binding);
      const result = await this.controller.thread(access, task.id, 'compact');
      await this.reply(frame, result.completed ? '上下文压缩已完成。' : '上下文压缩已开始。');
      return;
    }
    if (command === '/undo') {
      const task = this.resolveTask(access, binding);
      await this.controller.thread(access, task.id, 'revert');
      await this.reply(frame, '已回退上一轮 Codex 上下文。已修改的文件不会自动恢复，可用 /diff 查看。');
      return;
    }
    if (['/pin', '/unpin', '/read', '/unread'].includes(command)) {
      const task = this.resolveTask(access, binding);
      const action = command === '/pin' ? 'pin' : command === '/unpin' ? 'unpin' : command === '/read' ? 'mark-read' : 'mark-unread';
      await this.controller.conversationMeta(access, task.id, { action });
      await this.reply(frame, command === '/pin' ? '已置顶。' : command === '/unpin' ? '已取消置顶。' : command === '/read' ? '已标记为已读。' : '已标记为未读。');
      return;
    }
    if (command === '/mode') {
      const mode = argument.toLowerCase();
      if (!mode) await this.reply(frame, `当前模式：${binding.collaborationMode === 'plan' ? '计划模式' : '默认模式'}`);
      else if (['plan', '规划'].includes(mode)) { binding.collaborationMode = 'plan'; await this.persistBinding(binding); await this.reply(frame, '后续消息将使用计划模式。'); }
      else if (['default', '默认'].includes(mode)) { binding.collaborationMode = 'default'; await this.persistBinding(binding); await this.reply(frame, '后续消息将使用默认执行模式。'); }
      else throw new HttpError(400, '模式只能是 plan 或 default。');
      return;
    }
    if (command === '/plan') {
      if (!argument && !files.length) throw new HttpError(400, '请提供计划任务。');
      await this.submitMessage(context, argument, 'plan');
      return;
    }
    if (command === '/execute') {
      await this.submitMessage(context, argument ? `执行当前计划。${argument}` : '执行当前计划。', 'default');
      return;
    }
    if (command === '/queue') {
      await this.queueCommand(access, binding, frame, argument);
      return;
    }
    if (command === '/review') {
      const base = this.resolveTask(access, binding);
      const task = await this.controller.review(access, base.id, this.reviewTarget(argument));
      await this.attachTask(frame, task);
      return;
    }
    if (command === '/goal') {
      await this.goalCommand(access, binding, frame, argument);
      return;
    }
    if (command === '/models' || command === '/model' || command === '/effort') {
      await this.modelCommand(access, binding, project, frame, command, argument);
      return;
    }
    if (command === '/files') {
      const result = await this.controller.workspaceFiles(access, project.id, { path: argument });
      await this.reply(frame, formatFiles(result));
      return;
    }
    if (command === '/file') {
      if (!argument) throw new HttpError(400, '请提供文件路径。');
      const result = await this.controller.workspaceFile(access, project.id, { path: argument });
      const data = Buffer.from(result.dataBase64 || '', 'base64');
      if (data.includes(0)) throw new HttpError(400, '这是二进制文件，请在终端中打开。');
      await this.reply(frame, formatFile(result.path, data.toString('utf8')));
      return;
    }
    if (command.startsWith('/')) throw new HttpError(400, '未知命令，请发送 /help。');
    if (!text && !files.length) throw new HttpError(400, '消息内容为空。');
    if (typeof message.msgid !== 'string' || !message.msgid || message.msgid.length > 200) throw new HttpError(400, '消息 ID 无效。');
    const messageKey = this.messageKey(access, message.msgid);
    if (this.platform.state.messages.some(item => item.source === access.source && item.userId === access.userId && item.messageId === messageKey)) return;

    const current = this.currentTask(access, binding);
    const running = current && activeStatuses.has(current.status) ? current : null;
    if (running?.status === 'waiting_approval') {
      if (files.length) throw new HttpError(409, '等待确认时不能追加附件，请先处理确认或等待本轮结束。');
      const pending = this.pendingApprovals(access).filter(approval => approval.taskId === running.id);
      if (pending.length === 1 && pending[0].kind === 'item/tool/requestUserInput') {
        const questions = pending[0].details?.questions || [];
        const answers = questions.length === 1 ? { [questions[0].id]: optionAnswer(questions[0], text) } : applyApprovalAnswer(questions, text);
        if (questions.some(question => !answers[question.id]?.length)) throw new HttpError(400, '请回答全部问题。');
        await this.controller.decide(access, pending[0].id, 'submit', { answers });
        return;
      }
      throw new HttpError(409, '当前正在等待确认，请使用 /approve、/session 或 /deny；不要直接用普通消息批准。');
    }
    if (running?.status === 'running') {
      if (files.length) throw new HttpError(409, '运行中只能追加文本；附件请在本轮结束或新建对话后发送。');
      await this.controller.steer(access, running.id, text);
      return;
    }
    if (running) throw new HttpError(409, '当前轮次尚未进入可追加状态，请稍后重试，或使用 /queue add <内容>。');
    await this.submitMessage(context, text);
  }

  async submitMessage(context, value, mode) {
    const { frame, message, access, binding, project, parts = [] } = context;
    if (typeof message.msgid !== 'string' || !message.msgid || message.msgid.length > 200) throw new HttpError(400, '消息 ID 无效。');
    const files = attachmentParts(parts);
    if (typeof value !== 'string' || (!value.trim() && !files.length)) throw new HttpError(400, '消息内容为空。');
    const selectedMode = mode === 'plan' ? 'plan' : mode === 'default' ? undefined : binding.collaborationMode === 'plan' ? 'plan' : undefined;
    const originalHasText = parts.some(part => part.type === 'text' && part.text.trim());
    const keepOriginalOrder = !context.command && originalHasText;
    const messageParts = files.length
      ? keepOriginalOrder ? parts : [...(value.trim() ? [{ type: 'text', text: value.trim() }] : []), ...files]
      : undefined;
    const result = await this.controller.submit(access, {
      messageId: message.msgid,
      projectId: project.id,
      conversationId: binding.conversationId,
      text: value.trim(),
      ...(messageParts ? { parts: messageParts } : {}),
      codex: binding.codex,
      ...(selectedMode ? { collaborationMode: selectedMode } : {}),
    });
    if (!result.duplicate) await this.attachTask(frame, result.task);
  }

  messageKey(access, messageId) {
    if (!access.channelId) return messageId;
    const route = JSON.stringify(access.group === true
      ? [access.projectId, access.channelId, access.recipient, access.senderId || access.userId, true]
      : [access.projectId, access.channelId, access.recipient]);
    const digest = createHash('sha256').update(JSON.stringify([route, messageId])).digest('hex');
    return `${access.source}_${digest}`;
  }

  async attachTask(frame, task) {
    if (!task || task.delivery?.status === 'sent') return;
    const state = this.streams.get(task.id) || {
      taskId: task.id,
      frame,
      streamId: randomUUID(),
      lastContent: '',
      requestedHash: '',
      tail: Promise.resolve(),
      timer: null,
      finishing: false,
      failed: false,
    };
    this.streams.set(task.id, state);
    try { await this.enqueueStream(state, '', false); }
    catch (error) {
      state.failed = true;
      console.error(this.platform.clean(`企微流式回复初始化失败 (${task.id})：${error.message}`));
    }
    this.scheduleStream(task.id, 0);
    await this.notify(task);
  }

  enqueueStream(state, content, finish) {
    const operation = state.tail.then(() => this.replyStream(state.frame, state.streamId, content, finish));
    state.tail = operation.catch(() => {});
    return operation.then(receipt => {
      if (!finish) { state.lastContent = content; state.requestedHash = textHash(content); }
      return receipt;
    });
  }

  scheduleStreams() {
    if (!this.streams.size) return;
    for (const [taskId, state] of this.streams) {
      const task = this.platform.state.tasks.find(item => item.id === taskId);
      if (task && terminalStatuses.has(task.status) && !state.finishing && !state.failed) this.attachNotification(task);
      else this.scheduleStream(taskId);
    }
  }

  scheduleStream(taskId, wait = streamInterval) {
    const state = this.streams.get(taskId);
    if (!state || state.failed || state.finishing || state.timer) return;
    state.timer = setTimeout(() => {
      state.timer = null;
      const task = this.platform.state.tasks.find(item => item.id === taskId);
      if (!task) { this.streams.delete(taskId); return; }
      if (terminalStatuses.has(task.status)) { this.attachNotification(task); return; }
      const content = progressReply(task);
      if (!content) return;
      const limited = cleanText(content, streamByteLimit - 200);
      const hash = textHash(limited);
      if (hash === state.requestedHash) return;
      state.requestedHash = hash;
      this.track(this.enqueueStream(state, limited, false).catch(error => {
        state.requestedHash = '';
        state.failed = true;
        console.error(this.platform.clean(`企微过程更新失败 (${task.id})：${error.message}`));
      }));
    }, wait);
  }

  attachNotification(task) {
    if (!this.owns(task) || this.delivering.has(task.id)) return;
    this.track(this.notify(task).catch(error => this.deliveryFailure(task, error)));
  }

  deliveryTarget(task) {
    return task.channel?.recipient || task.deliveryRecipient || task.userId;
  }

  async finishTaskStream(task, content) {
    const state = this.streams.get(task.id);
    if (!state || state.failed) return null;
    state.finishing = true;
    clearTimeout(state.timer);
    state.timer = null;
    const chunks = splitByBytes(content, streamByteLimit);
    if (!chunks.length) return null;
    const finalReceipt = await this.enqueueStream(state, chunks[0], true).catch(error => {
      state.failed = true;
      this.streams.delete(task.id);
      return null;
    });
    if (!finalReceipt) return null;
    let lastReceipt = finalReceipt;
    for (const chunk of chunks.slice(1).flatMap(value => splitByBytes(value, activeByteLimit))) {
      lastReceipt = await this.sendActive(this.deliveryTarget(task), chunk);
    }
    this.streams.delete(task.id);
    return lastReceipt;
  }

  async deliverActive(task, content) {
    let receipt = null;
    const chunks = splitByBytes(this.platform.clean(content), activeByteLimit);
    for (const chunk of chunks) receipt = await this.sendActive(this.deliveryTarget(task), chunk);
    return receipt;
  }

  signature(task) {
    if (task.status === 'waiting_approval') {
      const approval = this.platform.state.approvals.find(item => item.taskId === task.id && item.status === 'pending');
      return `waiting_approval:${approval?.id || ''}`;
    }
    return terminalStatuses.has(task.status) ? `${task.status}:` : '';
  }

  async notify(task) {
    if (!this.owns(task) || !this.available() || this.delivering.has(task.id)) return;
    const stored = this.platform.state.tasks.find(item => item.id === task.id);
    if (!stored) return;
    const approval = stored.status === 'waiting_approval' ? this.platform.state.approvals.find(item => item.taskId === stored.id && item.status === 'pending') : null;
    const signature = this.signature(stored);
    if (!signature) return;
    if (this.notified.get(stored.id) === signature || stored.delivery?.signature === signature && stored.delivery.status === 'sent') return;
    if (stored.delivery?.signature === signature && stored.delivery.attempts >= 5) return;
    let content = '';
    if (approval) {
      const pending = this.pendingApprovals(this.accessFor(stored));
      const alias = Math.max(1, pending.findIndex(item => item.id === approval.id) + 1);
      content = formatApproval(approval, String(alias), stored);
    } else if (terminalStatuses.has(stored.status)) content = finalReply(stored);
    if (!content) return;

    const status = stored.status;
    this.delivering.add(stored.id);
    try {
      stored.delivery = {
        signature,
        status: 'pending',
        attempts: (stored.delivery?.signature === signature ? stored.delivery.attempts : 0) + 1,
        nextAt: Date.now() + Math.min(300000, 10000 * 2 ** (stored.delivery?.attempts || 0)),
      };
      await this.platform.persist();
      let receipt;
      if (approval) receipt = await this.deliverActive(stored, content);
      else {
        receipt = await this.finishTaskStream(stored, content);
        if (!receipt) receipt = await this.deliverActive(stored, content);
      }
      this.notified.set(stored.id, signature);
      if (stored.status === status) {
        stored.wecomDelivery = {
          status,
          sentAt: new Date().toISOString(),
          requestId: receipt?.headers?.req_id || null,
          errcode: receipt?.errcode ?? 0,
        };
        stored.delivery.status = 'sent';
        delete stored.deliveryError;
        await this.platform.persist();
      }
    } finally {
      this.delivering.delete(stored.id);
      if (!this.closed && stored.status !== status) queueMicrotask(() => this.attachNotification(stored));
    }
  }

  async deliveryFailure(task, error) {
    const message = error?.message || (error?.errmsg ? `${error.errmsg} (errcode ${error.errcode ?? 'unknown'})` : String(error));
    const stored = this.platform.state.tasks.find(item => item.id === task.id);
    if (stored) {
      stored.deliveryError = this.platform.clean(message);
      if (stored.delivery) stored.delivery.status = 'failed';
      await this.platform.persist();
    }
    console.error(this.platform.clean(`企微结果发送失败 (${task.id})：${message}`));
  }

  pendingApprovals(access) {
    return this.controller.pendingApprovals(access).slice().sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  }

  resolveApproval(access, value) {
    const pending = this.pendingApprovals(access);
    const argument = String(value || '').trim();
    if (!argument) {
      if (pending.length === 1) return pending[0];
      throw new HttpError(400, pending.length ? '有多个待确认事项，请使用序号。' : '没有待确认事项。');
    }
    if (/^\d+$/.test(argument)) {
      const approval = pending[Number(argument) - 1];
      if (!approval) throw new HttpError(404, '待确认事项序号不存在。');
      return approval;
    }
    const approval = pending.find(item => item.id === argument);
    if (!approval) throw new HttpError(404, '待确认事项不存在或已处理。');
    return approval;
  }

  taskForApproval(access, approval) {
    return this.controller.tasks(access).find(item => item.id === approval.taskId) || null;
  }

  currentConversation(access, binding) {
    return this.platform.state.conversations.find(item => item.projectId === binding.projectId && item.userId === access.userId && item.source === access.source && item.externalId === binding.conversationId) || null;
  }

  currentTasks(access, binding) {
    const conversation = this.currentConversation(access, binding);
    if (!conversation) return [];
    return this.controller.tasks(access).filter(task => task.conversationId === conversation.id).sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  }

  currentTask(access, binding) {
    return this.currentTasks(access, binding).at(-1) || null;
  }

  resolveTask(access, binding, argument = '', activeOnly = false) {
    const all = this.currentTasks(access, binding);
    const tasks = all.filter(task => !activeOnly || activeStatuses.has(task.status));
    if (argument) return this.controller.task(access, argument);
    return tasks.at(-1) || (!activeOnly ? null : all.at(-1) || null);
  }

  async stopTask(access, binding, frame, argument) {
    let task = argument ? this.controller.task(access, argument) : this.resolveTask(access, binding, '', true);
    if (!task) task = this.resolveTask(access, binding);
    if (!task) throw new HttpError(404, '当前对话没有任务。');
    if (!activeStatuses.has(task.status)) {
      await this.reply(frame, `本轮已结束（${statusLabel(task.status)}），无需停止。`);
      return;
    }
    await this.controller.cancel(access, task.id);

    const streamId = randomUUID();
    await this.replyStream(frame, streamId, '正在停止当前轮次。', false);
    const operation = (async () => {
      const deadline = Date.now() + 120000;
      let latest = task;
      while (Date.now() < deadline) {
        latest = this.platform.state.tasks.find(item => item.id === task.id) || latest;
        if (terminalStatuses.has(latest.status)) break;
        await new Promise(resolve => setTimeout(resolve, 250));
      }
      await this.replyStream(frame, streamId, formatStop(latest), true);
    })().catch(error => this.deliveryFailure(task, error));
    this.track(operation);
  }

  async newConversation(access, binding) {
    if (this.scope) await this.controller.conversation(access, true);
    else {
      binding.conversationId = randomUUID();
      await this.platform.persist();
    }
  }

  conversationEntries(access, binding, archived = 'active') {
    const tasks = this.controller.tasks(access);
    return this.platform.state.conversations
      .filter(item => item.projectId === binding.projectId && item.userId === access.userId && item.source === access.source)
      .map(conversation => {
        const conversationTasks = tasks.filter(task => task.conversationId === conversation.id).sort((left, right) => left.createdAt.localeCompare(right.createdAt));
        return { conversation, tasks: conversationTasks, latest: conversationTasks.at(-1) || null };
      })
      .filter(entry => entry.latest)
      .filter(entry => archived === 'all'
        ? true
        : archived === 'archived'
          ? entry.conversation.archived === true
          : entry.conversation.archived !== true)
      .sort((left, right) => right.latest.createdAt.localeCompare(left.latest.createdAt));
  }

  renderThreads(access, binding, value) {
    const mode = String(value || '').toLowerCase();
    const entries = this.conversationEntries(access, binding, mode === 'archived' || mode === '已归档' ? 'archived' : mode === 'all' || mode === '全部' ? 'all' : 'active');
    return formatThreads(entries.map(entry => ({
      id: entry.conversation.externalId,
      title: conversationTitle(entry.conversation, entry.latest),
      archived: entry.conversation.archived === true,
      pinned: entry.conversation.pinned === true,
      unread: entry.conversation.unread === true,
    })), binding.conversationId);
  }

  async switchConversation(access, binding, value) {
    const entries = this.conversationEntries(access, binding, 'all');
    const argument = String(value || '').trim();
    if (!argument) throw new HttpError(400, '请使用 /switch <序号>。');
    const selected = /^\d+$/.test(argument)
      ? entries[Number(argument) - 1]
      : entries.find(entry => entry.conversation.externalId === argument || conversationTitle(entry.conversation, entry.latest) === argument);
    if (!selected) throw new HttpError(404, '对话不存在。');
    if (this.scope) await this.controller.selectConversation(access, selected.conversation.id);
    else { binding.conversationId = selected.conversation.externalId; await this.platform.persist(); }
  }

  async selectConversationId(access, binding, conversationId, fallbackExternalId) {
    if (this.scope) await this.controller.selectConversation(access, conversationId);
    else { binding.conversationId = fallbackExternalId; await this.platform.persist(); }
  }

  bindingTitle(access, binding) {
    const conversation = this.currentConversation(access, binding);
    const task = this.currentTask(access, binding);
    return conversationTitle(conversation, task);
  }

  searchConversations(access, binding, value) {
    const keyword = String(value || '').trim().toLowerCase();
    if (!keyword) throw new HttpError(400, '请提供搜索关键词。');
    const entries = this.conversationEntries(access, binding, 'all');
    const matches = entries.map((entry, index) => ({ entry, index })).filter(({ entry }) => {
      const title = conversationTitle(entry.conversation, entry.latest).toLowerCase();
      return title.includes(keyword) || entry.tasks.some(task => String(task.text || '').toLowerCase().includes(keyword));
    });
    if (!matches.length) return '没有匹配的对话。';
    return ['【搜索】', ...matches.slice(0, 20).map(({ entry, index }) => `${index + 1}. ${conversationTitle(entry.conversation, entry.latest)}${entry.conversation.archived ? ' · 已归档' : ''}`)].join('\n');
  }

  confirmationKey(access) { return JSON.stringify([access.projectId, access.channelId || null, access.recipient, access.senderId || access.userId, access.userId]); }

  async queueCommand(access, binding, frame, argument) {
    const base = this.resolveTask(access, binding);
    if (!base) throw new HttpError(409, '当前对话还没有 Codex 上下文，请先发送任务。');
    const parsed = subcommand(argument);
    if (!parsed.action || parsed.action === 'list' || parsed.action === '列表') {
      const items = await this.queueItems(access, base);
      await this.reply(frame, formatQueue(items));
      return;
    }
    if (parsed.action === 'add' || parsed.action === '添加') {
      if (!parsed.value) throw new HttpError(400, '请提供要加入队列的内容。');
      await this.controller.thread(access, base.id, 'queue-add', { text: parsed.value });
      await this.reply(frame, '已加入待发送队列。');
      return;
    }
    if (parsed.action === 'start' || parsed.action === '开始') {
      const items = await this.queueItems(access, base);
      const item = this.queueItem(items, parsed.value);
      const result = await this.controller.thread(access, base.id, 'queue-start', { queuedSubmissionId: item.id });
      await this.attachTask(frame, result.task);
      return;
    }
    if (parsed.action === 'delete' || parsed.action === '删除') {
      const items = await this.queueItems(access, base);
      await this.controller.thread(access, base.id, 'queue-delete', { queuedSubmissionId: this.queueItem(items, parsed.value).id });
      await this.reply(frame, formatQueue(await this.queueItems(access, base)));
      return;
    }
    if (parsed.action === 'update' || parsed.action === '修改') {
      const match = parsed.value.match(/^(\d+)\s+([\s\S]+)$/);
      if (!match) throw new HttpError(400, '格式：/queue update <序号> <内容>');
      const items = await this.queueItems(access, base);
      await this.controller.thread(access, base.id, 'queue-update', { queuedSubmissionId: this.queueItem(items, match[1]).id, text: match[2] });
      await this.reply(frame, formatQueue(await this.queueItems(access, base)));
      return;
    }
    if (parsed.action === 'clear' || parsed.action === '清空') {
      const items = await this.queueItems(access, base);
      for (const item of items.slice(0, 50)) await this.controller.thread(access, base.id, 'queue-delete', { queuedSubmissionId: item.id });
      await this.reply(frame, '待发送队列已清空。');
      return;
    }
    throw new HttpError(400, '队列操作：list、add、start、update、delete、clear。');
  }

  async queueItems(access, task) {
    const items = [];
    let cursor = null;
    for (let page = 0; page < 5; page += 1) {
      const result = await this.controller.thread(access, task.id, 'queue-list', { cursor });
      items.push(...(result.items || []));
      cursor = result.nextCursor;
      if (!cursor) break;
    }
    return items;
  }

  queueItem(items, value) {
    if (!items.length) throw new HttpError(404, '待发送队列为空。');
    if (/^\d+$/.test(String(value || '').trim())) {
      const item = items[Number(value) - 1];
      if (!item) throw new HttpError(404, '队列序号不存在。');
      return item;
    }
    const item = items.find(entry => entry.id === value);
    if (!item) throw new HttpError(404, '队列消息不存在。');
    return item;
  }

  reviewTarget(value) {
    const target = String(value || '').trim();
    if (!target || ['uncommitted', '未提交'].includes(target)) return { type: 'uncommittedChanges' };
    let match = target.match(/^(?:branch|分支)\s*[:：]?\s*(.+)$/i);
    if (match) return { type: 'baseBranch', branch: match[1] };
    match = target.match(/^(?:commit|提交)\s*[:：]?\s*([0-9a-f]{4,64})$/i);
    if (match) return { type: 'commit', sha: match[1] };
    match = target.match(/^(?:custom|要求)\s*[:：]?\s*([\s\S]+)$/i);
    if (match) return { type: 'custom', instructions: match[1] };
    throw new HttpError(400, '审查范围：/review、/review branch:<分支>、/review commit:<SHA>、/review custom:<要求>。');
  }

  async goalCommand(access, binding, frame, argument) {
    const base = this.resolveTask(access, binding);
    if (!base) throw new HttpError(409, '当前对话还没有 Codex 上下文，请先发送任务。');
    const parsed = subcommand(argument);
    if (!parsed.action || ['show', 'get', '查看'].includes(parsed.action)) {
      await this.reply(frame, formatGoal(await this.controller.thread(access, base.id, 'goal-get')));
      return;
    }
    if (['clear', 'remove', '清除', '删除'].includes(parsed.action)) {
      await this.reply(frame, formatGoal(await this.controller.thread(access, base.id, 'goal-clear')));
      return;
    }
    if (['set', '设置'].includes(parsed.action)) {
      if (!parsed.value) throw new HttpError(400, '请提供目标内容。');
      await this.reply(frame, formatGoal(await this.controller.thread(access, base.id, 'goal-set', { objective: parsed.value })));
      return;
    }
    if (['pause', 'resume', 'block', 'complete', '暂停', '继续', '阻塞', '完成'].includes(parsed.action)) {
      const current = await this.controller.thread(access, base.id, 'goal-get');
      const goal = current.goal;
      if (!goal) throw new HttpError(409, '当前对话没有目标。');
      const status = { pause: 'paused', resume: 'active', block: 'blocked', complete: 'complete', 暂停: 'paused', 继续: 'active', 阻塞: 'blocked', 完成: 'complete' }[parsed.action];
      await this.reply(frame, formatGoal(await this.controller.thread(access, base.id, 'goal-set', { objective: goal.objective, status, tokenBudget: goal.tokenBudget })));
      return;
    }
    if (['budget', '预算'].includes(parsed.action)) {
      const current = await this.controller.thread(access, base.id, 'goal-get');
      const goal = current.goal;
      if (!goal) throw new HttpError(409, '当前对话没有目标。');
      const tokenBudget = Number(parsed.value);
      if (!Number.isSafeInteger(tokenBudget) || tokenBudget <= 0) throw new HttpError(400, '目标预算必须是正整数。');
      await this.reply(frame, formatGoal(await this.controller.thread(access, base.id, 'goal-set', { objective: goal.objective, status: goal.status, tokenBudget })));
      return;
    }
    throw new HttpError(400, '目标操作：show、set、pause、resume、block、complete、budget、clear。');
  }

  async catalogFor(access, projectId) {
    const cached = this.catalogCache.get(projectId);
    if (cached && Date.now() - cached.at < 15000) return cached.value;
    const value = await this.controller.catalog(access, projectId);
    this.catalogCache.set(projectId, { at: Date.now(), value });
    return value;
  }

  async modelCommand(access, binding, project, frame, command, argument) {
    const current = binding.codex || {};
    if (command === '/models' || argument === 'list' || argument === '列表') {
      const catalog = await this.catalogFor(access, project.id);
      await this.reply(frame, formatModels(catalog, current.model));
      return;
    }
    if (command === '/model') {
      if (!argument) { await this.reply(frame, `当前模型：${current.model || '跟随项目连接'}`); return; }
      if (['default', 'auto', '默认', '自动'].includes(argument.toLowerCase())) {
        if (binding.codex) delete binding.codex.model;
        if (binding.codex && !Object.keys(binding.codex).length) delete binding.codex;
        await this.persistBinding(binding);
        await this.reply(frame, '模型已改为跟随项目连接。');
        return;
      }
      const catalog = await this.catalogFor(access, project.id);
      const model = (catalog.models || []).find(item => item.model === argument || item.id === argument);
      const name = model?.model || argument;
      if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$/.test(name)) throw new HttpError(400, '模型名称无效。');
      binding.codex = { ...(binding.codex || {}), model: name };
      await this.persistBinding(binding);
      await this.reply(frame, `当前模型已设为：${name}`);
      return;
    }
    if (!argument) { await this.reply(frame, `当前推理强度：${current.effort || '跟随模型默认'}`); return; }
    if (['default', 'auto', '默认', '自动'].includes(argument.toLowerCase())) {
      if (binding.codex) delete binding.codex.effort;
      if (binding.codex && !Object.keys(binding.codex).length) delete binding.codex;
      await this.persistBinding(binding);
      await this.reply(frame, '推理强度已改为跟随模型默认。');
      return;
    }
    if (!/^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(argument)) throw new HttpError(400, '推理强度格式无效。');
    binding.codex = { ...(binding.codex || {}), effort: argument };
    await this.persistBinding(binding);
    await this.reply(frame, `推理强度已设为：${argument}`);
  }

  accept(frame) {
    if (this.closed || this.paused) return Promise.resolve();
    const operation = this.inbound.then(() => this.handle(frame));
    this.inbound = operation.catch(() => {});
    this.inflight.add(operation);
    operation.then(() => this.inflight.delete(operation), () => this.inflight.delete(operation));
    return operation;
  }

  async drain() { await Promise.allSettled(this.inflight); }

  async close() {
    this.closed = true;
    clearInterval(this.retryTimer);
    for (const state of this.streams.values()) clearTimeout(state.timer);
    this.streams.clear();
    this.platform.off('task', this.taskListener);
    this.platform.off('change', this.changeListener);
    this.client.disconnect();
    await this.drain();
    if (this.platform.wecomGateway === this) this.platform.wecomGateway = null;
  }
}

export function wecomClientOptions(config, logger) {
  return {
    botId: config.wecomBotId, secret: config.wecomBotSecret,
    reconnectInterval: 1000, maxReconnectAttempts: -1, maxAuthFailureAttempts: -1,
    logger,
  };
}

export function bindWecomClientEvents(client, gateway, platform, log) {
  gateway.updateStatus({ status: 'connecting' });
  client.on('connected', () => gateway.updateStatus({ status: 'connecting', lastConnectedAt: new Date().toISOString() }));
  client.on('authenticated', () => {
    gateway.updateStatus({
      status: 'authenticated', authenticatedAt: new Date().toISOString(),
      reconnectAttempt: 0, reconnectAt: null, lastError: '',
    });
    gateway.resumeAfterReconnect();
  });
  client.on('reconnecting', attempt => gateway.updateStatus({
    status: 'reconnecting', reconnectAttempt: attempt,
    reconnectAt: new Date().toISOString(), lastDisconnectedAt: new Date().toISOString(),
  }));
  client.on('disconnected', reason => gateway.updateStatus({
    status: 'disconnected', lastDisconnectedAt: new Date().toISOString(),
    ...(typeof reason === 'string' && reason ? { lastError: platform.clean(reason) } : {}),
  }));
  client.on('error', error => {
    const message = error?.message || String(error);
    const authoritative = error?.code === 'WS_AUTH_FAILURE_EXHAUSTED' || error?.code === 'WS_RECONNECT_EXHAUSTED' || /Authentication failed/.test(message);
    gateway.updateStatus({ ...(authoritative ? { status: 'error' } : {}), lastError: platform.clean(message) });
    log(message);
  });
  for (const type of ['text', 'image', 'mixed', 'voice', 'file', 'video']) {
    client.on(`message.${type}`, frame => { gateway.accept(frame).catch(error => log(error.message)); });
  }
}

export async function startWecom(config, platform, consoleUrl, scope) {
  const log = (...values) => console.log(platform.clean(values.map(value => typeof value === 'string' ? value : JSON.stringify(value)).join(' ')));
  const logger = { debug() {}, info: log, warn: log, error: log };
  const client = new WSClient(wecomClientOptions(config, logger));
  const gateway = new WecomGateway(client, platform, consoleUrl, scope);
  bindWecomClientEvents(client, gateway, platform, log);
  client.connect();
  return gateway;
}
