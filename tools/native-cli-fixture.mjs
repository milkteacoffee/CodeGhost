import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { FIXTURE_KEY } from './native-cli-acceptance.mjs';

const MODELS = ['cli-success', 'cli-read', 'cli-history', 'cli-incomplete', 'cli-failure', 'cli-review', 'cli-write', 'cli-approval', 'cli-scoped'];
const MAX_BODY_BYTES = 1024 * 1024;

async function requestBody(request) {
  let raw = '';
  for await (const chunk of request) {
    raw += chunk;
    assert.ok(Buffer.byteLength(raw) <= MAX_BODY_BYTES, '合成请求超过上限');
  }
  return JSON.parse(raw);
}

function toolCall(name, args, index = 0) {
  return { index, id: 'fixture-' + name + '-' + index, type: 'function',
    function: { name, arguments: JSON.stringify(args) } };
}

function responseDelta(body, marker) {
  const tools = body.messages.filter(message => message.role === 'tool');
  if (body.model === 'cli-history') {
    const current = tools.find(message => message.tool_call_id === 'history-current-read');
    if (!current) return { reasoning_content: 'CURRENT_NATIVE_REASONING', tool_calls: [{ ...toolCall('read_file', { path: 'sample.txt' }), id: 'history-current-read' }] };
    assert.ok(String(current.content).includes(marker));
    assert.ok(body.messages.some(message => message.reasoning_content === 'CURRENT_NATIVE_REASONING'));
    return { content: 'NATIVE_HISTORY_OK' };
  }
  if (body.model === 'cli-scoped') {
    const current = body.messages.slice(body.messages.findLastIndex(message => message.role === 'user'
      && String(message.content).includes('SCOPED_FIXTURE_REQUEST')));
    if (!current.some(message => message.role === 'tool')) {
      return { tool_calls: [toolCall('write_file', { path: 'scoped-one.txt', content: marker }),
        toolCall('write_file', { path: 'scoped-two.txt', content: marker }, 1)] };
    }
    return { content: 'NATIVE_SCOPED_OK' };
  }
  if (body.model === 'cli-read') {
    if (!tools.length) { return { tool_calls: [toolCall('read_file', { path: 'sample.txt' })] }; }
    assert.ok(tools.some(message => String(message.content).includes(marker)), '模型请求缺少真实文件读取结果');
    return { content: 'NATIVE_READ_OK' };
  }
  if (body.model === 'cli-incomplete') {
    return { tool_calls: [toolCall('read_file', { path: 'sample.txt' })] };
  }
  if (body.model === 'cli-write' && !tools.length) {
    return { tool_calls: [toolCall('write_file', { path: 'approved-one.txt', content: marker }),
      toolCall('write_file', { path: 'approved-two.txt', content: marker }, 1)] };
  }
  if (body.model === 'cli-approval' && !tools.length) {
    return { tool_calls: [toolCall('delete_file', { path: 'approval-one.txt' }),
      toolCall('delete_file', { path: 'approval-two.txt' }, 1)] };
  }
  return { content: body.model === 'cli-review' ? '未发现问题' : 'NATIVE_SUCCESS_OK' };
}

export async function startCliFixture(marker) {
  const requests = [];
  let failure;
  const server = createServer((request, response) => {
    const handle = async () => {
      assert.equal(request.method, 'POST');
      assert.equal(request.url, '/v1/chat/completions');
      assert.equal(request.headers.authorization, 'Bearer ' + FIXTURE_KEY);
      const body = await requestBody(request);
      assert.ok(MODELS.includes(body.model), '请求模型不在合成配置内');
      assert.equal(body.stream, true);
      assert.ok(requests.length < 60, '出现意外重试/请求循环');
      const record = { model: body.model, probe: body.max_tokens === 1,
        ...(body.reasoning_effort ? { reasoningEffort: body.reasoning_effort } : {}),
        toolResults: body.messages.filter(message => message.role === 'tool').length };
      requests.push({ ...record, ...(body.model === 'cli-history' ? { messages: body.messages } : {}) });
      if (body.model === 'cli-history' && body.messages.some(message => message.tool_call_id === 'fixture-read_file-0')) {
        response.writeHead(400, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: { message: 'tool calls and tool results do not match, please start a new conversation and retry' } }));
        return;
      }
      if (body.model === 'cli-failure') {
        response.writeHead(401, { 'Content-Type': 'application/json', Connection: 'close' });
        response.end('{"error":{"message":"fixture-upstream-sensitive"}}');
        return;
      }
      const delta = record.probe ? { content: 'OK' } : responseDelta(body, marker);
      response.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'close' });
      response.write('data: ' + JSON.stringify({ choices: [{ delta,
        finish_reason: delta.tool_calls ? 'tool_calls' : 'stop' }] }) + '\n\n');
      response.end('data: [DONE]\n\n');
    };
    handle().catch(error => {
      failure ??= error;
      if (!response.headersSent) { response.writeHead(500); }
      response.end('fixture assertion failed');
    });
  });
  server.requestTimeout = 10_000;
  server.headersTimeout = 10_000;
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  return { requests, baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1',
    assertHealthy() { if (failure) { throw failure; } },
    async close() { await new Promise(resolveClose => { server.close(resolveClose); server.closeAllConnections(); }); } };
}

export async function seedCliFixture(environment, identifier, baseUrl) {
  for (const directory of [environment.TEMP, environment.USERPROFILE, environment.APPDATA,
    environment.LOCALAPPDATA, environment.CODEGHOST_HOME]) { await mkdir(directory, { recursive: true }); }
  const data = join(environment.LOCALAPPDATA, identifier, 'persistent-kv');
  await mkdir(data, { recursive: true });
  const save = (key, value) => writeFile(join(data, key.replaceAll('.', '__') + '.json'), JSON.stringify(value));
  await save('codeghost.prefs.v1', { providerId: 'qwen', model: 'cli-success', modelSelectionExplicit: true });
  await save('codeghost.provider-config.v1', { providers: { qwen: { baseUrl, localAuth: true, protocol: 'openai', models: MODELS } },
    routing: { strategy: 'standard', failoverEnabled: false, providerOrder: ['qwen'], modelOrder: {} } });
  return { data, save };
}
