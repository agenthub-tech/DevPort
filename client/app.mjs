import './studio.css';
import './conversation.css';
import './auth.css';
import './composer.css';
import './forms.css';
import { activeStatuses, statusInfo, projectItems, applyDelta } from './model.mjs';
import { demoState, stressState } from './demo.mjs';
import { find, element, icon, button, hydrateIcons } from './ui.mjs';
import { motionOverview } from './motion.mjs';
import { desktopApps, computerView, mergeTaskDetail, mergeConversation, transcriptOnlyDelta, isWecomRecord } from './desktop.mjs';
import { formatDuration, formatTurnTime, mountTranscript } from './transcript.mjs';
import { diffFilesForTask, diffTotals } from './diff.mjs';
import { agentField, agentConnections, agentName } from './environment.mjs';
import { mountModelSettings, connectionOptions } from './connections.mjs';
import { mountPersonalSettings, mountWorkspaceActions } from './personal.mjs';
import { projectsPerRoom, roomPage, findProjects } from './navigation.mjs';
import { mountPasswordForm } from './auth.mjs';
import { mountComposer, composerSlashQuery, filterComposerItems, moveComposerSelection } from './composer.mjs';
import { repositoryEditor } from './repository-editor.mjs';

let state = demoState();
let token = '';
let personalMode = false;
let gitConnections = [];
let projectConnections = [];
const newAgent = agentField(find('newEnvironmentFields'));
newAgent.onchange = () => connectionOptions(find('newModelSelect'), agentConnections(projectConnections, newAgent.value), '', personalMode);
const accessParameters = new URLSearchParams(location.hash.slice(1));
let setupCode = accessParameters.get('setup') || accessParameters.get('unlock');
let resetCode = accessParameters.get('reset');
let passwordConfigured = false;
let recoveryCommand = '';
if (setupCode || resetCode) history.replaceState(null, '', location.pathname + location.search);
let selectedId = state.projects[0].id;
let panel = 'tasks';
let view = 'overview';
let page = 0;
let finderPage = 0;
let roomChanging = false;
let scene;
let lightMode = false;
let sceneFailed = false;
let connected = false;
let lastSync;
let generation = 0;
let streamController;
let streamReconnect;
let revision = 0;
let selectedTask;
let detailRequest = 0;
let detailSignature = '';
let detailRefresh;
let detailController;
let detailReconnect;
let detailLoading = false;
let conversation;
let taskView;
let cachedTask;
let toastTimer;
let submitting = false;
let stoppingTaskId = '';
let steeringTaskId = '';
let previousProject;
const drafts = new Map();
const conversationIds = new Map();
const codexCatalog = new Map();
const codexCatalogPromises = new Map();
const codexGoals = new Map();
const codexGoalPromises = new Map();
const codexPreferences = new Map();
const attachmentPreviews = new Map();
const attachmentPreviewRequests = new Map();
const previewTimers = new Set();
const composerMenuState = { open: false, mode: 'slash', index: 0, query: '', files: { path: '', parent: '', entries: [], query: '', loading: false, error: '' } };
const workbench = {
  open: false, tab: 'review', reviewTaskId: '', reviewFile: '',
  goalTaskId: '', goalDraft: '', goalSource: '', goalDirty: false,
  files: { projectId: '', path: '', parent: '', entries: [], preview: null, loading: false, error: '', loaded: false, request: 0 },
};
let goalBarSignature = '';
let goalBarGoal = null;
let goalBarTicker;
let codexSidebarOpen = true;
let codexSidebarSignature = '';
let codexSidebarArchivedOpen = false;
let threadContextMenu;
let threadDialog;
let composerAttachments = [];
let composerPlanMode = false;
let composerGoalMode = false;
let composerDraftEpoch = 0;
let composerFileTimer;
let composerFileRequest = 0;
let workbenchTerminal;
let workbenchTerminalProject;
const bootedAt = performance.now();
let firstSceneMs;
let benchmarking = false;
let codexOptionsOpen = false;
let activeSurface;
let selectedRepository;
const surfaceHistory = [];
const composer = mountComposer(find('taskForm'), find('taskPrompt'), find('sendTask'), {
  hasContent: composerHasContent,
  canSend: composerCanSend,
  isBusy: () => Boolean(composerStopTask()),
  canSubmitWhileBusy: () => composerAction().action === 'steer',
  onKeyDown: handleComposerKeyDown,
});
const terminalPanels = new Map();

function closeTerminals() {
  for (const entry of terminalPanels.values()) { entry.disposed = true; entry.controller?.dispose(); }
  terminalPanels.clear();
}

function renderTerminal(target, item) {
  if (!personalMode || !token || state.runtime.mode !== 'docker') {
    target.replaceChildren(element('p', '终端需要连接个人 Docker 工作区。', 'empty-state')); return;
  }
  let entry = terminalPanels.get(item.project.id);
  if (!entry) {
    for (const [id, previous] of terminalPanels) if (terminalPanels.size >= 8 && previous.controller && !previous.controller.connected()) {
      previous.disposed = true; previous.controller.dispose(); terminalPanels.delete(id);
    }
    if (terminalPanels.size >= 8) { target.replaceChildren(element('p', '请先结束不用的终端。', 'empty-state')); return; }
    entry = { node: element('div', undefined, 'terminal-panel'), item };
    terminalPanels.set(item.project.id, entry);
    entry.node.append(element('p', '打开终端…', 'empty-state'));
    import('./terminal.mjs').then(({ mountTerminal }) => {
      if (entry.disposed) return;
      entry.controller = mountTerminal(entry.node, item.project.id, { api }); entry.controller.update(entry.item);
    }).catch(error => { if (!entry.disposed) entry.node.replaceChildren(element('p', error.message, 'empty-state')); });
  }
  entry.item = item;
  if (target.firstChild !== entry.node) target.replaceChildren(entry.node);
  entry.controller?.update(item);
}

function surfaceOpen(id) {
  return activeSurface?.id === id;
}

function revealProject(id) {
  if (!projectItems(state, find('search').value).some(item => item.project.id === id)) find('search').value = '';
  const index = projectItems(state, find('search').value).findIndex(item => item.project.id === id);
  if (index >= 0) page = Math.floor(index / projectsPerRoom);
}

function openSurface(id, kind = 'reception', projectId = selectedId, remember = true) {
  if (roomChanging) return;
  if (id !== 'taskDialog' || kind !== 'monitor' || panel !== 'tasks') stopDetailStream();
  if (id !== 'modelSettings') find('modelSettingsContent').replaceChildren();
  if (remember && activeSurface && (activeSurface.kind !== kind || activeSurface.projectId !== projectId)) surfaceHistory.push(activeSurface);
  if (surfaceHistory.length > 30) surfaceHistory.shift();
  activeSurface = { id, kind, projectId, panel, taskId: id === 'taskDialog' ? selectedTask : undefined };
  if (id === 'taskDialog' || id === 'modelSettings') {
    if (id === 'taskDialog') find('returnToMonitor').textContent = kind === 'reception' ? '← 接待台' : '← Codex';
    if (kind === 'reception') { if (find(id).parentElement !== find('receptionDetailHost')) find('receptionDetailHost').append(find(id)); }
    else if (find('taskForm').previousElementSibling !== find(id)) find('taskForm').before(find(id));
  }
  find('computerDesktop').hidden = kind !== 'monitor';
  find('receptionDetailHost').hidden = !(['taskDialog', 'modelSettings'].includes(id) && kind === 'reception');
  document.querySelectorAll('.surface-page').forEach(node => { node.hidden = node.id !== id; });
  const host = find('surface');
  host.dataset.kind = kind;
  host.hidden = false;
  document.body.classList.add('focused');
  find('backButton').hidden = false;
  find('backLabel').textContent = surfaceHistory.length ? '返回' : '全景';
  find('sceneCaption').textContent = { reception: '接待台', monitor: '电脑', installation: '项目安装单', navigation: '项目导航' }[kind];
  find('officeNavigation').hidden = true;
  syncComputerChrome();
  scene?.focus(kind, projectId);
  find(id).focus({ preventScroll: true });
}

function clearSurfaces() {
  stopDetailStream();
  find('modelSettingsContent').replaceChildren();
  activeSurface = undefined;
  surfaceHistory.length = 0;
  find('surface').hidden = true;
  document.querySelectorAll('.surface-page').forEach(node => { node.hidden = true; });
  document.body.classList.remove('focused');
  find('backButton').hidden = true;
}

function goBack() {
  const previous = surfaceHistory.pop();
  if (!previous) { switchView(view); find('guideButton').focus({ preventScroll: true }); return; }
  selectedTask = previous.taskId;
  if (previous.id === 'projectFinder') {
    renderFinder(); openSurface('projectFinder', 'navigation', selectedId, false); return;
  }
  if (previous.projectId && state.projects.some(project => project.id === previous.projectId)) {
    drafts.set(selectedId, find('taskPrompt').value);
    selectedId = previous.projectId;
    resetComposerDraft();
    find('taskPrompt').value = drafts.get(selectedId) || '';
    panel = previous.panel || 'tasks';
    revealProject(selectedId);
    render();
  }
  if (previous.id === 'modelSettings') {
    const project = previous.kind === 'monitor' ? state.projects.find(entry => entry.id === previous.projectId) : undefined;
    if (personalMode) openPersonalSettings(project, previous.settingsTab || 'model', false);
    else openModelSettings(project, false);
    return;
  }
  if (previous.id === 'projectDialog') { openProjectForm(false); return; }
  openSurface(previous.id, previous.kind, previous.projectId, false);
  if (previous.id === 'taskDialog' && previous.kind === 'monitor') {
    if (selectedTask) loadTaskDetail();
  }
}

function closeSurface(id) {
  if (surfaceOpen(id)) goBack();
}

function openComputerApp(next) {
  panel = computerView(next).id;
  selectedRepository = undefined;
  const item = projectItems(state).find(candidate => candidate.project.id === selectedId);
  if (panel === 'tasks' && item?.task) { openTask(item.task.id); return; }
  selectedTask = undefined;
  render();
  openSurface('inspector', 'monitor');
  if (panel === 'terminal') terminalPanels.get(selectedId)?.controller?.focus();
}

function syncComputerChrome() {
  const app = computerView(panel);
  const project = state.projects.find(item => item.id === selectedId);
  find('computerDesktop').dataset.app = app.id;
  const name = agentName(project);
  const conversationName = cachedTask ? taskTitle(cachedTask) : '';
  find('computerWindowTitle').textContent = app.id === 'tasks' ? conversationName || (project ? '新对话' : name) : app.title;
  find('computerAppIcon').replaceChildren(icon(app.id === 'tasks' ? 'sparkles' : app.icon));
  find('computerWindowMeta').textContent = token ? personalMode ? '个人工作区' : '共享工作区' : '预览';
  const conversationOpen = activeSurface?.kind === 'monitor' && app.id === 'tasks' && surfaceOpen('taskDialog') && selectedTask && cachedTask?.id === selectedTask && taskView?.id === conversation?.id;
  const sidebarVisible = app.id === 'tasks' && Boolean(project);
  const sidebarOpen = sidebarVisible && codexSidebarOpen;
  find('codexSidebarToggle').hidden = !sidebarVisible;
  find('codexSidebarToggle').setAttribute('aria-expanded', String(sidebarOpen));
  find('computerDesktop').classList.toggle('codex-sidebar-open', sidebarOpen);
  find('codexSidebar').hidden = !sidebarOpen;
  if (sidebarOpen) renderCodexSidebar();
  else { codexSidebarSignature = ''; find('codexSidebar').replaceChildren(); }
  find('conversationToolbar').hidden = !conversationOpen;
  find('computerWindowMeta').hidden = Boolean(conversationOpen);
  const workbenchOpen = Boolean(workbench.open && conversationOpen);
  if (workbench.open && !workbenchOpen) { workbench.open = false; disposeWorkbenchTerminal(); }
  find('computerDesktop').classList.toggle('workbench-open', workbenchOpen);
  find('computerDesktop').classList.toggle('workbench-goal-open', workbenchOpen && workbench.tab === 'goal');
  find('workbenchPanel').hidden = !workbenchOpen;
  const workbenchButton = taskView?.toolbar.querySelector('.workbench-toggle');
  workbenchButton?.setAttribute('aria-expanded', String(workbenchOpen));
  workbenchButton?.classList.toggle('active', workbenchOpen);
  find('taskForm').hidden = activeSurface?.kind !== 'monitor' || !app.composer;
  if (find('taskForm').hidden) closeComposerMenu();
  find('composerAdd').disabled = !composerCodexReady();
  syncComposerAction();
  for (const node of find('computerDock').children) {
    node.setAttribute('aria-pressed', String(node.dataset.app === app.id));
    if (node.dataset.app === 'tasks') { node.querySelector('span:last-child').textContent = name; node.setAttribute('aria-label', name); }
  }
}

