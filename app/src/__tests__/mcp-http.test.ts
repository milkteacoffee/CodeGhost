import { callMcpTool, connectMcpServer, disconnectMcpServer, McpCallOutcomeUnknownError, parseRemoteMcpResponse, validateRemoteMcpUrl } from '../api/mcp';
import type { McpServerConfig } from '../api/agentSettings';

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
  console.log(`✓ ${message}`);
}

assert(validateRemoteMcpUrl('https://mcp.example.com/rpc') === 'https://mcp.example.com/rpc', '远程 MCP 接受 HTTPS');
assert(validateRemoteMcpUrl('http://127.0.0.1:8787/mcp').startsWith('http://127.0.0.1:8787/'), '本机 MCP 允许 HTTP');
try {
  validateRemoteMcpUrl('http://mcp.example.com/rpc');
  throw new Error('未拒绝明文远程地址');
} catch (error) {
  assert((error as Error).message.includes('HTTPS'), '远程 MCP 拒绝明文 HTTP');
}
try {
  validateRemoteMcpUrl('https://user:secret@mcp.example.com/rpc');
  throw new Error('未拒绝 URL 内嵌凭据');
} catch (error) {
  assert((error as Error).message.includes('不允许内嵌'), '远程 MCP URL 拒绝内嵌凭据');
}

const sse = 'event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"ok":true}}\n\n';
assert(parseRemoteMcpResponse(sse, 'text/event-stream').result.ok === true, '解析 Streamable HTTP 的 SSE JSON-RPC 响应');

const originalFetch = globalThis.fetch;
const requests: Array<{ body: any; headers: Headers; method: string }> = [];
let initializeCount = 0;
let toolCallCount = 0;
let expireNextToolCall = false;
globalThis.fetch = async (_input, init) => {
  const body = init?.body ? JSON.parse(String(init.body)) : null;
  const headers = new Headers(init?.headers);
  requests.push({ body, headers, method: init?.method || 'GET' });
  if (init?.method === 'DELETE') return new Response('', { status: 204 });
  if (body.method === 'initialize') {
    initializeCount += 1;
    return Response.json({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} } } }, { headers: { 'Mcp-Session-Id': `session-${initializeCount}` } });
  }
  if (body.method === 'notifications/initialized') return new Response('', { status: 202 });
  if (body.method === 'tools/list') return Response.json({ jsonrpc: '2.0', id: body.id, result: { tools: [{ name: 'echo', description: 'Echo', inputSchema: { type: 'object' } }] } });
  toolCallCount += 1;
  if (expireNextToolCall) {
    expireNextToolCall = false;
    return new Response('', { status: 410 });
  }
  return Response.json({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: body.params.arguments.text }] } });
};

try {
  const config: McpServerConfig = { id: 'remote-test', name: 'Remote Test', transport: 'http', endpoint: 'https://mcp.example.com/rpc', args: '', env: '', headers: 'Authorization: Bearer test', authMode: 'headers', oauthClientId: '', oauthScopes: '', enabled: true, autoConnect: false };
  const snapshot = await connectMcpServer(config);
  assert(snapshot.connected && snapshot.tools[0]?.name === 'echo', 'Streamable HTTP 完成初始化和工具发现');
  const called = await callMcpTool('remote-test', 'echo', { text: 'hello' }) as any;
  assert(called.content[0].text === 'hello', 'Streamable HTTP 执行真实 tools/call');
  assert(requests.slice(1).every(request => request.headers.get('mcp-session-id') === 'session-1'), '初始化后所有请求携带 MCP Session ID');
  assert(requests[0].headers.get('authorization') === 'Bearer test', '远程 MCP 携带用户配置请求头');
  expireNextToolCall = true;
  try {
    await callMcpTool('remote-test', 'echo', { text: 'ambiguous' });
    throw new Error('会话失效后不应自动重放工具');
  } catch (error) {
    assert(error instanceof McpCallOutcomeUnknownError && error.cause instanceof Error, '重连成功仍返回结构化未知结果并保留原始错误');
    assert((error as Error).message.includes('连接已自动恢复'), '会话失效后自动重连并明确要求用户确认');
  }
  assert(initializeCount === 2, '断线后只创建一个新的 MCP 会话');
  assert(toolCallCount === 2, '有副作用的 tools/call 不会自动重放');
  const afterReconnect = await callMcpTool('remote-test', 'echo', { text: 'after reconnect' }) as any;
  assert(afterReconnect.content[0].text === 'after reconnect', '重连后的下一次工具调用可正常执行');
  assert(requests.at(-1)?.headers.get('mcp-session-id') === 'session-2', '重连后使用新的 MCP Session ID');
  const cancelled = new AbortController();
  const fixtureFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    if (body?.method === 'tools/call') { toolCallCount++; cancelled.abort(); throw new DOMException('fixture cancel', 'AbortError'); }
    return fixtureFetch(input, init);
  };
  const beforeCancelInitializations = initializeCount;
  const cancelledFailure = await callMcpTool('remote-test', 'echo', {}, cancelled.signal).catch(error => error);
  assert(cancelledFailure instanceof McpCallOutcomeUnknownError, '取消在途 MCP 保留结构化未知结果');
  assert(initializeCount === beforeCancelInitializations, '用户取消后不再初始化连接或启动服务');
  globalThis.fetch = fixtureFetch;
  await disconnectMcpServer('remote-test');
  assert(requests.at(-1)?.method === 'DELETE', '断开远程 MCP 时终止服务端会话');
} finally {
  globalThis.fetch = originalFetch;
}

