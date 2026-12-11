export const codingAgents = [
  { id: 'codex', name: 'Codex', protocol: 'app-server', version: '0.153.4', connections: ['responses'] },
  { id: 'claude-code', name: 'Claude Code', protocol: 'acp', version: '0.113.0', permissionMode: 'default', package: '@agentclientprotocol/claude-agent-acp', executable: '/opt/agent/node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js', connections: ['anthropic'] },
  { id: 'kimi-code', name: 'Kimi Code', protocol: 'acp', version: '2.8.1', permissionMode: 'default', package: '@moonshot-ai/kimi-code', executable: '/opt/agent/node_modules/@moonshot-ai/kimi-code/dist/main.mjs', args: ['acp'], connections: ['kimi', 'anthropic', 'openai'] },
  { id: 'codebuddy-code', name: 'WorkBuddy Code', protocol: 'acp', version: '2.190.0', permissionMode: 'default', package: '@tencent-ai/codebuddy-code', executable: '/opt/agent/node_modules/@tencent-ai/codebuddy-code/bin/codebuddy', args: ['--acp'], connections: ['codebuddy'] },
];

export function codingAgent(id = 'codex') {
  const agent = codingAgents.find(candidate => candidate.id === id);
  if (!agent) throw Object.assign(new Error('不支持的编码工具。'), { status: 400 });
  return agent;
}

export function compatibleConnection(agentId, connection) {
  const agent = codingAgent(agentId);
  if (!agent.connections.includes(connection?.protocol || 'responses')) throw Object.assign(new Error(`${agent.name} 与所选模型连接的 API 协议不兼容。`), { status: 400 });
  return agent;
}

export function agentVersion(id) {
  const agent = codingAgent(id);
  return `${agent.id}:${agent.version}`;
}
