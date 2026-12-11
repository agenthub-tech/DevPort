import { conversationGroups, taskDetail } from './conversations.mjs';

const activeStatuses = new Set(['queued', 'running', 'waiting_approval', 'cancelling']);

export function runtimeSummary(platform) {
  const config = platform.config;
  return {
    mode: config.mode,
    storage: platform.store?.database?.kind || (platform.store?.database ? 'postgres' : 'json-fixture'),
    personal: Boolean(config.personal),
    ownerId: config.personal ? 'owner' : null,
    imagePreparing: Boolean(platform.runtime?.building),
    imageError: platform.imageError || '',
    imageBuild: platform.runtime?.imageBuildStatus?.() || null,
    model: config.model || 'Codex 默认配置',
    modelKeyConfigured: Boolean(config.apiKey),
    customEndpoint: Boolean(config.baseUrl),
    wecomConfigured: platform.settings ? Object.values(platform.settings.value.projectWecom).some(record => record.botId) : Boolean(config.wecomBotId),
    projectWecom: Boolean(platform.settings),
    wecomStatus: platform.wecomStatus || 'not_configured',
    wecomAuthenticatedAt: platform.wecomAuthenticatedAt || null,
    wecomLastMessageAt: platform.wecomLastMessageAt || null,
    wecomLastReplyAt: platform.wecomLastReplyAt || null,
  };
}

export function taskSummary(task, state, conversations) {
  const conversation = conversations?.get(task.conversationId) || state?.conversations?.find(item => item.id === task.conversationId);
  return {
    id: task.id, projectId: task.projectId, workspaceId: task.workspaceId,
    userId: task.userId, source: task.source, status: task.status, conversationId: task.conversationId,
    threadName: conversation?.threadName || task.codex?.threadName || null,
    text: task.text.slice(0, 180), attachments: task.attachments || [], collaborationMode: task.collaborationMode || null, createdAt: task.createdAt,
    finishedAt: task.finishedAt || null, eventCount: task.events.length,
    lastEvent: task.events.length ? {
      at: task.events.at(-1).at, kind: task.events.at(-1).kind,
      text: task.events.at(-1).text.slice(0, 240),
    } : null,
    resultCount: task.repositories.length,
    transcriptRevision: task.transcriptRevision || 0,
    phase: task.phase || null,
    modelConnection: task.modelConnection || null,
    agent: task.agent || 'codex',
    deliveryStatus: task.deliveryError ? 'failed' : task.wecomDelivery ? 'sent' : 'none',
    pinned: conversation?.pinned === true,
    unread: conversation?.unread === true,
    archived: conversation?.archived === true,
  };
}

function workspaceTests(tests) {
  if (!tests) return null;
  return { ...tests, repositories: (tests.repositories || []).map(({ output, ...result }) => result) };
}

export function studioSnapshot(platform) {
  const state = platform.state;
  const conversations = new Map((state.conversations || []).map(conversation => [conversation.id, conversation]));
  const counts = new Map();
  const selected = new Set();
  const emitted = new Set();
  const latestByConversation = new Map();
  const tasks = [];
  for (let index = state.tasks.length - 1; index >= 0; index -= 1) {
    const task = state.tasks[index];
    counts.set(task.projectId, (counts.get(task.projectId) || 0) + 1);
    if (task.conversationId && !latestByConversation.has(task.conversationId)) latestByConversation.set(task.conversationId, task);
    const conversation = conversations.get(task.conversationId);
    const keepsMetadata = conversation?.pinned === true || conversation?.unread === true || conversation?.archived === true;
    if (tasks.length < 40 || activeStatuses.has(task.status) || !selected.has(task.projectId) || keepsMetadata) {
      tasks.push(taskSummary(task, state, conversations));
      selected.add(task.projectId);
      emitted.add(task.id);
    }
  }
  for (const conversation of state.conversations || []) {
    if (!conversation.pinned && !conversation.unread && !conversation.archived) continue;
    const task = latestByConversation.get(conversation.id);
    if (!task || emitted.has(task.id)) continue;
    tasks.push(taskSummary(task, state, conversations));
    emitted.add(task.id);
  }
  return {
    projects: state.projects.map(project => ({
      ...project,
      ...(platform.personal ? {
        wecom: platform.personal.wecom(project.id),
        wechat: platform.personal.wechat(project.id),
        clawbot: platform.personal.clawbot(project.id),
      } : {}),
      modelConnection: platform.connections?.reference(project.modelConnectionId) || null,
      taskCount: counts.get(project.id) || 0,
    })),
    workspaces: state.workspaces.map(workspace => ({
      id: workspace.id, projectId: workspace.projectId,
      status: workspace.status, error: workspace.error || '',
      step: workspace.step || '', plan: workspace.plan || [],
      setupFailed: workspace.setupFailed === true, setupCompleted: workspace.setupCompleted || 0,
      setupStatus: workspace.setupStatus || 'none', setupScope: workspace.setupScope || 'dependencies', setupError: workspace.setupError || '',
      tests: workspaceTests(workspace.tests),
      terminalCount: platform.terminals?.count(workspace.id) || 0,
      restoreRequired: workspace.restoreRequired === true,
      rebuildRequired: workspace.rebuildRequired === true, imageUpgrade: workspace.imageUpgrade || null, toolchains: workspace.toolchains || {},
    })),
    tasks,
    approvals: state.approvals.filter(approval => approval.status === 'pending').map(approval => ({
      id: approval.id, taskId: approval.taskId, projectId: approval.projectId,
      userId: approval.userId, status: approval.status, expiresAt: approval.expiresAt,
    })),
    runtime: runtimeSummary(platform),
  };
}