function taskTitle(task) {
  if (!task) return '';
  const normalized = String(task.thread?.name || task.codex?.threadName || task.threadName || task.text || '新对话').replace(/\s+/g, ' ').trim();
  const unquoted = normalized.match(/^["'“”‘’「『](.*)["'“”‘’」』]$/s)?.[1].trim() || normalized;
  return unquoted.slice(0, 84) || '新对话';
}

function codexConversationItems() {
  const groups = new Map();
  for (const task of state.tasks.filter(item => item.projectId === selectedId)) {
    const key = task.conversationId || task.id;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(task);
  }
  return [...groups.entries()].flatMap(([key, tasks]) => {
    const ordered = tasks.sort((left, right) => String(left.createdAt).localeCompare(String(right.createdAt)));
    const first = ordered[0];
    const latest = ordered.at(-1);
    return [{
      key,
      task: latest,
      first,
      title: taskTitle({ ...latest, text: first.text, threadName: latest.threadName || first.threadName }),
      updatedAt: latest.createdAt,
      pinned: latest.pinned === true,
      unread: latest.unread === true,
      archived: latest.archived === true,
      active: activeStatuses.has(latest.status),
    }];
  }).sort((left, right) => Number(left.archived) - Number(right.archived)
    || Number(right.pinned) - Number(left.pinned)
    || String(right.updatedAt).localeCompare(String(left.updatedAt))).slice(0, 60);
}

function renderCodexSidebar() {
  const sidebar = find('codexSidebar');
  if (sidebar.hidden) return;
  const items = codexConversationItems();
  const activeItems = items.filter(item => !item.archived).slice(0, 40);
  const archivedItems = items.filter(item => item.archived).slice(0, 20);
  const activeConversation = cachedTask?.conversationId || conversation?.id;
  const signature = JSON.stringify({
    project: selectedId,
    active: activeConversation || selectedTask || '',
    items: items.map(item => [item.task.id, item.task.status, item.title, item.updatedAt, item.pinned, item.unread, item.archived]),
  });
  if (signature === codexSidebarSignature) return;
  codexSidebarSignature = signature;
  const project = state.projects.find(item => item.id === selectedId);
  const header = element('div', undefined, 'codex-sidebar-brand');
  header.append(icon('sparkles'), element('strong', 'Codex'));
  const collapse = button('', 'codex-sidebar-collapse', toggleCodexSidebar, 'panel');
  collapse.setAttribute('aria-label', '收起对话列表');
  header.append(collapse);
  const newChat = button('新对话', 'codex-sidebar-new', newConversation, 'plus');
  const workspace = element('div', undefined, 'codex-sidebar-workspace');
  workspace.append(icon('folder'), element('span', '项目'), element('strong', project?.name || '项目'));
  const section = element('div', undefined, 'codex-sidebar-section');
  section.append(element('p', '对话', 'codex-sidebar-label'));
  const list = element('div', undefined, 'codex-thread-list');
  const threadRow = item => {
    const active = item.key === activeConversation || item.task.id === selectedTask;
    const row = button('', `codex-thread${active ? ' active' : ''}${item.archived ? ' archived' : ''}`, () => {
      if (!active) openTask(item.task.id);
    });
    if (active) row.setAttribute('aria-current', 'page');
    row.setAttribute('aria-label', `${item.title}${item.unread ? '，未读' : ''}${item.pinned ? '，已置顶' : ''}${item.archived ? '，已归档' : ''}`);
    row.addEventListener('contextmenu', event => {
      event.preventDefault();
      openThreadContextMenu(item, event.clientX, event.clientY);
    });
    row.addEventListener('keydown', event => {
      if (!(event.key === 'ContextMenu' || event.shiftKey && event.key === 'F10')) return;
      event.preventDefault();
      const bounds = row.getBoundingClientRect();
      openThreadContextMenu(item, bounds.left + 24, bounds.top + Math.min(bounds.height, 30));
    });
    const copy = element('span', undefined, 'codex-thread-copy');
    copy.append(element('span', item.title, 'codex-thread-title'));
    const clock = element('time', formatTurnTime(item.updatedAt), 'codex-thread-time');
    clock.dateTime = item.updatedAt || '';
    copy.append(clock);
    row.append(copy);
    if (item.pinned) {
      const pin = icon('pin'); pin.classList.add('codex-thread-pin');
      row.append(pin);
    }
    if (item.unread) row.append(element('i', undefined, 'codex-thread-unread'));
    if (item.active && !item.archived) row.prepend(element('i', undefined, `status-dot ${statusInfo(item.task.status)[1]}`));
    return row;
  };
  for (const item of activeItems) list.append(threadRow(item));
  if (!activeItems.length) list.append(element('p', '还没有对话', 'codex-sidebar-empty'));
  section.append(list);
  if (archivedItems.length) {
    const archived = element('details', undefined, 'codex-sidebar-archived');
    archived.open = codexSidebarArchivedOpen;
    archived.addEventListener('toggle', () => { codexSidebarArchivedOpen = archived.open; });
    const summary = element('summary', undefined, 'codex-sidebar-archived-summary');
    summary.append(icon('archive'), element('span', `已归档 ${archivedItems.length}`));
    const archivedList = element('div', undefined, 'codex-thread-list codex-thread-list-archived');
    for (const item of archivedItems) archivedList.append(threadRow(item));
    archived.append(summary, archivedList);
    section.append(archived);
  }
  sidebar.replaceChildren(header, newChat, workspace, section);
}

async function copyTextValue(text, label = '内容') {
  if (!String(text || '').trim()) { notify(`${label}为空，无法复制。`); return false; }
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const field = element('textarea');
    field.value = text;
    field.setAttribute('readonly', '');
    field.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
    document.body.append(field);
    field.select();
    const copied = document.execCommand('copy');
    field.remove();
    if (!copied) { notify('浏览器未允许复制，请手动选择内容。'); return false; }
  }
  notify(`${label}已复制。`);
  return true;
}

function attachmentPreviewKey(task, attachment) {
  return `${task?.id || ''}:${attachment?.id || ''}`;
}

function cachedAttachmentPreview(task, attachment) {
  return attachmentPreviews.get(attachmentPreviewKey(task, attachment)) || '';
}

async function loadAttachmentPreview(task, attachment) {
  const key = attachmentPreviewKey(task, attachment);
  if (!token || !task?.id || attachment?.type !== 'image' || !attachment?.id) throw new Error('图片预览不可用。');
  if (attachmentPreviews.has(key)) return attachmentPreviews.get(key);
  if (attachmentPreviewRequests.has(key)) return attachmentPreviewRequests.get(key);
  const request = (async () => {
    const response = await fetch(`/api/tasks/${task.id}/attachments/${attachment.id}`, {
      headers: { Authorization: `Bearer ${token}`, 'X-DevPort-Client': 'studio' },
    });
    if (!response.ok) {
      const result = await response.json().catch(() => ({}));
      throw new Error(result.error || `图片读取失败（${response.status}）`);
    }
    const blob = await response.blob();
    if (!blob.type.startsWith('image/') || !blob.size) throw new Error('图片内容无效。');
    const url = URL.createObjectURL(blob);
    attachmentPreviews.set(key, url);
    return url;
  })().finally(() => attachmentPreviewRequests.delete(key));
  attachmentPreviewRequests.set(key, request);
  return request;
}

async function downloadTaskAttachment(task, attachment) {
  try {
    const response = await fetch(`/api/tasks/${task.id}/attachments/${attachment.id}`, {
      headers: { 'X-DevPort-Client': 'studio', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    });
    if (!response.ok) {
      const result = await response.json().catch(() => ({}));
      throw new Error(result.error || `文件下载失败（${response.status}）`);
    }
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement('a');
    link.href = url;
    link.download = attachment.name || '附件';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (error) {
    notify(error.message);
  }
}

function applyConversationMeta(conversationId, { pinned, unread }) {
  state.tasks = state.tasks.map(task => task.conversationId === conversationId ? { ...task, pinned, unread } : task);
  if (cachedTask?.conversationId === conversationId) {
    cachedTask = { ...cachedTask, thread: { ...cachedTask.thread, pinned, unread } };
  }
  codexSidebarSignature = '';
  if (codexSidebarOpen) renderCodexSidebar();
}

async function setConversationMeta(task, action) {
  try {
    const result = await api(`/api/tasks/${task.id}/conversation/meta`, { action });
    applyConversationMeta(task.conversationId, result);
    notify({
      pin: '对话已置顶。',
      unpin: '已取消置顶。',
      'mark-read': '已标记为已读。',
      'mark-unread': '已标记为未读。',
    }[action] || '对话设置已更新。');
  } catch (error) {
    notify(error.message);
  }
}

function markConversationRead(task) {
  if (!token || !task?.conversationId) return;
  const unread = state.tasks.some(item => item.conversationId === task.conversationId && item.unread);
  if (!unread) return;
  api(`/api/tasks/${task.id}/conversation/meta`, { action: 'mark-read' })
    .then(result => applyConversationMeta(task.conversationId, result))
    .catch(() => {});
}

function closeThreadContextMenu() {
  threadContextMenu?.remove();
  threadContextMenu = undefined;
}

function closeThreadDialog() {
  threadDialog?.remove();
  threadDialog = undefined;
}

function threadContextAction(label, iconName, action, { danger = false, disabled = false } = {}) {
  const node = button('', `codex-context-item${danger ? ' danger' : ''}`, action, iconName);
  node.setAttribute('role', 'menuitem');
  node.disabled = disabled;
  node.append(element('span', label, 'codex-context-label'));
  return node;
}

function openThreadContextMenu(item, x, y) {
  closeThreadContextMenu();
  const menu = element('div', undefined, 'codex-thread-context');
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', `${item.title} 对话菜单`);
  const close = action => { closeThreadContextMenu(); action(); };
  menu.append(threadContextAction('重命名', 'edit', () => close(() => openThreadRename(item))));
  menu.append(threadContextAction(item.pinned ? '取消置顶' : '置顶', 'pin', () => close(() => setConversationMeta(item.task, item.pinned ? 'unpin' : 'pin'))));
  menu.append(threadContextAction(item.unread ? '标记为已读' : '标记为未读', 'eye', () => close(() => setConversationMeta(item.task, item.unread ? 'mark-read' : 'mark-unread'))));
  const branch = threadContextAction('创建聊天分支', 'branch', () => close(() => runCodexThreadAction(item.task, 'fork', {})), {
    disabled: item.active || item.archived,
  });
  branch.title = item.archived ? '恢复对话后才能创建分支' : item.active ? '当前对话执行完成后可创建分支' : '';
  menu.append(branch);
  menu.append(element('div', undefined, 'codex-context-separator'));
  const copyGroup = element('div', undefined, 'codex-context-group');
  const copyTrigger = button('', 'codex-context-item has-submenu', event => {
    event.stopPropagation();
    toggleFlyout(true);
  }, 'copy');
  copyTrigger.setAttribute('role', 'menuitem');
  copyTrigger.setAttribute('aria-haspopup', 'menu');
  copyTrigger.setAttribute('aria-expanded', 'false');
  copyTrigger.append(element('span', '复制', 'codex-context-label'), element('span', '›', 'codex-context-arrow'));
  const copyFlyout = element('div', undefined, 'codex-context-flyout');
  copyFlyout.setAttribute('role', 'menu');
  copyFlyout.setAttribute('aria-label', '复制');
  copyFlyout.setAttribute('aria-hidden', 'true');
  const toggleFlyout = visible => {
    copyFlyout.classList.toggle('open', visible);
    copyFlyout.setAttribute('aria-hidden', String(!visible));
    copyTrigger.setAttribute('aria-expanded', String(visible));
  };
  copyFlyout.append(
    threadContextAction('复制深度链接', 'branch', () => close(() => copyConversationLink(item.task))),
    threadContextAction('复制为 Markdown', 'copy', () => close(() => copyConversationMarkdown(item.task))),
    threadContextAction('复制工作目录', 'folder', () => close(() => copyWorkingDirectory(item.task))),
  );
  copyGroup.addEventListener('mouseenter', () => toggleFlyout(true));
  copyGroup.addEventListener('mouseleave', () => toggleFlyout(false));
  copyGroup.append(copyTrigger, copyFlyout);
  menu.append(copyGroup);
  menu.append(element('div', undefined, 'codex-context-separator'));
  menu.append(threadContextAction(item.archived ? '恢复' : '归档', 'archive', () => close(() => runCodexThreadAction(item.task, item.archived ? 'unarchive' : 'archive', {}))));
  menu.append(threadContextAction('永久删除', 'trash', () => close(() => openThreadDelete(item)), { danger: true }));
  document.body.append(menu);
  const bounds = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(x, innerWidth - bounds.width - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, innerHeight - bounds.height - 8))}px`;
  if (x + bounds.width * 2 > innerWidth) menu.classList.add('flyout-left');
  threadContextMenu = menu;
  menu.querySelector('.codex-context-item')?.focus({ preventScroll: true });
}

function openThreadDialog({ title, body, confirmLabel, danger = false, onSubmit }) {
  closeThreadDialog();
  const backdrop = element('div', undefined, 'codex-thread-dialog-backdrop');
  const dialog = element('form', undefined, 'codex-thread-dialog');
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  const heading = element('h3', title);
  const description = element('p', undefined, 'codex-thread-dialog-copy');
  description.append(...Array.isArray(body) ? body : [body]);
  const actions = element('div', undefined, 'codex-thread-dialog-actions');
  const cancel = button('取消', 'button subtle small', () => closeThreadDialog());
  const submit = button(confirmLabel, `button ${danger ? 'danger' : 'primary'} small`);
  submit.type = 'submit';
  actions.append(cancel, submit);
  dialog.append(heading, description, actions);
  backdrop.append(dialog);
  backdrop.addEventListener('pointerdown', event => { if (event.target === backdrop) closeThreadDialog(); });
  dialog.addEventListener('submit', async event => {
    event.preventDefault();
    submit.disabled = true;
    try { await onSubmit(); closeThreadDialog(); }
    catch (error) { submit.disabled = false; notify(error.message); }
  });
  document.body.append(backdrop);
  threadDialog = backdrop;
  setTimeout(() => submit.focus({ preventScroll: true }), 0);
}

function openThreadRename(item) {
  const input = element('input');
  input.type = 'text';
  input.value = item.title;
  input.maxLength = 200;
  input.autocomplete = 'off';
  input.className = 'input';
  const field = element('label', undefined, 'codex-thread-dialog-field');
  field.append(element('span', '对话名称'), input);
  openThreadDialog({
    title: '重命名对话',
    body: field,
    confirmLabel: '保存',
    onSubmit: async () => {
      const name = input.value.trim();
      if (!name) throw new Error('对话名称不能为空。');
      const result = await runCodexThreadAction(item.task, 'rename', { name });
      if (!result) throw new Error('重命名失败，请重试。');
    },
  });
  setTimeout(() => { input.focus({ preventScroll: true }); input.select(); }, 0);
}

function openThreadDelete(item) {
  openThreadDialog({
    title: '永久删除对话？',
    body: `“${item.title}”的全部消息、文件和审批记录会从 DevPort 移除，Codex 原生线程也会一并删除。此操作无法撤销。`,
    confirmLabel: '永久删除',
    danger: true,
    onSubmit: async () => {
      const result = await runCodexThreadAction(item.task, 'purge', { confirmed: true });
      if (!result) throw new Error('永久删除失败，请重试。');
    },
  });
}

async function copyConversationLink(task) {
  const url = new URL(location.href);
  url.searchParams.set('task', task.id);
  url.hash = '';
  await copyTextValue(url.href, '深度链接');
}

async function copyConversationMarkdown(task) {
  try {
    let page = await api(`/api/tasks/${task.id}/conversation`);
    const tasks = [...page.tasks];
    let cursor = page.next;
    for (let count = 0; cursor && count < 8; count += 1) {
      page = await api(`/api/tasks/${task.id}/conversation?before=${encodeURIComponent(cursor)}`);
      tasks.unshift(...page.tasks);
      cursor = page.next;
    }
    const latest = tasks.at(-1) || task;
    const lines = [`# ${taskTitle(latest)}`, ''];
    for (const turn of tasks) {
      if (turn.text?.trim()) lines.push(`## 你`, '', turn.text.trim(), '');
      const replies = (turn.items || []).filter(item => item.type === 'agentMessage' && String(item.text || '').trim());
      const reply = replies.at(-1);
      if (reply) lines.push('## Codex', '', reply.text.trim(), '');
      const files = diffFilesForTask(turn);
      if (files.length) {
        const totals = diffTotals(files);
        lines.push(`### 已编辑 ${files.length} 个文件 (+${totals.additions} -${totals.deletions})`, '');
        for (const file of files) lines.push(`- \`${file.path}\` +${file.additions} -${file.deletions}`);
        lines.push('');
      }
    }
    await copyTextValue(lines.join('\n').trim(), 'Markdown');
  } catch (error) {
    notify(error.message);
  }
}

async function copyWorkingDirectory(task) {
  try {
    const detail = await api(`/api/tasks/${task.id}`);
    if (!detail.workingDirectory) throw new Error('当前对话没有可复制的工作目录。');
    await copyTextValue(detail.workingDirectory, '工作目录');
  } catch (error) {
    notify(error.message);
  }
}

function toggleCodexSidebar() {
  codexSidebarOpen = !codexSidebarOpen;
  codexSidebarSignature = '';
  syncComputerChrome();
  if (codexSidebarOpen) find('codexSidebar').querySelector('.codex-sidebar-collapse')?.focus({ preventScroll: true });
}

function badge(status, context) {
  const [label, tone] = statusInfo(status, context);
  const node = element('span', undefined, `badge ${tone}`);
  node.append(element('i', undefined, `status-dot ${tone}`), document.createTextNode(label));
  return node;
}

function notify(message) {
  clearTimeout(toastTimer);
  find('toast').textContent = message;
  find('toast').hidden = false;
  toastTimer = setTimeout(() => { find('toast').hidden = true; }, 4500);
}

