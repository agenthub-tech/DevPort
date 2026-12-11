import { HttpError } from './platform.mjs';
import { agentVersion } from './agents/catalog.mjs';

function scope(task) {
  return JSON.stringify([task.projectId, task.userId, task.source, task.conversationId || task.id]);
}

function environment(task) {
  return JSON.stringify([task.workspaceId, task.agent || 'codex', task.agentVersion || agentVersion('codex'), task.modelConnection?.id, task.modelConnection?.version]);
}

function conversationMetadata(conversation) {
  return {
    pinned: conversation?.pinned === true,
    unread: conversation?.unread === true,
    archived: conversation?.archived === true,
  };
}

export function conversationGroups(tasks) {
  const latest = new Map();
  const groups = [];
  for (const task of tasks) {
    const key = scope(task);
    let group = latest.get(key);
    if (!group || group.environment !== environment(task) || task.threadId && group.threadId && task.threadId !== group.threadId) {
      group = { id: task.id, environment: environment(task), tasks: [] };
      latest.set(key, group); groups.push(group);
    }
    if (task.threadId) group.threadId = task.threadId;
    group.tasks.push(task);
  }
  return groups;
}

export function taskDetail(state, task, after, { workingDirectory = null } = {}) {
  const incremental = Number.isSafeInteger(after) && after >= 0 && after <= task.transcriptRevision;
  const conversation = state.conversations.find(item => item.id === task.conversationId);
  const previous = state.tasks.slice(0, state.tasks.indexOf(task)).findLast(item => task.threadId && item.threadId === task.threadId && scope(item) === scope(task) && environment(item) === environment(task));
  const metadata = conversationMetadata(conversation);
  return {
    ...task,
    ...(incremental ? { items: task.items.filter(item => item.revision > after), itemIds: task.items.map(item => item.id), itemsDelta: true } : {}),
    previousTaskId: previous?.id || null,
    continuationId: task.source === 'console' ? conversation?.externalId || null : null,
    workingDirectory,
    thread: {
      id: conversation?.threadId || task.threadId || null,
      name: conversation?.threadName || task.codex?.threadName || null,
      ...metadata,
      archivedAt: conversation?.archivedAt || null,
      deletedAt: conversation?.threadDeletedAt || null,
      forkedFromThreadId: conversation?.forkedFromThreadId || null,
      revertedAt: task.codex?.contextRevertedAt || null,
    },
    approvals: state.approvals.filter(approval => approval.taskId === task.id),
  };
}

function transcriptTask(task) {
  return {
    id: task.id, projectId: task.projectId, conversationId: task.conversationId, threadId: task.threadId,
    userId: task.userId, source: task.source, text: task.text, createdAt: task.createdAt,
    startedAt: task.startedAt || null, finishedAt: task.finishedAt || null,
    status: task.status, phase: task.phase, error: task.error,
    agent: task.agent || 'codex',
    attachments: task.attachments || [], collaborationMode: task.collaborationMode || null,
    transcriptVersion: task.transcriptVersion, transcriptRevision: task.transcriptRevision,
    items: task.items || [], itemsTruncated: task.itemsTruncated,
    codex: task.codex || null,
    resultCount: task.repositories?.length || 0, deliveryError: task.deliveryError, wecomDelivery: task.wecomDelivery,
    ...(!task.transcriptVersion ? { events: task.events, summary: task.summary } : {}),
  };
}

export function conversationPage(state, taskId, before) {
  const anchor = state.tasks.find(task => task.id === taskId);
  if (!anchor) throw new HttpError(404, '对话不存在');
  const group = conversationGroups(state.tasks.filter(task => scope(task) === scope(anchor))).find(entry => entry.tasks.some(task => task.id === taskId));
  const end = before ? group.tasks.findIndex(task => task.id === before) : group.tasks.length;
  if (end < 0) throw new HttpError(400, '消息游标已失效');
  const tasks = [];
  let bytes = 0;
  let position = end - 1;
  for (; position >= 0 && tasks.length < 12; position -= 1) {
    const item = transcriptTask(group.tasks[position]);
    const size = Buffer.byteLength(JSON.stringify(item));
    if (tasks.length && bytes + size > 512 * 1024) break;
    bytes += size; tasks.unshift(item);
  }
  return { id: group.id, tasks, next: position >= 0 ? tasks[0].id : null, ...(!before ? { latest: taskDetail(state, group.tasks.at(-1)) } : {}) };
}

export function conversationList(state, projectId, before) {
  const positions = new Map(state.tasks.map((task, index) => [task.id, index]));
  const groups = conversationGroups(state.tasks.filter(task => task.projectId === projectId)).sort((left, right) => positions.get(right.tasks.at(-1).id) - positions.get(left.tasks.at(-1).id));
  const position = before ? groups.findIndex(group => group.id === before) : -1;
  if (before && position < 0) throw new HttpError(400, '对话游标已失效');
  const page = groups.slice(position + 1, position + 31);
  return { conversations: page.map(group => {
    const first = group.tasks[0];
    const last = group.tasks.at(-1);
    const conversation = state.conversations.find(item => item.id === last.conversationId);
    const attachmentText = (first.attachments || []).map(item => item.type === 'image' ? `[图片] ${item.name}` : item.type === 'file' ? `[文件] ${item.name}` : `[引用] ${item.name}`).join(' · ');
    return {
      id: group.id, taskId: last.id, text: (first.text || attachmentText || '（附件消息）').slice(0, 180),
      source: last.source, userId: last.userId, status: last.status, turns: group.tasks.length,
      updatedAt: last.createdAt, ...conversationMetadata(conversation),
    };
  }), next: groups.length > position + 31 ? page.at(-1).id : null };
}
