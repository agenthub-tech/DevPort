export const activeStatuses = new Set(['queued', 'running', 'waiting_approval', 'cancelling']);

export const statuses = {
  ready: ['环境就绪', 'ready'], provisioning: ['准备环境', 'busy'],
  queued: ['排队中', 'muted'], running: ['正在开发', 'busy'],
  waiting_approval: ['待你确认', 'attention'], cancelling: ['正在取消', 'attention'],
  completed: ['待审查结果', 'ready'], failed: ['执行失败', 'error'],
  tests_failed: ['测试未通过', 'error'], timed_out: ['执行超时', 'error'],
  interrupted: ['执行中断', 'error'], cancelled: ['已取消', 'muted'],
  stopped: ['已停止', 'muted'], unknown: ['状态未知', 'muted'],
  archived: ['已归档', 'muted'],
  awaiting_setup: ['待安装', 'attention'], initializing: ['准备环境', 'busy'], changing: ['准备环境', 'busy'], retained: ['保留的工作区', 'muted'],
};

export function statusInfo(status, context) { return context === 'workspace' && status === 'failed' ? ['环境异常', 'error'] : statuses[status] || statuses.unknown; }

export function applyDelta(state, delta) {
  const next = { ...state };
  for (const collection of ['projects', 'workspaces', 'tasks', 'approvals']) {
    if (!delta[collection]) continue;
    const items = new Map(state[collection].map(item => [item.id, item]));
    for (const id of delta[collection].remove) items.delete(id);
    for (const item of delta[collection].upsert) items.set(item.id, item);
    next[collection] = [...items.values()];
  }
  if (delta.runtime) next.runtime = delta.runtime;
  return next;
}

export function projectItems(state, query = '') {
  const tasks = new Map();
  const priority = { waiting_approval: 4, running: 3, cancelling: 2, queued: 1 };
  for (const task of state.tasks) {
    const existing = tasks.get(task.projectId);
    const importance = priority[task.status] || 0;
    const previousImportance = priority[existing?.status] || 0;
    if (!existing || importance > previousImportance || (importance === previousImportance && task.createdAt > existing.createdAt)) tasks.set(task.projectId, task);
  }
  const workspaces = new Map(state.workspaces.map(workspace => [workspace.id, workspace]));
  const normalized = query.trim().toLocaleLowerCase();
  return state.projects.filter(project => !normalized || `${project.name} ${project.allowedUsers.join(' ')}`.toLocaleLowerCase().includes(normalized)).map(project => {
    const workspace = workspaces.get(project.workspaceId);
    const task = tasks.get(project.id);
    const status = project.archived ? 'archived' : workspace?.status !== 'ready' ? workspace?.status || 'unknown' : task?.status || 'ready';
    const info = statusInfo(status, workspace?.status !== 'ready' ? 'workspace' : undefined);
    return { project, workspace, task, status, label: info[0], tone: info[1] };
  });
}

export function commandArguments(value) {
  if (!value.trim()) return [];
  const args = [];
  let argument = '';
  let quote = '';
  let escaping = false;
  let started = false;
  for (const character of value) {
    if (escaping) { argument += character; escaping = false; started = true; }
    else if (character === '\\' && quote !== "'") escaping = true;
    else if (quote) { if (character === quote) quote = ''; else argument += character; }
    else if (character === '"' || character === "'") { quote = character; started = true; }
    else if (/\s/.test(character)) { if (started) { args.push(argument); argument = ''; started = false; } }
    else { argument += character; started = true; }
  }
  if (quote || escaping) throw new Error('测试命令的引号或转义不完整');
  if (started) args.push(argument);
  if (args.some(argument => !argument)) throw new Error('测试命令不能包含空参数');
  if (args.some(argument => ['&&', '||', '|', ';', '>', '<'].includes(argument))) throw new Error('请输入一个命令，例如 npm test；暂不支持 Shell 管道或组合命令');
  return args;
}
