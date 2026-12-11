import { createHash } from 'node:crypto';
import { diffFilesForTask, diffTotals } from '../client/diff.mjs';

export const streamByteLimit = 20000;
export const activeByteLimit = 3500;

const activeStatuses = new Set(['queued', 'running', 'waiting_approval', 'cancelling']);
const terminalStatuses = new Set(['completed', 'tests_failed', 'failed', 'cancelled', 'timed_out', 'interrupted']);
const toolTypes = new Set(['commandExecution', 'mcpToolCall', 'dynamicToolCall', 'functionCallOutput', 'webSearch', 'imageView', 'imageGeneration', 'fileChange', 'collabAgentToolCall', 'subAgentActivity']);

const statusLabels = {
  queued: '排队中',
  running: '运行中',
  waiting_approval: '等待确认',
  cancelling: '正在停止',
  completed: '已完成',
  tests_failed: '测试未通过',
  failed: '执行失败',
  cancelled: '已停止',
  timed_out: '已超时',
  interrupted: '已中断',
};

const planLabels = { pending: '待处理', inProgress: '进行中', completed: '已完成' };

function textBytes(value) {
  return Buffer.byteLength(String(value || ''), 'utf8');
}

export function cleanText(value, limit = 4000) {
  const text = String(value ?? '').replace(/\u0000/g, '').trim();
  if (!text) return '';
  if (textBytes(text) <= limit) return text;
  let result = '';
  for (const character of text) {
    if (textBytes(`${result}${character}…`) > limit) break;
    result += character;
  }
  return `${result.trimEnd()}…`;
}

function splitLongLine(line, maxBytes) {
  const chunks = [];
  let current = '';
  for (const character of line) {
    if (textBytes(`${current}${character}`) > maxBytes) {
      chunks.push(current);
      current = character;
    } else current += character;
  }
  if (current) chunks.push(current);
  return chunks;
}

export function splitByBytes(value, maxBytes = activeByteLimit) {
  const text = String(value ?? '').replace(/\r\n/g, '\n').trim();
  if (!text) return [];
  if (textBytes(text) <= maxBytes) return [text];
  const chunks = [];
  let current = '';
  const flush = () => { if (current) { chunks.push(current); current = ''; } };
  const lines = text.split('\n');
  for (const [index, line] of lines.entries()) {
    const segment = `${index ? '\n' : ''}${line}`;
    if (textBytes(`${current}${segment}`) <= maxBytes) { current += segment; continue; }
    flush();
    if (textBytes(segment) <= maxBytes) { current = segment; continue; }
    chunks.push(...splitLongLine(segment, maxBytes));
  }
  flush();
  return chunks;
}

export function textHash(value) {
  return createHash('sha256').update(String(value || '')).digest('hex').slice(0, 20);
}

function agentText(task) {
  const messages = (task?.items || []).filter(item => item?.type === 'agentMessage' && typeof item.text === 'string' && item.text.trim());
  const latest = messages.at(-1)?.text?.trim();
  if (latest) return latest;
  return !task?.transcriptVersion && typeof task?.summary === 'string' ? task.summary.trim() : '';
}

export function finalReply(task) {
  const text = agentText(task);
  if (task?.status === 'cancelled') return text ? `${text}\n\n本轮已停止。` : (task.error || '已停止当前轮次。');
  if (task?.status === 'failed' || task?.status === 'timed_out' || task?.status === 'interrupted') {
    if (text && task.error) return `${text}\n\n${task.error}`;
    return text || task.error || 'Codex 本轮没有返回可用结果。';
  }
  if (task?.status === 'tests_failed') return text || task.error || '本轮测试未通过。';
  if (text) return text;
  return task?.status === 'completed' ? 'Codex 本轮没有返回文本。' : (task?.error || 'Codex 没有返回文本。');
}

export function statusLabel(status) {
  return statusLabels[status] || status || '未知状态';
}

