import { secretTerms } from './redaction.mjs';

const textLimit = 24000;
const detailLimit = 48000;
const itemLimit = 100;
const noticeLimit = 24;
const planStepLimit = 50;
const turnDiffLimit = 120000;

const stringFields = [
  'text', 'command', 'cwd', 'aggregatedOutput', 'output', 'phase', 'server', 'tool',
  'query', 'path', 'savedPath', 'revisedPrompt', 'review', 'name', 'namespace',
  'agentPath', 'agentThreadId', 'progress', 'stdin', 'activityKind',
];
const numberFields = ['exitCode', 'durationMs'];

const detailFields = {
  agentMessage: ['phase', 'questions', 'memoryCitation', 'delivery'],
  functionCallOutput: ['name', 'namespace', 'output'],
  mcpToolCall: ['server', 'tool', 'arguments', 'result', 'error', 'durationMs'],
  dynamicToolCall: ['namespace', 'tool', 'arguments', 'contentItems', 'success', 'durationMs'],
  collabAgentToolCall: ['tool', 'prompt', 'model', 'reasoningEffort', 'receiverThreadIds', 'agentsStates'],
  subAgentActivity: ['kind', 'agentThreadId', 'agentPath'],
  webSearch: ['query', 'action', 'results'],
  imageView: ['path'],
  imageGeneration: ['failure', 'savedPath', 'revisedPrompt', 'transparentBackground'],
  enteredReviewMode: ['review'],
  exitedReviewMode: ['review'],
  hookPrompt: ['fragments'],
  sleep: ['durationMs'],
};

const detailLabels = {
  phase: '阶段', questions: '问题', memoryCitation: '记忆引用', delivery: '投递方式',
  name: '名称', namespace: '命名空间', output: '输出', server: '服务', tool: '工具',
  arguments: '参数', result: '结果', error: '错误', durationMs: '耗时（毫秒）',
  contentItems: '内容', success: '成功', prompt: '提示词', model: '模型',
  reasoningEffort: '推理强度', receiverThreadIds: '目标线程', agentsStates: '代理状态',
  kind: '类型', agentThreadId: '代理线程', agentPath: '代理路径', query: '查询',
  action: '动作', results: '结果', path: '路径', failure: '失败原因', savedPath: '保存路径',
  revisedPrompt: '修订后的提示词', transparentBackground: '透明背景', review: '审查结果',
  fragments: '片段',
};

const valueText = value => {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value === 'string') return value;
  try { return JSON.stringify(value, null, 2); } catch { return String(value); }
};

const bounded = (value, limit = detailLimit) => String(value ?? '').slice(0, limit);

function userMessageText(content) {
  if (!Array.isArray(content)) return '';
  return content
    .filter(part => part?.type === 'text' && typeof part.text === 'string')
    .map(part => part.text)
    .join('\n')
    .trim();
}

export function cleanStream(value, clean, secrets, terms = secretTerms(secrets)) {
  value = clean(value);
  let end = value.length;
  for (const term of terms) {
    for (let length = Math.min(term.length - 1, value.length); length > 0; length -= 1) {
      if (value.endsWith(term.slice(0, length))) { end = Math.min(end, value.length - length); break; }
    }
  }
  const possibleKey = value.match(/(?:\bsk-[A-Za-z0-9_-]*|\bsk|\bs)$/);
  if (possibleKey) end = Math.min(end, possibleKey.index);
  return clean(value.slice(0, end));
}

export function settleTranscript(task, status = 'interrupted') {
  for (const item of task.items || []) {
    if (item.status !== 'inProgress') continue;
    item.status = status;
    item.revision = ++task.transcriptRevision;
  }
}

export class TranscriptCapture {
  constructor(task, { clean, secrets, changed }) {
    this.task = task;
    this.clean = clean;
    this.secrets = secrets;
    this.changed = changed;
    this.records = new Map();
    this.dirty = new Set();
  }

  codex() {
    if (!this.task.codex) this.task.codex = { notices: [] };
    if (!Array.isArray(this.task.codex.notices)) this.task.codex.notices = [];
    return this.task.codex;
  }

  touch() {
    this.task.transcriptRevision = (this.task.transcriptRevision || 0) + 1;
    this.changed();
  }

  notice(level, method, text) {
    const message = bounded(this.clean(String(text || '')), 4000).trim();
    if (!message) return;
    const notices = this.codex().notices;
    const previous = notices.at(-1);
    if (previous?.method === method && previous.text === message) return;
    notices.push({ at: new Date().toISOString(), level, method, text: message });
    if (notices.length > noticeLimit) notices.splice(0, notices.length - noticeLimit);
    this.touch();
  }

