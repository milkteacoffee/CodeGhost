import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { installGlobals } from './headless-run.mjs';

const root = await mkdtemp(path.join(tmpdir(), 'codeghost-native-replay-'));
installGlobals(root, true);
window.__CODEGHOST_TEST__ = true;
const { installPersistentKvFixture } = await import('../src/__tests__/persistent-kv-fixture.ts');
installPersistentKvFixture();
const config = await import('../src/api/providerConfig.ts');
const { streamChatDetailed } = await import('../src/api/chat.ts');
const { runAgent } = await import('../src/api/agent.ts');
const { clearEndpointHealth } = await import('../src/api/providerHealth.ts');
const { saveGlobalUsageBudget } = await import('../src/api/usageBudget.ts');
const { readPersistentItem } = await import('../src/api/persistentKv.ts');
const { parseUsageReservations, USAGE_RESERVATIONS_KEY } = await import('../src/api/usageReservationState.ts');
const privateCipher = 'synthetic-cipher-not-user-data';
const bodies = [];
const serverErrors = [];
let respond = async () => [];
const server = createServer(async (request, response) => {
  try {
    let text = '';
    for await (const chunk of request) text += chunk;
    const body = JSON.parse(text);
    bodies.push(body);
    const frames = await respond(body, request.headers);
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    if (frames === null) {
      response.write('data: {"type":"response.created"}\n\n');
      return;
    }
    response.end(frames.map(frame => 'data: ' + JSON.stringify(frame) + '\n\n').join(''));
  } catch (error) {
    serverErrors.push(error);
    response.writeHead(500, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ error: { message: 'synthetic assertion failed' } }));
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const baseUrl = 'http://127.0.0.1:' + server.address().port + '/v1';
const model = 'gpt-5.2-codex';
const localeEnhancement = { profile: 'off', autoByProvider: true, stacks: [], glossaryOverrides: {} };
const options = { singleProvider: true, maxAttempts: 1, localeEnhancement };
const reason = (id = 'r1') => ({ type: 'reasoning', id, summary: [], encrypted_content: privateCipher });
const done = output => [{ type: 'response.completed', response: { status: 'completed', output,
  usage: { input_tokens: 10, output_tokens: 5 } } }];
const answer = text => ({ type: 'message', id: 'm1', role: 'assistant', status: 'completed',
  content: [{ type: 'output_text', text, annotations: [] }] });
function configure(protocol = 'responses', selectedModel = model) {
  clearEndpointHealth('oneapi');
  config.saveProviderOverride('oneapi', { baseUrl, protocol, protocolBaseUrls: {}, enabled: true,
    models: [selectedModel], modelCapabilities: {}, catalogCapabilities: {}, pricing: {
      [selectedModel]: { inputPerMillion: 1, outputPerMillion: 1, currency: 'CNY', multiplier: 1 },
    } });
  bodies.length = 0;
}
function request(selectedModel = model, level = '超高', extra = {}) {
  return streamChatDetailed('oneapi', selectedModel, [{ role: 'user', content: '合成测试' }], () => undefined,
    undefined, [], 'synthetic-key', undefined, level, { ...options, ...extra });
}
after(async () => {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  await rm(root, { recursive: true, force: true });
  assert.deepEqual(serverErrors, []);
});

test('本地HTTP协议实际输出预算等于已落盘费用预约，超额不能触发上游', async () => {
  configure();
  await saveGlobalUsageBudget('10', '10');
  respond = async body => {
    const state = parseUsageReservations(await readPersistentItem(USAGE_RESERVATIONS_KEY));
    const row = state.requests.findLast(item => item.model === model && item.status === 'sent');
    assert.equal(row.maxOutputTokens, body.max_output_tokens);
    assert.equal(body.max_output_tokens, 65536);
    return done([answer('预算一致')]);
  };
  await request();
  assert.equal(bodies.length, 1);
  await saveGlobalUsageBudget('0.001', '0.001');
  await assert.rejects(request(), /预算|限额|超出|预占/);
  assert.equal(bodies.length, 1);
  await saveGlobalUsageBudget('', '');
});

test('Responses工具循环实际读改临时项目，宿主独立验证，密文原序回传但不展示', async () => {
  configure();
  await writeFile(path.join(root, 'answer.txt'), 'before');
  await writeFile(path.join(root, 'verify.cjs'),
    "require('node:assert/strict').equal(require('node:fs').readFileSync('answer.txt','utf8'),'after'); console.log('verified')");
  const commands = [
    { name: 'read_file', arguments: { path: 'answer.txt' } },
    { name: 'write_file', arguments: { path: 'answer.txt', content: 'after' } },
  ];
  let turn = 0;
  const outputs = [];
  respond = async body => {
    assert.equal(body.store, false);
    assert.deepEqual(body.include, ['reasoning.encrypted_content']);
    assert.deepEqual(body.reasoning, { effort: 'xhigh' });
    assert.equal(body.max_output_tokens, 50000);
    for (const [index, output] of outputs.entries()) {
      const offset = body.input.findIndex(item => item.id === 'r' + index);
      assert.deepEqual(body.input.slice(offset, offset + output.length), output);
      assert.equal(body.input[offset + output.length].type, 'function_call_output');
      assert.equal(body.input[offset + output.length].call_id, 'c' + index);
    }
    const current = commands[turn];
    if (!current) return done([reason('final'), answer('已读取并修改文件。')]);
    const output = [reason('r' + turn), answer('执行第' + turn + '步'), { type: 'function_call',
      id: 'fc' + turn, call_id: 'c' + turn, name: current.name, arguments: JSON.stringify(current.arguments) }];
    outputs.push(output);
    turn += 1;
    return done(output);
  };
  config.saveProviderOverride('oneapi', { modelCapabilities: { [model]: { maxOutputTokens: 50000 } } });
  const result = await runAgent('读取answer.txt，将内容改为after', {
    providerId: 'oneapi', model, apiKey: 'synthetic-key', mode: 'fullauto', workspacePath: root,
    allowedTools: ['read_file', 'write_file'], maxIterations: 6, reasoningLevel: '超高',
    autoVerifyAfterEdits: false, localeEnhancement,
  });
  assert.equal(await readFile(path.join(root, 'answer.txt'), 'utf8'), 'after', JSON.stringify({
    text:result.text,toolCalls:result.toolCalls,outputs:bodies.flatMap(body=>body.input??[]).filter(item=>item.type==='function_call_output'),
  }));
  assert.equal(result.toolCalls, 2);
  assert.equal(result.successfulToolCalls, 2, JSON.stringify(bodies.at(-1).input
    .filter(item => item.type === 'function_call_output')));
  assert.match(execFileSync(process.execPath, ['verify.cjs'], { cwd: root, encoding: 'utf8',
    timeout: 10000, windowsHide: true }), /verified/);
  assert.equal(bodies.length, 3);
  assert.doesNotMatch(result.text + result.thinking, /synthetic-cipher/);
});

test('中转缺少完整原生工具快照时保留回放和流式文本，不阻断下一轮', async () => {
  configure();
  respond = async () => [
    { type: 'response.output_item.done', output_index: 0, item: reason() },
    { type: 'response.output_text.delta', delta: '流式工具说明' },
    { type: 'response.output_item.added', output_index: 1,
      item: { type: 'function_call', id: 'partial-id', call_id: 'partial-call', name: 'read_file' } },
    { type: 'response.function_call_arguments.done', output_index: 1, item_id: 'partial-id', arguments: '{}' },
    ...done([]),
  ];
  const first = await request();
  assert.equal(first.toolCalls.length, 1);
  assert.equal(first.reasoningReplay.output, undefined);
  assert.equal(first.reasoningReplay.items[0].encrypted_content, privateCipher);
  const { responsesInputHistory } = await import('../src/api/chat.ts');
  const input = responsesInputHistory([{ role: 'assistant', content: first.text,
    reasoningReplay: first.reasoningReplay, toolExchange: first.toolCalls.map(call => ({ call, content: '结果' })) }],
  { providerId: 'oneapi', model });
  assert.deepEqual(input.map(item => item.type ?? item.role),
    ['reasoning', 'assistant', 'function_call', 'function_call_output']);
});

test('原生Chat和Claude请求使用真实档位、预算和交错思考header', async () => {
  configure('openai');
  respond = async body => {
    assert.equal(body.max_completion_tokens, 65536);
    assert.equal(body.max_tokens, undefined);
    assert.equal(body.reasoning_effort, 'xhigh');
    return [{ choices: [{ delta: { content: 'OK' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 5 } }];
  };
  await request();
  configure('anthropic', 'claude-sonnet-4-5');
  respond = async (body, headers) => {
    assert.equal(body.max_tokens, 16384);
    assert.deepEqual(body.thinking, { type: 'enabled', budget_tokens: 8192 });
    assert.equal(headers['anthropic-beta'], 'interleaved-thinking-2025-05-14');
    return [{ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'OK' } },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 5 } },
      { type: 'message_stop' }];
  };
  await streamChatDetailed('oneapi', 'claude-sonnet-4-5', [{ role: 'user', content: '合成测试' }],
    () => undefined, undefined, [{ name: 'read_file', description: '合成工具', inputSchema: { type: 'object' } }],
    'synthetic-key', undefined, '高', options);
});

