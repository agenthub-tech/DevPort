import { button, element, icon } from './ui.mjs';
import { conversationEntries } from './desktop.mjs';
import { agentName } from './environment.mjs';
import { diffFilesForTask, diffTotals } from './diff.mjs';

const statuses = {
  inProgress: '进行中', pending: '等待中', completed: '完成', failed: '失败',
  declined: '已拒绝', interrupted: '已中断', cancelled: '已取消',
  incomplete: '未收到完成记录', unknown: '旧记录 · 结果未采集',
};

const itemTitles = {
  reasoning: '思考摘要', functionCallOutput: '函数输出', hookPrompt: '提示词钩子',
  mcpToolCall: 'MCP 工具', dynamicToolCall: '动态工具', collabAgentToolCall: '协作代理',
  subAgentActivity: '子代理', webSearch: '网页搜索', imageView: '查看图片',
  imageGeneration: '图片生成', enteredReviewMode: '进入代码审查', exitedReviewMode: '代码审查结果',
  contextCompaction: '上下文压缩', sleep: '等待', userMessage: '你', toolCall: '工具',
};

function itemName(item) {
  if (item.type === 'mcpToolCall') return [item.server, item.tool].filter(Boolean).join(' · ') || 'MCP 工具';
  if (item.type === 'dynamicToolCall') return [item.namespace, item.tool].filter(Boolean).join(' · ') || '动态工具';
  if (item.type === 'collabAgentToolCall') return item.tool || '协作代理';
  if (item.type === 'subAgentActivity') return item.activityKind || '子代理活动';
  if (item.type === 'webSearch') return item.query || '网页搜索';
  if (item.type === 'imageView') return item.path || '查看图片';
  if (item.type === 'imageGeneration') return item.savedPath || item.revisedPrompt || '生成图片';
  if (item.type === 'functionCallOutput' || item.type === 'hookPrompt') return item.name || itemTitles[item.type];
  if (item.type === 'sleep') return item.durationMs ? `${item.durationMs} ms` : '等待';
  return itemTitles[item.type] || item.type;
}

function inline(parent, text) {
  for (const part of text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/g)) {
    if (part.startsWith('`') && part.endsWith('`')) parent.append(element('code', part.slice(1, -1)));
    else if (part.startsWith('**') && part.endsWith('**')) parent.append(element('strong', part.slice(2, -2)));
    else parent.append(document.createTextNode(part));
  }
}