  accept(method, params = {}) {
    if (this.closed) return;
    if (method === 'item/started' || method === 'item/completed') {
      this.acceptItem(method, params);
      return;
    }
    if (method.startsWith('item/')) {
      this.acceptItemUpdate(method, params);
      return;
    }
    if (this.acceptMetadata(method, params)) return;
    if (['turn/started', 'turn/completed', 'thread/started', 'thread/closed'].includes(method)) return;
    if (method.endsWith('/delta')) return;
    const error = params.error?.message || params.message || params.summary || params.reason || params.status || params.authMode || params.planType;
    const fallback = error || bounded(JSON.stringify(params), 1600);
    this.notice(method.includes('error') || method.includes('failed') ? 'error' : 'info', method, fallback);
  }

  acceptItem(method, params) {
    const incoming = params.item;
    if (!incoming || typeof incoming !== 'object' || typeof incoming.id !== 'string' || typeof incoming.type !== 'string') return;
    if (incoming.type === 'reasoning' && !incoming.summary?.length) return;
    const item = this.record(incoming.id, incoming.type);
    const completed = method === 'item/completed';
    if (item.done && !completed) return;
    item.done = completed;
    item.status = typeof incoming.status === 'string' ? incoming.status : completed ? 'completed' : 'inProgress';
    for (const field of stringFields) {
      if (typeof incoming[field] !== 'string') continue;
      item[field] = bounded(incoming[field], textLimit * 2);
      if (incoming[field].length > textLimit) item.truncated = true;
    }
    for (const field of numberFields) if (Number.isFinite(incoming[field])) item[field] = incoming[field];
    if (incoming.type === 'subAgentActivity' && typeof incoming.kind === 'string') item.activityKind = incoming.kind;
    if (incoming.type === 'reasoning') item.text = (incoming.summary || []).map(String).join('\n\n').slice(0, textLimit * 2);
    if (incoming.type === 'functionCallOutput') item.text = valueText(incoming.output);
    if (incoming.type === 'userMessage' && Array.isArray(incoming.content)) item.contentText = userMessageText(incoming.content);
    if (Array.isArray(incoming.changes)) this.copyChanges(item, incoming.changes);
    const detail = incoming.type === 'userMessage' ? '' : this.describeItem(incoming);
    if (detail) item.detail = detail;
    this.markDirty(item);
  }

  acceptItemUpdate(method, params) {
    if (typeof params.itemId !== 'string') return;
    if (method === 'item/mcpToolCall/progress') {
      const item = this.record(params.itemId, 'mcpToolCall');
      if (typeof params.message === 'string') item.progress = bounded(params.message, 4000);
      this.markDirty(item);
      return;
    }
    if (method === 'item/commandExecution/terminalInteraction') {
      const item = this.record(params.itemId, 'commandExecution');
      if (typeof params.stdin === 'string') item.stdin = bounded(params.stdin, 4000);
      this.markDirty(item);
      return;
    }
    if (method === 'item/fileChange/patchUpdated') {
      const item = this.record(params.itemId, 'fileChange');
      if (Array.isArray(params.changes)) this.copyChanges(item, params.changes);
      this.markDirty(item);
      return;
    }
    if (method === 'item/reasoningSummary/partAdded') return;
    if (method === 'item/reasoning/textDelta') return;
    if (typeof params.delta !== 'string') return;
    const segment = method.split('/')[1];
    const types = { agentMessage: 'agentMessage', commandExecution: 'commandExecution', plan: 'plan', fileChange: 'fileChange', reasoningSummary: 'reasoning' };
    const type = types[segment] || segment;
    const item = this.record(params.itemId, type);
    if (item.done) return;
    const field = method === 'item/commandExecution/outputDelta' ? 'aggregatedOutput' : method === 'item/fileChange/outputDelta' ? 'output' : 'text';
    item[field] = bounded((item[field] || '') + params.delta, textLimit * 2);
    if (item[field].length > textLimit) item.truncated = true;
    this.markDirty(item);
  }