function elapsed(task) {
  const start = Date.parse(task?.startedAt || task?.createdAt || '');
  if (!Number.isFinite(start)) return '';
  const end = Date.parse(task?.finishedAt || '') || Date.now();
  const seconds = Math.max(0, Math.round((end - start) / 1000));
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes} 分 ${seconds % 60} 秒`;
}

function itemTitle(item) {
  if (!item) return '';
  if (item.type === 'commandExecution') return `执行命令 ${item.command || ''}`.trim();
  if (item.type === 'mcpToolCall') return `调用 ${item.server || 'MCP'}${item.tool ? `/${item.tool}` : ''}`;
  if (item.type === 'dynamicToolCall') return `调用工具 ${item.tool || ''}`.trim();
  if (item.type === 'functionCallOutput') return `工具结果 ${item.name || ''}`.trim();
  if (item.type === 'fileChange') return `修改文件 ${(item.changes || []).map(change => change.path).filter(Boolean).slice(0, 3).join('、')}`.trim();
  if (item.type === 'webSearch') return `网页搜索 ${item.query || ''}`.trim();
  if (item.type === 'imageView') return `查看图片 ${item.path || ''}`.trim();
  if (item.type === 'imageGeneration') return '生成图片';
  if (item.type === 'collabAgentToolCall') return `协作代理 ${item.tool || ''}`.trim();
  if (item.type === 'subAgentActivity') return `子代理 ${item.agentPath || item.kind || ''}`.trim();
  return item.type || '工具';
}

export function progressReply(task) {
  if (!task || !activeStatuses.has(task.status) || task.status === 'queued') return '';
  const latest = agentText(task);
  const current = [...(task.items || [])].reverse().find(item => item.status === 'inProgress' && item.type !== 'agentMessage' && item.type !== 'userMessage');
  const plan = task.codex?.plan;
  const runningStep = plan?.steps?.find(step => ['inProgress', 'pending'].includes(step.status));
  const files = diffFilesForTask(task);
  const totals = diffTotals(files);
  const lines = [];
  if (latest) lines.push(cleanText(latest, 9000));
  if (current) lines.push(`当前：${cleanText(itemTitle(current), 500)}`);
  if (runningStep) lines.push(`计划：${cleanText(runningStep.step, 500)}`);
  if (files.length) lines.push(`变更：${files.length} 个文件 +${totals.additions} -${totals.deletions}`);
  return lines.join('\n\n');
}

export function formatStatus(task) {
  if (!task) return '当前对话还没有任务。';
  const lines = [`【${statusLabel(task.status)}】${elapsed(task) ? ` · ${elapsed(task)}` : ''}`];
  const latest = agentText(task);
  if (latest && task.status !== 'completed') lines.push(cleanText(latest, 1200));
  const current = [...(task.items || [])].reverse().find(item => item.status === 'inProgress' && item.type !== 'agentMessage');
  if (current) lines.push(`当前：${cleanText(itemTitle(current), 500)}`);
  const plan = task.codex?.plan;
  const runningStep = plan?.steps?.find(step => ['inProgress', 'pending'].includes(step.status));
  if (runningStep) lines.push(`计划：${cleanText(runningStep.step, 500)}`);
  const files = diffFilesForTask(task);
  if (files.length) {
    const totals = diffTotals(files);
    lines.push(`变更：${files.length} 个文件 +${totals.additions} -${totals.deletions}`);
  }
  if (task.error) lines.push(cleanText(task.error, 1600));
  return lines.join('\n');
}

function jsonSummary(value, limit = 1200) {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value === 'string') return cleanText(value, limit);
  try { return cleanText(JSON.stringify(value, null, 2), limit); } catch { return cleanText(String(value), limit); }
}

function approvalItem(task, approval) {
  const itemId = approval?.details?.itemId;
  return itemId ? (task?.items || []).find(item => item.id === itemId) : null;
}

function approvalActionLines(alias, kind) {
  const lines = [`/approve ${alias} 仅这一次`, `/deny ${alias} 拒绝`];
  if (kind !== 'item/tool/requestUserInput') lines.splice(1, 0, `/session ${alias} 本会话允许`);
  return lines;
}

export function formatApproval(approval, alias = '1', task) {
  if (!approval) return '';
  if (approval.kind === 'item/tool/requestUserInput') return formatUserInput(approval, alias);
  const details = approval.details || {};
  const item = approvalItem(task, approval);
  const lines = [];
  if (approval.kind === 'item/commandExecution/requestApproval' || approval.kind === 'execCommandApproval') {
    lines.push('【需要确认】执行命令');
    const command = details.command || item?.command;
    if (command) lines.push(cleanText(command, 1800));
    const cwd = details.cwd || item?.cwd;
    if (cwd) lines.push(`目录：${cleanText(cwd, 500)}`);
  } else if (approval.kind === 'item/fileChange/requestApproval' || approval.kind === 'applyPatchApproval') {
    lines.push('【需要确认】修改文件');
    const paths = (details.changes || item?.changes || []).map(change => change?.path).filter(Boolean);
    if (paths.length) lines.push(paths.slice(0, 12).map(path => cleanText(path, 500)).join('\n'));
  } else if (approval.kind === 'item/permissions/requestApproval') {
    lines.push('【需要确认】扩展权限');
    const names = Object.keys(details.permissions || {}).filter(Boolean);
    lines.push(names.length ? `权限：${cleanText(names.join('、'), 1200)}` : 'Codex 请求额外权限。');
  } else if (approval.kind === 'mcpServer/elicitation/request') {
    lines.push('【需要确认】MCP 交互');
    const message = details.message || details.serverName || details.server || 'MCP 服务请求交互';
    lines.push(cleanText(message, 1600));
  } else {
    lines.push('【需要确认】Codex 请求继续执行');
    const summary = details.reason || details.message || (typeof details.toolCall === 'string' ? details.toolCall : '');
    lines.push(summary ? cleanText(summary, 1600) : 'Codex 请求执行受保护操作。');
  }
  const reason = cleanText(details.reason, 1000);
  if (reason && !lines.some(line => line === reason || line === `原因：${reason}`)) lines.push(`原因：${reason}`);
  if (approval.expiresAt) lines.push(`有效期至：${approval.expiresAt}`);
  lines.push(...approvalActionLines(alias, approval.kind));
  return lines.join('\n\n');
}

function formatUserInput(approval, alias = '1') {
  const questions = approval?.details?.questions || [];
  if (!questions.length) return `【需要回答】\n请补充信息后继续。\n\n/answer ${alias} <答案>`;
  const lines = [`【需要回答】${questions.length} 个问题`];
  for (const [index, question] of questions.entries()) {
    lines.push(`${index + 1}. ${cleanText(question.header || question.question || '问题', 500)}`);
    if (question.question && question.question !== question.header) lines.push(cleanText(question.question, 1200));
    for (const [optionIndex, option] of (question.options || []).entries()) lines.push(`${optionIndex + 1}. ${cleanText(option.label, 300)}${option.description ? ` · ${cleanText(option.description, 400)}` : ''}`);
  }
  lines.push(questions.length === 1 && questions[0].options?.length
    ? `/answer ${alias} <选项编号或文本>`
    : `/answer ${alias} <问题编号>=<答案>；多个问题用分号分隔`);
  lines.push(`/skip ${alias} 跳过本次提问`);
  return lines.join('\n');
}

function toolItems(task) {
  return (task?.items || []).filter(item => toolTypes.has(item?.type));
}

function toolName(item) {
  return itemTitle(item);
}

export function formatTools(task) {
  const items = toolItems(task);
  if (!items.length) return '当前轮次还没有工具调用。';
  const lines = ['【工具】'];
  for (const [index, item] of items.slice(-10).entries()) {
    const position = Math.max(0, items.length - 10) + index + 1;
    const status = item.status === 'inProgress' ? '进行中' : item.status === 'failed' ? '失败' : '完成';
    lines.push(`${position}. ${cleanText(toolName(item), 600)} · ${status}`);
  }
  lines.push(`/tool <序号> 查看详情`);
  return lines.join('\n');
}

export function formatTool(task, index) {
  const items = toolItems(task);
  const position = Number(index);
  if (!Number.isSafeInteger(position) || position < 1 || position > items.length) return `工具序号无效。可用 /tools 查看 1–${items.length}。`;
  const item = items[position - 1];
  const lines = [`【工具 ${position}】${cleanText(toolName(item), 800)}`, `状态：${item.status || 'unknown'}`];
  if (item.cwd) lines.push(`目录：${cleanText(item.cwd, 600)}`);
  if (Number.isFinite(item.exitCode)) lines.push(`退出码：${item.exitCode}`);
  if (Number.isFinite(item.durationMs)) lines.push(`耗时：${item.durationMs} ms`);
  const detail = item.aggregatedOutput || item.output || item.result || item.error || item.arguments || item.detail;
  if (detail !== undefined && detail !== null && detail !== '') lines.push(cleanText(typeof detail === 'string' ? detail : jsonSummary(detail, 8000), 8000));
  if (item.changes?.length) {
    lines.push('变更文件：');
    for (const change of item.changes.slice(0, 12)) lines.push(`${change.kind || 'update'} ${change.path || ''}`.trim());
  }
  return lines.join('\n');
}

function sectionPath(section) {
  const match = section.match(/^diff --git a\/(.+?) b\/(.+)$/m);
  return (match?.[2] || '').trim();
}

function rawDiffSections(task) {
  const sections = [];
  const raw = task?.codex?.turnDiff;
  if (typeof raw === 'string') {
    for (const section of raw.split(/(?=^diff --git )/m)) if (section.trim()) sections.push({ path: sectionPath(section), raw: section.trim() });
  }
  for (const item of task?.items || []) {
    if (item.type !== 'fileChange') continue;
    for (const change of item.changes || []) {
      if (!change?.diff) continue;
      for (const section of String(change.diff).split(/(?=^diff --git )/m)) {
        if (section.trim()) sections.push({ path: change.path || sectionPath(section), raw: section.trim() });
      }
    }
  }
  return sections;
}

function diffForPath(task, path) {
  const wanted = String(path || '').replace(/^[ab]\//, '').trim();
  const section = rawDiffSections(task).find(entry => entry.path === wanted || entry.path.endsWith(`/${wanted}`));
  if (section) return section.raw;
  const file = diffFilesForTask(task).find(entry => entry.path === wanted || entry.path.endsWith(`/${wanted}`));
  if (!file) return '';
  const lines = [`diff --git a/${file.oldPath || file.path} b/${file.path}`, `--- a/${file.oldPath || file.path}`, `+++ b/${file.path}`];
  for (const hunk of file.hunks || []) {
    lines.push(hunk.header);
    for (const line of hunk.lines || []) {
      const sign = line.kind === 'add' ? '+' : line.kind === 'remove' ? '-' : line.kind === 'context' ? ' ' : '';
      lines.push(`${sign}${line.text}`);
    }
  }
  return lines.join('\n');
}

export function formatDiff(task, path) {
  if (!task) return '当前对话还没有任务。';
  const files = diffFilesForTask(task);
  const active = ['running', 'waiting_approval', 'cancelling'].includes(task.status);
  if (!files.length) return active ? '当前轮次还没有产生 Diff。' : '本轮没有 Diff。';
  if (path) {
    const detail = diffForPath(task, path);
    if (!detail) return `没有找到文件 Diff：${cleanText(path, 500)}\n可用文件：\n${files.slice(0, 12).map(file => file.path).join('\n')}`;
    return `【Diff】${cleanText(path, 500)}\n\n\`\`\`diff\n${detail}\n\`\`\``;
  }
  const totals = diffTotals(files);
  const lines = [`【Diff${active ? ' · 执行中' : ''}】${files.length} 个文件 +${totals.additions} -${totals.deletions}`];
  for (const file of files.slice(0, 16)) {
    const kind = file.kind === 'add' ? 'A' : file.kind === 'delete' ? 'D' : 'M';
    lines.push(`${kind} ${cleanText(file.path, 600)} +${file.additions || 0} -${file.deletions || 0}`);
  }
  if (files.length > 16) lines.push(`另有 ${files.length - 16} 个文件`);
  lines.push('/diff <路径> 查看具体内容');
  return lines.join('\n');
}