async function api(path, input, credential = token) {
  const response = await fetch(path, {
    method: input === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${credential}`, 'Content-Type': 'application/json', 'X-DevPort-Client': 'studio' },
    ...(input === undefined ? {} : { body: JSON.stringify(input) }),
  });
  const result = await response.json();
  if (!response.ok) {
    if (response.status === 401 && personalMode && token) lockPersonal();
    throw new Error(result.error || `请求失败（${response.status}）`);
  }
  return result;
}

function schedulePreview(operation, delay) {
  const currentGeneration = generation;
  const timer = setTimeout(() => {
    previewTimers.delete(timer);
    if (!token && generation === currentGeneration) { operation(); render(); refreshOpenDetail(); }
  }, delay);
  previewTimers.add(timer);
}

function clearSession() {
  closeTerminals();
  disposeWorkbenchTerminal();
  workbench.open = false;
  resetComposerDraft();
  generation += 1;
  streamController?.abort();
  clearTimeout(streamReconnect);
  clearTimeout(detailRefresh);
  stopDetailStream();
  conversation = undefined; cachedTask = undefined; taskView = undefined;
  for (const timer of previewTimers) clearTimeout(timer);
  previewTimers.clear();
  drafts.clear();
  codexCatalog.clear();
  codexCatalogPromises.clear();
  codexPreferences.clear();
  codexOptionsOpen = false;
  find('codexOptions').hidden = true;
  find('composerCodex').setAttribute('aria-expanded', 'false');
  conversationIds.clear();
  previousProject = undefined;
  selectedTask = undefined;
  detailSignature = '';
  clearSurfaces();
  scene?.setView(view);
  find('taskPrompt').value = '';
  find('taskError').textContent = '';
  find('search').value = '';
  find('finderSearch').value = '';
  finderPage = 0;
  page = 0;
}

function lockPersonal() {
  clearSession(); token = ''; connected = false; cachedTask = undefined; gitConnections = [];
  state = { projects: [], workspaces: [], tasks: [], approvals: [], runtime: { personal: true, storage: 'sqlite', mode: 'docker' } };
  selectedId = undefined; render(); openConnection();
}

async function passwordAuthenticated() {
  setupCode = null; resetCode = null; passwordConfigured = true;
  const snapshot = await api('/api/studio');
  clearSession(); token = 'personal-session'; state = snapshot; connected = true; lastSync = Date.now();
  selectedId = state.projects[0]?.id;
  find('personalAuth').replaceChildren();
  render(); switchView('overview'); startStream();
  if (!await openTaskDeepLink() && !state.projects.length) openPersonalSettings();
}

function renderConnection() {
  const live = Boolean(token);
  find('worldMode').textContent = live ? connected ? '工作室在线' : '同步中断' : '预览模式';
  find('connectionLabel').textContent = live ? connected ? '状态已同步' : '等待同步' : '预览模式';
  find('modeBanner').className = `mode-banner${live ? connected ? ' live' : ' stale' : ''}`;
  find('modeBanner').hidden = live && connected && state.runtime.mode !== 'fixture';
  find('modeTag').textContent = live ? state.runtime.mode === 'fixture' ? '协议模拟验证' : '真实工作室' : '场景预览';
  find('modeDescription').textContent = live
    ? connected ? state.runtime.mode === 'fixture' ? '测试替身 · 不调用真实模型' : '' : '正在重连 · 当前为上次同步的数据'
    : '示例数据 · 不执行任务';
  find('bannerAction').textContent = '连接 ↗';
  find('syncStatus').textContent = live ? `${connected ? '已同步' : '同步中断'}${lastSync ? ` · ${new Date(lastSync).toLocaleTimeString('zh-CN', { hour12: false })}` : ''}` : '场景预览 · 示例数据';
  find('composerNote').textContent = live ? '管理员代发 · 按所选成员校验项目权限' : '预览任务 · 不执行真实代码';
  if (live && state.runtime.mode === 'fixture') {
    find('worldMode').textContent = '协议测试 · 不调用真实模型';
    find('composerNote').textContent = '测试替身 · 不调用真实模型';
  }
  if (personalMode) {
    find('worldMode').textContent = token ? connected ? '个人工作室 · 在线' : '个人工作室 · 离线' : '未登录';
    find('modeTag').textContent = token ? '个人工作室' : '未登录';
    find('connectionLabel').textContent = token ? connected ? '已登录' : '等待同步' : '未登录';
    find('syncStatus').textContent = token ? connected ? '已同步' : '同步中断' : '未登录';
    find('modeDescription').textContent = connected ? state.runtime.mode === 'fixture' ? '测试替身 · 不调用真实模型' : '' : token ? '正在重连 · 当前为上次同步的数据' : '';
    find('bannerAction').textContent = token ? '登录状态' : passwordConfigured ? '登录' : '设置密码';
    find('connectButton').textContent = token ? '登录状态' : '登录';
  }
  find('taskUser').closest('label').hidden = personalMode;
  updateComposerContext();
}

function updateComposerContext() {
  const fromWecom = isWecomRecord(selectedTask, cachedTask);
  find('taskPrompt').placeholder = composerGoalMode
    ? '描述你的目标，定义可衡量的成果，以获得最佳效果'
    : fromWecom ? '开始新的网页对话…' : '随心输入';
  if (fromWecom) find('composerNote').textContent = '企微记录 · 原对话在企微续接';
  else find('composerNote').textContent = !token ? '预览 · 不执行代码' : state.runtime.mode === 'fixture' ? '测试替身 · 不调用模型' : personalMode ? '' : '管理员代发';
  syncComposerAction();
}

function composerGoalTask() {
  const task = composerThreadTask();
  return task && task.thread?.id && !task.thread.deletedAt ? task : null;
}

function toggleComposerGoalMode() {
  if (!composerCodexReady()) { notify(token ? '当前工作区尚不可用。' : '连接工作室后才能使用目标模式。'); return; }
  if (!composerGoalTask()) { notify('发送一条消息后即可使用目标模式。'); return; }
  if (composerStopTask()) { notify('当前对话执行完成后才能设置目标。'); return; }
  composerGoalMode = !composerGoalMode;
  if (composerGoalMode) composerPlanMode = false;
  closeComposerMenu();
  updateComposerContext();
  renderComposerDraft();
  find('taskPrompt').focus({ preventScroll: true });
  notify(composerGoalMode ? '目标模式已开启；输入目标后发送即可保存。' : '目标模式已关闭。');
}

function composerProject() {
  return state.projects.find(project => project.id === selectedId);
}

function composerWorkspaceReady(project = composerProject()) {
  if (!project) return false;
  const workspace = state.workspaces.find(item => item.id === project.workspaceId);
  return Boolean(workspace && workspace.status === 'ready' && workspace.setupStatus !== 'running');
}

function composerCodexReady(project = composerProject()) {
  return Boolean(token && project && (project.agent || 'codex') === 'codex' && composerWorkspaceReady(project));
}

function composerAttachmentKey(attachment) {
  return attachment.id || attachment.tempId || `${attachment.type}:${attachment.path || attachment.name}`;
}

function composerHasContent() {
  return composerAttachments.length > 0 && composerAttachments.every(attachment => !attachment.uploading);
}

function composerCanSend() {
  const input = find('taskPrompt');
  return composerSlashQuery(input.value, input.selectionStart ?? input.value.length) === null;
}

function closeComposerMenu() {
  if (!composerMenuState.open) return;
  composerMenuState.open = false;
  find('composerMenu').hidden = true;
  find('composerMenu').replaceChildren();
  find('composerAdd').setAttribute('aria-expanded', 'false');
}

function sizeComposerMenu() {
  const menu = find('composerMenu');
  if (menu.hidden) return;
  const form = find('taskForm').getBoundingClientRect();
  const titlebar = find('computerDesktop').querySelector('.computer-titlebar')?.getBoundingClientRect();
  const available = form.top - (titlebar?.bottom || 0) - 12;
  menu.style.maxHeight = `${Math.max(48, Math.min(420, available))}px`;
}

function clearComposerSlashQuery() {
  const input = find('taskPrompt');
  if (composerSlashQuery(input.value, input.selectionStart ?? input.value.length) === null) return;
  input.value = '';
  composer.sync();
}

function composerThreadTask() {
  return cachedTask?.projectId === selectedId ? cachedTask : null;
}

function composerStopTask() {
  const task = composerThreadTask();
  return task && activeStatuses.has(task.status) ? task : null;
}

function composerAction() {
  const task = composerStopTask();
  if (!task) return { action: 'send', task: null, text: '' };
  const text = find('taskPrompt').value.trim();
  const canSteer = Boolean(token && text && task.status === 'running' && (task.agent || 'codex') === 'codex');
  return { action: canSteer ? 'steer' : 'stop', task, text };
}

function syncComposerAction() {
  const send = find('sendTask');
  const { action, task } = composerAction();
  const steering = Boolean(task && task.id === steeringTaskId);
  const stopping = Boolean(task && (task.status === 'cancelling' || task.id === stoppingTaskId));
  if (send.dataset.action !== action) {
    send.dataset.action = action;
    send.replaceChildren(icon(action === 'stop' ? 'stop' : 'arrow-up'));
  }
  send.type = action === 'stop' ? 'button' : 'submit';
  send.classList.toggle('stop-button', action === 'stop');
  send.disabled = submitting || stopping || steering;
  const label = action === 'steer' ? '发送追加指令' : action === 'stop' ? '停止生成' : '发送消息';
  send.setAttribute('aria-label', steering ? '正在发送追加' : stopping ? '正在停止' : label);
  send.title = steering ? '正在发送追加…' : stopping ? '正在停止…' : action === 'steer' ? '发送追加指令（Enter）' : action === 'stop' ? '停止生成' : '发送（Enter）';
  composer.sync();
}

function composerSlashActions() {
  const project = composerProject();
  const task = composerThreadTask();
  const thread = task?.thread || {};
  const codex = Boolean(token && project && (project.agent || 'codex') === 'codex');
  const idle = Boolean(task && !activeStatuses.has(task.status) && !thread.archived && !thread.deletedAt);
  const threadReady = Boolean(codex && task && thread.id && !thread.deletedAt);
  const notConnected = !token ? '连接工作室后可用' : '发送一条消息后可用';
  const busy = '当前对话执行完成后可用';
  return [
    {
      id: 'review', label: '代码审查', hint: idle ? '在右侧面板发起原生代码审查' : token && task ? busy : notConnected,
      icon: 'shield', keywords: ['review', 'shencha'], disabled: !idle,
      run: () => openWorkbench('review'),
    },
    {
      id: 'fork', label: '创建聊天分支', hint: idle ? '复制上下文并从副本继续' : token && task ? busy : notConnected,
      icon: 'plus', keywords: ['fork', 'branch', '分支'], disabled: !idle,
      run: () => runCodexThreadAction(task, 'fork', {}),
    },
    {
      id: 'archive', label: thread.archived ? '恢复对话' : '归档对话', hint: threadReady ? (thread.archived ? '让这条对话重新可继续' : '从最近对话中收起当前对话') : notConnected,
      icon: 'folder', keywords: ['archive', '归档'], disabled: !(idle && threadReady),
      run: () => runCodexThreadAction(task, thread.archived ? 'unarchive' : 'archive', {}),
    },
    {
      id: 'new', label: '新对话', hint: '在同一工作区中开始空白对话', icon: 'plus', keywords: ['new', 'chat', 'xin'],
      disabled: !project, run: () => newConversation(),
    },
  ];
}

function composerAddActions() {
  const project = composerProject();
  const task = composerThreadTask();
  const thread = task?.thread || {};
  const ready = composerCodexReady(project);
  const hint = ready ? '上传 PNG、JPEG、GIF 或 WebP，单张不超过 8 MiB' : token ? '当前工作区尚不可用' : '连接工作室后可用';
  return [
    {
      id: 'image', label: '图片', hint, icon: 'image', keywords: ['file', 'folder', 'image', '附件', '文件', '文件夹'],
      disabled: !ready, run: () => find('composerUpload').click(),
    },
    {
      id: 'workspace', label: '引用工作区文件', hint: ready ? '从当前工作区引用文件或文件夹' : token ? '当前工作区尚不可用' : '连接工作室后可用',
      icon: 'file', keywords: ['mention', 'context', '文件', '文件夹'], disabled: !ready,
      run: () => openComposerFilePicker(),
    },
    {
      id: 'goal', label: composerGoalMode ? '关闭目标模式' : '目标',
      hint: composerGoalMode ? '退出目标描述，恢复普通消息' : thread.id ? '设置要持续追求的目标' : '发送一条消息后可用',
      icon: 'focus', keywords: ['goal'], checked: composerGoalMode,
      disabled: !(token && thread.id && !thread.deletedAt && !composerStopTask()), run: () => toggleComposerGoalMode(),
    },
    {
      id: 'plan', label: composerPlanMode ? '关闭计划模式' : '计划模式', hint: composerPlanMode ? '本轮将按普通模式发送' : '先形成方案，再进入执行',
      icon: 'focus', keywords: ['plan'], checked: composerPlanMode, disabled: !ready, run: () => toggleComposerPlanMode(),
    },
  ];
}

function composerFileActions() {
  const stateFiles = composerMenuState.files;
  if (stateFiles.loading || stateFiles.error) return [];
  const actions = [];
  if (stateFiles.path && !stateFiles.query) {
    const name = stateFiles.path.split('/').filter(Boolean).at(-1) || composerProject()?.name || '工作区';
    actions.push({
      id: 'attach-folder', label: `引用“${name}”`, hint: '把这个文件夹作为上下文', icon: 'folder', kind: 'folder',
      run: () => addComposerMention({ type: 'mention', path: stateFiles.path, name, kind: 'directory' }),
    });
  }
  for (const entry of stateFiles.entries) {
    actions.push({
      id: `entry:${entry.path}`, label: entry.name, hint: entry.type === 'directory' ? '文件夹 · 打开' : entry.path,
      icon: entry.type === 'directory' ? 'folder' : 'file', kind: entry.type, path: entry.path, entry,
      run: () => entry.type === 'directory' ? navigateComposerFolder(entry.path) : addComposerMention({
        type: 'mention', path: entry.path, name: entry.name, kind: 'file',
      }),
    });
  }
  return actions;
}

function currentComposerActions() {
  if (composerMenuState.mode === 'files') return composerFileActions();
  const actions = composerMenuState.mode === 'add' ? composerAddActions() : composerSlashActions();
  return composerMenuState.mode === 'slash' ? filterComposerItems(actions, composerMenuState.query) : actions;
}

function composerMenuButton(action, index) {
  const item = button('', 'composer-menu-item', () => invokeComposerAction(action), action.icon);
  item.dataset.index = String(index);
  item.dataset.active = String(index === composerMenuState.index);
  item.disabled = Boolean(action.disabled);
  if (action.disabled) item.title = action.hint || '当前不可用';
  const copy = element('span', undefined, 'composer-menu-copy');
  copy.append(element('strong', action.label));
  if (action.hint) copy.append(element('small', action.hint));
  item.append(copy);
  if (action.checked) item.append(element('span', '✓', 'composer-menu-check'));
  return item;
}

function syncComposerMenuSelection() {
  const menu = find('composerMenu');
  for (const item of menu.querySelectorAll('.composer-menu-item[data-index]')) item.dataset.active = String(Number(item.dataset.index) === composerMenuState.index);
  menu.querySelector('.composer-menu-item[data-active="true"]')?.scrollIntoView({ block: 'nearest' });
}

function renderComposerFileChrome() {
  const chrome = find('composerMenu').querySelector('.composer-menu-file-chrome');
  if (!chrome) return;
  chrome.replaceChildren();
  const files = composerMenuState.files;
  const path = element('div', undefined, 'composer-menu-path');
  const canGoBack = !files.query && (files.path || files.parent);
  if (canGoBack) {
    const back = button('', 'composer-menu-back', () => navigateComposerFolder(files.parent || ''), 'chevron-left');
    back.setAttribute('aria-label', '返回上一级');
    path.append(back);
  }
  path.append(element('span', files.query ? `搜索：${files.query}` : `/${files.path}`));
  chrome.append(path);
  const list = element('div', undefined, 'composer-menu-file-list');
  if (files.loading) list.append(element('p', '正在读取工作区文件…', 'composer-menu-empty'));
  else if (files.error) {
    list.append(element('p', files.error, 'composer-menu-empty'));
    list.append(button('重试', 'button subtle small', () => loadComposerFiles({ path: files.path, query: files.query })));
  } else {
    const actions = composerFileActions();
    if (!actions.length) list.append(element('p', files.query ? '没有匹配的文件' : '这个文件夹是空的', 'composer-menu-empty'));
    actions.forEach((action, index) => list.append(composerMenuButton(action, index)));
  }
  chrome.append(list);
  syncComposerMenuSelection();
}

function renderComposerMenu() {
  const menu = find('composerMenu');
  if (!composerMenuState.open) { menu.hidden = true; menu.replaceChildren(); return; }
  menu.hidden = false;
  menu.replaceChildren();
  const section = element('section', undefined, 'composer-menu-section');
  const label = composerMenuState.mode === 'slash' ? '对话操作' : composerMenuState.mode === 'add' ? '添加' : '工作区文件';
  section.append(element('p', label, 'composer-menu-label'));
  if (composerMenuState.mode === 'files') {
    const search = element('input', undefined, 'composer-menu-search');
    search.id = 'composerFileSearch';
    search.type = 'search';
    search.value = composerMenuState.files.query;
    search.placeholder = '搜索当前工作区的文件或文件夹';
    search.setAttribute('aria-label', '搜索工作区文件');
    search.addEventListener('input', () => {
      composerMenuState.files.query = search.value;
      composerMenuState.files.loading = true;
      composerMenuState.files.error = '';
      clearTimeout(composerFileTimer);
      composerFileTimer = setTimeout(() => loadComposerFiles({ path: '', query: search.value }), 180);
      renderComposerFileChrome();
    });
    search.addEventListener('keydown', event => {
      if (!handleComposerMenuKeyDown(event)) return;
      event.preventDefault();
      event.stopPropagation();
    });
    section.append(search);
    const chrome = element('div', undefined, 'composer-menu-file-chrome');
    section.append(chrome);
  } else {
    const actions = currentComposerActions();
    if (!actions.length) section.append(element('p', `没有匹配“${composerMenuState.query}”的操作`, 'composer-menu-empty'));
    actions.forEach((action, index) => section.append(composerMenuButton(action, index)));
  }
  menu.append(section);
  if (composerMenuState.mode === 'files') renderComposerFileChrome();
  else syncComposerMenuSelection();
  sizeComposerMenu();
}

function openComposerMenu(mode = 'slash', query = '') {
  if (!composerProject()) return;
  composerMenuState.open = true;
  composerMenuState.mode = mode;
  composerMenuState.query = query;
  composerMenuState.index = 0;
  find('composerAdd').setAttribute('aria-expanded', String(mode !== 'slash'));
  renderComposerMenu();
}

function invokeComposerAction(action) {
  if (!action) return;
  if (action.disabled) { notify(action.hint || '当前操作不可用。'); return; }
  const slash = composerMenuState.mode === 'slash';
  closeComposerMenu();
  if (slash) clearComposerSlashQuery();
  action.run();
}

function handleComposerMenuKeyDown(event) {
  if (!composerMenuState.open) return false;
  if (event.key === 'Escape') { closeComposerMenu(); return true; }
  const actions = currentComposerActions();
  if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && actions.length) {
    composerMenuState.index = moveComposerSelection(composerMenuState.index, event.key === 'ArrowDown' ? 1 : -1, actions.length);
    syncComposerMenuSelection();
    return true;
  }
  if (event.key === 'Enter') {
    if (!actions.length) { notify(composerMenuState.mode === 'files' ? '没有可用的文件。' : '没有匹配的对话操作。'); return true; }
    invokeComposerAction(actions[composerMenuState.index]);
    return true;
  }
  return false;
}

function handleComposerKeyDown(event) {
  return handleComposerMenuKeyDown(event);
}

function handleComposerInput(event) {
  syncComposerAction();
  if (event.isComposing) return;
  const input = find('taskPrompt');
  const query = composerSlashQuery(input.value, input.selectionStart ?? input.value.length);
  if (query !== null) {
    if (composerMenuState.open && composerMenuState.mode === 'slash' && composerMenuState.query === query) return;
    openComposerMenu('slash', query);
    return;
  }
  if (composerMenuState.mode === 'slash' || composerMenuState.open) closeComposerMenu();
}

async function loadComposerFiles({ path = '', query = '' } = {}) {
  const projectId = selectedId;
  const request = ++composerFileRequest;
  Object.assign(composerMenuState.files, { loading: true, error: '' });
  if (composerMenuState.open && composerMenuState.mode === 'files') renderComposerFileChrome();
  if (!token || !projectId) {
    Object.assign(composerMenuState.files, { loading: false, error: '连接工作室后才能读取工作区文件。' });
    if (composerMenuState.open && composerMenuState.mode === 'files') renderComposerFileChrome();
    return;
  }
  try {
    const search = query ? `?query=${encodeURIComponent(query)}` : `?path=${encodeURIComponent(path)}`;
    const result = await api(`/api/projects/${projectId}/codex/files${search}`);
    if (request !== composerFileRequest || selectedId !== projectId) return;
    Object.assign(composerMenuState.files, {
      path: result.path || '', parent: result.parent || '', entries: result.entries || [], loading: false, error: '',
    });
    composerMenuState.index = 0;
  } catch (error) {
    if (request !== composerFileRequest || selectedId !== projectId) return;
    Object.assign(composerMenuState.files, { loading: false, error: error.message });
  }
  if (composerMenuState.open && composerMenuState.mode === 'files') renderComposerFileChrome();
}

function openComposerFilePicker() {
  Object.assign(composerMenuState.files, { path: '', parent: '', entries: [], loading: true, error: '', query: '' });
  composerMenuState.mode = 'files';
  composerMenuState.index = 0;
  composerMenuState.open = true;
  find('composerAdd').setAttribute('aria-expanded', 'true');
  renderComposerMenu();
  loadComposerFiles();
}

function navigateComposerFolder(path) {
  clearTimeout(composerFileTimer);
  composerMenuState.files.query = '';
  composerMenuState.index = 0;
  if (composerMenuState.open && composerMenuState.mode === 'files') renderComposerMenu();
  loadComposerFiles({ path });
}

function addComposerMention(attachment) {
  if (composerAttachments.length >= 20) { notify('附件最多 20 项。'); return; }
  if (composerAttachments.some(item => item.type === 'mention' && item.path === attachment.path)) {
    notify('这个文件或文件夹已经引用过了。'); return;
  }
  composerAttachments.push(attachment);
  closeComposerMenu();
  renderComposerDraft();
  find('taskPrompt').focus({ preventScroll: true });
}

function toggleComposerPlanMode() {
  if (!composerCodexReady()) { notify(token ? '当前工作区尚不可用。' : '连接工作室后才能使用计划模式。'); return; }
  composerPlanMode = !composerPlanMode;
  if (composerPlanMode) composerGoalMode = false;
  closeComposerMenu();
  updateComposerContext();
  renderComposerDraft();
  find('taskPrompt').focus({ preventScroll: true });
  notify(composerPlanMode ? '已开启计划模式；这条消息会先由 Codex 规划。' : '已关闭计划模式。');
}

function imageMediaType(file) {
  const known = new Map([['image/png', 'image/png'], ['image/jpeg', 'image/jpeg'], ['image/gif', 'image/gif'], ['image/webp', 'image/webp'], ['image/jpg', 'image/jpeg']]);
  if (known.has(file.type?.toLowerCase())) return known.get(file.type.toLowerCase());
  const extension = file.name.split('.').pop()?.toLowerCase();
  return ({ png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' })[extension] || '';
}

async function uploadComposerFiles(fileList) {
  const project = composerProject();
  if (!composerCodexReady(project)) { notify(token ? '当前工作区尚不可用。' : '连接工作室后才能上传图片。'); return; }
  const files = [...fileList];
  const room = Math.max(0, 20 - composerAttachments.length);
  if (!room) { notify('附件最多 20 项。'); return; }
  const accepted = [];
  for (const file of files.slice(0, room)) {
    const mediaType = imageMediaType(file);
    if (!mediaType) { notify(`${file.name}：仅支持 PNG、JPEG、GIF 或 WebP。`); continue; }
    if (!file.size) { notify(`${file.name}：图片内容为空。`); continue; }
    if (file.size > 8 * 1024 * 1024) { notify(`${file.name}：单张图片不能超过 8 MiB。`); continue; }
    accepted.push({ file, mediaType });
  }
  if (files.length > room) notify(`本次只添加前 ${room} 张图片，附件最多 20 项。`);
  const epoch = composerDraftEpoch;
  for (const { file, mediaType } of accepted) {
    const tempId = `upload-${crypto.randomUUID()}`;
    const entry = { type: 'image', tempId, name: file.name, mediaType, uploading: true };
    composerAttachments.push(entry);
    renderComposerDraft();
    try {
      const response = await fetch(`/api/projects/${project.id}/attachments?name=${encodeURIComponent(file.name)}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': mediaType, 'X-DevPort-Client': 'studio' },
        body: file,
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || `上传失败（${response.status}）`);
      const current = composerAttachments.find(item => item.tempId === tempId);
      if (epoch === composerDraftEpoch && current) Object.assign(current, result, { type: 'image', uploading: false, tempId: undefined });
    } catch (error) {
      composerAttachments = composerAttachments.filter(item => item.tempId !== tempId);
      if (epoch === composerDraftEpoch) notify(`${file.name}：${error.message}`);
    }
    renderComposerDraft();
  }
}

function removeComposerAttachment(key) {
  composerAttachments = composerAttachments.filter(item => composerAttachmentKey(item) !== key);
  renderComposerDraft();
}

function renderComposerDraft() {
  const hasAttachments = composerAttachments.length > 0;
  find('taskForm').classList.toggle('goal-mode', composerGoalMode);
  find('composerDraftContext').hidden = !composerPlanMode && !hasAttachments;
  find('composerPlanMode').hidden = !composerPlanMode;
  find('composerGoalStatus').hidden = !composerGoalMode;
  find('composerGoalDivider').hidden = !composerGoalMode;
  find('composerGoalMode').hidden = !composerGoalMode;
  find('composerGoalMode').classList.toggle('active', composerGoalMode);
  find('composerGoalMode').setAttribute('aria-pressed', String(composerGoalMode));
  find('composerAttachments').replaceChildren(...composerAttachments.map(attachment => {
    const chip = element('span', undefined, `composer-attachment${attachment.uploading ? ' uploading' : ''}`);
    chip.title = attachment.type === 'mention' ? attachment.path : attachment.name;
    chip.append(icon(attachment.type === 'image' ? 'image' : attachment.kind === 'directory' ? 'folder' : 'file'));
    chip.append(element('span', attachment.uploading ? `${attachment.name} · 上传中` : attachment.name));
    const remove = button('', 'composer-attachment-remove', () => removeComposerAttachment(composerAttachmentKey(attachment)), 'close');
    remove.setAttribute('aria-label', `移除 ${attachment.name}`);
    chip.append(remove);
    return chip;
  }));
  const project = composerProject();
  const canAdd = composerCodexReady(project);
  find('composerAdd').disabled = !canAdd;
  if (!canAdd) closeComposerMenu();
  composer.sync();
}

function resetComposerDraft() {
  composerDraftEpoch += 1;
  composerAttachments = [];
  composerPlanMode = false;
  composerGoalMode = false;
  clearTimeout(composerFileTimer);
  composerFileRequest += 1;
  closeComposerMenu();
  find('composerUpload').value = '';
  renderComposerDraft();
}

function disposeWorkbenchTerminal() {
  workbenchTerminal?.controller?.dispose();
  workbenchTerminal = undefined;
  workbenchTerminalProject = undefined;
}

function closeWorkbench() {
  workbench.open = false;
  disposeWorkbenchTerminal();
  syncComputerChrome();
}

function openWorkbench(tab = workbench.tab) {
  if (!cachedTask || !taskView || !surfaceOpen('taskDialog') || panel !== 'tasks') {
    notify('打开一条对话后即可使用侧边工作台。');
    return;
  }
  workbench.open = true;
  workbench.tab = tab;
  if (tab === 'files' && (!workbench.files.loaded || workbench.files.projectId !== selectedId)) {
    loadWorkbenchDirectory('');
  }
  syncComputerChrome();
  renderWorkbench();
}

function canForkTurn(task) {
  if (!token || !task?.threadId) return false;
  return !state.tasks.some(item => item.threadId === task.threadId && activeStatuses.has(item.status));
}

function forkTurnHint(task) {
  if (!token) return '连接工作室后可以创建会话分支';
  if (!task.threadId) return '当前轮次还没有可分支的 Codex 线程';
  return canForkTurn(task) ? '创建会话分支' : '当前对话执行完成后可创建分支';
}

function openTaskReview(taskId, path = '') {
  if (!taskId) return;
  workbench.reviewTaskId = taskId;
  workbench.reviewFile = path;
  openWorkbench('review');
}

function toggleWorkbench() {
  if (workbench.open) closeWorkbench();
  else openWorkbench(workbench.tab);
}

function workbenchTabButton(tab, label, iconName) {
  const selected = workbench.tab === tab;
  const node = button(label, 'workbench-tab', () => openWorkbench(tab), iconName);
  node.setAttribute('role', 'tab');
  node.setAttribute('aria-selected', String(selected));
  node.tabIndex = selected ? 0 : -1;
  return node;
}

