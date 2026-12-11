import { randomUUID } from 'node:crypto';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { createAgentClient } from './agents/client.mjs';
import { agentVersion } from './agents/catalog.mjs';
import { validBranchName } from './repository-location.mjs';

const activeStatuses = new Set(['queued', 'running', 'waiting_approval', 'cancelling']);
const catalogTtl = 15000;
const goalStatuses = new Set(['active', 'paused', 'blocked', 'usageLimited', 'budgetLimited', 'complete']);
const goalActions = new Set(['goal-get', 'goal-set', 'goal-clear']);
const queueActions = new Set(['queue-list', 'queue-add', 'queue-update', 'queue-delete', 'queue-reorder', 'queue-start']);

const fail = (status, message) => Object.assign(new Error(message), { status });
const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

function workspacePath(root, value) {
  const candidate = resolve(root, value || '.');
  const location = relative(root, candidate);
  if (location.startsWith('..') || isAbsolute(location)) throw fail(400, '只能访问当前工作区中的文件。');
  return { absolute: candidate, relative: location.split(sep).join('/') };
}

function text(value, limit) {
  return typeof value === 'string' ? value.trim().slice(0, limit) : '';
}

function goalView(goal) {
  if (!goal || typeof goal !== 'object') return null;
  return {
    threadId: goal.threadId,
    objective: text(goal.objective, 8000),
    status: goalStatuses.has(goal.status) ? goal.status : 'active',
    tokenBudget: Number.isSafeInteger(goal.tokenBudget) && goal.tokenBudget > 0 ? goal.tokenBudget : null,
    tokensUsed: Number.isSafeInteger(goal.tokensUsed) && goal.tokensUsed >= 0 ? goal.tokensUsed : 0,
    timeUsedSeconds: Number.isFinite(goal.timeUsedSeconds) && goal.timeUsedSeconds >= 0 ? goal.timeUsedSeconds : 0,
    createdAt: goal.createdAt || null,
    updatedAt: goal.updatedAt || null,
  };
}

function threadView(thread, snippet) {
  return {
    id: thread.id,
    name: thread.name || null,
    preview: text(thread.preview, 240),
    snippet: text(snippet, 500) || null,
    updatedAt: thread.updatedAt || null,
    createdAt: thread.createdAt || null,
    historyMode: thread.historyMode || null,
    status: thread.status?.type || 'unknown',
    archived: thread.archived === true,
  };
}

function inputLabel(input) {
  if (input.type === 'text') return text(input.text, 16000);
  if (input.type === 'skill' || input.type === 'mention') return `[${input.type === 'skill' ? '技能' : '引用'}] ${text(input.name, 200)}`;
  if (['image', 'localImage', 'audio', 'localAudio'].includes(input.type)) return `[${input.type === 'image' || input.type === 'localImage' ? '图片' : '音频'}]`;
  return `[${text(input.type, 40) || '输入'}]`;
}

function queuedSubmissionView(submission) {
  const input = Array.isArray(submission?.input) ? submission.input : [];
  return {
    id: submission?.id || null,
    clientUserMessageId: submission?.clientUserMessageId || null,
    text: input.map(inputLabel).filter(Boolean).join('\n').slice(0, 16000),
    inputTypes: [...new Set(input.map(item => item?.type).filter(Boolean))],
  };
}

export function normalizeCodexOptions(input) {
  if (input === undefined || input === null) return null;
  if (typeof input !== 'object' || Array.isArray(input)) throw fail(400, 'Codex 选项必须是对象。');
  const options = {};
  if (input.model !== undefined && input.model !== null && input.model !== '') {
    const model = text(input.model, 160);
    if (!model || !/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(model)) throw fail(400, '模型名称无效。');
    options.model = model;
  }
  if (input.effort !== undefined && input.effort !== null && input.effort !== '') {
    const effort = text(input.effort, 32);
    if (!effort || !/^[A-Za-z][A-Za-z0-9_-]*$/.test(effort)) throw fail(400, '推理强度无效。');
    options.effort = effort;
  }
  return Object.keys(options).length ? options : null;
}

