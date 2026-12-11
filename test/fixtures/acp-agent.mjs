import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';

const send = message => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
const reply = (id, result) => send({ id, result });
const update = value => send({ method: 'session/update', params: { sessionId, update: value } });
let sessionId;
let prompting;
let mode;
const pause = duration => new Promise(resolve => setTimeout(resolve, duration));

createInterface({ input: process.stdin }).on('line', async line => {
  const message = JSON.parse(line);
  if (message.jsonrpc !== '2.0') process.exit(1);
  const { id, method, params } = message;
  if (method === 'initialize') reply(id, { protocolVersion: 1, agentCapabilities: { loadSession: true } });
  else if (['session/new', 'session/load'].includes(method)) {
    sessionId = params.sessionId || `acp-${randomUUID()}`;
    if (method === 'session/load') update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'HISTORY_REPLAY' } });
    reply(id, { sessionId, modes: { currentModeId: 'default', availableModes: [{ id: 'default', name: 'Default' }, { id: 'manual', name: 'Manual' }] } });
  } else if (method === 'session/set_mode') { mode = params.modeId; reply(id, {}); }
  else if (method === 'session/prompt') {
    prompting = id;
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `协议替身（${mode}）：` } });
    await pause(100);
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '流式回复。' } });
    if (params.prompt[0].text.includes('[fixture:hang]')) return;
    send({ id: 8001, method: 'session/request_permission', params: { sessionId, toolCall: { toolCallId: 'tool-1', title: '测试操作', kind: 'execute', rawInput: { command: 'test-only' } }, options: [{ optionId: 'always', kind: 'allow_always' }, { optionId: 'once', kind: 'allow_once' }, { optionId: 'deny', kind: 'reject_once' }] } });
  } else if (id === 8001) {
    const accepted = message.result?.outcome?.optionId === 'once';
    update({ sessionUpdate: 'tool_call', toolCallId: 'tool-1', title: '测试操作', kind: 'execute', status: 'in_progress' });
    update({ sessionUpdate: 'tool_call_update', toolCallId: 'tool-1', status: accepted ? 'completed' : 'failed', content: [{ type: 'content', content: { type: 'text', text: accepted ? 'APPROVED_ONCE' : 'DENIED' } }] });
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: accepted ? '已完成（测试替身）。' : '已拒绝（测试替身）。' } });
    reply(prompting, { stopReason: 'end_turn' });
  } else if (method === 'session/cancel') reply(prompting, { stopReason: 'cancelled' });
  else if (id !== undefined) send({ id, error: { code: -32601, message: 'unsupported' } });
});
