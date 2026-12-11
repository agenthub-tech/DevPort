import { AppServer } from '../app-server.mjs';
import { AcpClient } from './acp.mjs';
import { compatibleConnection } from './catalog.mjs';

export function createAgentClient(runtime, workspace, connection, id = 'codex') {
  const agent = compatibleConnection(id, connection);
  if (agent.protocol === 'app-server') return new AppServer(runtime.appServer(workspace, connection));
  return new AcpClient(runtime.agentServer(workspace, connection, agent), agent);
}