export function normalizeReviewTarget(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { type: 'uncommittedChanges' };
  if (input.type === undefined || input.type === 'uncommittedChanges') return { type: 'uncommittedChanges' };
  if (input.type === 'baseBranch') {
    const branch = text(input.branch, 200);
    if (!branch || !validBranchName(branch)) throw fail(400, '请选择有效的基础分支。');
    return { type: 'baseBranch', branch };
  }
  if (input.type === 'commit') {
    const sha = text(input.sha, 64);
    if (!/^[0-9a-f]{4,64}$/i.test(sha)) throw fail(400, '提交 SHA 无效。');
    return { type: 'commit', sha, title: text(input.title, 200) || null };
  }
  if (input.type === 'custom') {
    const instructions = text(input.instructions, 8000);
    if (!instructions) throw fail(400, '请填写审查要求。');
    return { type: 'custom', instructions };
  }
  throw fail(400, '不支持的审查范围。');
}

export function reviewLabel(target) {
  if (target.type === 'baseBranch') return `审查分支 ${target.branch} 的变更`;
  if (target.type === 'commit') return `审查提交 ${target.title || target.sha}`;
  if (target.type === 'custom') return target.instructions;
  return '审查未提交的代码变更';
}

function catalogView(results) {
  const models = (results.models?.data || []).filter(model => model && !model.hidden).map(model => ({
    id: model.id,
    model: model.model || model.id,
    displayName: model.displayName || model.model || model.id,
    description: model.description || '',
    isDefault: model.isDefault === true,
    defaultReasoningEffort: model.defaultReasoningEffort || null,
    supportedReasoningEfforts: (model.supportedReasoningEfforts || []).map(option => ({
      value: option.reasoningEffort,
      description: option.description || '',
    })).filter(option => option.value),
    serviceTiers: (model.serviceTiers || []).map(tier => ({ id: tier.id, name: tier.name || tier.id })),
  }));
  const skills = (results.skills?.data || []).flatMap(entry => (entry.skills || []).map(skill => ({
    name: skill.name,
    description: skill.shortDescription || skill.description || '',
    enabled: skill.enabled !== false,
  }))).filter(skill => skill.name && skill.enabled);
  const mcpServers = (results.mcp?.data || []).map(server => ({
    name: server.name,
    status: server.runtimeStatus || 'unknown',
    authStatus: server.authStatus || 'unknown',
    toolCount: Object.keys(server.tools || {}).length,
    serverName: server.serverInfo?.name || null,
    serverVersion: server.serverInfo?.version || null,
  }));
  const account = results.account?.account ? {
    type: results.account.account.type,
    email: results.account.account.email || null,
    planType: results.account.account.planType || null,
  } : null;
  const config = results.config?.config ? {
    model: results.config.config.model || null,
    modelProvider: results.config.config.model_provider || null,
    approvalPolicy: results.config.config.approval_policy || null,
    sandboxMode: results.config.config.sandbox_mode || null,
    modelReasoningEffort: results.config.config.model_reasoning_effort || null,
    webSearch: results.config.config.web_search || null,
    serviceTier: results.config.config.service_tier || null,
  } : null;
  const threads = (results.threads?.data || []).slice(0, 10).map(thread => ({
    id: thread.id,
    name: thread.name || null,
    preview: text(thread.preview, 240),
    updatedAt: thread.updatedAt || null,
    status: thread.status?.type || 'unknown',
    archived: thread.archived === true,
  }));
  return { models, skills, mcpServers, account, config, threads };
}

export class CodexService {
  constructor(platform) {
    this.platform = platform;
    this.tails = new Map();
    this.catalogCache = new Map();
    this.catalogPending = new Map();
  }

  invalidate(projectId) {
    for (const key of this.catalogCache.keys()) if (!projectId || key.startsWith(`${projectId}:`)) this.catalogCache.delete(key);
  }

  connection(project, task) {
    const reference = task?.modelConnection || (project.modelConnectionId ? this.platform.connections?.reference(project.modelConnectionId) : null);
    return reference ? this.platform.connections.resolve(reference) : this.platform.config;
  }

