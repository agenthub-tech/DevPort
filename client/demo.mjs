export function demoState() {
  const names = ['订单服务', '品牌官网', '数据分析', '用户中心', '消息服务', '移动工作台'];
  const users = ['林然', '许知', '陈可', '林然', '周予', '许知'];
  const taskStatuses = ['running', 'completed', 'waiting_approval', 'completed', 'queued', 'failed'];
  const prompts = ['为订单列表添加搜索与筛选', '优化首页在移动端的排版', '接入报表导出并补充测试', '完善账号设置页', '为消息队列增加重试机制', '修复登录后的页面跳转'];
  const projects = names.map((name, index) => ({
    id: `preview-project-${index}`, name, workspaceId: `preview-workspace-${index}`,
    allowedUsers: [users[index]], taskCount: 1,
    repositories: [{ name: 'frontend', url: 'https://example.com/team/frontend.git', branch: 'main', testCommand: ['npm', 'test'] }, { name: 'backend', url: 'https://example.com/team/backend.git', branch: 'main', testCommand: ['npm', 'test'] }],
  }));
  const tasks = projects.map((project, index) => ({
    id: `preview-task-${index}`, projectId: project.id, workspaceId: project.workspaceId,
    userId: users[index], source: 'preview', text: prompts[index], status: taskStatuses[index],
    createdAt: new Date(Date.now() - (index + 1) * 60000).toISOString(), eventCount: 1,
    events: [{ at: new Date().toISOString(), kind: 'status', text: '场景演示数据，没有执行代码或调用模型。' }],
    repositories: [], summary: index === 1 || index === 3 ? '示例任务已完成。连接真实工作室后，这里会展示实际采集的代码变更与测试结果。' : '',
    error: index === 5 ? '示例：依赖安装失败。工作区与已有代码保留，可查看错误后重新发起任务。' : '',
  }));
  return {
    projects, tasks,
    workspaces: projects.map(project => ({ id: project.workspaceId, projectId: project.id, status: 'ready' })),
    approvals: [{ id: 'preview-approval', taskId: tasks[2].id, projectId: projects[2].id, status: 'pending', userId: users[2], expiresAt: null, details: { operation: '示例：为导出功能新增文件', scope: '数据分析 / backend' } }],
    runtime: { mode: 'preview', model: '示例模型连接', wecomStatus: 'preview' },
  };
}

export function stressState() {
  const template = demoState();
  const projects = Array.from({ length: 100 }, (_, index) => ({ ...template.projects[index % 6], id: `stress-project-${index}`, workspaceId: `stress-workspace-${index}`, name: `项目 ${String(index + 1).padStart(3, '0')}`, taskCount: 100 }));
  const tasks = projects.map((project, index) => ({ ...template.tasks[index % 6], id: `stress-task-${index}`, projectId: project.id, workspaceId: project.workspaceId }));
  return { ...template, projects, tasks, approvals: [], workspaces: projects.map(project => ({ id: project.workspaceId, projectId: project.id, status: 'ready' })) };
}