test('复制旧历史后经本地HTTP严格校验，保留上下文并实际读取临时项目', async () => {
  const selectedModel = 'deepseek-v4.1-flash';
  configure('openai', selectedModel);
  const { copySession } = await import('../src/api/sessionFork.ts');
  const { prepareSessionTurn } = await import('../src/api/sessionTurn.ts');
  const { serializeSessionStorage } = await import('../src/api/sessionPersistence.ts');
  const { parseStartupSessions } = await import('../src/api/sessionStartup.ts');
  const { sessionHistory } = await import('../src/api/sessionHistory.ts');
  await writeFile(path.join(root, 'copy-source.txt'), 'REAL_FILE_ANCHOR');
  const source = { id: 'http-source', title: '旧会话', model: selectedModel, time: '', status: 'done', badge: ['done', '完成'],
    workspacePath: root, messages: [{ id: 'old-user', t: 'user', text: '历史需求' },
      { id: 'old-answer', t: 'text', text: 'HISTORY_ANCHOR' }] };
  const original = structuredClone(source);
  const copied = copySession(source, { id: 'http-copy' });
  const restored = parseStartupSessions(serializeSessionStorage({ work: [copied] })).work[0];
  respond = async body => {
    assert.equal(body.thinking.type, 'enabled');
    assert.equal(body.reasoning_effort, 'max');
    assert.ok(body.messages.some(message => message.content === 'HISTORY_ANCHOR'));
    assert.ok(body.messages.filter(message => message.role === 'assistant').every(message => typeof message.reasoning_content === 'string'));
    const tool = body.messages.find(message => message.tool_call_id === 'copy-http-read');
    const delta = !tool ? { reasoning_content: '', tool_calls: [{ index: 0, id: 'copy-http-read', type: 'function',
      function: { name: 'read_file', arguments: JSON.stringify({ path: 'copy-source.txt' }) } }] }
      : { content: '文件分析完成', reasoning_content: 'PRESERVED_HTTP_REASONING' };
    if (tool) assert.match(tool.content, /REAL_FILE_ANCHOR/);
    return [{ choices: [{ delta, finish_reason: delta.tool_calls ? 'tool_calls' : 'stop' }] }];
  };
  const text = '只读copy-source.txt并解释内容，不修改文件';
  const prepared = await prepareSessionTurn({ text }, { session: restored, providerId: 'oneapi', model: selectedModel,
    maxContextTokens: 1_000_000, reasoningLevel: '最高' }, { persist: () => {} });
  const args = { providerId: 'oneapi', model: selectedModel, apiKey: 'synthetic-key', sessionId: restored.id,
    mode: 'fullauto', workspacePath: root, allowedTools: ['read_file'], maxIterations: 4, reasoningLevel: '最高',
    useSelectedModel: true, maxContextTokens: 1_000_000, localeEnhancement };
  const result = await runAgent(text, { ...args, history: prepared.history, continuationState: prepared.continuationState });
  assert.equal(result.text, '文件分析完成');
  assert.equal(result.successfulToolCalls, 1);
  assert.equal(bodies.length, 2);
  assert.equal(await readFile(path.join(root, 'copy-source.txt'), 'utf8'), 'REAL_FILE_ANCHOR');
  restored.messages.push({ t: 'user', text }, { t: 'text', text: result.text, contextMessages: result.contextMessages });
  const again = parseStartupSessions(serializeSessionStorage({ work: [restored] })).work[0];
  await runAgent('根据刚才的文件继续解释，不要重读', { ...args, history: sessionHistory(again.messages) });
  assert.equal(bodies.length, 3);
  assert.ok(bodies[2].messages.some(message => message.reasoning_content === 'PRESERVED_HTTP_REASONING'));
  assert.equal(bodies[2].messages.filter(message => message.tool_call_id === 'copy-http-read').length, 1);
  assert.deepEqual(source, original);
});