  acceptMetadata(method, params) {
    const codex = this.codex();
    if (method === 'turn/plan/updated') {
      const plan = Array.isArray(params.plan) ? params.plan.slice(0, planStepLimit) : [];
      codex.plan = {
        explanation: bounded(this.clean(String(params.explanation || '')), 4000),
        steps: plan.map(step => ({ step: bounded(this.clean(String(step.step || '')), 2000), status: String(step.status || 'pending') })),
        updatedAt: new Date().toISOString(),
      };
      this.touch();
      return true;
    }
    if (method === 'thread/tokenUsage/updated') {
      codex.tokenUsage = JSON.parse(this.clean(JSON.stringify(params.tokenUsage || null)));
      this.touch();
      return true;
    }
    if (method === 'turn/diff/updated') {
      const diff = String(params.diff || '');
      codex.turnDiff = bounded(this.clean(diff), turnDiffLimit);
      codex.turnDiffTruncated = diff.length > turnDiffLimit;
      this.touch();
      return true;
    }
    if (method === 'thread/name/updated') {
      codex.threadName = bounded(this.clean(String(params.threadName || '')), 200);
      this.touch();
      return true;
    }
    if (method === 'warning' || method === 'guardian/warning') {
      this.notice('warning', method, params.message || params.summary || 'Codex 返回一条警告。');
      return true;
    }
    if (method === 'error') {
      this.notice('error', method, params.error?.message || params.message || 'Codex 返回错误。');
      return true;
    }
    if (['context/compacted', 'thread/goal/updated', 'thread/goal/cleared', 'model/rerouted', 'account/rateLimits/updated', 'account/updated', 'mcp/server/status/updated', 'model/verification', 'deprecation/notice', 'hook/started', 'hook/completed', 'item/guardianApprovalReview/started', 'item/guardianApprovalReview/completed'].includes(method)) {
      const text = params.message || params.summary || params.reason || params.status || params.threadName || bounded(JSON.stringify(params), 1600);
      this.notice(method.includes('error') || params.error ? 'error' : 'info', method, text);
      return true;
    }
    return false;
  }

  describeItem(incoming) {
    const fields = detailFields[incoming.type] || Object.keys(incoming).filter(field => !['id', 'type', 'status'].includes(field));
    const rows = [];
    for (const field of fields) {
      if (field === 'content' && incoming.type === 'reasoning') continue;
      const value = valueText(incoming[field]);
      if (!value) continue;
      rows.push(`${detailLabels[field] || field}: ${value}`);
    }
    return rows.length ? bounded(rows.join('\n\n')) : '';
  }

  copyChanges(item, changes) {
    let remaining = textLimit;
    item.changes = changes.slice(0, 20).map(change => {
      const diff = String(change.diff || '');
      const excerpt = diff.slice(0, remaining);
      remaining -= excerpt.length;
      if (excerpt.length < diff.length) item.truncated = true;
      return {
        path: bounded(this.clean(String(change.path || '')), 2000),
        kind: ['add', 'delete', 'update'].includes(change.kind?.type) ? change.kind.type : 'unknown',
        movePath: change.kind?.move_path ? bounded(this.clean(change.kind.move_path), 2000) : null,
        diff: bounded(this.clean(diff), excerpt.length),
      };
    });
    if (changes.length > 20) item.truncated = true;
  }

  markDirty(item) {
    this.dirty.add(item.id);
    if (!this.timer) this.timer = setTimeout(() => this.flush(), 80);
  }

  record(id, type) {
    if (!this.records.has(id)) {
      if (this.records.size >= itemLimit) {
        const oldest = this.records.keys().next().value;
        this.records.delete(oldest);
        this.dirty.delete(oldest);
        this.task.items = this.task.items.filter(item => item.id !== oldest);
        this.task.itemsTruncated = true;
      }
      this.records.set(id, { id, type, status: 'inProgress' });
    }
    return this.records.get(id);
  }

  flush() {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.dirty.size) return;
    const secrets = this.secrets();
    const terms = secretTerms(secrets);
    for (const id of this.dirty) {
      const raw = this.records.get(id);
      const item = { id, type: raw.type, status: raw.status, revision: ++this.task.transcriptRevision, truncated: Boolean(raw.truncated) };
      const sanitize = value => {
        const cleaned = raw.done && !raw.truncated ? this.clean(value) : cleanStream(value, this.clean, secrets, terms);
        if (cleaned.length > textLimit) item.truncated = true;
        return cleaned.slice(0, textLimit);
      };
      for (const field of [...stringFields, 'detail']) if (typeof raw[field] === 'string') item[field] = sanitize(raw[field]);
      if (raw.type === 'userMessage' && typeof raw.contentText === 'string') item.text = sanitize(raw.contentText);
      for (const field of numberFields) if (Number.isFinite(raw[field])) item[field] = raw[field];
      if (raw.changes) item.changes = raw.changes.map(change => ({
        path: sanitize(change.path), kind: change.kind,
        movePath: change.movePath ? sanitize(change.movePath) : null,
        diff: sanitize(change.diff),
      }));
      const position = this.task.items.findIndex(candidate => candidate.id === id);
      if (position < 0) this.task.items.push(item);
      else this.task.items[position] = item;
      if (raw.done && raw.type === 'agentMessage') this.task.summary = item.text || '';
    }
    this.dirty.clear();
    this.changed();
  }

  close(status) {
    this.flush();
    settleTranscript(this.task, status);
    this.closed = true;
    this.records.clear();
  }
}