  target(project, task) {
    if ((project.agent || 'codex') !== 'codex') throw fail(400, '此对话由其他编码工具创建，不能使用 Codex 对话操作。');
    const workspace = this.platform.state.workspaces.find(item => item.id === project.workspaceId);
    if (!workspace || workspace.status !== 'ready') throw fail(409, '工作区尚未就绪。');
    return { workspace, connection: this.connection(project, task) };
  }

  async exclusive(key, operation) {
    const previous = this.tails.get(key) || Promise.resolve();
    const current = previous.catch(() => {}).then(operation);
    this.tails.set(key, current);
    try { return await current; }
    finally { if (this.tails.get(key) === current) this.tails.delete(key); }
  }

  async withClient(project, task, operation) {
    const target = this.target(project, task);
    return this.exclusive(target.workspace.id, async () => {
      const client = createAgentClient(this.platform.runtime, target.workspace, target.connection, 'codex');
      client.on('request', request => {
        if (request.method === 'currentTime/read') client.respond(request.id, { currentTimeAt: Math.floor(Date.now() / 1000) });
        else client.rejectRequest(request.id, `DevPort Codex 操作暂不支持 ${request.method}`);
      });
      try {
        await client.start();
        return await operation({
          client,
          workspace: target.workspace,
          cwd: this.platform.runtime.cwd(target.workspace),
          connection: target.connection,
        });
      } finally { client.close(); }
    });
  }

  async catalog(projectId, { refresh = false } = {}) {
    const project = this.platform.state.projects.find(item => item.id === projectId);
    if (!project) throw fail(404, '项目不存在。');
    this.target(project);
    const reference = project.modelConnectionId ? this.platform.connections?.reference(project.modelConnectionId) : null;
    const key = `${project.id}:${project.workspaceId}:${(project.agent || 'codex')}:${reference ? `${reference.id}:${reference.version}` : 'legacy'}`;
    const cached = this.catalogCache.get(key);
    if (!refresh && cached && Date.now() - cached.at < catalogTtl) return cached.value;
    if (this.catalogPending.has(key)) return this.catalogPending.get(key);
    const pending = this.withClient(project, null, async ({ client, cwd }) => {
      const methods = {
        models: ['model/list', { limit: 50 }],
        skills: ['skills/list', { cwds: [cwd] }],
        mcp: ['mcpServerStatus/list', { limit: 50, detail: 'toolsAndAuthOnly' }],
        account: ['account/read', { refreshToken: false }],
        config: ['config/read', { cwd }],
        threads: ['thread/list', { cwd, limit: 10, sortKey: 'updated_at', sortDirection: 'desc' }],
      };
      const entries = await Promise.all(Object.entries(methods).map(async ([name, [method, params]]) => {
        try { return [name, await client.request(method, params), null]; }
        catch (error) { return [name, null, String(error.message || error)]; }
      }));
      const results = {};
      const errors = {};
      for (const [name, value, error] of entries) {
        if (error) errors[name] = this.platform.clean(error).slice(0, 500);
        else results[name] = value;
      }
      return { ...catalogView(results), errors, generatedAt: new Date().toISOString() };
    });
    this.catalogPending.set(key, pending);
    try {
      const value = await pending;
      this.catalogCache.set(key, { at: Date.now(), value });
      return value;
    } finally { this.catalogPending.delete(key); }
  }

  async searchThreads(projectId, input = {}) {
    const project = this.platform.state.projects.find(item => item.id === projectId);
    if (!project) throw fail(404, '项目不存在。');
    this.target(project);
    const searchTerm = text(input.search, 200);
    if (!searchTerm) throw fail(400, '请输入要搜索的对话关键词。');
    const cursor = text(input.cursor, 500) || null;
    return this.withClient(project, null, async ({ client }) => {
      const response = await client.request('thread/search', {
        searchTerm,
        cursor,
        limit: 20,
        sortKey: 'updated_at',
        sortDirection: 'desc',
        archived: input.archived === true || input.archived === '1',
      });
      return {
        threads: (response.data || []).map(entry => threadView(entry.thread || {}, entry.snippet)),
        nextCursor: response.nextCursor || null,
      };
    });
  }

