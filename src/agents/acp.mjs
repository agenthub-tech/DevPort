import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { AppServer } from '../app-server.mjs';

export class AcpClient extends EventEmitter {
  constructor(spec, agent) {
    super();
    this.agent = agent;
    this.wire = new AppServer(spec);
    const send = this.wire.send.bind(this.wire);
    this.wire.send = message => send({ jsonrpc: '2.0', ...message });
    this.permissions = new Map();
    this.tools = new Map();
    this.wire.on('failure', error => this.emit('failure', error));
    this.wire.on('request', request => this.permission(request));
    this.wire.on('notification', message => this.update(message));
  }

  get closed() { return this.wire.closed; }

  async start() {
    await this.wire.start(false);
    const result = await this.wire.request('initialize', { protocolVersion: 1, clientInfo: { name: 'devport', version: '0.1.0' }, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } });
    if (result.protocolVersion !== 1) throw new Error('编码工具未协商到 ACP v1。');
    this.capabilities = result.agentCapabilities || {};
  }

  async request(method, params) {
    if (method === 'thread/start' || method === 'thread/resume') {
      const resume = method === 'thread/resume';
      if (resume && !this.capabilities.loadSession) throw new Error('此编码工具不支持恢复会话，请开启新对话。');
      const response = await this.wire.request(resume ? 'session/load' : 'session/new', { cwd: params.cwd, mcpServers: [], ...(resume ? { sessionId: params.threadId } : {}) });
      this.sessionId = resume ? params.threadId : response.sessionId;
      if (typeof this.sessionId !== 'string' || !this.sessionId) throw new Error('编码工具未返回会话 ID。');
      this.instructions = params.developerInstructions || '';
      const safeMode = this.agent.permissionMode;
      if (!response.modes?.availableModes?.some(mode => mode.id === safeMode)) throw new Error(`编码工具未提供可验证的手动审批模式，拒绝运行。可用模式：${(response.modes?.availableModes || []).map(mode => mode.id).join('、') || '未声明'}`);
      await this.wire.request('session/set_mode', { sessionId: this.sessionId, modeId: safeMode });
      return { thread: { id: this.sessionId } };
    }
    if (method === 'turn/interrupt') { this.wire.send({ method: 'session/cancel', params: { sessionId: this.sessionId } }); return {}; }
    if (method !== 'turn/start' || this.active) throw new Error('不支持的编码工具操作或已有运行中的任务。');
    this.turnId = randomUUID();
    this.active = true;
    this.tools.clear();
    this.message = null;
    const prompt = [{ type: 'text', text: [this.instructions, ...params.input.map(item => item.text)].filter(Boolean).join('\n\n') }];
    this.instructions = '';
    this.wire.request('session/prompt', { sessionId: this.sessionId, prompt }, 3600000).then(result => {
      this.finishMessage();
      this.active = false;
      this.notify('turn/completed', { turn: { id: this.turnId, status: result.stopReason === 'end_turn' ? 'completed' : 'failed', ...(result.stopReason !== 'end_turn' ? { error: { message: `编码工具停止：${result.stopReason}` } } : {}) } });
    }, error => { this.active = false; this.emit('failure', error); });
    return { turn: { id: this.turnId } };
  }

  notify(method, params) { this.emit('notification', { method, params: { threadId: this.sessionId, turnId: this.turnId, ...params } }); }

  finishMessage() {
    if (!this.message) return;
    this.notify('item/completed', { item: { ...this.message, status: 'completed' } });
    this.message = null;
  }

  update({ method, params }) {
    if (!this.active || method !== 'session/update' || params?.sessionId !== this.sessionId) return;
    const update = params.update;
    if (update?.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text') {
      if (!this.message) {
        this.message = { id: randomUUID(), type: 'agentMessage', text: '' };
        this.notify('item/started', { item: this.message });
      }
      const delta = String(update.content.text).slice(0, 48000);
      this.message.text = (this.message.text + delta).slice(0, 48000);
      this.notify('item/agentMessage/delta', { itemId: this.message.id, delta });
    } else if (['tool_call', 'tool_call_update'].includes(update?.sessionUpdate) && typeof update.toolCallId === 'string') {
      this.finishMessage();
      if (this.tools.size >= 100 && !this.tools.has(update.toolCallId)) this.tools.delete(this.tools.keys().next().value);
      const tool = { ...this.tools.get(update.toolCallId), ...update };
      this.tools.set(tool.toolCallId, tool);
      const completed = ['completed', 'failed'].includes(tool.status);
      const output = (tool.content || []).map(item => item.type === 'content' && item.content?.type === 'text' ? item.content.text : item.type === 'diff' ? `${item.path}\n${item.newText || ''}` : '').filter(Boolean).join('\n').slice(0, 48000);
      this.notify(completed ? 'item/completed' : 'item/started', { item: { id: tool.toolCallId, type: 'toolCall', command: String(tool.title || tool.kind || '工具'), aggregatedOutput: output, status: completed ? tool.status : 'inProgress' } });
    } else if (update?.sessionUpdate === 'plan') {
      this.notify('item/completed', { item: { id: 'agent-plan', type: 'plan', status: 'completed', text: (update.entries || []).slice(0, 50).map(entry => `${entry.status}: ${entry.content}`).join('\n') } });
    }
  }

  permission(request) {
    const params = request.params;
    if (request.method !== 'session/request_permission' || !this.active || params?.sessionId !== this.sessionId) { this.wire.rejectRequest(request.id); return; }
    const options = Array.isArray(params.options) ? params.options : [];
    const allow = options.find(option => option.kind === 'allow_once' && typeof option.optionId === 'string');
    const deny = options.find(option => option.kind === 'reject_once' && typeof option.optionId === 'string');
    if (!allow || options.filter(option => option.kind === 'allow_once').length !== 1 || this.permissions.size >= 30) { this.wire.respond(request.id, { outcome: { outcome: 'cancelled' } }); return; }
    this.permissions.set(request.id, { allow, deny });
    this.emit('request', { id: request.id, method: 'agent/tool/requestApproval', params: { agent: this.agent.name, toolCall: params.toolCall } });
  }

  respond(id, result) {
    const options = this.permissions.get(id);
    this.permissions.delete(id);
    const selected = result.decision === 'accept' ? options?.allow : options?.deny;
    this.wire.respond(id, { outcome: selected ? { outcome: 'selected', optionId: selected.optionId } : { outcome: 'cancelled' } });
  }

  rejectRequest(id) { this.respond(id, { decision: 'decline' }); }
  close() { this.active = false; this.permissions.clear(); this.wire.close(); }
}