function renderWorkbenchReview(body) {
  const turns = conversation?.tasks || [];
  let task = turns.find(item => item.id === workbench.reviewTaskId) || cachedTask || turns.at(-1);
  if (!task) {
    body.append(element('p', '打开一条 Codex 对话后可以查看代码变更。', 'workbench-empty'));
    return;
  }
  workbench.reviewTaskId = task.id;
  const files = diffFilesForTask(task);
  if (!files.length) {
    const empty = element('div', undefined, 'workbench-diff-empty');
    empty.append(icon('shield'), element('strong', '本轮没有可浏览的代码变更'), element('p', '新的文件修改会在这里以 Diff 形式显示。'));
    body.append(empty);
    if (token && !activeStatuses.has(task.status)) {
      const start = element('details', undefined, 'workbench-review-start');
      start.open = workbench.reviewStartOpen === true;
      start.addEventListener('toggle', () => { workbench.reviewStartOpen = start.open; });
      start.append(element('summary', '发起原生代码审查'));
      const form = element('div', undefined, 'workbench-review-form');
      renderCodexReview(task, form);
      start.append(form);
      body.append(start);
    }
    return;
  }
  if (!files.some(file => file.path === workbench.reviewFile)) workbench.reviewFile = files[0].path;
  const selected = files.find(file => file.path === workbench.reviewFile) || files[0];
  const totals = diffTotals(files);
  const project = state.projects.find(item => item.id === selectedId);
  const branch = project?.repositories?.length === 1
    ? project.repositories[0].branch || '默认分支'
    : `${project?.repositories?.length || 0} 个代码库`;
  const toolbar = element('div', undefined, 'workbench-diff-toolbar');
  const branchLine = element('div', undefined, 'workbench-diff-branch');
  branchLine.append(icon('branch'), element('strong', branch), element('span', `${files.length} 个文件`));
  const stats = element('div', undefined, 'workbench-diff-stats');
  stats.append(element('span', `+${totals.additions}`, 'diff-add'), element('span', `-${totals.deletions}`, 'diff-remove'));
  const actions = element('div', undefined, 'workbench-diff-actions');
  const allDiff = task.codex?.turnDiff || files.map(serializeDiffFile).join('\n');
  const copy = button('', 'workbench-icon-action', () => copyTextValue(allDiff, '本轮 Diff'), 'copy');
  copy.setAttribute('aria-label', '复制本轮 Diff');
  copy.title = '复制本轮 Diff';
  const download = button('', 'workbench-icon-action', () => downloadDiff(allDiff, `codex-${task.id}.diff`), 'download');
  download.setAttribute('aria-label', '下载本轮 Diff');
  download.title = '下载本轮 Diff';
  actions.append(copy, download);
  if (token && !activeStatuses.has(task.status)) {
    const review = button('', 'workbench-icon-action', () => {
      workbench.reviewStartOpen = !workbench.reviewStartOpen;
      renderWorkbench();
    }, 'shield');
    review.setAttribute('aria-label', '发起原生代码审查');
    review.title = '发起原生代码审查';
    review.classList.toggle('active', workbench.reviewStartOpen === true);
    actions.append(review);
  }
  toolbar.append(branchLine, stats, actions);
  body.append(toolbar);
  if (task.codex?.turnDiffTruncated) body.append(element('p', '本轮 Diff 过长，内容已截断。', 'workbench-diff-note'));
  if (workbench.reviewStartOpen) {
    const start = element('section', undefined, 'workbench-review-start workbench-review-start-open');
    start.append(element('h3', '发起原生代码审查'));
    const form = element('div', undefined, 'workbench-review-form');
    renderCodexReview(task, form);
    start.append(form);
    body.append(start);
  }
  const layout = element('div', undefined, 'workbench-diff-layout');
  const fileList = element('aside', undefined, 'workbench-diff-files');
  const fileListHead = element('div', undefined, 'workbench-diff-files-head');
  fileListHead.append(element('span', '变更文件'), element('span', String(files.length)));
  fileList.append(fileListHead);
  for (const file of files) {
    const row = button('', `workbench-diff-file${file.path === selected.path ? ' active' : ''}`, () => {
      workbench.reviewFile = file.path;
      renderWorkbench();
    });
    row.title = file.path;
    row.append(icon('file'), element('span', file.path.split('/').at(-1), 'workbench-diff-file-name'), element('span', file.path.split('/').slice(0, -1).join('/'), 'workbench-diff-file-dir'));
    const counts = element('span', undefined, 'workbench-diff-file-stats');
    counts.append(element('span', `+${file.additions}`, 'diff-add'), element('span', `-${file.deletions}`, 'diff-remove'));
    row.append(counts);
    fileList.append(row);
  }
  const view = element('section', undefined, 'workbench-diff-view');
  const viewHead = element('div', undefined, 'workbench-diff-view-head');
  const fileTitle = element('div');
  fileTitle.append(icon('file'), element('strong', selected.path));
  const fileStats = element('div', undefined, 'workbench-diff-file-stats');
  fileStats.append(element('span', `+${selected.additions}`, 'diff-add'), element('span', `-${selected.deletions}`, 'diff-remove'));
  viewHead.append(fileTitle, fileStats);
  view.append(viewHead);
  const code = element('div', undefined, 'workbench-diff-code');
  let hasLines = false;
  for (const hunk of selected.hunks) {
    const header = element('div', undefined, 'workbench-diff-hunk');
    header.append(element('span'), element('span'), element('span', hunk.header));
    code.append(header);
    for (const line of hunk.lines) {
      const row = element('div', undefined, `workbench-diff-line ${line.kind}`);
      row.append(
        element('span', line.oldNumber ?? '', 'workbench-diff-number'),
        element('span', line.newNumber ?? '', 'workbench-diff-number'),
        element('span', line.kind === 'add' ? '+' : line.kind === 'remove' ? '-' : ' ', 'workbench-diff-sign'),
        element('span', line.text, 'workbench-diff-text'),
      );
      code.append(row);
      hasLines = true;
    }
  }
  if (!hasLines) code.append(element('p', '此文件没有可显示的文本 Diff。', 'workbench-empty'));
  view.append(code);
  layout.append(fileList, view);
  body.append(layout);
}

function serializeDiffFile(file) {
  if (file.raw && file.raw.includes('@@')) return file.raw;
  const lines = [`--- a/${file.oldPath || file.path}`, `+++ b/${file.path}`];
  for (const hunk of file.hunks) {
    lines.push(hunk.header);
    for (const line of hunk.lines) {
      if (line.kind === 'add') lines.push(`+${line.text}`);
      else if (line.kind === 'remove') lines.push(`-${line.text}`);
      else if (line.kind === 'context') lines.push(` ${line.text}`);
      else lines.push(line.text);
    }
  }
  return lines.join('\n');
}

function downloadDiff(text, filename) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/x-diff;charset=utf-8' }));
  const link = element('a');
  link.href = url;
  link.download = filename;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function workbenchFilePathLabel(path) {
  return path ? `/${path}` : '/';
}

async function loadWorkbenchDirectory(path = '') {
  const projectId = selectedId;
  if (!token || !projectId) {
    Object.assign(workbench.files, { loading: false, loaded: true, error: '连接工作室后才能读取工作区文件。' });
    if (workbench.open && workbench.tab === 'files') renderWorkbench();
    return;
  }
  const request = ++workbench.files.request;
  Object.assign(workbench.files, { loading: true, error: '', request });
  if (workbench.open && workbench.tab === 'files') renderWorkbench();
  try {
    const result = await api(`/api/projects/${projectId}/codex/files?path=${encodeURIComponent(path)}`);
    if (request !== workbench.files.request || selectedId !== projectId) return;
    Object.assign(workbench.files, {
      projectId, path: result.path || '', parent: result.parent || '', entries: result.entries || [], preview: null,
      loading: false, error: '', loaded: true,
    });
  } catch (error) {
    if (request !== workbench.files.request || selectedId !== projectId) return;
    Object.assign(workbench.files, { loading: false, error: error.message, loaded: true });
  }
  if (workbench.open && workbench.tab === 'files') renderWorkbench();
}

