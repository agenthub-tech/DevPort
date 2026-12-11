import { createInterface } from 'node:readline';
import { readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';

const input = createInterface({ input: process.stdin });
const send = message => process.stdout.write(`${JSON.stringify(message)}\n`);
let threadId;
let turnId;
let prompt;
let waiting;
let waitingUserInput;
let model;
let effort;
let threadName = null;
let turnInput = [];
let turnCollaborationMode = null;
const threadFile = () => join(process.env.CODEX_HOME, `${threadId}.json`);

function blankThread() {
  return { completed: false, turns: [], goal: null, queue: [], name: null, historyMode: 'paginated', archived: false };
}

async function loadThread() {
  try { return { ...blankThread(), ...JSON.parse(await readFile(threadFile(), 'utf8')) }; }
  catch { return blankThread(); }
}

async function saveThread(thread) {
  await writeFile(threadFile(), JSON.stringify(thread));
}

let threadMutation = Promise.resolve();

async function mutateThread(mutator) {
  const current = threadMutation.then(async () => {
    const thread = await loadThread();
    const result = await mutator(thread);
    await saveThread(thread);
    return result;
  });
  threadMutation = current.catch(() => {});
  return current;
}

async function readThread() {
  await threadMutation;
  return loadThread();
}

async function finishStoredTurn(status = 'completed') {
  await mutateThread(thread => {
    const turn = thread.turns.find(entry => entry.id === turnId);
    if (turn) Object.assign(turn, { status, completedAt: Math.floor(Date.now() / 1000), durationMs: 1000 });
    thread.completed = status === 'completed';
  });
}

async function complete() {
  if (prompt.includes('[fixture:hang]')) {
    send({ method: 'item/started', params: { threadId, turnId, item: { id: 'hanging-message', type: 'agentMessage', text: '' } } });
    send({ method: 'item/agentMessage/delta', params: { threadId, turnId, itemId: 'hanging-message', delta: '确定性替身：等待中。' } });
    return;
  }
  const commandId = randomUUID();
  const command = { id: commandId, type: 'commandExecution', command: 'node --version', cwd: process.cwd(), status: 'inProgress', aggregatedOutput: null, exitCode: null };
  send({ method: 'item/started', params: { threadId, turnId, item: command } });
  const output = execFileSync(process.execPath, ['--version'], { encoding: 'utf8' });
  send({ method: 'item/commandExecution/outputDelta', params: { threadId, turnId, itemId: commandId, delta: output } });
  send({ method: 'item/completed', params: { threadId, turnId, item: { ...command, status: 'completed', aggregatedOutput: output, exitCode: 0 } } });
  if (prompt.includes('[fixture:input]') || !prompt || turnInput.some(item => ['localImage', 'mention', 'image', 'skill'].includes(item?.type))) {
    send({ method: 'item/completed', params: { threadId, turnId, item: { id: randomUUID(), type: 'agentMessage', text: JSON.stringify({ input: turnInput, collaborationMode: turnCollaborationMode }, null, 2), status: 'completed' } } });
  }
  if (prompt.includes('[fixture:capabilities]')) {
    send({ method: 'turn/plan/updated', params: { threadId, turnId, explanation: '验证 Codex 原生事件展示。', plan: [{ step: '读取协议', status: 'completed' }, { step: '展示工具', status: 'inProgress' }] } });
    send({ method: 'item/started', params: { threadId, turnId, item: { id: 'fixture-reasoning', type: 'reasoning', summary: [], content: [] } } });
    send({ method: 'item/reasoningSummary/textDelta', params: { threadId, turnId, itemId: 'fixture-reasoning', summaryIndex: 0, delta: '已确认事件结构。' } });
    send({ method: 'item/completed', params: { threadId, turnId, item: { id: 'fixture-reasoning', type: 'reasoning', summary: ['已确认事件结构。'], content: ['PRIVATE REASONING'] } } });
    send({ method: 'item/completed', params: { threadId, turnId, item: { id: 'fixture-mcp', type: 'mcpToolCall', server: 'docs', tool: 'search', status: 'completed', arguments: { query: 'app-server' }, result: { count: 1 }, error: null, durationMs: 12 } } });
    send({ method: 'item/completed', params: { threadId, turnId, item: { id: 'fixture-web', type: 'webSearch', query: 'Codex App Server', action: { type: 'search' }, results: [{ title: 'Protocol' }] } } });
    send({ method: 'turn/diff/updated', params: { threadId, turnId, diff: 'diff --git a/README.md b/README.md\n+Codex diff' } });
    send({ method: 'thread/tokenUsage/updated', params: { threadId, turnId, tokenUsage: { total: { totalTokens: 1234, inputTokens: 1000, cachedInputTokens: 200, cacheWriteInputTokens: 0, outputTokens: 234, reasoningOutputTokens: 50 }, last: { totalTokens: 234, inputTokens: 200, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 34, reasoningOutputTokens: 10 }, modelContextWindow: 128000 } } });
    send({ method: 'thread/name/updated', params: { threadId, threadName: '协议能力验证' } });
    send({ method: 'warning', params: { threadId, message: '测试警告：请检查工作区。' } });
  }
  if (prompt.includes('[fixture:user-input]')) {
    waitingUserInput = 9001;
    send({ id: waitingUserInput, method: 'item/tool/requestUserInput', params: { threadId, turnId, itemId: 'fixture-question', questions: [{ id: 'choice', header: '选择', question: '请选择继续方式', isOther: false, isSecret: false, options: [{ label: '继续', description: '继续执行当前任务' }] }], isBlocking: true, autoResolutionMs: null } });
    return;
  }
  if (prompt.includes('[fixture:run-tests]')) {
    const testCommand = { id: randomUUID(), type: 'commandExecution', command: 'node --test', cwd: join(process.cwd(), 'backend'), status: 'inProgress' };
    send({ method: 'item/started', params: { threadId, turnId, item: testCommand } });
    let testOutput;
    let exitCode = 0;
    const testEnvironment = { ...process.env };
    delete testEnvironment.NODE_TEST_CONTEXT;
    try { testOutput = execFileSync(process.execPath, ['--test'], { cwd: testCommand.cwd, env: testEnvironment, encoding: 'utf8' }); }
    catch (error) { testOutput = error.stdout + error.stderr; exitCode = error.status; }
    send({ method: 'item/completed', params: { threadId, turnId, item: { ...testCommand, status: exitCode === 0 ? 'completed' : 'failed', aggregatedOutput: testOutput, exitCode } } });
  }
  if (!prompt.includes('只解释')) {
    await writeFile(join(process.cwd(), 'backend', 'calculator.mjs'), `export function add(left, right) {\n  return left + right${prompt.includes('[fixture:tests-fail]') ? ' + 1' : ''};\n}\n`);
    await writeFile(join(process.cwd(), 'frontend', 'format-total.mjs'), 'export function formatTotal(cents) {\n  return (cents / 100).toFixed(2);\n}\n');
    const changes = ['backend', 'frontend'].map(name => ({ path: `${name}/${name === 'backend' ? 'calculator.mjs' : 'format-total.mjs'}`, kind: { type: 'update', move_path: null }, diff: execFileSync('git', ['diff'], { cwd: join(process.cwd(), name), encoding: 'utf8' }) }));
    send({ method: 'item/completed', params: { threadId, turnId, item: { id: 'fixture-change', type: 'fileChange', status: 'completed', changes } } });
  }
  await finishStoredTurn('completed');
  if (prompt.includes('[fixture:connection]')) {
    const thread = await loadThread();
    send({ method: 'item/completed', params: { threadId, turnId, item: { id: randomUUID(), type: 'agentMessage', text: JSON.stringify({ model, effort, developerInstructions: thread.developerInstructions, arguments: process.argv.slice(2), apiKey: process.env.CODEX_API_KEY, keyDigest: createHash('sha256').update(process.env.CODEX_API_KEY || '').digest('hex') }) } } });
    send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed', items: [] } } });
    return;
  }
  const replyId = randomUUID();
  const reply = prompt.includes('只解释') ? '这是**协议测试**回复，没有修改文件。\n\n- 已运行 `node --version`，输出可展开查看。\n- 工具结果和 Diff 使用 Codex 原生事件，平台不重复运行测试。' : '已修复后端加法和前端金额格式。此消息来自确定性测试替身，不是真实模型。';
  send({ method: 'item/started', params: { threadId, turnId, item: { id: replyId, type: 'agentMessage', text: '' } } });
  for (let offset = 0; offset < reply.length; offset += 8) {
    send({ method: 'item/agentMessage/delta', params: { threadId, turnId, itemId: replyId, delta: reply.slice(offset, offset + 8) } });
    if (prompt.includes('[fixture:stream]')) await new Promise(resolve => setTimeout(resolve, 180));
  }
  send({ method: 'item/completed', params: { threadId, turnId, item: { id: replyId, type: 'agentMessage', text: reply } } });
  send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed', items: [] } } });
}

input.on('line', async line => {
  try {
    const message = JSON.parse(line);
    if (message.method === 'initialize') send({ id: message.id, result: { userAgent: 'fixture-only' } });
    else if (message.method === 'thread/start') {
      model = message.params.model;
      threadId = `fixture-${randomUUID()}`;
      await saveThread({ ...blankThread(), developerInstructions: message.params.developerInstructions || '' });
      send({ id: message.id, result: { thread: { id: threadId, historyMode: 'paginated', turns: [] } } });
    } else if (message.method === 'thread/resume') {
      model = message.params.model;
      threadId = message.params.threadId;
      const thread = await loadThread();
      if (message.params.developerInstructions !== undefined) {
        thread.developerInstructions = message.params.developerInstructions || '';
        await saveThread(thread);
      }
      send({ id: message.id, result: { thread: { id: threadId, name: thread.name, historyMode: thread.historyMode, turns: thread.turns } } });
    } else if (message.method === 'turn/interrupt') {
      send({ id: message.id, result: {} });
      await finishStoredTurn('interrupted');
      send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'interrupted', items: [] } } });
    } else if (message.method === 'turn/steer') {
      send({ id: message.id, result: {} });
      const steerText = message.params.input?.[0]?.text || '';
      send({ method: 'item/completed', params: { threadId, turnId, item: { id: randomUUID(), type: 'userMessage', text: steerText, status: 'completed' } } });
      send({ method: 'item/completed', params: { threadId, turnId, item: { id: randomUUID(), type: 'agentMessage', text: `已收到追加指令：${steerText}`, status: 'completed' } } });
    } else if (message.method === 'turn/start') {
      turnId = randomUUID();
      turnInput = structuredClone(message.params.input || []);
      turnCollaborationMode = message.params.collaborationMode ? structuredClone(message.params.collaborationMode) : null;
      prompt = turnInput.find(item => item.type === 'text')?.text || '';
      effort = message.params.effort || null;
      const thread = await loadThread();
      thread.turns.push({ id: turnId, status: 'inProgress', startedAt: Math.floor(Date.now() / 1000), completedAt: null, durationMs: null, items: [], itemsView: 'summary' });
      await saveThread(thread);
      send({ id: message.id, result: { turn: { id: turnId, status: 'inProgress', items: [] } } });
      if (!prompt || prompt.includes('只解释') || prompt.includes('[fixture:user-input]') || prompt.includes('[fixture:hang]')) await complete();
      else {
        waiting = 8001;
        send({ id: waiting, method: 'item/fileChange/requestApproval', params: { threadId, turnId, itemId: 'fixture-change', reason: '确定性测试替身请求修改两个样例实现文件' } });
      }
    } else if (message.method === 'review/start') {
      turnId = randomUUID();
      prompt = '审查';
      const thread = await loadThread();
      thread.turns.push({ id: turnId, status: 'inProgress', startedAt: Math.floor(Date.now() / 1000), completedAt: null, durationMs: null, items: [], itemsView: 'summary' });
      await saveThread(thread);
      send({ id: message.id, result: { turn: { id: turnId, status: 'inProgress', items: [] }, reviewThreadId: threadId } });
      send({ method: 'item/completed', params: { threadId, turnId, item: { id: randomUUID(), type: 'enteredReviewMode', review: 'uncommittedChanges', status: 'completed' } } });
      send({ method: 'item/completed', params: { threadId, turnId, item: { id: randomUUID(), type: 'agentMessage', text: '审查完成：确定性替身未发现协议错误。', status: 'completed' } } });
      send({ method: 'item/completed', params: { threadId, turnId, item: { id: randomUUID(), type: 'exitedReviewMode', review: '审查完成', status: 'completed' } } });
      await finishStoredTurn('completed');
      send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed', items: [] } } });
    } else if (message.method === 'thread/name/set') {
      threadId = message.params.threadId;
      threadName = message.params.name;
      const thread = await loadThread();
      thread.name = threadName;
      await saveThread(thread);
      send({ id: message.id, result: {} });
      send({ method: 'thread/name/updated', params: { threadId, threadName } });
    } else if (message.method === 'thread/archive' || message.method === 'thread/unarchive' || message.method === 'thread/delete') {
      threadId = message.params.threadId;
      if (message.method !== 'thread/delete') {
        const thread = await loadThread();
        thread.archived = message.method === 'thread/archive';
        await saveThread(thread);
      }
      send({ id: message.id, result: {} });
    } else if (message.method === 'thread/fork') {
      const parentId = message.params.threadId;
      threadId = `fixture-fork-${randomUUID()}`;
      const parent = await loadThread();
      await saveThread({ ...blankThread(), name: parent.name, turns: parent.turns });
      send({ id: message.id, result: { thread: { id: threadId, forkedFromId: parentId, turns: [] } } });
    } else if (message.method === 'thread/compact/start') {
      threadId = message.params.threadId;
      send({ id: message.id, result: {} });
      send({ method: 'context/compacted', params: { threadId, summary: '确定性替身已压缩上下文。' } });
    } else if (message.method === 'thread/read') {
      threadId = message.params.threadId;
      const thread = await loadThread();
      send({ id: message.id, result: { thread: { id: threadId, name: thread.name || threadName, historyMode: thread.historyMode, model, reasoningEffort: 'low', status: { type: 'idle' }, createdAt: Math.floor(Date.now() / 1000), updatedAt: Math.floor(Date.now() / 1000), cwd: process.cwd(), turns: message.params.includeTurns ? thread.turns : [] } } });
    } else if (message.method === 'collaborationMode/list') {
      send({ id: message.id, result: { data: [
        { mode: 'plan', name: 'Plan', model: 'fixture-default', reasoning_effort: 'high' },
        { mode: 'default', name: 'Default', model: null, reasoning_effort: null },
      ] } });
    } else if (message.method === 'fs/getMetadata') {
      const metadata = await stat(message.params.path);
      send({ id: message.id, result: {
        createdAtMs: metadata.birthtimeMs, modifiedAtMs: metadata.mtimeMs,
        isDirectory: metadata.isDirectory(), isFile: metadata.isFile(), isSymlink: metadata.isSymbolicLink(),
      } });
    } else if (message.method === 'fs/readDirectory') {
      const entries = await readdir(message.params.path, { withFileTypes: true });
      send({ id: message.id, result: { entries: entries.map(entry => ({ fileName: entry.name, isDirectory: entry.isDirectory(), isFile: entry.isFile() })) } });
    } else if (message.method === 'fs/readFile') {
      const contents = await readFile(message.params.path);
      send({ id: message.id, result: { dataBase64: contents.toString('base64') } });
    } else if (message.method === 'fuzzyFileSearch') {
      const root = message.params.roots[0];
      const needle = message.params.query.toLowerCase();
      const files = [];
      const walk = async directory => {
        if (files.length >= 100) return;
        for (const entry of await readdir(directory, { withFileTypes: true })) {
          if (files.length >= 100) break;
          if (['.git', 'node_modules', '.venv'].includes(entry.name)) continue;
          const absolute = join(directory, entry.name);
          const path = relative(root, absolute).split(sep).join('/');
          if (path.toLowerCase().includes(needle)) files.push({ file_name: entry.name, path, root, match_type: entry.isDirectory() ? 'directory' : 'file', score: 1, indices: null });
          if (entry.isDirectory()) await walk(absolute);
        }
      };
      await walk(root);
      send({ id: message.id, result: { files } });
    } else if (message.method === 'thread/turns/list') {
      threadId = message.params.threadId;
      const thread = await loadThread();
      send({ id: message.id, result: { data: thread.turns.slice().reverse(), nextCursor: null, backwardsCursor: null } });
    } else if (message.method === 'thread/revert') {
      threadId = message.params.threadId;
      const thread = await loadThread();
      const position = thread.turns.findIndex(turn => turn.id === message.params.beforeTurnId);
      if (position < 0) {
        send({ id: message.id, error: { code: -32602, message: `turn not found: ${message.params.beforeTurnId}` } });
      } else {
        thread.turns = thread.turns.slice(0, position);
        thread.completed = thread.turns.length > 0;
        await saveThread(thread);
        send({ id: message.id, result: { thread: { id: threadId, historyMode: thread.historyMode }, turnsBackwardsCursor: null, itemsBackwardsCursor: null } });
      }
    } else if (message.method === 'thread/rollback') {
      threadId = message.params.threadId;
      const thread = await loadThread();
      thread.turns = thread.turns.slice(0, Math.max(0, thread.turns.length - message.params.numTurns));
      await saveThread(thread);
      send({ id: message.id, result: { thread: { id: threadId, historyMode: thread.historyMode, turns: thread.turns } } });
    } else if (message.method === 'thread/queue/add') {
      threadId = message.params.threadId;
      const queuedSubmission = { id: `fixture-queue-${randomUUID()}`, input: message.params.input, clientUserMessageId: message.params.clientUserMessageId };
      await mutateThread(thread => {
        thread.queue ||= [];
        thread.queue.push(queuedSubmission);
      });
      send({ id: message.id, result: { queuedSubmission } });
      send({ method: 'thread/queue/changed', params: { threadId } });
    } else if (message.method === 'thread/queue/list') {
      threadId = message.params.threadId;
      const thread = await readThread();
      const queue = thread.queue || [];
      const cursor = Math.max(0, Number.parseInt(message.params.cursor || '0', 10) || 0);
      const limit = Math.min(100, Math.max(1, Number(message.params.limit) || 20));
      const data = queue.slice(cursor, cursor + limit);
      send({ id: message.id, result: { data, nextCursor: cursor + data.length < queue.length ? String(cursor + data.length) : null } });
    } else if (message.method === 'thread/queue/update') {
      threadId = message.params.threadId;
      const queuedSubmission = await mutateThread(thread => {
        const found = (thread.queue || []).find(item => item.id === message.params.queuedSubmissionId);
        if (found) found.input = message.params.input;
        return found;
      });
      if (!queuedSubmission) send({ id: message.id, error: { code: -32602, message: 'queued submission not found' } });
      else {
        send({ id: message.id, result: { queuedSubmission } });
        send({ method: 'thread/queue/changed', params: { threadId } });
      }
    } else if (message.method === 'thread/queue/delete') {
      threadId = message.params.threadId;
      const deleted = await mutateThread(thread => {
        const queue = thread.queue || [];
        const index = queue.findIndex(item => item.id === message.params.queuedSubmissionId);
        if (index >= 0) queue.splice(index, 1);
        thread.queue = queue;
        return index >= 0;
      });
      send({ id: message.id, result: { deleted } });
      if (deleted) send({ method: 'thread/queue/changed', params: { threadId } });
    } else if (message.method === 'thread/queue/reorder') {
      threadId = message.params.threadId;
      await mutateThread(thread => {
        const queue = thread.queue || [];
        const position = new Map(queue.map((item, index) => [item.id, index]));
        thread.queue = queue.slice().sort((left, right) => {
          const leftIndex = message.params.queuedSubmissionIds.indexOf(left.id);
          const rightIndex = message.params.queuedSubmissionIds.indexOf(right.id);
          return (leftIndex < 0 ? position.get(left.id) : leftIndex) - (rightIndex < 0 ? position.get(right.id) : rightIndex);
        });
      });
      send({ id: message.id, result: {} });
      send({ method: 'thread/queue/changed', params: { threadId } });
    } else if (message.method === 'thread/queue/start') {
      threadId = message.params.threadId;
      const queuedSubmission = await mutateThread(thread => {
        const queue = thread.queue || [];
        const index = queue.findIndex(item => item.id === message.params.queuedSubmissionId);
        if (index < 0) return null;
        const [found] = queue.splice(index, 1);
        thread.queue = queue;
        return found;
      });
      if (!queuedSubmission) send({ id: message.id, error: { code: -32602, message: 'queued submission not found' } });
      else {
        prompt = queuedSubmission.input[0]?.text || '';
        turnId = randomUUID();
        await mutateThread(thread => {
          thread.turns.push({ id: turnId, status: 'inProgress', startedAt: Math.floor(Date.now() / 1000), completedAt: null, durationMs: null, items: [], itemsView: 'summary' });
        });
        send({ id: message.id, result: { turn: { id: turnId, status: 'inProgress', items: [] } } });
        send({ method: 'thread/queue/changed', params: { threadId } });
        await complete();
      }
    } else if (message.method === 'thread/goal/get') {
      threadId = message.params.threadId;
      const thread = await loadThread();
      send({ id: message.id, result: { goal: thread.goal || null } });
    } else if (message.method === 'thread/goal/set') {
      threadId = message.params.threadId;
      const thread = await loadThread();
      thread.goal = {
        threadId,
        objective: message.params.objective,
        status: message.params.status || 'active',
        tokenBudget: message.params.tokenBudget ?? null,
        tokensUsed: thread.goal?.tokensUsed || 0,
        timeUsedSeconds: thread.goal?.timeUsedSeconds || 0,
        createdAt: thread.goal?.createdAt || Math.floor(Date.now() / 1000),
        updatedAt: Math.floor(Date.now() / 1000),
      };
      await saveThread(thread);
      send({ id: message.id, result: { goal: thread.goal } });
    } else if (message.method === 'thread/goal/clear') {
      threadId = message.params.threadId;
      const thread = await loadThread();
      thread.goal = null;
      await saveThread(thread);
      send({ id: message.id, result: {} });
    } else if (message.method === 'thread/search') {
      const files = (await readdir(process.env.CODEX_HOME)).filter(name => /^fixture-.*\.json$/.test(name));
      const data = [];
      for (const file of files) {
        const id = file.slice(0, -5);
        let thread;
        try { thread = { ...blankThread(), ...JSON.parse(await readFile(join(process.env.CODEX_HOME, file), 'utf8')) }; } catch { continue; }
        const name = thread.name || '';
        const preview = '协议测试线程';
        if (![id, name, preview].some(value => value.toLowerCase().includes(message.params.searchTerm.toLowerCase()))) continue;
        data.push({ thread: { id, name: thread.name || null, preview, historyMode: thread.historyMode, status: { type: 'idle' }, updatedAt: Math.floor(Date.now() / 1000), archived: thread.archived === true }, snippet: preview });
      }
      send({ id: message.id, result: { data, nextCursor: null, backwardsCursor: null } });
    } else if (message.method === 'thread/list') {
      send({ id: message.id, result: { data: [{ id: threadId || 'fixture-thread', name: threadName, preview: '协议测试线程', updatedAt: Math.floor(Date.now() / 1000), status: { type: 'idle' }, archived: false }], nextCursor: null, backwardsCursor: null } });
    } else if (message.method === 'model/list') {
      send({ id: message.id, result: { data: [
        { id: 'fixture-default', model: 'fixture-default', displayName: 'Fixture Default', description: '协议测试默认模型', hidden: false, isDefault: true, defaultReasoningEffort: 'low', supportedReasoningEfforts: [{ reasoningEffort: 'low', description: '快速' }, { reasoningEffort: 'high', description: '深入' }], serviceTiers: [] },
        { id: 'fixture-deep', model: 'fixture-deep', displayName: 'Fixture Deep', description: '协议测试深入模型', hidden: false, isDefault: false, defaultReasoningEffort: 'medium', supportedReasoningEfforts: [{ reasoningEffort: 'medium', description: '平衡' }], serviceTiers: [] },
      ], nextCursor: null } });
    } else if (message.method === 'skills/list') {
      send({ id: message.id, result: { data: [{ cwd: process.cwd(), skills: [{ name: 'fixture-skill', description: '协议测试技能', enabled: true }], errors: [] }] } });
    } else if (message.method === 'mcpServerStatus/list') {
      send({ id: message.id, result: { data: [{ name: 'fixture-mcp', runtimeStatus: 'ready', authStatus: 'notRequired', tools: { search: {} }, resources: [], resourceTemplates: [], serverInfo: { name: 'Fixture MCP', version: '1.0.0' } }], nextCursor: null } });
    } else if (message.method === 'account/read') {
      send({ id: message.id, result: { account: { type: 'apiKey' }, requiresOpenaiAuth: false } });
    } else if (message.method === 'config/read') {
      send({ id: message.id, result: { config: { model, model_provider: 'fixture', approval_policy: 'on-request', sandbox_mode: 'workspace-write', model_reasoning_effort: 'low', web_search: 'disabled', service_tier: null }, origins: {}, layers: null } });
    } else if (message.id === waitingUserInput && message.result) {
      waitingUserInput = null;
      const answer = message.result.answers?.choice?.answers?.[0] || '未回答';
      send({ method: 'item/completed', params: { threadId, turnId, item: { id: randomUUID(), type: 'agentMessage', text: `收到回答：${answer}`, status: 'completed' } } });
      await finishStoredTurn('completed');
      send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed', items: [] } } });
    } else if (message.id === waiting && message.result) {
      waiting = null;
      if (['accept', 'acceptForSession'].includes(message.result.decision)) await complete();
      else {
        await finishStoredTurn('failed');
        send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'failed', error: { message: '文件修改未获批准' }, items: [] } } });
      }
    }
  } catch (error) { send({ id: null, error: { code: -32603, message: error.message } }); }
});