export function formatPlan(task) {
  const plan = task?.codex?.plan;
  const fallback = [...(task?.items || [])].reverse().find(item => item.type === 'plan' && item.text);
  if (!plan?.steps?.length && !fallback?.text) return '当前轮次没有计划。';
  const lines = ['【计划】'];
  if (plan?.explanation) lines.push(cleanText(plan.explanation, 1200));
  if (plan?.steps?.length) {
    for (const step of plan.steps.slice(0, 30)) lines.push(`${planLabels[step.status] || step.status}：${cleanText(step.step, 800)}`);
  } else lines.push(cleanText(fallback.text, 3000));
  return lines.join('\n');
}

export function formatLinks(task) {
  const links = [];
  const add = (label, url) => {
    if (!/^https?:\/\//i.test(String(url || ''))) return;
    const key = `${label}\n${url}`;
    if (!links.some(item => `${item.label}\n${item.url}` === key)) links.push({ label: String(label || url), url: String(url) });
  };
  for (const item of task?.items || []) {
    if (item.type === 'webSearch') {
      for (const result of item.results || []) {
        const url = result?.url || result?.link;
        if (url) add(result.title || url, url);
      }
      continue;
    }
    if (item.type !== 'agentMessage' || !item.text) continue;
    for (const match of String(item.text).matchAll(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g)) add(match[1], match[2]);
    for (const match of String(item.text).matchAll(/(?<!\()(https?:\/\/[^\s<>]+)/g)) add('链接', match[1]);
  }
  if (!links.length) return '当前轮次没有可发送的链接。';
  return ['【链接】', ...links.slice(0, 20).map(item => `${cleanText(item.label, 400)}\n${item.url}`)].join('\n\n');
}

export function formatUsage(task) {
  const usage = task?.codex?.tokenUsage;
  if (!usage) return '当前轮次还没有 Token 用量。';
  const total = usage.total || {};
  const last = usage.last || {};
  const lines = ['【用量】'];
  if (Number.isFinite(total.totalTokens)) lines.push(`总计：${total.totalTokens} tokens`);
  if (Number.isFinite(last.totalTokens)) lines.push(`本轮：${last.totalTokens} tokens`);
  if (Number.isFinite(usage.modelContextWindow)) lines.push(`上下文窗口：${usage.modelContextWindow} tokens`);
  return lines.join('\n');
}

export function formatGoal(result) {
  if (result?.cleared) return '目标已清除。';
  const goal = result?.goal || result;
  if (!goal) return '当前对话没有目标。';
  const labels = { active: '进行中', paused: '已暂停', blocked: '已阻塞', usageLimited: '用量受限', budgetLimited: '预算受限', complete: '已完成' };
  const lines = [`【目标】${labels[goal.status] || goal.status || '未知状态'}`, cleanText(goal.objective, 2000)];
  if (goal.tokenBudget) lines.push(`预算：${goal.tokensUsed || 0} / ${goal.tokenBudget} tokens`);
  else if (goal.tokensUsed) lines.push(`已用：${goal.tokensUsed} tokens`);
  return lines.join('\n');
}

export function formatQueue(items, { started = false } = {}) {
  if (!items?.length) return started ? '队列已经为空。' : '当前没有排队的消息。';
  return ['【队列】', ...items.map((item, index) => `${index + 1}. ${cleanText(item.text || '空消息', 500)}`), '/queue start <序号> 开始；/queue delete <序号> 删除'].join('\n');
}

export function formatThreads(items, currentId) {
  if (!items?.length) return '当前没有可切换的对话。';
  return ['【对话】', ...items.map((item, index) => `${item.id === currentId ? '▶ ' : ''}${index + 1}. ${cleanText(item.title, 500)}${item.pinned ? ' · 置顶' : ''}${item.archived ? ' · 已归档' : ''}${item.unread ? ' · 未读' : ''}`), '/switch <序号> 切换'].join('\n');
}

export function formatModels(catalog, current) {
  const models = catalog?.models || [];
  if (!models.length) return '当前没有可读取的模型列表。';
  const lines = ['【模型】'];
  for (const model of models.slice(0, 15)) lines.push(`${model.model === current ? '▶ ' : ''}${model.model}${model.displayName && model.displayName !== model.model ? ` · ${model.displayName}` : ''}`);
  lines.push('使用 /model <名称> 设置当前对话模型');
  return lines.join('\n');
}

export function formatFiles(result) {
  const lines = [`【文件】${result?.path || '/'} `];
  if (!result?.entries?.length) return `${lines[0]}\n这个文件夹是空的。`;
  for (const entry of result.entries.slice(0, 40)) lines.push(`${entry.type === 'directory' ? 'D' : 'F'} ${cleanText(entry.name, 500)}`);
  if (result.entries.length > 40) lines.push(`另有 ${result.entries.length - 40} 项`);
  return lines.join('\n');
}

export function formatFile(name, content) {
  return `【文件】${cleanText(name, 700)}\n\n\`\`\`\n${cleanText(content, 12000)}\n\`\`\``;
}

export function formatStop(task) {
  if (!task) return '当前没有可停止的任务。';
  if (task.status === 'completed') return '本轮在停止前已完成。需要时可用 /diff 查看本轮修改。';
  if (terminalStatuses.has(task.status)) return '已停止当前轮次。已修改的文件不会自动回退；需要时可用 /diff 查看。';
  return `停止请求已发送，当前状态：${statusLabel(task.status)}。请稍后用 /status 查看；已修改的文件不会自动回退。`;
}