function decodeWorkbenchFile(path, dataBase64) {
  const mediaType = ({ png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' })[path.split('.').pop()?.toLowerCase()];
  if (mediaType) return { image: `data:${mediaType};base64,${dataBase64}` };
  const binary = atob(dataBase64);
  const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
  if (bytes.some(byte => byte === 0)) return { binary: true };
  return { text: new TextDecoder().decode(bytes) };
}

async function openWorkbenchFile(path) {
  const projectId = selectedId;
  const request = ++workbench.files.request;
  const previousPreview = workbench.files.preview;
  workbench.files.preview = { path, loading: true };
  if (workbench.open && workbench.tab === 'files') renderWorkbench();
  try {
    const result = await api(`/api/projects/${projectId}/codex/file?path=${encodeURIComponent(path)}`);
    if (request !== workbench.files.request || selectedId !== projectId) return;
    workbench.files.preview = { path: result.path, ...decodeWorkbenchFile(result.path, result.dataBase64), loading: false };
  } catch (error) {
    if (request !== workbench.files.request || selectedId !== projectId) return;
    workbench.files.preview = { ...previousPreview, path, loading: false, error: error.message };
    notify(error.message);
  }
  if (workbench.open && workbench.tab === 'files') renderWorkbench();
}

function renderWorkbenchFiles(body) {
  const files = workbench.files;
  if (files.projectId !== selectedId) {
    body.append(element('p', '正在读取工作区…', 'workbench-empty'));
    return;
  }
  if (files.loading) {
    body.append(element('p', '正在读取工作区文件…', 'workbench-empty'));
    return;
  }
  if (files.error) {
    body.append(element('p', files.error, 'workbench-empty'), button('重试', 'button subtle small', () => loadWorkbenchDirectory(files.path)));
    return;
  }
  const toolbar = element('div', undefined, 'workbench-files-toolbar');
  if (files.path || files.parent) {
    const up = button('', 'button subtle small', () => loadWorkbenchDirectory(files.parent || ''));
    up.append(icon('chevron-left'));
    up.setAttribute('aria-label', '返回上一级');
    toolbar.append(up);
  }
  toolbar.append(element('span', workbenchFilePathLabel(files.path), 'workbench-files-path'));
  body.append(toolbar);
  const list = element('div', undefined, 'workbench-file-list');
  if (!files.entries.length) list.append(element('p', '这个文件夹是空的。', 'workbench-empty'));
  for (const entry of files.entries) {
    const row = button('', 'workbench-file-row', () => entry.type === 'directory' ? loadWorkbenchDirectory(entry.path) : openWorkbenchFile(entry.path), entry.type === 'directory' ? 'folder' : 'file');
    row.append(element('span', entry.name));
    list.append(row);
  }
  body.append(list);
  const preview = files.preview;
  if (!preview) {
    body.append(element('p', '选择文件即可预览；二进制文件请在终端中打开。', 'workbench-note'));
    return;
  }
  const section = element('section', undefined, 'workbench-file-preview');
  const head = element('div', undefined, 'workbench-file-preview-head');
  head.append(icon('file'), element('span', preview.path));
  const close = button('', 'composer-menu-back', () => { files.preview = null; renderWorkbench(); }, 'close');
  close.setAttribute('aria-label', '关闭文件预览');
  head.append(close);
  section.append(head);
  if (preview.loading) section.append(element('p', '正在读取文件…', 'workbench-empty'));
  else if (preview.error) section.append(element('p', preview.error, 'workbench-empty'));
  else if (preview.image) {
    const image = element('img', undefined, 'workbench-file-image');
    image.src = preview.image;
    image.alt = preview.path;
    section.append(image);
  } else if (preview.binary) section.append(element('p', '这是二进制文件，请在终端中打开。', 'workbench-empty'));
  else section.append(element('pre', preview.text || '（空文件）'));
  body.append(section);
}

function renderWorkbenchTerminal(body) {
  if (!personalMode || !token || state.runtime.mode !== 'docker') {
    body.append(element('p', '终端仅在个人 Docker 工作区中可用。', 'workbench-empty'));
    return;
  }
  const item = projectItems(state).find(candidate => candidate.project.id === selectedId);
  const host = element('div', undefined, 'workbench-terminal');
  body.append(host);
  if (!item || item.workspace?.status !== 'ready' || item.workspace?.setupStatus === 'running') {
    host.append(element('p', '工作区尚未就绪，终端暂不可用。', 'workbench-empty'));
    return;
  }
  if (workbenchTerminal && workbenchTerminalProject !== selectedId) disposeWorkbenchTerminal();
  if (!workbenchTerminal) {
    const entry = { node: element('div', undefined, 'terminal-panel'), item, controller: undefined };
    entry.node.append(element('p', '打开终端…', 'workbench-empty'));
    workbenchTerminal = entry;
    workbenchTerminalProject = selectedId;
    import('./terminal.mjs').then(({ mountTerminal }) => {
      if (workbenchTerminal !== entry || !entry.node.isConnected) return;
      entry.controller = mountTerminal(entry.node, selectedId, { api });
      entry.controller.update(entry.item);
    }).catch(error => { if (workbenchTerminal === entry) entry.node.replaceChildren(element('p', error.message, 'workbench-empty')); });
  } else {
    workbenchTerminal.item = item;
    workbenchTerminal.controller?.update(item);
  }
  host.append(workbenchTerminal.node);
}

function renderWorkbench() {
  const panel = find('workbenchPanel');
  if (!workbench.open) { panel.hidden = true; panel.replaceChildren(); return; }
  const header = element('header', undefined, 'workbench-header');
  if (workbench.tab === 'goal') {
    const title = element('div', undefined, 'workbench-goal-title');
    title.append(icon('focus'), element('strong', '编辑目标'));
    header.append(title);
  } else {
    const tabs = element('div');
    tabs.setAttribute('role', 'tablist');
    tabs.setAttribute('aria-label', '侧边工作台');
    tabs.append(
      workbenchTabButton('review', '审查', 'shield'),
      workbenchTabButton('files', '文件', 'file'),
      workbenchTabButton('terminal', '终端', 'terminal'),
    );
    header.append(tabs);
  }
  const close = button('', 'workbench-close', closeWorkbench, 'close');
  close.setAttribute('aria-label', '关闭侧边工作台');
  header.append(close);
  const body = element('section', undefined, 'workbench-body');
  body.setAttribute('role', 'tabpanel');
  body.dataset.tab = workbench.tab;
  body.classList.toggle('workbench-review-body', workbench.tab === 'review');
  body.classList.toggle('workbench-goal-body', workbench.tab === 'goal');
  if (workbench.tab === 'goal') renderWorkbenchGoal(body);
  else if (workbench.tab === 'files') renderWorkbenchFiles(body);
  else if (workbench.tab === 'terminal') renderWorkbenchTerminal(body);
  else renderWorkbenchReview(body);
  panel.replaceChildren(header, body);
  panel.dataset.tab = workbench.tab;
  panel.hidden = false;
}

function switchView(next) {
  if (roomChanging) return;
  clearSurfaces();
  if (find('search').value) { find('search').value = ''; revealProject(selectedId); }
  view = next;
  document.querySelectorAll('[data-view]').forEach(node => {
    node.classList.toggle('selected', node.dataset.view === view);
    node.setAttribute('aria-pressed', String(node.dataset.view === view));
  });
  find('sceneCaption').textContent = { overview: '全景', office: '办公室' }[view];
  scene?.setView(view);
  render();
  find('backButton').hidden = view === 'overview';
  find('backLabel').textContent = '全景';
}

function selectProject(id) {
  if (roomChanging) return;
  if (selectedId) drafts.set(selectedId, find('taskPrompt').value);
  selectedId = id;
  find('search').value = '';
  if (workbench.open) closeWorkbench();
  resetComposerDraft();
  panel = 'tasks';
  find('taskPrompt').value = drafts.get(id) || '';
  find('taskError').textContent = '';
  revealProject(id);
  render();
  openComputerApp('tasks');
}

function render() {
  const all = projectItems(state);
  if (!all.some(item => item.project.id === selectedId)) selectedId = all[0]?.project.id;
  const filtered = projectItems(state, find('search').value);
  const rooms = roomPage(filtered.length, page);
  const pages = rooms.count;
  page = rooms.page;
  const visible = filtered.slice(rooms.start, rooms.start + projectsPerRoom);
  const activeCount = state.tasks.filter(task => activeStatuses.has(task.status)).length;
  const pendingCount = state.approvals.length;
  find('studioSummary').textContent = `${state.projects.length} 个项目 · ${activeCount} 个任务进行中${pendingCount ? ` · ${pendingCount} 项待确认` : ''}`;
  find('projectCount').textContent = String(state.projects.length).padStart(2, '0');
  find('pageLabel').textContent = `${page + 1} / ${pages}`;
  find('previousPage').disabled = page === 0;
  find('nextPage').disabled = page >= pages - 1;
  find('officePrevious').disabled = !rooms.previous || roomChanging;
  find('officeNext').disabled = !rooms.next || roomChanging;
  find('officeSearch').disabled = roomChanging;
  find('officeRoom').textContent = `房间 ${String(page + 1).padStart(2, '0')} / ${String(pages).padStart(2, '0')}`;
  if (lightMode) find('officeNavigation').hidden = Boolean(activeSurface);
  find('projectShelf').replaceChildren(...visible.map(item => {
    const node = button(item.project.name, `project-chip${item.project.id === selectedId ? ' selected' : ''}`, () => selectProject(item.project.id));
    node.prepend(element('i', undefined, `status-dot ${item.tone}`));
    node.setAttribute('aria-pressed', String(item.project.id === selectedId));
    return node;
  }));
  if (!visible.length) find('projectShelf').append(element('span', find('search').value ? '没有匹配的项目' : '暂无项目', 'field-help'));
  if (!benchmarking) { scene?.setProjects(visible, selectedId); scene?.setZone(page + 1, pages); }
  if (!activeSurface) find('sceneCaption').textContent = `${{ overview: '全景', office: '办公室' }[view]}${pages > 1 ? ` · 房间 ${page + 1} / ${pages}` : ''}`;
  renderFallback(visible);
  renderInspector(all.find(item => item.project.id === selectedId));
  renderConnection();
  if (surfaceOpen('taskDialog')) refreshOpenDetail();
  if (surfaceOpen('projectFinder')) renderFinder();
}

function renderFinder() {
  const result = findProjects(projectItems(state), find('finderSearch').value, finderPage);
  finderPage = result.page;
  find('finderCount').textContent = `${result.total} 个项目`;
  find('finderPage').textContent = `${result.page + 1} / ${result.count}`;
  find('finderPrevious').disabled = result.page === 0;
  find('finderNext').disabled = result.page === result.count - 1;
  find('finderResults').replaceChildren(...result.items.map(item => {
    const entry = button('', 'finder-result', () => selectProject(item.project.id));
    const title = element('span', undefined, 'finder-project');
    title.append(element('strong', item.project.name), element('small', item.project.repositories.map(repository => repository.name).join(' · ')));
    entry.append(icon('desk'), title, badge(item.status, item.workspace?.status !== 'ready' ? 'workspace' : undefined), element('span', `房间 ${String(item.room).padStart(2, '0')}`, 'finder-room'), icon('arrow-right'));
    return entry;
  }));
  if (!result.total) find('finderResults').append(element('p', '没有匹配的项目', 'empty-state'));
}

function openFinder() {
  if (roomChanging) return;
  renderFinder();
  openSurface('projectFinder', 'navigation');
  if (lightMode) find('finderSearch').focus({ preventScroll: true });
}

async function changeRoom(direction) {
  if (activeSurface || roomChanging) return;
  const destination = roomPage(state.projects.length, page + direction).page;
  if (destination === page) return;
  const epoch = generation;
  roomChanging = true; render();
  const arrive = () => {
    if (epoch !== generation) return;
    find('search').value = ''; page = destination; view = 'office'; render();
    find('sceneCaption').textContent = `办公室 · 房间 ${page + 1}`;
    find('backButton').hidden = false; find('backLabel').textContent = '全景';
  };
  try {
    if (scene && !lightMode) await scene.changeRoom(direction, arrive);
    else arrive();
  } catch (error) { if (!document.hidden) notify(error.message); }
  finally { roomChanging = false; render(); }
}

function renderFallback(items) {
  const target = find('fallback');
  target.hidden = !lightMode;
  if (!lightMode) return;
  const grid = element('div', undefined, 'fallback-grid');
  for (const item of items) {
    const node = button('', `fallback-card${item.project.id === selectedId ? ' selected' : ''}`, () => selectProject(item.project.id));
    node.append(icon('desk'), element('strong', item.project.name), badge(item.status, item.workspace?.status !== 'ready' ? 'workspace' : undefined), element('small', `${item.project.repositories.length} 个代码库 · ${item.project.allowedUsers.length} 名成员`));
    grid.append(node);
  }
  grid.append(button('新建项目', 'fallback-card', openProjectForm, 'plus'));
  target.replaceChildren(element('p', sceneFailed ? '3D 不可用 · 列表视图' : '列表视图', 'fallback-heading'), grid);
}

function codexPreference(projectId) {
  if (!codexPreferences.has(projectId)) codexPreferences.set(projectId, {});
  return codexPreferences.get(projectId);
}

function syncComposerCodex(project) {
  const preference = project ? codexPreference(project.id) : {};
  const label = preference.model ? `${preference.model}${preference.effort ? ` · ${preference.effort}` : ''}` : preference.effort ? `默认模型 · ${preference.effort}` : 'Codex 默认';
  find('composerCodexName').textContent = label;
  find('composerCodex').disabled = !project || !token || (project.agent || 'codex') !== 'codex';
  const show = Boolean(project && token && codexOptionsOpen);
  find('codexOptions').hidden = !show;
  find('composerCodex').setAttribute('aria-expanded', String(show));
}

async function loadCodexCatalog(projectId, refresh = false) {
  if (!token) throw new Error('连接工作室后才能读取模型设置。');
  const cached = codexCatalog.get(projectId);
  if (!refresh && cached) return cached;
  if (codexCatalogPromises.has(projectId)) return codexCatalogPromises.get(projectId);
  const promise = api(`/api/projects/${projectId}/codex/catalog${refresh ? '?refresh=1' : ''}`)
    .then(value => { const entry = { at: Date.now(), value, error: null }; codexCatalog.set(projectId, entry); return entry; })
    .catch(error => { const entry = { at: Date.now(), value: null, error: error.message }; codexCatalog.set(projectId, entry); throw error; })
    .finally(() => codexCatalogPromises.delete(projectId));
  codexCatalogPromises.set(projectId, promise);
  return promise;
}

async function loadCodexGoal(task) {
  if (!token) throw new Error('连接工作室后才能读取目标。');
  const threadId = task.thread?.id;
  if (!threadId) throw new Error('此对话还没有可编辑的目标。');
  const cached = codexGoals.get(threadId);
  if (cached) return cached;
  if (codexGoalPromises.has(threadId)) return codexGoalPromises.get(threadId);
  const promise = api(`/api/tasks/${task.id}/codex/thread`, { action: 'goal-get' })
    .then(value => { const entry = { at: Date.now(), value, error: null }; codexGoals.set(threadId, entry); return entry; })
    .catch(error => { const entry = { at: Date.now(), value: null, error: error.message }; codexGoals.set(threadId, entry); throw error; })
    .finally(() => codexGoalPromises.delete(threadId));
  codexGoalPromises.set(threadId, promise);
  return promise;
}

function goalInfo(task = cachedTask) {
  const threadId = task?.thread?.id || task?.threadId;
  const entry = threadId ? codexGoals.get(threadId) : null;
  return { threadId, entry, goal: entry?.value?.goal || null };
}

function goalStartedAt(goal) {
  const value = goal?.createdAt;
  const numeric = Number(value);
  if (Number.isFinite(numeric) && numeric > 0) return numeric > 10_000_000_000 ? numeric : numeric * 1000;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : NaN;
}

function goalElapsedSeconds(goal) {
  const recorded = Math.max(0, Number(goal?.timeUsedSeconds) || 0);
  if (goal?.status !== 'active') return Math.round(recorded);
  const started = goalStartedAt(goal);
  return Number.isFinite(started) ? Math.max(Math.round(recorded), Math.floor((Date.now() - started) / 1000)) : Math.round(recorded);
}

function goalElapsedLabel(goal) {
  return formatDuration(goalElapsedSeconds(goal) * 1000);
}

function goalStatusLabel(status) {
  return ({
    active: '进行中的目标', paused: '已暂停的目标', blocked: '受阻的目标',
    usageLimited: '用量受限的目标', budgetLimited: '预算受限的目标', complete: '已完成的目标',
  })[status] || '当前目标';
}

function hideComposerGoalBar() {
  const bar = find('composerGoalBar');
  bar.hidden = true;
  bar.replaceChildren();
  goalBarSignature = '';
  goalBarGoal = null;
  clearInterval(goalBarTicker);
  goalBarTicker = undefined;
}

function tickComposerGoalBar() {
  const elapsed = find('composerGoalBar').querySelector('.composer-goal-elapsed');
  if (goalBarGoal && elapsed) elapsed.textContent = goalElapsedLabel(goalBarGoal);
}

function syncGoalBarTicker() {
  const running = goalBarGoal?.status === 'active' && !find('composerGoalBar').hidden;
  if (running && !goalBarTicker) goalBarTicker = setInterval(tickComposerGoalBar, 1000);
  else if (!running) { clearInterval(goalBarTicker); goalBarTicker = undefined; }
}

function renderComposerGoalBar(task = cachedTask) {
  const bar = find('composerGoalBar');
  const threadId = task?.thread?.id || task?.threadId;
  if (!token || !task || !threadId || (task.agent || 'codex') !== 'codex') { hideComposerGoalBar(); return; }
  const entry = codexGoals.get(threadId);
  if (!entry) {
    hideComposerGoalBar();
    loadCodexGoal(task).then(() => {
      if (cachedTask?.thread?.id === threadId && surfaceOpen('taskDialog')) renderComposerGoalBar(cachedTask);
    }).catch(() => {});
    return;
  }
  const goal = entry.value?.goal;
  if (!goal) { hideComposerGoalBar(); return; }
  goalBarGoal = goal;
  syncGoalBarTicker();
  const signature = JSON.stringify([task.id, goal]);
  if (signature === goalBarSignature) { tickComposerGoalBar(); return; }
  goalBarSignature = signature;
  bar.dataset.status = goal.status;
  const summary = button('', 'composer-goal-summary', () => openGoalEditor(task));
  summary.setAttribute('aria-label', `编辑目标：${goal.objective}`);
  summary.title = '编辑目标';
  summary.append(
    icon('focus'),
    element('strong', goalStatusLabel(goal.status)),
    element('span', goal.objective, 'composer-goal-objective'),
    element('span', '·', 'composer-goal-time-separator'),
    element('span', goalElapsedLabel(goal), 'composer-goal-elapsed'),
  );
  const actions = element('div', undefined, 'composer-goal-actions');
  const clear = button('', 'composer-goal-action', async () => {
    const result = await runCodexThreadAction(task, 'goal-clear', {}, clear);
    if (result) hideComposerGoalBar();
  }, 'trash');
  clear.setAttribute('aria-label', '删除目标');
  clear.title = '删除目标';
  actions.append(clear);
  if (['active', 'paused'].includes(goal.status)) {
    const toggle = button('', 'composer-goal-action', () => toggleGoalStatus(task, toggle), goal.status === 'active' ? 'pause' : 'play');
    toggle.setAttribute('aria-label', goal.status === 'active' ? '暂停目标' : '恢复目标');
    toggle.title = goal.status === 'active' ? '暂停目标' : '恢复目标';
    actions.append(toggle);
  }
  const open = button('', 'composer-goal-action', () => openGoalEditor(task), 'expand');
  open.setAttribute('aria-label', '打开目标');
  open.title = '打开目标';
  actions.append(open);
  bar.replaceChildren(summary, actions);
  bar.hidden = false;
}

async function toggleGoalStatus(task, trigger) {
  const goal = goalInfo(task).goal;
  if (!goal) return;
  await runCodexThreadAction(task, 'goal-set', {
    objective: goal.objective,
    status: goal.status === 'active' ? 'paused' : 'active',
    tokenBudget: goal.tokenBudget,
  }, trigger);
}

function openGoalEditor(task = cachedTask) {
  if (!task?.thread?.id) { notify('发送一条消息后即可编辑目标。'); return; }
  if (!workbench.open || workbench.tab !== 'goal' || workbench.goalTaskId !== task.id) {
    const goal = goalInfo(task).goal;
    workbench.goalTaskId = task.id;
    workbench.goalDraft = goal?.objective || '';
    workbench.goalSource = JSON.stringify(goal);
    workbench.goalDirty = false;
  }
  openWorkbench('goal');
  requestAnimationFrame(() => {
    if (workbench.open && workbench.tab === 'goal') find('workbenchPanel').querySelector('.workbench-goal-textarea')?.focus({ preventScroll: true });
  });
}

function renderWorkbenchGoal(body) {
  const task = cachedTask;
  if (!task?.thread?.id) {
    body.append(element('p', '打开一条 Codex 对话后可以编辑目标。', 'workbench-empty'));
    return;
  }
  const { threadId, entry } = goalInfo(task);
  if (!entry) {
    body.append(element('p', '正在读取目标…', 'workbench-empty'));
    loadCodexGoal(task).then(() => {
      if (cachedTask?.thread?.id === threadId && workbench.open && workbench.tab === 'goal') renderWorkbench();
    }).catch(error => {
      if (body.isConnected) body.replaceChildren(element('p', `目标暂不可用：${error.message}`, 'workbench-empty'));
    });
    return;
  }
  if (entry.error) {
    body.append(element('p', `目标暂不可用：${entry.error}`, 'workbench-empty'));
    return;
  }
  const goal = entry.value?.goal || null;
  const source = JSON.stringify(goal);
  if (workbench.goalTaskId !== task.id || (!workbench.goalDirty && workbench.goalSource !== source)) {
    workbench.goalTaskId = task.id;
    workbench.goalDraft = goal?.objective || '';
    workbench.goalSource = source;
    workbench.goalDirty = false;
  }
  const editor = element('div', undefined, 'workbench-goal-editor');
  const objective = element('textarea', undefined, 'workbench-goal-textarea');
  objective.maxLength = 8000;
  objective.placeholder = '描述你的目标，定义可衡量的成果，以获得最佳效果';
  objective.setAttribute('aria-label', '目标');
  objective.value = workbench.goalDraft;
  const footer = element('footer', undefined, 'workbench-goal-footer');
  const meta = element('span', workbench.goalDirty ? '尚未保存' : goal ? '刚刚更新' : '还没有设置目标', 'workbench-goal-meta');
  const save = button('保存', 'workbench-goal-save', async () => {
    const value = workbench.goalDraft.trim();
    if (!value) { notify('目标内容不能为空。'); return; }
    const result = await runCodexThreadAction(task, 'goal-set', {
      objective: value,
      status: goal?.status || 'active',
      tokenBudget: goal?.tokenBudget ?? null,
    }, save);
    if (result) {
      workbench.goalDirty = false;
      workbench.goalDraft = result.goal?.objective || value;
      workbench.goalSource = JSON.stringify(result.goal || null);
      renderWorkbench();
    }
  });
  save.disabled = !workbench.goalDirty || !workbench.goalDraft.trim();
  objective.addEventListener('input', () => {
    workbench.goalDraft = objective.value;
    workbench.goalDirty = objective.value.trim() !== (goal?.objective || '');
    meta.textContent = workbench.goalDirty ? '尚未保存' : goal ? '刚刚更新' : '还没有设置目标';
    save.disabled = !workbench.goalDirty || !objective.value.trim();
  });
  footer.append(meta, save);
  editor.append(objective, footer);
  body.append(editor);
}


async function renderCodexOptions(refresh = false) {
  if (!codexOptionsOpen || !token || !selectedId) return;
  const project = state.projects.find(item => item.id === selectedId);
  if (!project) return;
  const projectId = project.id;
  const host = find('codexOptions');
  const cached = codexCatalog.get(projectId);
  const preference = codexPreference(projectId);
  const models = cached?.value?.models || [];
  const selected = models.find(model => model.model === preference.model || model.id === preference.model);
  const efforts = new Map();
  for (const model of selected ? [selected] : models) {
    for (const option of model.supportedReasoningEfforts || []) if (!efforts.has(option.value)) efforts.set(option.value, option.description);
  }
  if (!efforts.size) for (const value of ['low', 'medium', 'high', 'xhigh']) efforts.set(value, '');
  const heading = element('div', undefined, 'codex-options-heading');
  heading.append(element('strong', '本轮设置'));
  heading.append(button('刷新模型', 'button subtle small', event => { event.currentTarget.disabled = true; renderCodexOptions(true); }));
  const grid = element('div', undefined, 'codex-options-grid');
  const modelField = element('label', undefined, 'codex-option-field');
  modelField.append(element('span', '模型'));
  const modelSelect = element('select');
  const follow = element('option', `跟随项目连接${project.modelConnection?.model ? ` · ${project.modelConnection.model}` : ''}`); follow.value = '';
  modelSelect.append(follow);
  for (const model of models) {
    const option = element('option', `${model.displayName || model.model}${model.isDefault ? ' · 默认' : ''}`); option.value = model.model || model.id; modelSelect.append(option);
  }
  if (preference.model && !models.some(model => (model.model || model.id) === preference.model)) {
    const option = element('option', preference.model); option.value = preference.model; modelSelect.append(option);
  }
  modelSelect.value = preference.model || '';
  const effortField = element('label', undefined, 'codex-option-field');
  effortField.append(element('span', '推理强度'));
  const effortSelect = element('select');
  const automatic = element('option', '跟随默认'); automatic.value = ''; effortSelect.append(automatic);
  for (const [value, description] of efforts) {
    const option = element('option', description ? `${value} · ${description}` : value); option.value = value; effortSelect.append(option);
  }
  effortSelect.value = preference.effort || '';
  modelSelect.onchange = () => {
    if (modelSelect.value) preference.model = modelSelect.value; else delete preference.model;
    preference.effort = '';
    syncComposerCodex(project);
    renderCodexOptions();
  };
  effortSelect.onchange = () => {
    if (effortSelect.value) preference.effort = effortSelect.value; else delete preference.effort;
    syncComposerCodex(project);
  };
  modelField.append(modelSelect); effortField.append(effortSelect); grid.append(modelField, effortField);
  const content = [heading, grid];
  if (!cached) content.push(element('p', '正在读取模型列表…', 'codex-options-note'));
  else if (cached.error) content.push(element('p', '模型列表暂不可用，仍可跟随项目连接运行。', 'codex-options-note'));
  else content.push(element('p', '只影响下一轮对话；不会修改项目模型连接。', 'codex-options-note'));
  if (!codexOptionsOpen || selectedId !== projectId) return;
  host.replaceChildren(...content);
  if (refresh || !cached || Date.now() - cached.at > 30000) {
    try { await loadCodexCatalog(projectId, refresh); }
    catch { /* The failure remains visible through the cached error entry. */ }
    if (codexOptionsOpen && selectedId === projectId) await renderCodexOptions(false);
  }
}

function renderInspector(item) {
  const project = item?.project;
  find('projectName').textContent = project?.name || '你的第一个项目';
  find('projectMeta').textContent = project ? `${project.repositories.length} 个代码库 · ${project.allowedUsers.length} 名成员` : '新建项目';
  find('computerStatus').replaceChildren(badge(item?.workspace?.status || 'unknown', 'workspace'));
  find('composerModelName').textContent = project?.modelConnection ? connectionModelLabel(project.modelConnection) : state.runtime.model || '模型';
  find('composerModel').disabled = !project || !token;
  syncComposerCodex(project);
  find('taskPrompt').disabled = !project;
  composer.setAvailable(Boolean(project) && item.workspace?.status === 'ready' && item.workspace?.setupStatus !== 'running' && !submitting && (!token || connected));
  syncComputerChrome();
  if (previousProject !== project?.id || JSON.stringify([...find('taskUser').options].map(option => option.value)) !== JSON.stringify(project?.allowedUsers || [])) {
    const currentUser = find('taskUser').value;
    find('taskUser').replaceChildren(...(project?.allowedUsers || []).map(user => { const option = element('option', user); option.value = user; return option; }));
    if (project?.allowedUsers.includes(currentUser)) find('taskUser').value = currentUser;
    previousProject = project?.id;
  }
  const target = find('inspectorContent');
  if (panel === 'terminal' && project) { renderTerminal(target, item); return; }
  const scrollPosition = target.scrollTop;
  target.replaceChildren();
  if (!project) {
    const empty = element('div', undefined, 'empty-state');
    empty.append(icon('server'), element('strong', '暂无项目'), button('新建项目', 'button primary small', () => openProjectForm(), 'plus'));
    target.append(empty);
    return;
  }
  if (panel === 'environment') renderEnvironment(target, item);
  else if (panel === 'files') renderFiles(target, item);
  else if (panel === 'desktop') renderDesktop(target, item);
  else renderTasks(target, item);
  target.scrollTop = scrollPosition;
}

function connectionModelLabel(connection, detailed = false) {
  const model = connection?.model || (connection?.protocol === 'codebuddy' ? 'WorkBuddy 默认模型' : '默认模型');
  return detailed && connection ? `${connection.name} · ${model}` : model;
}

function renderEnvironment(target, item) {
  const heading = element('div', undefined, 'system-heading');
  heading.append(icon('desk'), element('h3', item.project.name), badge(item.workspace?.status || 'unknown', 'workspace'));
  target.append(heading);
  const model = item.project.modelConnection;
  const facts = personalMode ? [['编码工具', agentName(item.project)], ['模型', model ? connectionModelLabel(model, true) : '未选择'], ['代码库', item.project.repositories.map(repository => repository.name).join(' · ')]] : [['工作区', '项目共享'], ['模型', model?.model || state.runtime.model], ['成员', item.project.allowedUsers.join('、')]];
  for (const [name, value] of facts) {
    const row = element('div', undefined, 'env-fact');
    row.append(element('span', name), element('span', value));
    target.append(row);
  }
  const storage = element('div', undefined, 'env-fact');
  storage.append(element('span', '数据存储'), element('span', state.runtime.storage === 'sqlite' ? 'SQLite · 本机' : state.runtime.storage === 'postgres' ? 'PostgreSQL' : token ? 'JSON · 独立测试' : '页面示例'));
  const technical = element('details', undefined, 'environment-details'); technical.append(element('summary', '技术信息'), storage);
  const execution = element('div', undefined, 'env-fact'); execution.append(element('span', '执行方式'), element('span', ({ docker: 'Docker 容器', local: '本机', fixture: '测试替身', preview: '场景示例' })[state.runtime.mode])); technical.append(execution);
  if (item.workspace?.error) target.append(element('p', item.workspace.error, 'detail-warning'));
  if (!personalMode) target.append(button('模型连接', 'button subtle', () => openModelSettings(item.project), 'plug'));
  if (personalMode) mountWorkspaceActions(target, item, { api, notify, runtime: state.runtime, terminal: () => openComputerApp('terminal'), agent: () => openComputerApp('tasks'), edit: () => openPersonalSettings(item.project, 'project'), refresh: async () => { state = await api('/api/studio'); render(); } });
  target.append(technical);
}

function openPersonalSettings(project, initial = 'start', remember = true) {
  if (!token) { openConnection(); return; }
  const source = activeSurface;
  panel = 'environment';
  openSurface('modelSettings', project ? 'monitor' : 'reception', project?.id, remember);
  const returnToSource = !project && remember && (source?.id === 'projectDialog' || source?.id === 'modelSettings' && source.kind === 'monitor');
  find('modelSettingsTitle').textContent = project ? '项目设置' : '公共设置';
  find('modelSettingsBack').textContent = returnToSource ? source.id === 'projectDialog' ? '← 新建项目' : '← 项目设置' : project ? '← 系统' : '← 接待台';
  find('modelSettingsBack').onclick = () => returnToSource ? goBack() : project ? openComputerApp('environment') : openSurface('directory');
  mountPersonalSettings(find('modelSettingsContent'), { api, project, notify, initial, onTabChange: tab => { if (surfaceOpen('modelSettings')) activeSurface.settingsTab = tab; }, onSharedSettings: tab => openPersonalSettings(undefined, tab), onCreateProject: () => openProjectForm(), onOpenProject: (entry, tab) => { selectProject(entry.id); revealProject(entry.id); openPersonalSettings(entry, tab); }, onProject: updated => { codexCatalog.delete(updated.id); state = applyDelta(state, { projects: { upsert: [updated], remove: [] } }); render(); } });
}

function openModelSettings(project, remember = true) {
  if (personalMode && token) { openPersonalSettings(project, 'model'); return; }
  find('modelSettingsTitle').textContent = '模型连接';
  panel = 'environment';
  openSurface('modelSettings', project ? 'monitor' : 'reception', project?.id, remember);
  find('modelSettingsBack').textContent = project ? '← 系统' : '← 接待台';
  find('modelSettingsBack').onclick = () => project ? openComputerApp('environment') : openSurface('directory');
  if (!token) {
    find('modelSettingsContent').replaceChildren(button('连接工作室', 'button primary', openConnection));
    return;
  }
  mountModelSettings(find('modelSettingsContent'), { api, project, notify, onProject: updated => {
    codexCatalog.delete(updated.id);
    state = applyDelta(state, { projects: { upsert: [updated], remove: [] } });
    render();
  } });
}

function renderDesktop(target, item) {
  const shortcuts = element('div', undefined, 'desktop-shortcuts');
  for (const app of desktopApps.filter(candidate => candidate.id !== 'desktop')) {
    const shortcut = button('', `desktop-shortcut app-${app.id}`, () => openComputerApp(app.id));
    shortcut.append(icon(app.icon), element('span', app.id === 'tasks' ? agentName(item.project) : app.label));
    shortcuts.append(shortcut);
  }
  target.append(shortcuts, element('p', item.project.name, 'desktop-caption'));
}

function renderFiles(target, item) {
  const browser = element('div', undefined, 'file-browser');
  const sidebar = element('nav', undefined, 'file-sidebar');
  sidebar.setAttribute('aria-label', '代码库目录');
  sidebar.append(element('small', '工作区'), button('代码库', `file-location${!selectedRepository ? ' selected' : ''}`, () => { selectedRepository = undefined; render(); }, 'folder'));
  for (const repository of item.project.repositories) sidebar.append(button(repository.name, `file-location${selectedRepository === repository.name ? ' selected' : ''}`, () => { selectedRepository = repository.name; render(); }, 'folder'));
  const body = element('div', undefined, 'file-content');
  body.append(element('div', `${item.project.name} / ${selectedRepository || '代码库'}`, 'file-breadcrumb'));
  const repository = item.project.repositories.find(candidate => candidate.name === selectedRepository);
  if (repository) {
    const heading = element('div', undefined, 'folder-heading');
    heading.append(icon('folder'), element('h3', repository.name));
    body.append(heading);
    for (const [name, value] of [['仓库地址', repository.url], ['分支', repository.branch || '远端默认分支'], ['测试命令', repository.testCommand?.join(' ') || '未配置']]) {
      const row = element('div', undefined, 'env-fact');
      row.append(element('span', name), element('span', value)); body.append(row);
    }
    body.append(button(agentName(item.project), 'button subtle', () => openComputerApp('tasks'), 'terminal'));
    if (personalMode) body.append(button('仓库设置', 'button subtle', () => openPersonalSettings(item.project, 'project'), 'settings'));
  } else {
    const folders = element('div', undefined, 'folder-grid');
    for (const entry of item.project.repositories) {
      const folder = button('', 'repository-folder', () => { selectedRepository = entry.name; render(); });
      folder.setAttribute('aria-label', `打开代码库 ${entry.name}`);
      folder.append(icon('folder'), element('strong', entry.name), element('small', entry.branch || '默认分支'));
      folders.append(folder);
    }
    body.append(folders, element('p', `${item.project.repositories.length} 个已接入的代码库`, 'file-count'));
  }
  browser.append(sidebar, body); target.append(browser);
}

function newConversation() {
    stopDetailStream();
    closeWorkbench();
    hideComposerGoalBar();
    resetComposerDraft();
    conversation = undefined; cachedTask = undefined; taskView = undefined;
    const key = `${selectedId}:${find('taskUser').value}`;
    conversationIds.set(key, `studio-${crypto.randomUUID()}`);
    selectedTask = undefined;
    drafts.delete(selectedId);
    find('taskPrompt').value = '';
    panel = 'tasks';
    render(); openSurface('inspector', 'monitor');
    notify('已新建对话');
}

function openConversationBranch(task, continuationId) {
  stopDetailStream();
  closeWorkbench();
  hideComposerGoalBar();
  resetComposerDraft();
  conversation = undefined; cachedTask = undefined; taskView = undefined;
  selectedId = task.projectId;
  if ([...find('taskUser').options].some(option => option.value === task.userId)) find('taskUser').value = task.userId;
  const key = `${task.projectId}:${find('taskUser').value}`;
  conversationIds.set(key, continuationId);
  selectedTask = undefined;
  drafts.delete(selectedId);
  find('taskPrompt').value = '';
  panel = 'tasks';
  render();
  openSurface('inspector', 'monitor');
  notify('已创建对话分支；下一条消息会在分支中继续。');
  requestAnimationFrame(() => find('taskPrompt').focus({ preventScroll: true }));
}

function renderTasks(target, item) {
  const welcome = element('div', undefined, 'terminal-welcome');
  welcome.append(element('span', '✳', 'codex-symbol'), element('h3', agentName(item.project)), element('p', item.project.modelConnection ? connectionModelLabel(item.project.modelConnection) : state.runtime.model, 'terminal-muted'));
  const repositories = item.project.repositories.map(repository => repository.name).join(' / ');
  welcome.append(element('p', `workspace  ${repositories}`, 'terminal-path'));
  target.append(welcome);
  if (item.workspace?.status !== 'ready') target.append(element('p', item.workspace?.error || statusInfo(item.workspace?.status)[0], 'terminal-empty'));
}

function openConnection() {
  if (personalMode) {
    find('connectionForm').hidden = true;
    find('connectionDetails').hidden = !token || Boolean(resetCode);
    find('disconnectButton').hidden = !token;
    find('disconnectButton').textContent = '退出登录';
    find('personalAuth').hidden = Boolean(token) && !resetCode;
    find('connectionTitle').textContent = token && !resetCode ? '管理员' : mountPasswordForm(find('personalAuth'), {
      configured: passwordConfigured, setupCode, resetCode, recoveryCommand, api, onAuthenticated: passwordAuthenticated,
      onLogin: () => { resetCode = null; openConnection(); },
    });
    find('connectionDetails').replaceChildren(element('p', '已登录'));
    openSurface('connectionDialog'); return;
  }
  find('connectionForm').hidden = Boolean(token);
  find('connectionDetails').hidden = !token;
  find('disconnectButton').hidden = !token;
  find('connectionTitle').textContent = token ? '连接状态' : '连接工作室';
  const runtime = state.runtime;
  const wecom = ({ authenticated: '已认证', disconnected: '连接已断开', connecting: '正在连接', error: '连接异常', not_configured: '尚未配置' })[runtime.wecomStatus] || runtime.wecomStatus;
  find('connectionDetails').replaceChildren(...[
    `执行方式：${runtime.mode}`, `模型：${runtime.model}`, `企微：${wecom}`,
    `最近接收消息：${runtime.wecomLastMessageAt ? new Date(runtime.wecomLastMessageAt).toLocaleString() : '暂无'}`,
    `最近成功回复：${runtime.wecomLastReplyAt ? new Date(runtime.wecomLastReplyAt).toLocaleString() : '暂无'}`,
  ].map(text => element('p', text)));
  openSurface('connectionDialog');
}

async function startStream() {
  if (!token || document.hidden) return;
  streamController?.abort();
  const controller = new AbortController();
  streamController = controller;
  const epoch = generation;
  try {
    const response = await fetch('/api/events', { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal });
    if (response.status === 401 && personalMode && epoch === generation) { lockPersonal(); return; }
    if (!response.ok || !response.body) throw new Error('状态通道连接失败');
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) throw new Error('状态通道已断开');
      if (epoch !== generation) return;
      buffer += decoder.decode(value, { stream: true });
      let separator;
      while ((separator = buffer.indexOf('\n\n')) >= 0) {
        const packet = buffer.slice(0, separator);
        buffer = buffer.slice(separator + 2);
        const data = packet.split('\n').find(line => line.startsWith('data: '));
        if (!data) continue;
        const message = JSON.parse(data.slice(6));
        const transcriptUpdate = message.delta && transcriptOnlyDelta(state, message.delta);
        if (packet.startsWith('event: snapshot')) { state = message.state; revision = message.revision; }
        else if (message.revision === revision + 1) { state = applyDelta(state, message.delta); revision = message.revision; }
        else throw new Error('状态版本不连续，正在重新同步');
        connected = true;
        lastSync = Date.now();
        if (transcriptUpdate) refreshOpenDetail();
        else render();
      }
    }
  } catch (error) {
    if (controller.signal.aborted || epoch !== generation) return;
    connected = false;
    render();
    streamReconnect = setTimeout(startStream, 2000);
  }
}