// 重连耗尽也不能把已发出的调用降成普通失败或再次发送。
const reconnectTimer = globalThis.setTimeout;
let reconnectInitializations = 0;
let failedCalls = 0;
try {
  globalThis.setTimeout = ((handler: (...args: any[]) => void, delay?: number, ...rest: any[]) =>
    reconnectTimer(handler, delay === 250 || delay === 750 ? 0 : delay, ...rest)) as typeof setTimeout;
  globalThis.fetch = async (_input, init) => {
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    if (body?.method === 'initialize') {
      reconnectInitializations++;
      if (reconnectInitializations > 1) throw new TypeError('fixture reconnect unavailable');
      return Response.json({ jsonrpc: '2.0', id: body.id, result: { capabilities: { tools: {} } } });
    }
    if (body?.method === 'notifications/initialized') return new Response('', { status: 202 });
    if (body?.method === 'tools/list') return Response.json({ jsonrpc: '2.0', id: body.id, result: { tools: [] } });
    failedCalls++;
    throw new TypeError('fixture response lost');
  };
  await connectMcpServer({ id: 'reconnect-failure', name: 'Reconnect Failure', transport: 'http',
    endpoint: 'https://mcp.example.com/rpc', args: '', env: '', headers: '', authMode: 'headers',
    oauthClientId: '', oauthScopes: '', enabled: true, autoConnect: false });
  const failure = await callMcpTool('reconnect-failure', 'publish', {}).then(
    () => { throw new Error('重连失败不能返回成功'); }, (error: unknown) => error);
  assert(failure instanceof McpCallOutcomeUnknownError && failure.cause instanceof TypeError, '重连失败保留结构化未知结果和原始调用错误');
  assert(failedCalls === 1 && reconnectInitializations === 4, '重连仅重试连接三次，原始发布调用只发出一次');
} finally {
  globalThis.setTimeout = reconnectTimer;
  globalThis.fetch = originalFetch;
}

// ── MCP 超时诊断：受控定时器，不真实等待 30 秒 ─────────────────────
// 旧实现到点调用 controller.abort() 不带 reason，忽略 reason 的传输层会返回裸 AbortError，
// 上层因此把它当成「用户取消」。这里断言超时始终以 MCP_TIMEOUT 呈现，并保留 cause。
const realSetTimeout = globalThis.setTimeout;
const MCP_TIMEOUT_MS = 30_000;
const mcpConfig: McpServerConfig = { id: 'timeout-test', name: 'Timeout Test', transport: 'http', endpoint: 'https://mcp.example.com/rpc', args: '', env: '', headers: '', authMode: 'headers', oauthClientId: '', oauthScopes: '', enabled: true, autoConnect: false };
// 把 30 秒的 MCP 超时定时器压缩成立即触发；其余延时保持原样。
globalThis.setTimeout = ((handler: (...args: any[]) => void, delay?: number, ...rest: any[]) =>
  realSetTimeout(handler, delay === MCP_TIMEOUT_MS ? 0 : delay, ...rest)) as typeof setTimeout;
try {
  globalThis.fetch = async (_input, init) => {
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    if (body?.method === 'initialize') {
      return Response.json({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} } } });
    }
    if (body?.method === 'notifications/initialized') return new Response('', { status: 202 });
    if (body?.method === 'tools/list') {
      return Response.json({ jsonrpc: '2.0', id: body.id, result: { tools: [{ name: 'hang', description: 'Hang', inputSchema: { type: 'object' } }] } });
    }
    throw new Error(`Unexpected request during connect: ${String(body?.method)}`);
  };
  await connectMcpServer(mcpConfig);

  for (const ignoreReason of [true, false]) {
    const label = ignoreReason ? '忽略 reason 的传输层' : '透传 reason 的传输层';
    globalThis.fetch = (_input, init) => new Promise<Response>((_resolve, reject) => {
      // 服务端不返回任何响应，只有 abort 才会 settle。
      init?.signal?.addEventListener('abort', () => reject(ignoreReason
        ? new DOMException('Aborted', 'AbortError')
        : (init.signal as AbortSignal).reason));
    });
    const started = Date.now();
    const failure = await callMcpTool('timeout-test', 'hang', {}).then(
      () => { throw new Error('超时后不应返回成功'); },
      (error: Error & { cause?: unknown }) => error,
    );
    assert(failure.message.startsWith('MCP_TIMEOUT:'), `${label}：超时以 MCP_TIMEOUT 呈现而不是裸 AbortError`);
    assert(failure.name !== 'AbortError', `${label}：超时不被误判成用户取消`);
    if (ignoreReason) assert(failure.cause !== undefined, `${label}：超时保留被替换掉的传输层原始错误作为 cause`);
    assert(Date.now() - started < 5_000, `${label}：受控定时器未真实等待 30 秒`);
  }
} finally {
  globalThis.setTimeout = realSetTimeout;
  globalThis.fetch = originalFetch;
}
