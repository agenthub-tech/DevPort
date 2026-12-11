import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { robotStatus } from '../client/personal.mjs';

const read = path => readFile(new URL(path, import.meta.url), 'utf8');

test('Codex 对话按原生轮次展示，用户消息悬停显示复制和右键菜单管理会话', async () => {
  const [app, transcript, css, composer, html] = await Promise.all(['../client/app.mjs', '../client/transcript.mjs', '../client/conversation.css', '../client/composer.css', '../public/index.html'].map(read));
  assert.match(app, /const column = element\('div', undefined, 'conversation-content'\)/);
  assert.match(app, /column\.append\(context, meta, earlier, transcript, progress, approvals, jump\)/);
  assert.doesNotMatch(app, /codexPanel|toolsButton|codex-menu-toggle/);
  assert.doesNotMatch(app, /openHistory|全部对话|对话记录/);
  assert.doesNotMatch(app, /renderCodexControls|renderCodexQueue|codexMenuAction/);
  assert.doesNotMatch(app, /steerPanel|renderCodexSteer|codex-steer-toggle/);
  assert.match(app, /content\.replaceChildren\(column\)/);
  assert.match(css, /\.conversation-content\s*\{[^}]*max-width: 860px;[^}]*margin: 0 auto;/);
  assert.match(app, /progress\.setAttribute\('role', 'status'\)/);
  assert.match(app, /running: '正在思考…'/);
  assert.doesNotMatch(app, /正在工作/);
  for (const label of ['等待执行…', '等待你确认操作', '正在停止…', '已停止', '连接中断，正在重连…']) assert.ok(app.includes(label), label);
  assert.doesNotMatch(app, /正在运行测试|个仓库测试通过/);
  assert.match(transcript, /summary\.append\(icon\('file'\), element\('strong', `已编辑 \$\{files\.length\} 个文件`\)\)/);
  assert.match(transcript, /element\('details', undefined, 'turn-process'\)/);
  assert.match(transcript, /formatMessageTime\(task\.createdAt\)/);
  assert.match(transcript, /turn-user-meta/);
  assert.match(transcript, /userCopy\.dataset\.tooltip = '复制消息'/);
  assert.match(transcript, /copy\.setAttribute\('aria-label', '复制回复'\)/);
  assert.match(transcript, /fork\.setAttribute\('aria-label', '创建会话分支'\)/);
  assert.match(transcript, /body\.insertBefore\(tray, messageText\)/);
  assert.match(transcript, /const operationIcons = \{/);
  assert.match(css, /\.latest-dots i \{/);
  assert.match(css, /operation-shimmer/);
  assert.match(app, /composerGoalMode/);
  assert.match(app, /描述你的目标，定义可衡量的成果，以获得最佳效果/);
  assert.match(html, /id="composerGoalMode"/);
  assert.match(html, /id="composerGoalStatus"/);
  assert.match(html, /class="composer-goal-cancel"/);
  assert.match(app, /运行提醒 ·/);
  assert.match(app, /taskView\.toolbar\.replaceChildren\(workbenchButton\)/);
  const slashActions = app.slice(app.indexOf('function composerSlashActions()'), app.indexOf('function composerAddActions()'));
  assert.doesNotMatch(slashActions, /id: 'goal'|id: 'plan'|label: '目标'|label: '计划模式'/);
  const addActions = app.slice(app.indexOf('function composerAddActions()'), app.indexOf('function composerMenuButton('));
  assert.match(addActions, /id: 'goal', label: composerGoalMode \? '关闭目标模式' : '目标'/);
  assert.match(addActions, /id: 'plan', label: composerPlanMode \? '关闭计划模式' : '计划模式'/);
  for (const label of ['重命名', '置顶', '标记为未读', '创建聊天分支', '复制', '归档', '永久删除']) assert.ok(app.includes(`'${label}'`), label);
  for (const label of ['复制深度链接', '复制为 Markdown', '复制工作目录']) assert.ok(app.includes(`'${label}'`), label);
  assert.doesNotMatch(app, /Codex 工具|Codex 线程与能力|读取原生历史|搜索 Codex 原生线程|最近原生线程|加入原生队列|Codex 原生目标|Codex 原生队列/);
  assert.match(app, /开始审查/);
  assert.doesNotMatch(app, /历史平台记录|旧平台采集|下载旧补丁/);
  assert.match(app, /renderWorkbenchReview\(body\)/);
  assert.match(app, /element\('div', undefined, 'workbench-diff-layout'\)/);
  assert.match(app, /element\('aside', undefined, 'workbench-diff-files'\)/);
  assert.match(app, /workbench-diff-line \$\{line\.kind\}/);
  assert.match(css, /\.codex-thread-time\s*\{/);
  assert.match(css, /\.codex-thread-context\s*\{/);
  assert.match(css, /\.codex-context-flyout\s*\{/);
  assert.match(css, /\.turn-process\s*\{/);
  assert.match(css, /\.turn-user:hover \.turn-user-meta/);
  assert.match(css, /\.turn-user-copy::after/);
  assert.match(css, /\.turn-duration\s*\{[^}]*width: min\(280px, 100%\)/);
  assert.match(css, /\.turn-changes\s*\{/);
  assert.match(css, /\.workbench-diff-layout\s*\{/);
  assert.match(html, /id="composerGoalBar"/);
  assert.match(app, /function renderComposerGoalBar/);
  assert.match(app, /function openGoalEditor/);
  assert.match(app, /function renderWorkbenchGoal/);
  assert.match(app, /goalStatusLabel/);
  assert.doesNotMatch(app, /function renderCodexGoal/);
  assert.match(composer, /\.composer-goal-bar\s*\{/);
  assert.match(css, /\.workbench-goal-textarea\s*\{/);
  assert.match(css, /\.workbench-panel\[data-tab="goal"\]/);
  assert.match(app, /taskView\.progress\.hidden = !taskView\.progress\.textContent/);
});

test('Codex 原生事件有通用展示，用户问题与 MCP 交互不会被静默丢弃', async () => {
  const [app, transcript, css] = await Promise.all(['../client/app.mjs', '../client/transcript.mjs', '../client/conversation.css'].map(read));
  for (const label of ['MCP 工具', '网页搜索', '图片生成', '协作代理', '思考摘要', '上下文压缩']) assert.ok(transcript.includes(label), label);
  assert.match(transcript, /itemTitles\[item\.type\] \|\| '运行记录'/);
  assert.match(transcript, /if \(item\.detail\) nodes\.push/);
  assert.match(app, /approval\.kind === 'item\/tool\/requestUserInput'/);
  assert.match(app, /decision: 'submit', answers: submitted/);
  assert.match(app, /approval\.kind === 'mcpServer\/elicitation\/request'/);
  assert.match(app, /codex-mcp-content/);
  assert.match(css, /\.codex-plan-steps/);
  assert.match(css, /\.codex-events/);
});

test('密码表单独立保留操作区间距，不依赖隐藏的错误提示撑开按钮', async () => {
  const [auth, css] = await Promise.all(['../client/auth.mjs', '../client/auth.css'].map(read));
  assert.match(auth, /const actions = element\('div', undefined, 'password-actions'\)/);
  assert.match(auth, /actions\.append\(error, submit\)/);
  assert.match(auth, /form\.append\(actions\)/);
  assert.match(css, /#personalAuth \.password-actions\{display:grid;gap:12px;margin-top:20px\}/);
  assert.match(css, /#personalAuth \.password-actions \.form-error\{margin:0\}/);
});

test('界面不展示设计说明，配置通过直接入口访问', async () => {
  const [app, personal, connections, html] = await Promise.all(['../client/app.mjs', '../client/personal.mjs', '../client/connections.mjs', '../public/index.html'].map(read));
  assert.doesNotMatch([app, personal, connections, html].join('\n'), /所有工作都在这台电脑里|这里只保存主机|核心操作完整保留|不能补造执行结果|不是 Codex 回复/);
  assert.match(personal, /button\('管理 Git 凭证',[^\n]+onSharedSettings\('git'\)/);
  assert.match(connections, /button\(connections.length \? '管理模型连接' : '添加模型连接',[^\n]+onManageConnections/);
  assert.match(app, /find\('newModelManage'\).onclick = \(\) => openModelSettings\(\)/);
  assert.match(app, /find\('newGitManage'\).onclick = \(\) => openPersonalSettings\(undefined, 'git'\)/);
  assert.match(app, /previous.settingsTab/);
  assert.match(app, /previous.id === 'projectDialog'\) \{ openProjectForm\(false\)/);
});

test('精简文案保留风险确认、预览标记与按需诊断', async () => {
  const [app, personal, connections, ui, html] = await Promise.all(['../client/app.mjs', '../client/personal.mjs', '../client/connections.mjs', '../client/ui.mjs', '../public/index.html'].map(read));
  assert.match(connections, /允许 HTTP 明文传输 Key 和代码/);
  assert.match(connections, /测试会从开发容器向模型服务发送请求，可能产生服务商费用/);
  assert.match(personal, /备份含密钥和代码，请加密保存/);
  assert.match(ui, /export function confirmAction/);
  assert.match(personal, /title: '重建容器？'/);
  assert.doesNotMatch(personal, /确认操作；保留代码与会话文件|允许下载并构建开发镜像|确认暂停空闲工作区并创建本机备份/);
  assert.doesNotMatch(connections, /允许测试产生模型费用/);
  assert.doesNotMatch(personal, /我已审阅命令|安装依赖.*consent/);
  assert.doesNotMatch(html, /创建后将在容器中自动运行仓库安装脚本/);
  assert.match(personal, /element\('summary', '通用安装'\)/);
  assert.match(personal, /button\('准备工具链'/);
  assert.match(personal, /5 分钟有效 · 仅限本人 · 一次使用/);
  assert.match(app, /测试替身 · 不调用真实模型/);
  assert.match(app, /示例数据 · 不执行任务/);
  assert.match(html, /<details id="diagnosticsPanel"><summary>诊断<\/summary>/);
  assert.match(app, /find\('diagnosticsPanel'\).append\(diagnosticsButton\)/);
});

test('创建项目不要求填写语言版本，编辑仅展示检测到的语言下拉', async () => {
  const [app, environment, personal] = await Promise.all(['../client/app.mjs', '../client/environment.mjs', '../client/personal.mjs'].map(read));
  assert.doesNotMatch(app, /runtimeFields\(/);
  assert.match(environment, /if \(!detected\[name\]\) continue/);
  assert.match(environment, /element\('select', undefined, 'input'\)/);
  assert.doesNotMatch(environment, /element\('input'/);
  assert.match(personal, /button\('重试准备'/);
  assert.match(personal, /element\('progress'\)/);
});

test('静态 DOM 引用完整，机器人状态使用真实连接状态', async () => {
  const [app, html] = await Promise.all(['../client/app.mjs', '../public/index.html'].map(read));
  const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]));
  for (const match of app.matchAll(/\bfind\('([^']+)'\)/g)) assert.ok(ids.has(match[1]), `缺少元素：${match[1]}`);
  assert.equal(robotStatus(), '未接入');
  for (const [status, label] of Object.entries({ authenticated: '已连接', connecting: '连接中', error: '连接失败', disabled: '已停用', archived: '已归档' })) assert.equal(robotStatus({ status }), label);
});