function repositoryField() {
  const first = find('repositoryFields').children.length === 0;
  let suggestedName = '';
  const row = repositoryEditor({ api, credentials: gitConnections, personal: personalMode, lookup: Boolean(token),
    usedNames: exclude => [...find('repositoryFields').children].filter(entry => entry !== exclude).map(entry => entry.directoryName()),
    onName: name => { if (first && name && (!find('newProjectName').value || find('newProjectName').value === suggestedName)) { find('newProjectName').value = name; suggestedName = name; } },
    onRemove: entry => {
      if (find('repositoryFields').children.length <= 1) { notify('至少保留一个代码库。'); return; }
      entry.dispose(); entry.remove(); find('addRepository').disabled = false;
    },
  });
  find('repositoryFields').append(row);
  find('addRepository').disabled = find('repositoryFields').children.length >= 10;
}

async function openProjectForm(remember = true) {
  if (personalMode && !token) { openConnection(); return; }
  if (personalMode) {
    try { gitConnections = (await api('/api/settings')).git; } catch (error) { notify(error.message); return; }
  }
  find('newMembers').hidden = personalMode;
  find('newMembers').required = !personalMode;
  document.querySelector('label[for="newMembers"]').hidden = personalMode;
  find('createError').textContent = '';
  find('newModelManage').hidden = !token;
  find('newGitManage').hidden = !personalMode || !token;
  find('createDescription').textContent = token ? '' : '预览 · 不创建容器';
  find('createDescription').hidden = Boolean(token);
  if (!find('repositoryFields').children.length) repositoryField();
  for (const row of find('repositoryFields').children) row.updateCredentials(gitConnections);
  openSurface('projectDialog', 'installation', selectedId, remember !== false);
  const epoch = generation;
  const previousModel = find('newModelSelect').value;
  connectionOptions(find('newModelSelect'), [], '', personalMode);
  if (!token) { find('newModelSelect').options[0].textContent = '示例连接'; return; }
  find('createSubmit').disabled = true;
  try {
    const result = await api('/api/model-connections');
    if (epoch !== generation || !surfaceOpen('projectDialog')) return;
    projectConnections = result.connections;
    const compatible = agentConnections(projectConnections, newAgent.value);
    connectionOptions(find('newModelSelect'), compatible, previousModel, personalMode);
    find('newModelManage').textContent = result.connections.length ? '管理模型连接' : '添加模型连接';
    if (personalMode) { find('newModelSelect').options[0].textContent = '请选择模型连接'; if (compatible.length === 1) find('newModelSelect').value = compatible[0].id; }
  } catch (error) { if (epoch === generation) find('createError').textContent = error.message; }
  finally { if (epoch === generation) find('createSubmit').disabled = false; }
}

async function openTask(taskId) {
  stopDetailStream();
  panel = 'tasks';
  selectedTask = taskId;
  const summary = state.tasks.find(item => item.id === taskId)
    || state.tasks.find(item => item.conversationId && item.conversationId === state.tasks.find(candidate => candidate.id === taskId)?.conversationId);
  if (summary) markConversationRead(summary);
  detailSignature = '';
  find('detailTitle').textContent = agentName(state.projects.find(project => project.id === selectedId));
  if (!conversation || cachedTask?.projectId !== selectedId || !surfaceOpen('taskDialog')) find('taskDetailContent').replaceChildren(element('p', '正在读取对话…', 'dialog-description'));
  openSurface('taskDialog', 'monitor');
  await loadTaskDetail();
}

async function openTaskDeepLink() {
  const taskId = new URL(location.href).searchParams.get('task');
  if (!token || !/^task_[a-f0-9]+$/.test(taskId || '')) return false;
  try {
    const detail = await api(`/api/tasks/${taskId}`);
    const project = state.projects.find(item => item.id === detail.projectId);
    if (!project) throw new Error('这个对话所属的项目当前不可访问。');
    selectedId = project.id;
    panel = 'tasks';
    find('search').value = '';
    render();
    await openTask(detail.id);
    return true;
  } catch (error) {
    notify(`无法打开对话链接：${error.message}`);
    return false;
  }
}

function refreshOpenDetail() {
  if (!selectedTask || !surfaceOpen('taskDialog') || detailLoading) return;
  if (token) {
    const latest = state.tasks.filter(task => task.conversationId && task.conversationId === cachedTask?.conversationId && task.projectId === selectedId && task.source === cachedTask.source && task.userId === cachedTask.userId).sort((left, right) => right.createdAt.localeCompare(left.createdAt))[0];
    if (latest && latest.id !== selectedTask && latest.createdAt > cachedTask.createdAt) openTask(latest.id);
    return;
  }
  const summary = state.tasks.find(task => task.id === selectedTask);
  const signature = JSON.stringify([summary, state.approvals.filter(approval => approval.taskId === selectedTask)]);
  if (signature === detailSignature) return;
  detailSignature = signature;
  if (!detailRefresh) detailRefresh = setTimeout(() => { detailRefresh = undefined; loadTaskDetail(); }, 120);
}

async function loadTaskDetail() {
  const taskId = selectedTask;
  if (!taskId) return;
  stopDetailStream();
  const request = ++detailRequest;
  const epoch = generation;
  detailLoading = true;
  try {
    let page;
    if (token) page = await api(`/api/tasks/${taskId}/conversation`);
    else {
      const anchor = state.tasks.find(item => item.id === taskId);
      const tasks = state.tasks.filter(task => task.id === taskId || anchor.conversationId && task.conversationId === anchor.conversationId && task.projectId === anchor.projectId && task.source === anchor.source && task.userId === anchor.userId);
      page = { id: tasks[0].id, tasks, next: null, latest: { ...tasks.at(-1), approvals: state.approvals.filter(approval => approval.taskId === tasks.at(-1).id) } };
    }
    if (request !== detailRequest || epoch !== generation || selectedTask !== taskId || !surfaceOpen('taskDialog')) return;
    conversation = mergeConversation(conversation, page);
    selectedTask = page.latest.id;
    activeSurface.taskId = selectedTask;
    cachedTask = undefined;
    acceptTaskDetail(page.latest);
    startDetailStream();
  } catch (error) {
    if (request !== detailRequest || epoch !== generation || selectedTask !== taskId || !surfaceOpen('taskDialog')) return;
    detailSignature = '';
    if (cachedTask?.id === taskId && find('taskDetailContent').contains(taskView?.transcript)) {
      taskView.chromeSignature = undefined;
      taskView.progress.hidden = false;
      taskView.progress.textContent = '同步中断，暂时显示最后收到的内容。';
    } else find('taskDetailContent').replaceChildren(element('p', error.message, 'detail-warning'), button('重试', 'button subtle small', loadTaskDetail));
  } finally { if (request === detailRequest) detailLoading = false; }
}

function acceptTaskDetail(detail) {
  if (detail.id !== selectedTask) {
    const position = conversation.tasks.findIndex(task => task.id === detail.id);
    if (position >= 0) { conversation.tasks[position] = mergeTaskDetail(conversation.tasks[position], detail); renderTaskDetail(cachedTask); }
    return;
  }
  const previous = conversation.tasks.at(-2);
  if (detail.threadId && previous?.threadId && detail.threadId !== previous.threadId) { loadTaskDetail(); return; }
  cachedTask = mergeTaskDetail(cachedTask, detail);
  const position = conversation.tasks.findIndex(task => task.id === detail.id);
  if (position >= 0) conversation.tasks[position] = cachedTask;
  if (cachedTask.continuationId && cachedTask.projectId === selectedId && cachedTask.userId === find('taskUser').value) conversationIds.set(`${cachedTask.projectId}:${cachedTask.userId}`, cachedTask.continuationId);
  updateComposerContext();
  renderTaskDetail(cachedTask);
}

function stopDetailStream() {
  detailRequest += 1;
  detailLoading = false;
  detailController?.abort(); detailController = undefined;
  clearTimeout(detailReconnect); clearTimeout(detailRefresh); detailRefresh = undefined;
}

async function startDetailStream() {
  if (!token || !selectedTask || document.hidden || !surfaceOpen('taskDialog') || panel !== 'tasks') return;
  detailController?.abort();
  const controller = new AbortController(); detailController = controller;
  const taskId = selectedTask;
  const epoch = generation;
  try {
    const response = await fetch(`/api/tasks/${taskId}/events`, { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal });
    if (response.status === 401 && personalMode && epoch === generation) { lockPersonal(); return; }
    if (!response.ok || !response.body) throw new Error('对话连接失败');
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) throw new Error('对话连接已断开');
      if (controller.signal.aborted || epoch !== generation || selectedTask !== taskId) return;
      buffer += decoder.decode(value, { stream: true });
      let separator;
      while ((separator = buffer.indexOf('\n\n')) >= 0) {
        const packet = buffer.slice(0, separator); buffer = buffer.slice(separator + 2);
        const data = packet.split('\n').find(line => line.startsWith('data: '));
        if (packet.startsWith('event: task') && data) acceptTaskDetail(JSON.parse(data.slice(6)));
      }
    }
  } catch (error) {
    if (controller.signal.aborted || epoch !== generation || selectedTask !== taskId) return;
    if (taskView) { taskView.chromeSignature = undefined; taskView.progress.hidden = false; taskView.progress.textContent = '连接中断，正在重连…'; }
    detailReconnect = setTimeout(startDetailStream, 2000);
  }
}

async function loadEarlierMessages() {
  if (!conversation?.next || !taskView || taskView.loadingEarlier) return;
  const current = conversation.id;
  const view = taskView;
  const epoch = generation;
  const request = detailRequest;
  view.loadingEarlier = true; view.earlier.disabled = true; view.earlier.textContent = '正在加载…';
  try {
    const page = await api(`/api/tasks/${selectedTask}/conversation?before=${encodeURIComponent(conversation.next)}`);
    if (epoch !== generation || request !== detailRequest || conversation?.id !== current || taskView !== view) return;
    const scroller = find('taskDialog');
    const anchor = view.transcript.firstElementChild;
    const offset = anchor?.getBoundingClientRect().top;
    conversation = mergeConversation(conversation, page);
    renderTaskDetail(cachedTask);
    if (anchor) scroller.scrollTop += (anchor.getBoundingClientRect().top - offset) * scroller.clientHeight / scroller.getBoundingClientRect().height;
  } catch (error) { if (taskView === view) notify(error.message); }
  finally { view.loadingEarlier = false; view.earlier.disabled = false; view.earlier.textContent = '更早的消息'; }
}

