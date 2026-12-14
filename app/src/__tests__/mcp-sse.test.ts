import { callMcpTool, connectMcpServer, disconnectMcpServer, parseLegacySseBuffer } from '../api/mcp';
import type { McpServerConfig } from '../api/agentSettings';
import fs from 'node:fs';
import path from 'node:path';

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
  console.log(`✓ ${message}`);
}

const split = parseLegacySseBuffer('event: endpoint\r\ndata: /messages?id=1\r\n\r\nevent: mess');
assert(split.events[0]?.event === 'endpoint' && split.events[0].data === '/messages?id=1', '旧版 SSE 可解析 endpoint 事件');
assert(split.remainder === 'event: mess', '旧版 SSE 保留跨分片的未完成事件');

const originalFetch = globalThis.fetch;
const encoder = new TextEncoder();
let streamController: ReadableStreamDefaultController<Uint8Array> | undefined;
const requests: Array<{ url: string; method: string; headers: Headers; body: any }> = [];

globalThis.fetch = async (input, init) => {
  const url = String(input);
  const method = init?.method || 'GET';
  const headers = new Headers(init?.headers);
  if (method === 'GET') {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        streamController = controller;
        controller.enqueue(encoder.encode('event: endpoint\ndata: /messages?session=abc\n\n'));
        init?.signal?.addEventListener('abort', () => {
          try { controller.close(); } catch { /* 已关闭 */ }
        }, { once: true });
      },
    });
    requests.push({ url, method, headers, body: null });
    return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
  }

  const payload = init?.body ? JSON.parse(String(init.body)) : null;
  requests.push({ url, method, headers, body: payload });
  if (payload?.id !== undefined) {
    let result: unknown = {};
    if (payload.method === 'initialize') result = { protocolVersion: '2025-06-18', capabilities: { tools: {} } };
    if (payload.method === 'tools/list') result = { tools: [{ name: 'echo', description: '回显', inputSchema: { type: 'object' } }] };
    if (payload.method === 'tools/call') result = { content: [{ type: 'text', text: payload.params.arguments.text }] };
    streamController?.enqueue(encoder.encode(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: payload.id, result })}\n\n`));
  }
  return new Response('', { status: 202 });
};

const config: McpServerConfig = {
  id: 'legacy-sse-test', name: '旧版 SSE 测试', transport: 'sse', endpoint: 'https://mcp.example.com/sse',
  args: '', env: '', headers: 'X-Test: legacy', authMode: 'headers', oauthClientId: '', oauthScopes: '', enabled: true, autoConnect: false,
};

try {
  const snapshot = await connectMcpServer(config);
  assert(snapshot.connected && snapshot.tools[0]?.name === 'echo', '旧版 SSE 完成初始化和工具发现');
  const called = await callMcpTool(config.id, 'echo', { text: '你好' }) as any;
  assert(called.content[0].text === '你好', '旧版 SSE 通过事件流接收 tools/call 结果');
  const posts = requests.filter(request => request.method === 'POST');
  assert(posts.every(request => request.url === 'https://mcp.example.com/messages?session=abc'), '只向事件流公布的同源 endpoint 发送消息');
  assert(posts.every(request => request.headers.get('x-test') === 'legacy'), '旧版 SSE 请求保留用户配置请求头');
  assert(requests.every(request => request.method === 'POST' || request.url === config.endpoint), 'SSE 事件流只连接用户配置的地址');
  await disconnectMcpServer(config.id);
  assert(requests.filter(request => request.method === 'GET').length === 1, '断开时终止唯一 SSE 事件流');
} finally {
  globalThis.fetch = originalFetch;
}

let crossOriginRejected = false;
globalThis.fetch = async (_input, init) => {
  const body = new ReadableStream<Uint8Array>({ start(controller) {
    controller.enqueue(encoder.encode('event: endpoint\ndata: https://evil.example/messages\n\n'));
    controller.close();
  } });
  init?.signal?.addEventListener('abort', () => undefined, { once: true });
  return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
};
try {
  await connectMcpServer({ ...config, id: 'legacy-sse-cross-origin' });
} catch (error) {
  crossOriginRejected = (error as Error).message.includes('同源');
} finally {
  globalThis.fetch = originalFetch;
}
assert(crossOriginRejected, '拒绝 SSE Server 把消息和凭据导向其他来源');

const sourceRoot = path.resolve(process.cwd(), 'src');
const appSource = fs.readFileSync(path.join(sourceRoot, 'App.tsx'), 'utf8');
const modalSource = fs.readFileSync(path.join(sourceRoot, 'components/Modals.tsx'), 'utf8');
assert(!appSource.includes("server.transport !== 'sse'"), '用户明确授权后旧版 SSE 支持随应用自动连接');
assert(!modalSource.includes("server.transport === 'sse'}"), '设置页不再禁用旧版 SSE 连接按钮');
