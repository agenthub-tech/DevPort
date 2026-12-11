export const desktopApps = [
  { id: 'desktop', label: '桌面', icon: 'home', title: '项目电脑' },
  { id: 'files', label: '代码库', icon: 'folder', title: '代码库' },
  { id: 'tasks', label: 'Codex', icon: 'sparkles', title: 'Codex', composer: true },
  { id: 'terminal', label: '终端', icon: 'terminal', title: '终端' },
  { id: 'environment', label: '系统', icon: 'settings', title: '系统信息' },
];

export function computerView(app) {
  const definition = desktopApps.find(item => item.id === app) || desktopApps[0];
  return { ...definition, kind: 'monitor', composer: Boolean(definition.composer) };
}

export function isWecomRecord(taskId, task) {
  return Boolean(taskId && taskId === task?.id && task.source === 'wecom');
}

export function conversationEntries(task) {
  if (!task) return [];
  const entries = [{ id: 'user-prompt', type: 'userMessage', text: task.text, attachments: task.attachments || [], collaborationMode: task.collaborationMode || null, status: 'completed' }];
  if (task.transcriptVersion === 1) {
    const items = task.items || [];
    const prompt = String(task.text || '').trim();
    let initialUserMessage = true;
    const transcript = [];
    for (const item of items) {
      if (item.type === 'userMessage') {
        const text = String(item.text || '').trim();
        if (!text) continue;
        if (initialUserMessage && text === prompt) { initialUserMessage = false; continue; }
      }
      initialUserMessage = false;
      transcript.push(item);
    }
    return entries.concat(transcript);
  }
  for (const [index, event] of (task.events || []).entries()) {
    if (event.kind === 'assistant') entries.push({ id: `legacy-${index}`, type: 'agentMessage', text: String(event.text || ''), status: 'completed' });
    if (event.kind === 'command') entries.push({ id: `legacy-${index}`, type: 'commandExecution', command: String(event.text || ''), status: 'unknown', legacy: true });
  }
  const lastReply = entries.findLast(item => item.type === 'agentMessage');
  if (task.summary && lastReply?.text && task.summary.startsWith(lastReply.text)) lastReply.text = task.summary;
  else if (task.summary) entries.push({ id: 'legacy-summary', type: 'agentMessage', text: task.summary, status: 'completed' });
  return entries;
}

export function mergeTaskDetail(previous, next) {
  if (!next.itemsDelta) return next;
  const items = new Map((previous?.items || []).map(item => [item.id, item]));
  for (const item of next.items) items.set(item.id, item);
  return { ...next, items: next.itemIds.map(id => items.get(id)).filter(Boolean) };
}

export function mergeConversation(previous, page) {
  if (previous?.id !== page.id) return page;
  const pageIds = new Set(page.tasks.map(task => task.id));
  const first = previous.tasks.findIndex(task => pageIds.has(task.id));
  const last = previous.tasks.findLastIndex(task => pageIds.has(task.id));
  if (first < 0 && page.latest) return page;
  const tasks = new Map(previous.tasks.map(task => [task.id, task]));
  for (const task of page.tasks) tasks.set(task.id, { ...tasks.get(task.id), ...task });
  const order = first < 0 ? [...page.tasks, ...previous.tasks] : [...previous.tasks.slice(0, first), ...page.tasks, ...previous.tasks.slice(last + 1)];
  const ordered = order.map(task => tasks.get(task.id));
  return { ...page, tasks: ordered, next: ordered[0]?.id === previous.tasks[0]?.id ? previous.next : page.next };
}

export function transcriptOnlyDelta(state, delta) {
  if (Object.keys(delta).some(key => key !== 'tasks') || !delta.tasks || delta.tasks.remove.length) return false;
  return delta.tasks.upsert.every(next => {
    const previous = state.tasks.find(item => item.id === next.id);
    if (!previous) return false;
    return JSON.stringify({ ...previous, transcriptRevision: 0 }) === JSON.stringify({ ...next, transcriptRevision: 0 });
  });
}