function renderTaskDetail(task) {
  const content = find('taskDetailContent');
  const scroller = find('taskDialog');
  const scrollPosition = scroller.scrollTop;
  let following = scroller.scrollHeight - scroller.clientHeight - scrollPosition < 64;
  const project = state.projects.find(item => item.id === task.projectId);
  find('detailTitle').textContent = taskTitle(task);
  find('detailEyebrow').textContent = project?.name || '项目';
  if (taskView?.id !== conversation.id || !content.contains(taskView.transcript)) {
    following = true;
    const toolbar = find('conversationToolbar');
    const column = element('div', undefined, 'conversation-content');
    const context = element('div');
    const meta = element('div');
    const transcript = element('div');
    const progress = element('p', undefined, 'conversation-progress');
    progress.setAttribute('role', 'status');
    const approvals = element('div');
    const earlier = button('更早的消息', 'button subtle small earlier-messages', loadEarlierMessages);
    const jump = button('', 'latest-message', () => {
      scroller.scrollTop = scroller.scrollHeight;
      jump.hidden = true;
    });
    jump.setAttribute('aria-label', '滚动到底部');
    jump.title = '滚动到底部';
    const jumpDots = element('span', undefined, 'latest-dots');
    jumpDots.append(element('i'), element('i'), element('i'));
    const jumpArrow = icon('arrow-down');
    jumpArrow.classList.add('latest-arrow');
    jump.append(jumpDots, jumpArrow);
    column.append(context, meta, earlier, transcript, progress, approvals, jump);
    content.replaceChildren(column);
    taskView = {
      id: conversation.id, toolbar, context, meta, earlier, transcript, progress, approvals, jump,
      update: mountTranscript(transcript, renderTaskResults, {
        copyText: copyTextValue,
        attachmentPreview: cachedAttachmentPreview,
        loadAttachmentPreview,
        downloadAttachment: downloadTaskAttachment,
        canFork: canForkTurn,
        forkHint: forkTurnHint,
        onFork: task => runCodexThreadAction(task, 'fork', {}),
        onReview: (taskId, path) => openTaskReview(taskId, path),
      }),
    };
  }
  taskView.earlier.hidden = !conversation.next;
  const chromeSignature = JSON.stringify([task.id, task.status, task.phase]);
  if (taskView.chromeSignature !== chromeSignature) {
    taskView.chromeSignature = chromeSignature;
    const workbenchButton = button('', 'button subtle small workbench-toggle', toggleWorkbench, 'panel');
    workbenchButton.setAttribute('aria-label', '显示或隐藏侧边工作台');
    workbenchButton.title = '工作台';
    workbenchButton.setAttribute('aria-expanded', String(workbench.open));
    workbenchButton.classList.toggle('active', workbench.open);
    taskView.toolbar.replaceChildren(workbenchButton);
    const fixture = task.executionMode === 'fixture' || state.runtime.mode === 'fixture';
    taskView.context.replaceChildren();
    if (task.source === 'wecom') taskView.context.append(element('p', '企业微信', 'conversation-note'));
    if (!token || fixture) taskView.context.append(element('p', fixture ? '协议测试 · 由确定性替身执行，不是真实 Codex 回复。' : '场景预览 · 不执行代码或请求模型。', 'conversation-disclaimer'));
    taskView.progress.textContent = ({ queued: '等待执行…', running: '正在思考…', waiting_approval: '等待你确认操作', cancelling: '正在停止…', cancelled: '已停止' })[task.status] || '';
    taskView.progress.classList.toggle('is-running', activeStatuses.has(task.status));
    taskView.progress.hidden = !taskView.progress.textContent;
    syncComputerChrome();
  }
  taskView.update(conversation.tasks);
  renderCodexMeta(task, taskView.meta);
  const approvalSignature = JSON.stringify(task.approvals || []);
  if (taskView.approvalSignature !== approvalSignature) {
    taskView.approvalSignature = approvalSignature;
    renderTaskApprovals(task, taskView.approvals);
  }
  taskView.scrollPending = following && !scroller.clientHeight;
  scroller.scrollTop = following ? scroller.scrollHeight : scrollPosition;
  taskView.jump.hidden = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop < 64;
  renderComposerGoalBar(task);
  if (workbench.open && ['review', 'goal'].includes(workbench.tab)) renderWorkbench();
}

function renderCodexMeta(task, target) {
  const codex = task.codex || {};
  const thread = task.thread || {};
  const signature = JSON.stringify({
    ...codex,
    thread: { archived: thread.archived === true, deletedAt: thread.deletedAt || null },
  });
  if (target.dataset.signature === signature) return;
  target.dataset.signature = signature;
  target.replaceChildren();
  target.className = 'codex-meta';
  const facts = element('div', undefined, 'codex-facts');
  if (thread.archived) facts.append(element('span', '对话已归档', 'codex-fact warning'));
  if (thread.deletedAt) facts.append(element('span', '对话已删除', 'codex-fact warning'));
  if (facts.childElementCount) target.append(facts);
  if (codex.notices?.length) {
    const details = element('details', undefined, 'codex-events');
    details.append(element('summary', `运行提醒 · ${codex.notices.length}`));
    for (const notice of codex.notices) {
      const row = element('div', undefined, 'codex-event');
      row.dataset.level = notice.level;
      row.append(element('p', notice.text, 'codex-event-text'));
      details.append(row);
    }
    target.append(details);
  }
  target.hidden = !target.childElementCount;
}

async function runCodexThreadAction(task, action, payload, trigger) {
  if (trigger) trigger.disabled = true;
  try {
    const result = await api(`/api/tasks/${task.id}/codex/thread`, { action, ...payload });
    if (action === 'purge') {
      const currentDeleted = cachedTask?.conversationId === task.conversationId;
      if (currentDeleted) newConversation();
      notify(result.nativeError
        ? `对话已从 DevPort 永久删除；Codex 原生线程删除失败：${result.nativeError}`
        : '对话及其记录已永久删除。');
      return result;
    }
    if (action === 'fork' && result.continuationId) {
      openConversationBranch(task, result.continuationId);
      return result;
    } else if (action === 'rename') notify(`对话已命名为“${result.name}”。`);
    else if (action === 'archive') notify('对话已归档。');
    else if (action === 'unarchive') notify('对话已恢复。');
    else if (action === 'delete') notify('对话已在 Codex 中删除；下一条消息会创建新的线程。');
    else if (action === 'goal-set') notify('目标已保存。');
    else if (action === 'goal-clear') notify('目标已清除。');
    if (action === 'archive' || action === 'unarchive') {
      const archived = action === 'archive';
      state.tasks = state.tasks.map(item => item.conversationId === task.conversationId ? { ...item, archived } : item);
      if (cachedTask?.conversationId === task.conversationId) {
        cachedTask = { ...cachedTask, thread: { ...cachedTask.thread, archived } };
      }
      codexSidebarSignature = '';
      if (codexSidebarOpen) renderCodexSidebar();
    }
    if (['goal-set', 'goal-clear'].includes(action) && task.thread?.id) {
      const value = action === 'goal-set' ? { goal: result.goal } : { goal: null };
      codexGoals.set(task.thread.id, { at: Date.now(), value, error: null });
      if (workbench.open && workbench.tab === 'goal' && workbench.goalTaskId === task.id) {
        workbench.goalDraft = result.goal?.objective || '';
        workbench.goalSource = JSON.stringify(result.goal || null);
        workbench.goalDirty = false;
      }
    }
    await loadTaskDetail();
    return result;
  } catch (error) {
    notify(error.message);
    if (trigger) trigger.disabled = false;
    return null;
  }
}

function renderCodexReview(task, target) {
  const type = element('select');
  for (const [value, label] of [['uncommittedChanges', '未提交变更'], ['baseBranch', '相对分支'], ['commit', '指定提交'], ['custom', '自定义审查要求']]) {
    const option = element('option', label); option.value = value; type.append(option);
  }
  const fields = element('div', undefined, 'codex-review-fields');
  const start = button('开始审查', 'button primary small', async event => {
    const reviewTarget = { type: type.value };
    const value = field => fields.querySelector(`[data-review-field="${field}"]`)?.value.trim() || '';
    if (type.value === 'baseBranch') reviewTarget.branch = value('branch');
    if (type.value === 'commit') { reviewTarget.sha = value('sha'); reviewTarget.title = value('title') || null; }
    if (type.value === 'custom') reviewTarget.instructions = value('instructions');
    if (type.value === 'baseBranch' && !reviewTarget.branch) { notify('请填写基础分支。'); return; }
    if (type.value === 'commit' && !reviewTarget.sha) { notify('请填写提交 SHA。'); return; }
    if (type.value === 'custom' && !reviewTarget.instructions) { notify('请填写审查要求。'); return; }
    event.currentTarget.disabled = true;
    try {
      const created = await api(`/api/tasks/${task.id}/codex/review`, { target: reviewTarget });
      notify('已开始代码审查。');
      await openTask(created.id);
    } catch (error) { notify(error.message); event.currentTarget.disabled = false; }
  }, 'shield');
  const sync = () => {
    fields.replaceChildren();
    if (type.value === 'baseBranch') {
      const input = element('input'); input.dataset.reviewField = 'branch'; input.placeholder = '分支名，例如 main'; input.maxLength = 200;
      fields.append(input);
    } else if (type.value === 'commit') {
      const sha = element('input'); sha.dataset.reviewField = 'sha'; sha.placeholder = '提交 SHA'; sha.maxLength = 64;
      const title = element('input'); title.dataset.reviewField = 'title'; title.placeholder = '提交标题（可选）'; title.maxLength = 200;
      fields.append(sha, title);
    } else if (type.value === 'custom') {
      const instructions = element('textarea'); instructions.dataset.reviewField = 'instructions'; instructions.placeholder = '例如：重点检查并发、权限和错误恢复'; instructions.maxLength = 8000; instructions.rows = 3;
      fields.append(instructions);
    }
  };
  type.onchange = sync;
  sync();
  const options = element('label', undefined, 'codex-option-field');
  options.append(element('span', '审查范围'), type);
  target.append(options, fields, start);
}


function renderTaskApprovals(task, content) {
  content.replaceChildren();
  for (const approval of (task.approvals || []).filter(item => item.status === 'pending')) {
    const card = element('section', undefined, 'detail-approval');
    const details = approval.details || {};
    const inputRequest = approval.kind === 'item/tool/requestUserInput';
    const permissionRequest = approval.kind === 'item/permissions/requestApproval';
    const mcpRequest = approval.kind === 'mcpServer/elicitation/request';
    const title = inputRequest ? 'Codex 需要你的回答'
      : permissionRequest ? '允许 Codex 扩大权限？'
        : mcpRequest ? `${details.serverName || 'MCP 服务'} 请求交互`
          : details.toolCall ? `允许${details.toolCall.title || '执行此操作'}？`
            : approval.kind?.includes('commandExecution') ? '允许运行这条命令？' : '允许修改文件？';
    card.append(element('h3', title));
    if (details.toolCall?.rawInput) card.append(element('pre', JSON.stringify(details.toolCall.rawInput, null, 2)));
    if (details.reason || details.operation) card.append(element('p', details.reason || details.operation, 'approval-reason'));
    if (details.command) card.append(element('pre', details.command));
    if (details.cwd || details.grantRoot || details.scope) card.append(element('p', `范围：${details.cwd || details.grantRoot || details.scope}`, 'field-help'));
    if (!inputRequest) { const raw = element('details'); raw.append(element('summary', '请求详情'), element('pre', JSON.stringify(details, null, 2))); card.append(raw); }
    if (approval.expiresAt) card.append(element('p', `有效至 ${new Date(approval.expiresAt).toLocaleTimeString()}`, 'field-help'));
    const actions = element('div', undefined, 'actions');
    if (inputRequest) {
      const form = element('div', undefined, 'codex-input-form');
      const answers = new Map();
      for (const question of details.questions || []) {
        const group = element('fieldset', undefined, 'codex-question');
        group.append(element('legend', question.header || '问题'), element('p', question.question, 'codex-question-text'));
        if (Array.isArray(question.options) && question.options.length) {
          const options = element('div', undefined, 'codex-question-options');
          for (const [index, option] of question.options.entries()) {
            const label = element('label', undefined, 'codex-question-option');
            const radio = element('input'); radio.type = 'radio'; radio.name = `answer-${approval.id}-${question.id}`; radio.value = option.label;
            if (index === 0) radio.checked = true;
            const copy = element('span'); copy.append(element('strong', option.label), option.description ? element('small', option.description) : document.createTextNode(''));
            label.append(radio, copy); options.append(label);
          }
          group.append(options);
        }
        if (question.isOther || !question.options?.length) {
          const input = element('input', undefined, 'input');
          input.type = question.isSecret ? 'password' : 'text';
          input.placeholder = question.isOther ? '其他回答' : '输入回答';
          input.autocomplete = 'off';
          group.append(input);
        }
        answers.set(question.id, { question, group });
        form.append(group);
      }
      card.append(form);
      actions.append(button('拒绝回答', 'button subtle small', async () => {
        actions.querySelectorAll('button').forEach(node => { node.disabled = true; });
        try { await api(`/api/approvals/${approval.id}`, { decision: 'decline' }); await loadTaskDetail(); }
        catch (error) { notify(error.message); actions.querySelectorAll('button').forEach(node => { node.disabled = false; }); }
      }));
      actions.append(button('提交回答', 'button primary small', async () => {
        const submitted = {};
        for (const [id, { question, group }] of answers) {
          const selected = group.querySelector('input[type="radio"]:checked')?.value || '';
          const custom = group.querySelector('input:not([type="radio"])')?.value.trim() || '';
          const values = [selected, question.isOther ? custom : !question.options?.length ? custom : ''].filter(Boolean);
          if (!values.length) { notify(`请回答：${question.question}`); return; }
          submitted[id] = [...new Set(values)];
        }
        actions.querySelectorAll('button').forEach(node => { node.disabled = true; });
        try {
          await api(`/api/approvals/${approval.id}`, { decision: 'submit', answers: submitted });
          await loadTaskDetail();
        } catch (error) { notify(error.message); actions.querySelectorAll('button').forEach(node => { node.disabled = false; }); }
      }));
      card.append(actions);
      content.append(card);
      continue;
    }
    if (mcpRequest) {
      if (details.message) card.append(element('p', details.message, 'approval-reason'));
      if (details.url) {
        const link = element('a', details.url, 'field-help'); link.href = details.url; link.target = '_blank'; link.rel = 'noreferrer noopener';
        card.append(link);
      }
      const contentInput = element('textarea', undefined, 'input codex-mcp-content');
      contentInput.rows = 5;
      contentInput.placeholder = details.mode === 'url' ? '此请求无需填写内容' : '按 MCP 表单填写 JSON；留空表示无内容';
      if (details.mode !== 'url') card.append(contentInput);
      actions.append(button('取消', 'button subtle small', async () => {
        actions.querySelectorAll('button').forEach(node => { node.disabled = true; });
        try { await api(`/api/approvals/${approval.id}`, { decision: 'cancel' }); await loadTaskDetail(); }
        catch (error) { notify(error.message); actions.querySelectorAll('button').forEach(node => { node.disabled = false; }); }
      }), button('接受', 'button primary small', async () => {
        let parsed;
        if (contentInput.value.trim()) {
          try { parsed = JSON.parse(contentInput.value); }
          catch { notify('MCP 交互内容必须是合法 JSON。'); return; }
        }
        actions.querySelectorAll('button').forEach(node => { node.disabled = true; });
        try { await api(`/api/approvals/${approval.id}`, { decision: 'accept', content: parsed }); await loadTaskDetail(); }
        catch (error) { notify(error.message); actions.querySelectorAll('button').forEach(node => { node.disabled = false; }); }
      }));
      card.append(actions);
      content.append(card);
      continue;
    }
    for (const [decision, label] of [['decline', '拒绝'], ['acceptForSession', '本会话允许'], ['accept', '仅批准这一次']]) actions.append(button(label, `button ${decision === 'accept' ? 'primary' : 'subtle'} small`, async () => {
      actions.querySelectorAll('button').forEach(node => { node.disabled = true; });
      try {
        if (token) await api(`/api/approvals/${approval.id}`, { decision });
        else {
          state.approvals = state.approvals.filter(item => item.id !== approval.id);
          const original = state.tasks.find(item => item.id === task.id);
          original.status = decision === 'accept' ? 'completed' : 'cancelled';
          original.summary = decision === 'accept' ? '示例任务已完成。真实模式下，Codex 会在会话中返回结果和 Diff。' : '本次示例操作已拒绝。';
          render();
          notify(decision === 'accept' ? '示例已批准，结果已更新。' : '示例操作已拒绝。');
        }
        await loadTaskDetail();
      } catch (error) { notify(error.message); actions.querySelectorAll('button').forEach(node => { node.disabled = false; }); }
    }));
    card.append(actions); content.append(card);
  }
}

function renderTaskResults(task, content) {
  const expanded = [...content.querySelectorAll('details')].map(node => node.open);
  content.replaceChildren();
  if (task.error) content.append(element('p', task.error, 'detail-warning'));
  if (task.deliveryError) {
    content.append(element('p', `代码执行结果已保留；企微通知失败：${task.deliveryError}`, 'detail-warning'));
    if (personalMode) content.append(button('重试结果通知', 'button subtle small', async () => {
      try { await api(`/api/tasks/${task.id}/retry-notification`, {}); notify('已安排重试；未知回执时可能重复送达。'); } catch (error) { notify(error.message); }
    }));
  }
  else if (task.wecomDelivery) content.append(element('p', '企微通知已接收 · 未确认已读', 'detail-meta'));
  content.querySelectorAll('details').forEach((node, index) => { node.open = expanded[index] || false; });
}