  async workspaceFiles(projectId, input = {}) {
    const project = this.platform.state.projects.find(item => item.id === projectId);
    if (!project) throw fail(404, '项目不存在。');
    this.target(project);
    const query = text(input.query, 500);
    const requested = text(input.path, 2000);
    return this.withClient(project, null, async ({ client, cwd }) => {
      if (query) {
        const response = await client.request('fuzzyFileSearch', { query, roots: [cwd] });
        const files = (response.files || []).slice(0, 100).flatMap(file => {
          try {
            const location = workspacePath(cwd, resolve(file.root || cwd, file.path));
            return [{
              name: file.file_name,
              path: location.relative,
              type: file.match_type === 'directory' ? 'directory' : 'file',
            }];
          } catch { return []; }
        });
        return { query, entries: files };
      }
      const location = workspacePath(cwd, requested);
      const metadata = await client.request('fs/getMetadata', { path: location.absolute });
      if (!metadata.isDirectory) throw fail(400, '只能浏览工作区中的文件夹。');
      const response = await client.request('fs/readDirectory', { path: location.absolute });
      const entries = (response.entries || []).map(entry => ({
        name: entry.fileName,
        path: [...location.relative.split('/').filter(Boolean), entry.fileName].join('/'),
        type: entry.isDirectory ? 'directory' : entry.isFile ? 'file' : 'other',
      })).filter(entry => entry.type !== 'other').sort((left, right) => {
        if (left.type !== right.type) return left.type === 'directory' ? -1 : 1;
        return left.name.localeCompare(right.name, 'zh-CN');
      });
      const parent = location.relative.split('/').slice(0, -1).join('/');
      return { path: location.relative, parent, entries };
    });
  }

  async readWorkspaceFile(projectId, value) {
    const project = this.platform.state.projects.find(item => item.id === projectId);
    if (!project) throw fail(404, '项目不存在。');
    this.target(project);
    return this.withClient(project, null, async ({ client, cwd }) => {
      const location = workspacePath(cwd, text(value, 2000));
      const metadata = await client.request('fs/getMetadata', { path: location.absolute });
      if (!metadata.isFile) throw fail(400, '请选择文件。');
      const response = await client.request('fs/readFile', { path: location.absolute });
      const dataBase64 = typeof response.dataBase64 === 'string' ? response.dataBase64 : '';
      if (dataBase64.length > 2_000_000) throw fail(413, '文件过大，请在终端中打开。');
      return { path: location.relative, dataBase64 };
    });
  }

  taskContext(task) {
    const project = this.platform.state.projects.find(item => item.id === task.projectId);
    if (!project) throw fail(404, '项目不存在。');
    const conversation = this.platform.state.conversations.find(item => item.id === task.conversationId);
    const threadId = task.threadId || conversation?.threadId;
    if (!threadId) throw fail(409, '此对话还没有可操作的 Codex 上下文。');
    if (conversation?.threadDeletedAt) throw fail(409, '对话已删除，请开启新对话。');
    return { project, conversation, threadId };
  }

  assertIdle(task, threadId) {
    if (this.platform.state.tasks.some(item => item.id !== task.id && item.threadId === threadId && activeStatuses.has(item.status))) {
      throw fail(409, '当前对话仍在执行，请先停止或等待本轮结束。');
    }
  }

  async refreshThreadState(task, title) {
    const affected = this.platform.state.tasks.filter(item => item.threadId === task.threadId || item.conversationId === task.conversationId);
    for (const item of affected) {
      if (title !== undefined) {
        if (!item.codex) item.codex = { notices: [] };
        item.codex.threadName = title;
      }
    }
    await this.platform.persist();
    for (const item of affected) this.platform.publish(item);
  }