test('failed/incomplete/超限/取消不假成功，也不自动重复付费请求', async () => {
  for (const [frames, expected] of [
    [[{ type: 'response.failed', response: { status: 'failed', error: { code: 'fixture_failed' } } }], /fixture_failed/],
    [[{ type: 'response.incomplete', response: { status: 'incomplete', output: [reason()] } }], /STREAM_OUTPUT_INCOMPLETE/],
    [Array.from({ length: 5 }, (_, index) => ({ type: 'response.output_item.done', output_index: index,
      item: { ...reason('large' + index), encrypted_content: 'x'.repeat(880000) } })),
      /STREAM_REASONING_REPLAY_TOO_LARGE/],
  ]) {
    configure();
    respond = async () => frames;
    await assert.rejects(request(), expected);
    assert.equal(bodies.length, 1);
  }
  configure();
  respond = async () => null;
  const controller = new AbortController();
  const pending = streamChatDetailed('oneapi', model, [{ role: 'user', content: '停止测试' }], () => undefined,
    controller.signal, [], 'synthetic-key', undefined, '超高', options);
  const deadline = Date.now() + 5000;
  while (!bodies.length && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
  controller.abort();
  await assert.rejects(pending, /abort|cancel|停止|取消/i);
  assert.equal(bodies.length, 1);
});