hydrateIcons();
document.addEventListener('pointerdown', event => {
  if (threadContextMenu && !threadContextMenu.contains(event.target)) closeThreadContextMenu();
  if (threadDialog && !threadDialog.contains(event.target)) closeThreadDialog();
});
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || (!threadContextMenu && !threadDialog)) return;
  event.preventDefault();
  event.stopPropagation();
  if (threadContextMenu) closeThreadContextMenu();
  else closeThreadDialog();
}, true);
window.addEventListener('resize', closeThreadContextMenu);
window.addEventListener('blur', closeThreadContextMenu);
find('codexSidebarToggle').addEventListener('click', toggleCodexSidebar);
find('taskPrompt').addEventListener('input', handleComposerInput);
find('composerAdd').addEventListener('click', () => {
  if (composerMenuState.open) { closeComposerMenu(); return; }
  codexOptionsOpen = false;
  syncComposerCodex(composerProject());
  openComposerMenu('add');
});
find('composerPlanMode').addEventListener('click', toggleComposerPlanMode);
find('composerGoalMode').addEventListener('click', toggleComposerGoalMode);
find('composerUpload').addEventListener('change', () => {
  const files = find('composerUpload').files;
  find('composerUpload').value = '';
  uploadComposerFiles(files);
});
renderComposerDraft();
find('taskDialog').addEventListener('scroll', () => {
  if (panel !== 'tasks' || !taskView || !surfaceOpen('taskDialog')) return;
  const scroller = find('taskDialog');
  taskView.jump.hidden = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop < 64;
  if (scroller.scrollTop < 80 && scroller.scrollHeight > scroller.clientHeight && !detailLoading) loadEarlierMessages();
}, { passive: true });
document.addEventListener('pointerdown', event => {
  if (!composerMenuState.open || event.target.closest('#composerMenu, #composerAdd, #taskPrompt, #composerUpload')) return;
  closeComposerMenu();
});
window.addEventListener('resize', () => { if (composerMenuState.open) sizeComposerMenu(); });
document.addEventListener('keydown', event => {
  if (composerMenuState.open && event.key === 'Escape') { event.preventDefault(); closeComposerMenu(); }
});
for (const app of desktopApps) {
  const launcher = button('', `dock-app app-${app.id}`, () => openComputerApp(app.id));
  launcher.dataset.app = app.id;
  launcher.setAttribute('aria-label', app.label);
  launcher.append(icon(app.icon), element('span', app.label));
  find('computerDock').append(launcher);
}
find('minimizeWindow').onclick = () => openComputerApp('desktop');
document.querySelectorAll('[data-close]').forEach(node => node.addEventListener('click', () => closeSurface(node.dataset.close)));
document.querySelectorAll('[data-view]').forEach(node => node.addEventListener('click', () => switchView(node.dataset.view)));
find('connectButton').onclick = openConnection;
find('bannerAction').onclick = openConnection;
find('aboutButton').onclick = () => { find('stressButton').hidden = Boolean(token); openSurface('aboutDialog'); };
find('guideButton').onclick = () => openSurface('directory');
find('officePrevious').onclick = () => changeRoom(-1);
find('officeNext').onclick = () => changeRoom(1);
find('officeSearch').onclick = openFinder;
find('finderSearch').addEventListener('input', () => { finderPage = 0; renderFinder(); });
find('finderPrevious').onclick = () => { finderPage -= 1; renderFinder(); };
find('finderNext').onclick = () => { finderPage += 1; renderFinder(); };
find('finderForm').onsubmit = event => { event.preventDefault(); find('finderResults').querySelector('button')?.click(); };
find('backButton').onclick = () => activeSurface ? goBack() : switchView('overview');
find('returnToMonitor').onclick = () => {
  if (activeSurface?.kind === 'reception') openSurface('directory');
  else openComputerApp('tasks');
};
const diagnosticsButton = button('检查场景性能', 'button subtle full-width', async () => {
  if (!scene || lightMode) { notify('请先切回 3D 视图。'); return; }
  switchView('overview');
  selectedTask = undefined;
  find('detailTitle').textContent = '场景性能检查';
  find('detailEyebrow').textContent = 'RENDERING BENCHMARK';
  const content = find('taskDetailContent');
  content.replaceChildren(element('p', '正在用 100 个示例项目切换分区与视角，检查帧间隔和资源释放…', 'dialog-description'));
  benchmarking = true;
  document.body.classList.add('benchmarking');
  notify('正在检查场景性能，请保持页面前台，几秒后显示结果。');
  try {
    const items = projectItems(stressState());
    const groups = Array.from({ length: Math.ceil(items.length / 6) }, (_, index) => items.slice(index * 6, index * 6 + 6));
    const result = await scene.benchmark(groups);
    result.firstSceneMs = firstSceneMs;
    result.measuredAt = new Date().toISOString();
    result.note = '本机浏览器抽样；不是固定网络、完整并发或 GC 后内存的发布验收。';
    const section = element('div', undefined, 'detail-section');
    const output = element('pre', JSON.stringify(result, null, 2));
    output.id = 'performanceReport'; section.append(output);
    content.replaceChildren(section);
  } catch (error) { content.replaceChildren(element('p', error.message, 'detail-warning')); }
  finally {
    benchmarking = false;
    document.body.classList.remove('benchmarking');
    render();
    openSurface('taskDialog', 'reception');
  }
});
find('diagnosticsPanel').append(diagnosticsButton);
find('diagnosticsPanel').append(button('检查渲染瓶颈', 'button subtle full-width', async () => {
  if (!scene || lightMode || benchmarking) return;
  if (token) { notify('请在预览模式检查，不干扰真实项目。'); return; }
  benchmarking = true;
  document.body.classList.add('benchmarking');
  let result;
  try {
    switchView('overview');
    await scene.whenSettled();
    result = await scene.measureRenderLoad();
  } catch (error) { result = { error: error.message }; }
  finally {
    benchmarking = false;
    document.body.classList.remove('benchmarking');
    selectedTask = undefined;
    render();
    find('detailTitle').textContent = '渲染瓶颈检查';
    find('detailEyebrow').textContent = 'RENDER / READ ONLY';
    const output = element('pre', JSON.stringify(result, null, 2));
    output.id = 'renderReport';
    find('taskDetailContent').replaceChildren(output);
    openSurface('taskDialog', 'reception');
  }
}));
find('diagnosticsPanel').append(button('检查镜头流畅度', 'button subtle full-width', async () => {
  if (!scene || lightMode || benchmarking) return;
  if (token) { notify('请在预览模式下运行镜头专项检查，不干扰真实开发上下文。'); return; }
  const projectId = selectedId;
  if (!projectId) return;
  revealProject(projectId);
  render();
  benchmarking = true;
  document.body.classList.add('benchmarking');
  let result;
  try {
    switchView('overview');
    await scene.whenSettled();
    const idleBefore = await scene.measureIdle();
    scene.resetMotionReport();
    for (let round = 0; round < 2; round += 1) {
      selectProject(projectId, 'office');
      await scene.whenSettled();
      openComputerApp('files');
      openComputerApp('environment');
      const nextProject = projectItems(state).find(item => item.project.id !== projectId)?.project.id;
      if (nextProject) selectProject(nextProject);
      else switchView('office');
      await scene.whenSettled();
      switchView('overview');
      await scene.whenSettled();
      selectProject(projectId);
      await scene.whenSettled();
      switchView('overview');
      await scene.whenSettled();
      openSurface('directory');
      await scene.whenSettled();
    }
    result = scene.motionReport();
    result.idleBefore = idleBefore;
    result.idleAfter = await scene.measureIdle();
  } catch (error) { result = { error: error.message }; }
  finally {
    benchmarking = false;
    document.body.classList.remove('benchmarking');
    selectedTask = undefined;
    render();
    find('detailTitle').textContent = '镜头流畅度检查';
    find('detailEyebrow').textContent = 'CAMERA MOTION / READ ONLY';
    const output = element('pre', JSON.stringify(result, null, 2));
    output.id = 'motionReport';
    const section = element('div', undefined, 'detail-section');
    if (result.samples) {
      const summary = motionOverview(result.samples);
      section.append(element('h3', `平均 ${summary.fps ?? '—'} FPS · 最慢分段 P95 ${summary.worstSegmentP95Ms ?? '—'} ms`));
      section.append(element('p', `${summary.segments} 段真实镜头 · 目标约 60 FPS、各段 P95 ≤ 20 ms。统计 rAF 回调，不等于显示器实际呈现帧率。`, 'field-help'));
      section.append(button('复制报告', 'button subtle', async () => {
        try { await navigator.clipboard.writeText(JSON.stringify({ summary, ...result }, null, 2)); notify('报告已复制。'); }
        catch { notify('无法访问剪贴板，请选择下方报告文本复制。'); }
      }));
    }
    section.append(output);
    find('taskDetailContent').replaceChildren(section);
    openSurface('taskDialog', 'reception');
  }
}));
find('newProjectButton').onclick = openProjectForm;
find('modelsButton').onclick = () => openModelSettings();
find('newModelManage').onclick = () => openModelSettings();
find('newGitManage').onclick = () => openPersonalSettings(undefined, 'git');
find('addRepository').onclick = () => { if (find('repositoryFields').children.length < 10) repositoryField(); };
find('search').addEventListener('input', () => { page = 0; render(); });
find('previousPage').onclick = () => { page = Math.max(0, page - 1); render(); };
find('nextPage').onclick = () => { page += 1; render(); };
find('lightMode').onclick = () => {
  if (sceneFailed) { notify('3D 不可用 · 已切换列表视图'); return; }
  lightMode = !lightMode; scene?.setVisible(!lightMode); find('lightMode').setAttribute('aria-pressed', String(lightMode));
  document.body.classList.toggle('flat-mode', lightMode);
  find('renderStatus').textContent = lightMode ? '列表视图 · 3D 已暂停' : '3D 视图'; render();
};
find('stressButton').onclick = () => {
  clearSession(); state = stressState(); selectedId = state.projects[0].id; render(); switchView('overview'); notify('已加载 100 个示例项目，在接待台切换每组 6 个的空间。');
};
find('disconnectButton').onclick = async () => {
  if (personalMode) { try { await api('/api/session/logout', {}); lockPersonal(); } catch (error) { notify(error.message); } return; }
  clearSession(); token = ''; connected = false; state = personalMode ? { projects: [], workspaces: [], tasks: [], approvals: [], runtime: { personal: true, storage: 'sqlite', mode: 'docker' } } : demoState(); selectedId = state.projects[0]?.id; render(); switchView('overview');
};
find('connectionForm').addEventListener('submit', async event => {
  event.preventDefault();
  find('loginButton').disabled = true;
  find('connectionError').textContent = '';
  const credential = find('adminToken').value.trim();
  try {
    const snapshot = await api('/api/studio', undefined, credential);
    clearSession(); token = credential; state = snapshot; connected = true; lastSync = Date.now();
    selectedId = state.projects[0]?.id;
    find('adminToken').value = '';
    render(); switchView('overview'); startStream(); await openTaskDeepLink(); notify('已连接，项目已同步。');
  } catch (error) { find('connectionError').textContent = error.message; }
  finally { find('loginButton').disabled = false; }
});
find('projectForm').addEventListener('submit', async event => {
  event.preventDefault();
  const epoch = generation;
  find('createSubmit').disabled = true;
  find('createError').textContent = '';
  try {
    if (selectedId) drafts.set(selectedId, find('taskPrompt').value);
    const repositories = [...find('repositoryFields').children].map(row => {
      const values = row.read();
      if (new URL(values.url).protocol !== 'https:') throw new Error('请使用 HTTPS 仓库地址');
      return values;
    });
    const input = { name: find('newProjectName').value.trim(), allowedUsers: personalMode ? ['owner'] : [...new Set(find('newMembers').value.split(/[,，\n]/).map(user => user.trim()).filter(Boolean))], repositories, modelConnectionId: find('newModelSelect').value || null };
    input.agent = newAgent.value; input.runtimes = {};
    if (personalMode && !input.modelConnectionId) throw new Error('请先在接待台公共设置中保存模型连接，再为项目选择。');
    if (!input.name || !input.allowedUsers.length) throw new Error('请填写项目名称和至少一名成员');
    if (new Set(repositories.map(repository => repository.name)).size !== repositories.length) throw new Error('代码库目录名称不能重复');
    if (token) {
      const result = await api('/api/projects?async=1', input);
      if (epoch !== generation) return;
      state = applyDelta(state, { projects: { upsert: [result.project], remove: [] }, workspaces: { upsert: [result.workspace], remove: [] } });
      selectedId = result.project.id;
    } else {
      const identifier = crypto.randomUUID();
      const project = { ...input, id: `preview-project-${identifier}`, workspaceId: `preview-workspace-${identifier}`, taskCount: 0 };
      const workspace = { id: project.workspaceId, projectId: project.id, status: 'provisioning' };
      state.projects.push(project); state.workspaces.push(workspace); selectedId = project.id;
      schedulePreview(() => { workspace.status = 'ready'; notify('示例环境已就绪。'); }, 1600);
    }
    page = Math.floor((state.projects.length - 1) / 6); find('search').value = ''; panel = 'environment';
    resetComposerDraft();
    find('taskPrompt').value = '';
    for (const row of find('repositoryFields').children) row.dispose();
    find('projectForm').reset(); find('repositoryFields').replaceChildren();
    render(); openComputerApp('environment'); notify(token ? '项目已保存，后台正在准备开发环境。' : '项目电脑已加入场景。');
  } catch (error) { find('createError').textContent = error.message; }
  finally { find('createSubmit').disabled = false; }
});
find('sendTask').addEventListener('click', async event => {
  const { action, task } = composerAction();
  if (action !== 'stop' || !task) return;
  event.preventDefault();
  if (stoppingTaskId === task.id || task.status === 'cancelling') return;
  stoppingTaskId = task.id;
  syncComposerAction();
  try {
    if (token) {
      const result = await api(`/api/tasks/${task.id}/cancel`, {});
      const summary = state.tasks.find(item => item.id === task.id);
      if (summary && result.status) summary.status = result.status;
      if (cachedTask?.id === task.id && result.status) cachedTask = { ...cachedTask, status: result.status };
      await loadTaskDetail();
    } else {
      const summary = state.tasks.find(item => item.id === task.id);
      task.status = 'cancelling';
      if (summary) summary.status = 'cancelling';
      state.approvals = state.approvals.filter(approval => approval.taskId !== task.id);
      render();
      schedulePreview(() => {
        if (task.status !== 'cancelling' && summary?.status !== 'cancelling') return;
        task.status = 'cancelled';
        task.finishedAt = new Date().toISOString();
        if (summary) { summary.status = 'cancelled'; summary.finishedAt = task.finishedAt; }
        render();
        refreshOpenDetail();
      }, 300);
    }
  } catch (error) { notify(error.message); }
  finally {
    if (stoppingTaskId === task.id) stoppingTaskId = '';
    syncComposerAction();
  }
});

find('taskForm').addEventListener('submit', async event => {
  event.preventDefault();
  if (submitting || !selectedId || find('sendTask').disabled) return;
  const restoreFocus = document.activeElement === find('taskPrompt') || document.activeElement === find('sendTask');
  const activeTask = composerStopTask();
  const text = find('taskPrompt').value.trim();
  if (activeTask) {
    if (!text || steeringTaskId || composerAction().action !== 'steer') return;
    const input = find('taskPrompt');
    steeringTaskId = activeTask.id;
    closeComposerMenu();
    find('taskError').textContent = '';
    syncComposerAction();
    try {
      await api(`/api/tasks/${activeTask.id}/codex/steer`, { text });
      if (selectedId === activeTask.projectId && input.value.trim() === text) input.value = '';
      await loadTaskDetail();
    } catch (error) {
      notify(error.message);
      await loadTaskDetail();
    } finally {
      if (steeringTaskId === activeTask.id) steeringTaskId = '';
      syncComposerAction();
      if (restoreFocus && selectedId === activeTask.projectId && surfaceOpen('taskDialog')) input.focus({ preventScroll: true });
    }
    return;
  }
  if (composerGoalMode) {
    const task = composerGoalTask();
    const input = find('taskPrompt');
    if (!task) { notify('发送一条消息后即可设置目标。'); return; }
    if (!text) { notify('请输入目标内容。'); return; }
    submitting = true;
    find('taskError').textContent = '';
    closeComposerMenu();
    syncComposerAction();
    try {
      const result = await runCodexThreadAction(task, 'goal-set', { objective: text, status: 'active' });
      if (result && input.value.trim() === text) input.value = '';
      if (result) {
        composerGoalMode = false;
        updateComposerContext();
        renderComposerDraft();
      }
    } finally {
      submitting = false;
      syncComposerAction();
      if (restoreFocus && selectedId === task.projectId && surfaceOpen('taskDialog')) find('taskPrompt').focus({ preventScroll: true });
    }
    return;
  }
  const projectId = selectedId;
  const userId = find('taskUser').value;
  const sentEntries = composerAttachments.filter(attachment => !attachment.uploading);
  const sentKeys = sentEntries.map(composerAttachmentKey);
  const attachments = sentEntries.map(attachment => attachment.type === 'image'
    ? { type: 'image', id: attachment.id, name: attachment.name, mediaType: attachment.mediaType }
    : { type: 'mention', path: attachment.path, name: attachment.name });
  if (!text && !attachments.length) return;
  closeComposerMenu();
  const epoch = generation;
  const key = `${projectId}:${userId}`;
  if (isWecomRecord(selectedTask, cachedTask)) conversationIds.set(key, `studio-${crypto.randomUUID()}`);
  if (!conversationIds.has(key)) conversationIds.set(key, `studio-${userId}`);
  const preference = codexPreference(projectId);
  const codex = Object.keys(preference).length ? { ...preference } : undefined;
  const input = {
    messageId: crypto.randomUUID(), projectId, userId, conversationId: conversationIds.get(key), text,
    ...(attachments.length ? { attachments } : {}),
    ...(composerPlanMode ? { collaborationMode: 'plan' } : {}),
    ...(codex ? { codex } : {}),
  };
  submitting = true; find('taskError').textContent = ''; render();
  let receivedTaskId;
  try {
    if (token) {
      const result = await api('/api/messages', input);
      receivedTaskId = result.task?.id;
      if (epoch !== generation) return;
    } else {
      const project = state.projects.find(item => item.id === projectId);
      const task = { ...input, id: `preview-task-${crypto.randomUUID()}`, workspaceId: project.workspaceId, status: 'queued', createdAt: new Date().toISOString(), events: [], repositories: [], source: 'preview' };
      receivedTaskId = task.id;
      state.tasks.push(task); project.taskCount += 1;
      schedulePreview(() => { if (task.status === 'queued') task.status = 'running'; }, 600);
      schedulePreview(() => {
        if (task.status !== 'running') return;
        task.status = 'waiting_approval';
        state.approvals.push({ id: `preview-approval-${crypto.randomUUID()}`, taskId: task.id, projectId, userId, status: 'pending', details: { operation: '示例：按你的需求修改项目文件', scope: project.name } });
      }, 2200);
    }
    drafts.delete(projectId);
    if (selectedId === projectId && find('taskPrompt').value.trim() === text) find('taskPrompt').value = '';
    if (selectedId === projectId) {
      composerAttachments = composerAttachments.filter(attachment => !sentKeys.includes(composerAttachmentKey(attachment)));
      composerPlanMode = false;
      composerGoalMode = false;
      renderComposerDraft();
    }
    if (receivedTaskId && selectedId === projectId && activeSurface?.kind === 'monitor' && panel === 'tasks') {
      await openTask(receivedTaskId);
      if (taskView && surfaceOpen('taskDialog') && panel === 'tasks') { find('taskDialog').scrollTop = find('taskDialog').scrollHeight; taskView.scrollPending = !find('taskDialog').clientHeight; }
      if (restoreFocus && selectedId === projectId && surfaceOpen('taskDialog') && panel === 'tasks') find('taskPrompt').focus({ preventScroll: true });
    }
    if (!token) notify('示例任务已接收。');
  } catch (error) { if (selectedId === projectId) find('taskError').textContent = error.message; else notify(error.message); }
  finally { submitting = false; render(); }
});
find('composerModel').onclick = () => { closeComposerMenu(); openModelSettings(state.projects.find(project => project.id === selectedId)); };
find('composerCodex').onclick = () => {
  closeComposerMenu();
  codexOptionsOpen = !codexOptionsOpen;
  syncComposerCodex(state.projects.find(project => project.id === selectedId));
  if (codexOptionsOpen) renderCodexOptions();
};
document.addEventListener('keydown', event => {
  if (document.activeElement?.closest('.workspace-terminal')) return;
  if (benchmarking || roomChanging || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
  if (event.key === 'Escape') { event.preventDefault(); activeSurface ? goBack() : switchView('overview'); return; }
  if (!event.ctrlKey && !event.metaKey && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName) && (event.key === '/' || event.key.toLowerCase() === 'm')) {
    event.preventDefault();
    if (event.key === '/') openFinder();
    else openSurface('directory');
  }
});
document.addEventListener('visibilitychange', () => {
  if (!token) return;
  clearTimeout(streamReconnect);
  if (document.hidden) { streamController?.abort(); stopDetailStream(); connected = false; }
  else { renderConnection(); startStream(); if (selectedTask && surfaceOpen('taskDialog') && panel === 'tasks') loadTaskDetail(); }
});
window.addEventListener('pagehide', () => { closeTerminals(); disposeWorkbenchTerminal(); streamController?.abort(); stopDetailStream(); composer.dispose(); scene?.dispose(); });

try {
  const session = await api('/api/session');
  personalMode = session.personal;
  passwordConfigured = session.passwordConfigured;
  recoveryCommand = session.recoveryCommand || '';
  if (personalMode) {
    state = { projects: [], workspaces: [], tasks: [], approvals: [], runtime: { personal: true, storage: 'sqlite', mode: 'docker' } }; selectedId = undefined;
    let authenticated = session.authenticated;
    if (authenticated) {
      token = 'personal-session'; state = await api('/api/studio'); selectedId = state.projects[0]?.id; connected = true; lastSync = Date.now();
      startStream();
    } else {
      state = { projects: [], workspaces: [], tasks: [], approvals: [], runtime: { personal: true, storage: 'sqlite', mode: 'docker' } }; selectedId = undefined;
    }
    const settingsButton = button('公共设置', 'button subtle small', () => openPersonalSettings());
    find('modelsButton').after(settingsButton);
    find('modelsButton').hidden = true;
    find('newProjectButton').querySelector('small').textContent = '代码库 · 环境';
    find('search').placeholder = '搜索项目';
    find('search').setAttribute('aria-label', '搜索项目');
    find('bannerAction').onclick = openConnection;
  }
} catch (error) { if (setupCode || resetCode) notify(error.message); }
render();
const failScene = message => {
  sceneFailed = true; lightMode = true; scene?.setVisible(false);
  document.body.classList.add('flat-mode');
  find('sceneLoading').hidden = true; find('renderStatus').textContent = '3D 不可用 · 列表视图';
  find('lightMode').setAttribute('aria-pressed', 'true'); render(); notify(message);
};
try {
  const { createStudioScene } = await import('./scene.mjs');
  scene = createStudioScene(find('scene'), {
    onSelect: selectProject, onAdd: openProjectForm, onReception: () => openSurface('directory'), onFind: openFinder, navigation: find('officeNavigation'),
    onError: failScene, surface: find('surface'),
    onFocusReady: () => {
      if (surfaceOpen('projectFinder')) { find('finderSearch').focus({ preventScroll: true }); return; }
      if (surfaceOpen('connectionDialog') && !find('personalAuth').hidden) { find('personalAuth').querySelector('input')?.focus({ preventScroll: true }); return; }
      const focusHost = activeSurface?.kind === 'monitor' ? find('computerDesktop') : activeSurface && find(activeSurface.id);
      if (surfaceOpen('inspector') && panel === 'terminal' && (!focusHost.contains(document.activeElement) || document.activeElement === find('inspector'))) { terminalPanels.get(selectedId)?.controller?.focus(); return; }
      if (focusHost && !focusHost.contains(document.activeElement)) find(activeSurface.id).focus({ preventScroll: true });
      if (surfaceOpen('taskDialog') && taskView?.scrollPending && taskView.id === conversation?.id) {
        find('taskDialog').scrollTop = find('taskDialog').scrollHeight;
        taskView.scrollPending = false;
      }
    },
  });
  find('sceneLoading').hidden = true; render();
  requestAnimationFrame(() => { firstSceneMs = performance.now() - bootedAt; });
} catch (error) { failScene('当前设备暂不能绘制 3D，已启用轻量列表。'); }
if (personalMode && (!token || resetCode)) openConnection();
else if (personalMode && connected && !state.projects.length) openPersonalSettings();
else if (token) await openTaskDeepLink();