  async threadAction(task, action, input = {}) {
    if (!['rename', 'archive', 'unarchive', 'delete', 'purge', 'fork', 'compact', 'read', 'revert', 'goal-get', 'goal-set', 'goal-clear', ...queueActions].includes(action)) throw fail(400, '不支持的 Codex 对话操作。');
    if (action === 'purge') return this.purgeConversation(task, input);
    const { project, conversation, threadId } = this.taskContext(task);
    this.target(project, task);
    if (!queueActions.has(action) && !goalActions.has(action)) this.assertIdle(task, threadId);
    if (action === 'delete' && input.confirmed !== true) throw fail(400, '删除对话需要明确确认。');

    let revertTask;
    if (action === 'revert') {
      const candidates = this.platform.state.tasks.filter(item => item.conversationId === task.conversationId && item.threadId === threadId && item.turnId && !item.codex?.contextRevertedAt);
      revertTask = candidates.at(-1);
      if (!revertTask) throw fail(409, '当前线程没有可回退的原生轮次。');
    }

    let goalInput;
    if (action === 'goal-set') {
      const objective = text(input.objective, 8000);
      if (!objective || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(objective)) throw fail(400, '目标内容不能为空或包含控制字符。');
      const status = input.status === undefined || input.status === null || input.status === '' ? 'active' : String(input.status);
      if (!goalStatuses.has(status)) throw fail(400, '目标状态无效。');
      const tokenBudget = input.tokenBudget === undefined || input.tokenBudget === null || input.tokenBudget === '' ? null : Number(input.tokenBudget);
      if (tokenBudget !== null && (!Number.isSafeInteger(tokenBudget) || tokenBudget <= 0)) throw fail(400, '目标 Token 预算必须是正整数。');
      goalInput = { objective, status, tokenBudget };
    }

    let queueText;
    if (action === 'queue-add' || action === 'queue-update') {
      const raw = typeof input.text === 'string' ? input.text.trim() : '';
      if (!raw || raw.length > 16000) throw fail(400, '队列消息不能为空或超过 16000 个字符。');
      queueText = this.platform.clean(raw).slice(0, 16000);
      if (!queueText) throw fail(400, '队列消息不能为空。');
    }
    let queuedSubmissionId;
    if (['queue-update', 'queue-delete', 'queue-start'].includes(action)) {
      queuedSubmissionId = text(input.queuedSubmissionId, 200);
      if (!queuedSubmissionId || /[\x00-\x1f\x7f]/.test(queuedSubmissionId)) throw fail(400, '队列项 ID 无效。');
    }
    let queuedSubmissionIds;
    if (action === 'queue-reorder') {
      if (!Array.isArray(input.queuedSubmissionIds) || input.queuedSubmissionIds.length > 500) throw fail(400, '队列排序列表无效。');
      queuedSubmissionIds = input.queuedSubmissionIds.map(value => text(value, 200));
      if (queuedSubmissionIds.some(value => !value || /[\x00-\x1f\x7f]/.test(value)) || new Set(queuedSubmissionIds).size !== queuedSubmissionIds.length) throw fail(400, '队列排序列表无效。');
    }

    if (action === 'queue-start') {
      this.assertIdle(task, threadId);
      const queuedSubmission = await this.withClient(project, task, async ({ client }) => {
        let cursor = null;
        for (let page = 0; page < 10; page += 1) {
          const response = await client.request('thread/queue/list', { threadId, cursor, limit: 100 });
          const found = (response.data || []).find(item => item.id === queuedSubmissionId);
          if (found) return found;
          cursor = response.nextCursor || null;
          if (!cursor) break;
        }
        return null;
      });
      if (!queuedSubmission) throw fail(404, '待发送消息不存在或已开始处理。');
      const started = await this.platform.startQueuedSubmission(task, threadId, queuedSubmissionView(queuedSubmission));
      return { task: started };
    }

    const activeTask = this.platform.state.tasks.find(item => item.threadId === threadId && activeStatuses.has(item.status));
    const activeClient = activeTask ? this.platform.clients?.get(activeTask.id) : null;
    const run = operation => {
      if (activeTask) {
        if (!activeClient || activeClient.closed) throw fail(409, '当前对话正在切换执行，请稍后再试。');
        return operation({ client: activeClient });
      }
      this.assertIdle(task, threadId);
      return this.withClient(project, task, operation);
    };

    const result = await run(async ({ client }) => {
      if (action === 'rename') {
        const name = text(input.name, 200);
        if (!name || /[\x00-\x1f\x7f]/.test(name)) throw fail(400, '线程名称不能为空，也不能包含控制字符。');
        await client.request('thread/name/set', { threadId, name });
        return { name };
      }
      if (action === 'archive') { await client.request('thread/archive', { threadId }); return {}; }
      if (action === 'unarchive') { await client.request('thread/unarchive', { threadId }); return {}; }
      if (action === 'delete') { await client.request('thread/delete', { threadId }); return {}; }
      if (action === 'fork') {
        const response = await client.request('thread/fork', { threadId });
        const forkedThreadId = response.thread?.id;
        if (typeof forkedThreadId !== 'string' || !forkedThreadId) throw fail(502, 'Codex 未返回复制后的线程 ID。');
        return { threadId: forkedThreadId };
      }
      if (action === 'compact') {
        let settle;
        const completed = new Promise(resolve => { settle = resolve; });
        client.on('notification', notification => {
          if (notification.params?.threadId !== threadId) return;
          if (['context/compacted', 'thread/compacted', 'turn/completed'].includes(notification.method)) settle(true);
        });
        await client.request('thread/compact/start', { threadId });
        const done = await Promise.race([completed, delay(30000).then(() => false)]);
        return { started: true, completed: done };
      }
      if (action === 'revert') {
        const nativeThread = await client.request('thread/read', { threadId, includeTurns: false });
        const historyMode = nativeThread.thread?.historyMode || 'legacy';
        if (historyMode === 'paginated') await client.request('thread/revert', { threadId, beforeTurnId: revertTask.turnId });
        else await client.request('thread/rollback', { threadId, numTurns: 1 });
        return { reverted: true, taskId: revertTask.id, beforeTurnId: revertTask.turnId, historyMode };
      }
      if (action === 'goal-get') {
        const response = await client.request('thread/goal/get', { threadId });
        return { goal: goalView(response.goal) };
      }
      if (action === 'goal-set') {
        const response = await client.request('thread/goal/set', { threadId, ...goalInput });
        return { goal: goalView(response.goal) };
      }
      if (action === 'goal-clear') {
        await client.request('thread/goal/clear', { threadId });
        return { cleared: true };
      }
      if (action === 'queue-list') {
        const response = await client.request('thread/queue/list', {
          threadId,
          cursor: text(input.cursor, 500) || null,
          limit: 50,
        });
        return {
          items: (response.data || []).map(queuedSubmissionView),
          nextCursor: response.nextCursor || null,
        };
      }
      if (action === 'queue-add') {
        const response = await client.request('thread/queue/add', {
          threadId,
          input: [{ type: 'text', text: queueText, text_elements: [] }],
          clientUserMessageId: randomUUID(),
        });
        return { item: queuedSubmissionView(response.queuedSubmission) };
      }
      if (action === 'queue-update') {
        const response = await client.request('thread/queue/update', {
          threadId,
          queuedSubmissionId,
          input: [{ type: 'text', text: queueText, text_elements: [] }],
        });
        return { item: queuedSubmissionView(response.queuedSubmission) };
      }
      if (action === 'queue-delete') {
        const response = await client.request('thread/queue/delete', { threadId, queuedSubmissionId });
        return { deleted: response.deleted === true };
      }
      if (action === 'queue-reorder') {
        await client.request('thread/queue/reorder', { threadId, queuedSubmissionIds });
        return { queuedSubmissionIds };
      }
      const response = await client.request('thread/read', { threadId, includeTurns: false });
      const turns = await client.request('thread/turns/list', { threadId, limit: 20, sortDirection: 'desc', itemsView: 'summary' });
      return {
        thread: {
          id: response.thread.id,
          name: response.thread.name || null,
          model: response.thread.model || null,
          reasoningEffort: response.thread.reasoningEffort || null,
          status: response.thread.status?.type || null,
          createdAt: response.thread.createdAt || null,
          updatedAt: response.thread.updatedAt || null,
          cwd: response.thread.cwd || null,
        },
        turns: (turns.data || []).map(turn => ({
          id: turn.id,
          status: turn.status,
          startedAt: turn.startedAt || null,
          completedAt: turn.completedAt || null,
          durationMs: turn.durationMs || null,
        })),
      };
    });

    if (action === 'rename') {
      conversation.threadName = result.name;
      await this.refreshThreadState(task, result.name);
    } else if (action === 'archive') {
      conversation.archived = true;
      conversation.archivedAt = new Date().toISOString();
      await this.platform.persist();
    } else if (action === 'unarchive') {
      conversation.archived = false;
      delete conversation.archivedAt;
      await this.platform.persist();
    } else if (action === 'delete') {
      conversation.threadDeletedAt = new Date().toISOString();
      conversation.threadId = null;
      await this.platform.persist();
    } else if (action === 'fork') {
      const continuationId = task.source === 'console' ? `studio-fork-${randomUUID()}` : `${task.source}-fork-${randomUUID()}`;
      const forkedConversation = {
        id: `conv_${randomUUID().replaceAll('-', '').slice(0, 12)}`,
        projectId: task.projectId,
        userId: task.userId,
        externalId: continuationId,
        source: task.source,
        threadId: result.threadId,
        threadName: conversation.threadName || task.codex?.threadName || null,
        connectionVersion: this.platform.connectionVersion(task),
        agentVersion: task.agentVersion || agentVersion(task.agent || 'codex'),
        forkedFromThreadId: threadId,
      };
      this.platform.state.conversations.push(forkedConversation);
      await this.platform.persist();
      return { ...result, continuationId, conversationId: forkedConversation.id, forkedFromThreadId: threadId };
    } else if (action === 'revert') {
      const revertedTask = this.platform.state.tasks.find(item => item.id === result.taskId);
      if (revertedTask) {
        if (!revertedTask.codex) revertedTask.codex = { notices: [] };
        revertedTask.codex.contextRevertedAt = new Date().toISOString();
      }
      conversation.contextRevertedAt = new Date().toISOString();
      conversation.contextRevertedTurnId = result.beforeTurnId;
      await this.platform.persist();
    }
    if (!['read', 'goal-get', 'queue-list'].includes(action)) this.platform.emit('change');
    return result;
  }