function messageBody(text) {
  const body = element('div', undefined, 'message-body');
  let fence;
  let code = [];
  let paragraph = [];
  const flush = () => {
    if (!paragraph.length) return;
    const node = element('p'); inline(node, paragraph.join('\n')); body.append(node); paragraph = [];
  };
  for (const line of String(text || '').split('\n')) {
    if (line.startsWith('```')) {
      flush();
      if (fence) { body.append(element('pre', code.join('\n'), 'message-code')); code = []; fence = false; }
      else fence = true;
    } else if (fence) code.push(line);
    else if (!line.trim()) flush();
    else if (/^#{1,6} /.test(line)) { flush(); const title = element('h4'); inline(title, line.replace(/^#{1,6} /, '')); body.append(title); }
    else if (/^\s*(?:[-*]|\d+\.) /.test(line)) { flush(); const row = element('p', undefined, 'message-list'); inline(row, line.replace(/^\s*[-*] /, '• ')); body.append(row); }
    else paragraph.push(line);
  }
  flush();
  if (fence) body.append(element('pre', code.join('\n'), 'message-code'));
  return body;
}

const activeStatuses = new Set(['queued', 'running', 'waiting_approval', 'cancelling']);

export function formatTurnTime(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  const now = new Date();
  const day = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const difference = Math.round((today - day) / 86400000);
  const clock = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  if (difference === 0) return `今天 ${clock}`;
  if (difference === 1) return `昨天 ${clock}`;
  if (date.getFullYear() === now.getFullYear()) return `${date.getMonth() + 1}月${date.getDate()}日 ${clock}`;
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 ${clock}`;
}

export function formatMessageTime(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  return `${date.getHours()}:${String(date.getMinutes()).padStart(2, '0')}`;
}

export function formatDuration(milliseconds) {
  if (!Number.isFinite(milliseconds) || milliseconds < 0) return '';
  const total = Math.max(0, Math.round(milliseconds / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor(total % 3600 / 60);
  const seconds = total % 60;
  if (hours) return `${hours}h ${minutes}m ${seconds}s`;
  if (minutes) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}

function turnEntries(task) {
  const entries = conversationEntries(task);
  const prompt = entries.find(item => item.type === 'userMessage') || null;
  const rest = entries.filter(item => item !== prompt && item.type !== 'fileChange');
  const messages = rest.filter(item => item.type === 'agentMessage' && String(item.text || '').trim());
  const explicitFinal = messages.filter(item => ['final_answer', 'finalAnswer', 'final'].includes(item.phase));
  const final = explicitFinal.at(-1) || messages.at(-1) || null;
  return {
    prompt,
    process: rest.filter(item => item !== final),
    final,
    files: diffFilesForTask(task),
  };
}

const operationIcons = {
  commandExecution: 'terminal', toolCall: 'settings', fileChange: 'file', reasoning: 'sparkles',
  functionCallOutput: 'terminal', hookPrompt: 'download', mcpToolCall: 'plug', dynamicToolCall: 'settings',
  collabAgentToolCall: 'branch', subAgentActivity: 'branch', webSearch: 'search', imageView: 'image',
  imageGeneration: 'image', enteredReviewMode: 'shield', exitedReviewMode: 'shield',
  contextCompaction: 'sparkles', sleep: 'clock', plan: 'focus',
};

function messageAttachment(task, attachment, options) {
  if (attachment.type === 'image' && attachment.id) {
    const figure = element('figure', undefined, 'message-attachment-image');
    figure.title = attachment.name || '图片';
    const image = element('img');
    image.alt = attachment.name || '图片';
    image.loading = 'lazy';
    image.decoding = 'async';
    const fallback = element('span', undefined, 'message-attachment-loading');
    fallback.append(icon('image'), element('span', attachment.name || '图片'));
    figure.append(image, fallback);
    const source = options.attachmentPreview?.(task, attachment);
    if (source) {
      image.src = source;
      image.hidden = false;
      figure.dataset.loaded = 'true';
    } else {
      image.hidden = true;
      options.loadAttachmentPreview?.(task, attachment)?.then(url => {
        if (!figure.isConnected) return;
        image.src = url;
        image.hidden = false;
        figure.dataset.loaded = 'true';
      }).catch(() => { figure.dataset.failed = 'true'; });
    }
    return figure;
  }
  const chip = attachment.type === 'file' && attachment.id && options.downloadAttachment
    ? button('', 'message-attachment-chip message-attachment-download', () => options.downloadAttachment(task, attachment), 'download')
    : element('span', undefined, 'message-attachment-chip');
  chip.title = attachment.path || attachment.name || '';
  if (!chip.firstElementChild) chip.append(icon('file'));
  chip.append(document.createTextNode(attachment.name || '工作区文件'));
  return chip;
}

function messageAttachmentTray(task, item, options) {
  const attachments = item.attachments || [];
  if (!attachments.length && item.collaborationMode !== 'plan') return null;
  const tray = element('div', undefined, 'message-attachments');
  if (item.collaborationMode === 'plan') tray.append(element('span', '计划模式', 'message-mode-chip'));
  for (const attachment of attachments) tray.append(messageAttachment(task, attachment, options));
  return tray;
}

function setToolHeading(heading, item) {
  const badge = icon(operationIcons[item.type] || 'settings');
  badge.classList.add('tool-kind-icon');
  let kind;
  let detail;
  if (item.type === 'commandExecution' || item.type === 'toolCall') {
    kind = item.type === 'toolCall' ? '工具' : '命令';
    detail = element('code', item.command || '工具输出');
  } else if (item.type === 'fileChange') {
    kind = '文件修改';
    detail = document.createTextNode(`${item.changes?.length || 0} 个文件`);
  } else {
    kind = itemTitles[item.type] || '运行记录';
    detail = document.createTextNode(itemName(item));
  }
  const text = element('span', undefined, 'tool-text');
  text.append(element('span', kind, 'tool-kind'), detail);
  heading.replaceChildren(badge, text, element('span', statuses[item.status] || item.status, 'tool-status'));
}

function createEntry(initial, options) {
  const message = ['userMessage', 'agentMessage', 'plan'].includes(initial.type);
  const root = element(message ? 'article' : 'details', undefined, message ? `conversation-message ${initial.type}` : 'conversation-tool');
  root.dataset.itemId = initial.id;
  const heading = element(message ? 'div' : 'summary', undefined, message ? 'message-author' : 'tool-heading');
  const body = element('div', undefined, message ? 'message-content' : 'tool-content');
  const messageText = element('div', undefined, 'message-text');
  if (message) body.append(messageText);
  root.append(heading, body);
  const notice = element('p', undefined, 'conversation-note');
  notice.hidden = true;
  body.after(notice);
  let signature;
  let textNode;
  return {
    root,
    update(item, name, task) {
      const next = item.revision ?? JSON.stringify(item);
      if (next === signature) return;
      signature = next;
      root.dataset.status = item.status;
      if (message) {
        heading.textContent = item.type === 'userMessage' ? '你' : item.type === 'plan' ? `${name} · 计划` : name;
        const tray = messageAttachmentTray(task, item, options);
        if (item.status === 'inProgress') {
          if (!textNode) { textNode = document.createTextNode(''); const paragraph = element('p', undefined, 'streaming-text is-running'); paragraph.append(textNode); messageText.replaceChildren(paragraph); }
          textNode.data = item.text || '';
        } else { messageText.replaceChildren(messageBody(item.text)); textNode = undefined; }
        messageText.previousElementSibling?.classList.contains('message-attachments') && messageText.previousElementSibling.remove();
        if (tray) body.insertBefore(tray, messageText);
        messageText.hidden = !String(item.text || '').trim();
        if (item.type === 'userMessage') root.hidden = !String(item.text || '').trim() && !tray;
        if (item.status === 'interrupted' || item.status === 'incomplete') messageText.append(element('p', statuses[item.status], 'conversation-note'));
      } else if (item.type === 'commandExecution' || item.type === 'toolCall') {
        setToolHeading(heading, item);
        const nodes = [element('pre', item.command || '未记录命令', 'tool-command')];
        if (item.cwd) nodes.push(element('p', `目录：${item.cwd}`, 'conversation-note'));
        if (item.exitCode !== null && item.exitCode !== undefined) nodes.push(element('p', `退出码：${item.exitCode}`, 'conversation-note'));
        nodes.push(element('pre', item.aggregatedOutput ?? (item.legacy ? '旧记录无命令输出' : item.status === 'inProgress' ? '等待输出…' : '未提供输出'), 'tool-output'));
        body.replaceChildren(...nodes);
      } else if (item.type === 'fileChange') {
        setToolHeading(heading, item);
        body.replaceChildren();
        for (const change of item.changes || []) body.append(element('p', `${({ add: '新增', delete: '删除', update: '修改' })[change.kind] || '变更'} · ${change.path}${change.movePath ? ` → ${change.movePath}` : ''}`, 'changed-path'), element('pre', change.diff || '未提供 Diff', 'tool-output'));
      } else {
        setToolHeading(heading, item);
        const nodes = [];
        if (item.text) nodes.push(element('pre', item.text, 'tool-output'));
        if (item.detail) nodes.push(element('pre', item.detail, 'tool-detail'));
        if (item.progress) nodes.push(element('p', item.progress, 'conversation-note'));
        if (item.stdin) nodes.push(element('p', `输入：${item.stdin}`, 'conversation-note'));
        if (Number.isFinite(item.durationMs)) nodes.push(element('p', `耗时 ${item.durationMs} ms`, 'conversation-note'));
        for (const change of item.changes || []) nodes.push(element('p', `${({ add: '新增', delete: '删除', update: '修改' })[change.kind] || '变更'} · ${change.path}`, 'changed-path'), element('pre', change.diff || '未提供 Diff', 'tool-output'));
        if (!nodes.length) nodes.push(element('p', '已记录此步骤。', 'conversation-note'));
        body.replaceChildren(...nodes);
      }
      notice.hidden = !item.truncated;
      notice.textContent = item.truncated ? '内容已截断；请在工作区查看完整记录。' : '';
    },
  };
}

function fileKindLabel(kind) {
  return ({ add: '新增', delete: '删除', update: '修改' })[kind] || '变更';
}

function renderTurnChanges(target, task, files, state, options) {
  const totals = diffTotals(files);
  const signature = JSON.stringify([files.map(file => [file.path, file.additions, file.deletions]), state.expanded]);
  if (target.dataset.signature === signature) return;
  target.dataset.signature = signature;
  target.replaceChildren();
  target.hidden = !files.length;
  if (!files.length) return;
  const header = element('div', undefined, 'turn-changes-head');
  const summary = element('div', undefined, 'turn-changes-summary');
  summary.append(icon('file'), element('strong', `已编辑 ${files.length} 个文件`));
  const stats = element('span', undefined, 'turn-diff-stats');
  stats.append(element('span', `+${totals.additions}`, 'diff-add'), element('span', `-${totals.deletions}`, 'diff-remove'));
  summary.append(stats);
  header.append(summary);
  if (options.onReview) header.append(button('审核', 'turn-changes-review', () => options.onReview(task.id), 'shield'));
  target.append(header);
  const list = element('div', undefined, 'turn-file-list');
  files.forEach((file, index) => {
    if (index >= 3 && !state.expanded) return;
    const row = button('', 'turn-file-row', () => options.onReview?.(task.id, file.path));
    row.title = file.path;
    row.append(icon('file'), element('span', file.path, 'turn-file-path'));
    if (file.kind !== 'update') row.append(element('span', fileKindLabel(file.kind), 'turn-file-kind'));
    row.append(element('span', `+${file.additions}`, 'diff-add'), element('span', `-${file.deletions}`, 'diff-remove'));
    list.append(row);
  });
  target.append(list);
  if (files.length > 3) {
    const more = button(state.expanded ? '收起文件' : `再显示 ${files.length - 3} 个文件`, 'turn-files-more', () => {
      state.expanded = !state.expanded;
      target.dataset.signature = '';
      renderTurnChanges(target, task, files, state, options);
    });
    target.append(more);
  }
  if (task.codex?.turnDiffTruncated) target.append(element('p', '本轮 Diff 过长，文件列表仅包含可保留的部分。', 'turn-changes-note'));
}

function renderTurnActions(target, task, final, options) {
  const signature = JSON.stringify([task.id, task.status, task.source, task.thread?.id, final?.text, options.canFork?.(task)]);
  if (target.dataset.signature === signature) return;
  target.dataset.signature = signature;
  target.replaceChildren();
  const copy = button('', 'turn-action', () => options.copyText?.(final?.text || '', '回复'), 'copy');
  copy.setAttribute('aria-label', '复制回复');
  copy.title = '复制回复';
  copy.disabled = !String(final?.text || '').trim();
  target.append(copy);
  const fork = button('', 'turn-action', () => options.onFork?.(task), 'branch');
  fork.setAttribute('aria-label', '创建会话分支');
  fork.title = options.forkHint?.(task) || '创建会话分支';
  fork.disabled = !options.canFork?.(task);
  target.append(fork);
}

export function mountTranscript(host, renderResults = () => {}, options = {}) {
  const turns = new Map();
  host.className = 'conversation';
  host.setAttribute('aria-label', '编码助手对话');
  return tasks => {
    const ids = new Set(tasks.map(task => task.id));
    for (const [id, turn] of turns) if (!ids.has(id)) { turn.root.remove(); turns.delete(id); }
    let position = host.firstElementChild;
    for (const task of tasks) {
      let turn = turns.get(task.id);
      if (!turn) {
        const root = element('section', undefined, 'conversation-turn');
        root.dataset.taskId = task.id;
        const user = element('div', undefined, 'turn-user');
        const userBubble = element('div', undefined, 'turn-user-bubble');
        const userMeta = element('div', undefined, 'turn-user-meta');
        const userTime = element('time', undefined, 'turn-user-time');
        const userCopy = button('', 'turn-user-copy', () => options.copyText?.(turn.promptText || '', '消息'), 'copy');
        userCopy.dataset.tooltip = '复制消息';
        userCopy.setAttribute('aria-label', '复制消息');
        userMeta.append(userTime, userCopy);
        user.append(userBubble, userMeta);
        const process = element('details', undefined, 'turn-process');
        const processSummary = element('summary', undefined, 'turn-process-summary');
        const processBody = element('div', undefined, 'turn-process-body');
        const duration = element('div', undefined, 'turn-duration');
        const final = element('div', undefined, 'turn-final');
        const changes = element('section', undefined, 'turn-changes');
        const actions = element('div', undefined, 'turn-actions');
        const notice = element('p', undefined, 'conversation-note');
        const results = element('div', undefined, 'conversation-results');
        process.append(processSummary, processBody);
        root.append(user, process, duration, final, changes, notice, actions, results);
        turn = {
          root, user, userBubble, userMeta, userTime, userCopy, process, processSummary, processBody, duration, final, changes, actions, notice, results,
          entries: new Map(), changesState: { expanded: false }, processTouched: false, suppressToggle: false,
        };
        process.addEventListener('toggle', () => {
          if (!turn.suppressToggle) turn.processTouched = true;
        });
        turns.set(task.id, turn);
      }
      if (turn.root !== position) host.insertBefore(turn.root, position);
      position = turn.root.nextElementSibling;
      if (turn.task === task) continue;
      turn.task = task;
      const content = turnEntries(task);
      const items = [content.prompt, ...content.process, content.final].filter(Boolean);
      const itemIds = new Set(items.map(item => item.id));
      for (const [id, entry] of turn.entries) if (!itemIds.has(id)) { entry.root.remove(); turn.entries.delete(id); }
      const entryFor = item => {
        let entry = turn.entries.get(item.id);
        if (!entry) { entry = createEntry(item, options); turn.entries.set(item.id, entry); }
        return entry;
      };
      let itemPosition = turn.userBubble.firstElementChild;
      if (content.prompt) {
        const entry = entryFor(content.prompt);
        entry.root.classList.add('turn-user-message');
        if (entry.root !== itemPosition) turn.userBubble.insertBefore(entry.root, itemPosition);
        itemPosition = entry.root.nextElementSibling;
        entry.update(content.prompt, agentName(task), task);
      }
      turn.user.hidden = !content.prompt;
      turn.userMeta.hidden = !content.prompt;
      turn.promptText = content.prompt?.text || '';
      turn.userTime.textContent = formatMessageTime(task.createdAt);
      turn.userTime.dateTime = task.createdAt || '';
      turn.userCopy.disabled = !turn.promptText.trim();
      itemPosition = turn.processBody.firstElementChild;
      for (const item of content.process) {
        const entry = entryFor(item);
        entry.root.classList.remove('turn-final-answer');
        entry.root.classList.add('turn-process-entry');
        if (entry.root !== itemPosition) turn.processBody.insertBefore(entry.root, itemPosition);
        itemPosition = entry.root.nextElementSibling;
        entry.update(item, agentName(task), task);
      }
      itemPosition = turn.final.firstElementChild;
      if (content.final) {
        const entry = entryFor(content.final);
        entry.root.classList.remove('turn-process-entry');
        entry.root.classList.add('turn-final-answer');
        if (entry.root !== itemPosition) turn.final.insertBefore(entry.root, itemPosition);
        entry.update(content.final, agentName(task), task);
      }
      turn.final.hidden = !content.final;
      const active = activeStatuses.has(task.status);
      if (!turn.processTouched && turn.wasActive !== active) {
        turn.suppressToggle = true;
        turn.process.open = active;
        setTimeout(() => { turn.suppressToggle = false; }, 0);
      }
      turn.wasActive = active;
      turn.processSummary.classList.toggle('is-running', active && content.process.length > 0);
      const started = task.startedAt ? new Date(task.startedAt).getTime() : NaN;
      const finished = new Date(task.finishedAt || Date.now()).getTime();
      const elapsed = Number.isFinite(started) && Number.isFinite(finished) ? Math.max(0, finished - started) : null;
      const durationText = elapsed === null ? '' : `用时 ${formatDuration(elapsed)}`;
      turn.process.hidden = !content.process.length;
      turn.duration.hidden = Boolean(content.process.length) || !durationText;
      turn.duration.replaceChildren(icon('clock'), document.createTextNode(durationText));
      if (content.process.length) {
        turn.processSummary.replaceChildren(icon('clock'), element('span', durationText || (active ? '正在处理' : '处理过程')));
        turn.processSummary.title = active ? '展开当前处理过程' : '展开本轮处理过程';
      }
      for (const item of items) {
        const entry = turn.entries.get(item.id);
        if (entry) entry.update(item, agentName(task), task);
      }
      renderTurnChanges(turn.changes, task, content.files, turn.changesState, options);
      renderTurnActions(turn.actions, task, content.final, options);
      turn.notice.textContent = task.itemsTruncated ? '本次回复仅保留最近 100 项，早期内容已截断。' : !task.transcriptVersion ? '旧记录 · 部分输出缺失' : '';
      turn.notice.hidden = !turn.notice.textContent;
      const signature = JSON.stringify([task.error, task.repositories, task.resultCount, task.deliveryError, task.wecomDelivery, task.status]);
      if (signature !== turn.signature) { turn.signature = signature; renderResults(task, turn.results); }
    }
  };
}