export function snapshotDelta(previous, next) {
  const delta = {};
  for (const collection of ['projects', 'workspaces', 'tasks', 'approvals']) {
    const oldItems = new Map(previous[collection].map(item => [item.id, JSON.stringify(item)]));
    const currentIds = new Set(next[collection].map(item => item.id));
    const upsert = next[collection].filter(item => oldItems.get(item.id) !== JSON.stringify(item));
    const remove = [...oldItems.keys()].filter(id => !currentIds.has(id));
    if (upsert.length || remove.length) delta[collection] = { upsert, remove };
  }
  if (JSON.stringify(previous.runtime) !== JSON.stringify(next.runtime)) delta.runtime = next.runtime;
  return delta;
}

export function studioEvents(platform) {
  const clients = new Map();
  const taskClients = new Map();
  let previous = studioSnapshot(platform);
  let revision = 0;
  let pending;
  const write = (response, event, value) => {
    if (clients.has(response) && !clients.get(response)()) { response.end(); clients.delete(response); return; }
    const payload = platform.clean(JSON.stringify(value));
    if (response.writableLength > 8 * 1024 * 1024) { response.destroy(); return; }
    response.write(`event: ${event}\ndata: ${payload}\n\n`);
  };
  const sendTask = (response, client) => {
    if (!client.valid()) { response.end(); taskClients.delete(response); return; }
    for (const taskId of client.taskIds) {
      const task = platform.state.tasks.find(item => item.id === taskId);
      if (!task) { response.end(); taskClients.delete(response); return; }
      const signature = JSON.stringify([task.transcriptRevision, task.status, task.phase, task.events.length, task.finishedAt, task.error, task.deliveryError, task.wecomDelivery, platform.state.approvals.filter(item => item.taskId === task.id)]);
      if (signature === client.signatures.get(taskId)) continue;
      const workspace = platform.state.workspaces.find(item => item.id === task.workspaceId);
      write(response, 'task', taskDetail(platform.state, task, client.revisions.get(taskId), {
        workingDirectory: workspace ? platform.runtime.cwd(workspace) : null,
      }));
      client.signatures.set(taskId, signature); client.revisions.set(taskId, task.transcriptRevision);
    }
  };
  const flush = () => {
    pending = undefined;
    for (const [response, client] of taskClients) sendTask(response, client);
    const next = studioSnapshot(platform);
    const delta = snapshotDelta(previous, next);
    previous = next;
    if (!Object.keys(delta).length) return;
    revision += 1;
    for (const response of clients.keys()) write(response, 'delta', { revision, delta });
  };
  const changed = () => {
    if ((clients.size || taskClients.size) && !pending) pending = setTimeout(flush, 60);
  };
  platform.on('change', changed);
  const heartbeat = setInterval(() => {
    for (const [response, valid] of clients) {
      if (!valid()) { response.end(); clients.delete(response); }
      else if (response.writableLength > 8 * 1024 * 1024) response.destroy();
      else response.write(': heartbeat\n\n');
    }
    for (const [response, client] of taskClients) {
      if (!client.valid()) { response.end(); taskClients.delete(response); }
      else if (response.writableLength > 8 * 1024 * 1024) response.destroy();
      else response.write(': heartbeat\n\n');
    }
  }, 20000);
  heartbeat.unref();
  return {
    connectTask(response, taskId, valid = () => true) {
      response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      response.flushHeaders();
      const group = conversationGroups(platform.state.tasks).find(entry => entry.tasks.some(task => task.id === taskId));
      const taskIds = [taskId, ...(group?.tasks.filter(task => task.id !== taskId && activeStatuses.has(task.status)).map(task => task.id) || [])];
      const client = { taskIds, valid, revisions: new Map(), signatures: new Map() };
      taskClients.set(response, client);
      response.on('close', () => taskClients.delete(response));
      sendTask(response, client);
    },
    connect(response, valid = () => true) {
      if (pending) clearTimeout(pending);
      flush();
      response.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      response.flushHeaders();
      clients.set(response, valid);
      response.on('close', () => clients.delete(response));
      write(response, 'snapshot', { revision, state: previous });
    },
    disconnect() {
      for (const response of clients.keys()) response.end();
      clients.clear();
      for (const response of taskClients.keys()) response.end();
      taskClients.clear();
    },
    close() {
      clearInterval(heartbeat);
      clearTimeout(pending);
      platform.off('change', changed);
      for (const response of clients.keys()) response.end();
      clients.clear();
      for (const response of taskClients.keys()) response.end();
      taskClients.clear();
    },
  };
}