  async purgeConversation(task, input) {
    if (input.confirmed !== true) throw fail(400, '永久删除对话需要明确确认。');
    const conversation = this.platform.state.conversations.find(item => item.id === task.conversationId);
    if (!conversation) throw fail(404, '对话记录不存在。');
    const project = this.platform.state.projects.find(item => item.id === task.projectId);
    let nativeDeleted = false;
    let nativeError = null;
    if (conversation.threadId && !conversation.threadDeletedAt && project) {
      try {
        await this.withClient(project, task, ({ client }) => client.request('thread/delete', { threadId: conversation.threadId }));
        nativeDeleted = true;
      } catch (error) {
        nativeError = this.platform.clean(String(error.message || error)).slice(0, 1000);
      }
    }
    const taskIds = new Set(this.platform.state.tasks.filter(item => item.conversationId === conversation.id).map(item => item.id));
    this.platform.state.tasks = this.platform.state.tasks.filter(item => !taskIds.has(item.id));
    this.platform.state.approvals = this.platform.state.approvals.filter(item => !taskIds.has(item.taskId));
    this.platform.state.messages = this.platform.state.messages.filter(item => !taskIds.has(item.taskId));
    this.platform.state.bindings = this.platform.state.bindings.filter(item => !(
      item.projectId === conversation.projectId
      && item.userId === conversation.userId
      && item.conversationId === conversation.externalId
    ));
    this.platform.state.conversations = this.platform.state.conversations.filter(item => item.id !== conversation.id);
    await this.platform.persist();
    this.platform.emit('change');
    return { purged: true, conversationId: conversation.id, nativeDeleted, nativeError };
  }
}
