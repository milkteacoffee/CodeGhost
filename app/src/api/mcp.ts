import { invoke } from '@tauri-apps/api/core';
import { invokeNativeOperation } from './nativeOperation';
import { mcpFetch } from './mcpTransport';
import { settleMcpTask } from './mcpTasks';
import type { McpServerConfig } from './agentSettings';
import { loadMcpHeaders } from './mcpSecrets';
import { recordMcpAuditEntry, type McpAuditOutcome } from './mcpAudit';
import { validMcpOAuthCredential } from './mcpOAuth';

export interface McpToolInfo {
  server_id: string;
  server_name: string;
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}

export interface McpServerSnapshot {
  server_id: string;
  name: string;
  pid: number;
  connected: boolean;
  tools: McpToolInfo[];
  capabilities: McpCapabilities;
}

/** Server 声明的能力。未声明的一律为 false，客户端不做试错推断。 */
export interface McpCapabilities {
  tools: boolean;
  resources: boolean;
  prompts: boolean;
}

export interface McpResourceInfo {
  server_id: string;
  server_name: string;
  uri: string;
  name: string;
  description: string;
  mime_type: string | null;
}

export interface McpPromptInfo {
  server_id: string;
  server_name: string;
  name: string;
  description: string;
  arguments: string[];
}

export interface McpResourceContent {
  uri: string;
  mime_type: string | null;
  text: string | null;
  blob_base64: string | null;
}

export interface McpPromptMessage {
  role: string;
  text: string;
}

const EMPTY_CAPABILITIES: McpCapabilities = { tools: false, resources: false, prompts: false };

interface RemoteMcpServer {
  stateless?: boolean;
  experimentalTasks?: boolean;
  tasksSupported?: boolean;
  id: string;
  name: string;
  transport: 'http' | 'sse';
  url: string;
  messageUrl: string;
  headers: Record<string, string>;
  accessToken: string;
  sessionId: string;
  nextId: number;
  tools: McpToolInfo[];
  capabilities: McpCapabilities;
  streamAbort?: AbortController;
  pending: Map<number, { resolve: (value: any) => void; reject: (error: Error) => void; timeout: ReturnType<typeof setTimeout> }>;
}

interface McpRuntimeConfig {
  server: McpServerConfig;
  cwd?: string;
}

const remoteServers = new Map<string, RemoteMcpServer>();
const runtimeConfigs = new Map<string, McpRuntimeConfig>();
const reconnectingServers = new Map<string, Promise<McpServerSnapshot>>();
const PROTOCOL_VERSION = '2025-06-18';
const REMOTE_TIMEOUT_MS = 30_000;
const MAX_SSE_BUFFER_CHARS = 4 * 1024 * 1024;
const RECONNECT_DELAYS_MS = [0, 250, 750] as const;

export function parseLines(value: string, separator: '=' | ':'): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [lineIndex, raw] of value.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line) continue;
    const index = line.indexOf(separator);
    if (index <= 0) throw new Error(`第 ${lineIndex + 1} 行格式无效`);
    const key = line.slice(0, index).trim();
    const item = line.slice(index + 1).trim();
    if (!/^[A-Za-z0-9_-]+$/.test(key) || !item) throw new Error(`第 ${lineIndex + 1} 行格式无效`);
    result[key] = item;
  }
  return result;
}

export function validateRemoteMcpUrl(value: string): string {
  const normalized = value.trim();
  if (!normalized || normalized.length > 2_048) throw new Error('远程 MCP URL 不能为空或超过 2048 字符');
  const url = new URL(normalized);
  const local = ['localhost', '127.0.0.1', '[::1]', '::1'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) {
    throw new Error('远程 MCP 必须使用 HTTPS；本机 localhost 可使用 HTTP');
  }
  if (url.username || url.password) throw new Error('远程 MCP URL 不允许内嵌用户名或密码，请改用请求头或 OAuth');
  url.hash = '';
  return url.toString();
}

export function splitArgs(value: string): string[] {
  const result: string[] = [];
  const pattern = /"([^"\\]*(?:\\.[^"\\]*)*)"|'([^']*)'|(\S+)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(value))) result.push((match[1] ?? match[2] ?? match[3]).replace(/\\"/g, '"'));
  return result;
}

export async function connectMcpServer(server: McpServerConfig, cwd?: string): Promise<McpServerSnapshot> {
  const snapshot = server.transport === 'stdio'
    ? await connectLocalMcpServer(server, cwd)
    : await connectRemoteMcpServer(server);
  runtimeConfigs.set(server.id, { server: { ...server }, cwd });
  return snapshot;
}

async function connectLocalMcpServer(server: McpServerConfig, cwd?: string): Promise<McpServerSnapshot> {
  if (!server.endpoint.trim()) throw new Error('请填写 MCP 启动程序');
  return invoke<McpServerSnapshot>('mcp_connect', {
    request: {
      server_id: server.id,
      name: server.name || server.id,
      command: server.endpoint.trim(),
      args: splitArgs(server.args),
      env: parseLines(server.env, '='),
      cwd: cwd || null,
    },
  });
}

export async function listMcpTools(): Promise<McpToolInfo[]> {
  const local = await invoke<McpToolInfo[]>('mcp_list_tools');
  return [...local, ...Array.from(remoteServers.values()).flatMap(server => server.tools)];
}

export async function listMcpServers(): Promise<McpServerSnapshot[]> {
  const local = await invoke<McpServerSnapshot[]>('mcp_list_servers');
  const remote = Array.from(remoteServers.values()).map(server => ({
    server_id: server.id, name: server.name, pid: 0, connected: true, tools: server.tools, capabilities: server.capabilities,
  }));
  return [...local, ...remote];
}

/**
 * 解析 Server 声明的能力。
 * 缺失、null 或 false 一律视为不支持——客户端不靠"试调用看是否报错"来推断能力，
 * 那样会对不支持的 Server 产生无意义往返，并把协议错误混进正常结果。
 */
export function parseMcpCapabilities(value: unknown): McpCapabilities {
  if (!value || typeof value !== 'object') return { ...EMPTY_CAPABILITIES };
  const source = value as Record<string, unknown>;
  const enabled = (key: string) => {
    const item = source[key];
    return item !== null && item !== undefined && item !== false;
  };
  return { tools: enabled('tools'), resources: enabled('resources'), prompts: enabled('prompts') };
}

/** 列举 MCP 资源。只对声明了 resources 能力的 Server 发起请求。 */
export async function listMcpResources(): Promise<McpResourceInfo[]> {
  const remote = Array.from(remoteServers.values()).filter(server => server.capabilities.resources);
  const remoteResults = await Promise.all(remote.map(async server => {
    try {
      const result = await remoteRpc(server, 'resources/list', {}) as { resources?: Array<Record<string, unknown>> };
      return (result?.resources ?? []).map(item => ({
        server_id: server.id,
        server_name: server.name,
        uri: String(item.uri ?? ''),
        name: String(item.name ?? item.uri ?? ''),
        description: String(item.description ?? ''),
        mime_type: item.mimeType == null ? null : String(item.mimeType),
      })).filter(item => item.uri);
    } catch {
      // 单个 Server 失败不应让整个列举失败：如实跳过，由调用方决定是否提示。
      return [];
    }
  }));
  const local = await invoke<McpResourceInfo[]>('mcp_list_resources').catch(() => [] as McpResourceInfo[]);
  return [...local, ...remoteResults.flat()];
}

/** 读取一个 MCP 资源的完整内容。 */
export async function readMcpResource(serverId: string, uri: string): Promise<McpResourceContent> {
  if (!serverId.trim()) throw new Error('缺少 MCP Server ID');
  if (!uri.trim()) throw new Error('MCP 资源 URI 不能为空');
  const remote = remoteServers.get(serverId);
  if (remote) {
    if (!remote.capabilities.resources) throw new Error('该 MCP Server 未声明 resources 能力');
    const result = await remoteRpc(remote, 'resources/read', { uri }) as { contents?: Array<Record<string, unknown>> };
    const first = result?.contents?.[0];
    if (!first) throw new Error('MCP resources/read 未返回任何内容');
    return {
      uri: String(first.uri ?? uri),
      mime_type: first.mimeType == null ? null : String(first.mimeType),
      text: first.text == null ? null : String(first.text),
      blob_base64: first.blob == null ? null : String(first.blob),
    };
  }
  return invoke<McpResourceContent>('mcp_read_resource', { serverId, uri });
}

/** 列举 MCP 提示词模板。只对声明了 prompts 能力的 Server 发起请求。 */
export async function listMcpPrompts(): Promise<McpPromptInfo[]> {
  const remote = Array.from(remoteServers.values()).filter(server => server.capabilities.prompts);
  const remoteResults = await Promise.all(remote.map(async server => {
    try {
      const result = await remoteRpc(server, 'prompts/list', {}) as { prompts?: Array<Record<string, unknown>> };
      return (result?.prompts ?? []).map(item => ({
        server_id: server.id,
        server_name: server.name,
        name: String(item.name ?? ''),
        description: String(item.description ?? ''),
        arguments: Array.isArray(item.arguments)
          ? item.arguments.map((entry: unknown) => String((entry as { name?: string })?.name ?? '')).filter(Boolean)
          : [],
      })).filter(item => item.name);
    } catch {
      return [];
    }
  }));
  const local = await invoke<McpPromptInfo[]>('mcp_list_prompts').catch(() => [] as McpPromptInfo[]);
  return [...local, ...remoteResults.flat()];
}

/** 展开一个 MCP 提示词模板，返回可直接注入对话的消息。 */
export async function getMcpPrompt(
  serverId: string,
  promptName: string,
  promptArguments?: Record<string, string>,
): Promise<McpPromptMessage[]> {
  if (!serverId.trim()) throw new Error('缺少 MCP Server ID');
  if (!promptName.trim()) throw new Error('MCP 提示词名不能为空');
  const remote = remoteServers.get(serverId);
  if (remote) {
    if (!remote.capabilities.prompts) throw new Error('该 MCP Server 未声明 prompts 能力');
    const params: Record<string, unknown> = { name: promptName };
    if (promptArguments && Object.keys(promptArguments).length) params.arguments = promptArguments;
    const result = await remoteRpc(remote, 'prompts/get', params) as { messages?: Array<Record<string, unknown>> };
    return flattenPromptMessages(result?.messages ?? []);
  }
  return invoke<McpPromptMessage[]>('mcp_get_prompt', { serverId, promptName, arguments: promptArguments ?? null });
}

/** 把 prompts/get 的消息展平成纯文本结构，与 Rust 侧解析规则保持一致。 */
function flattenPromptMessages(messages: Array<Record<string, unknown>>): McpPromptMessage[] {
  const parsed = messages.map(item => {
    const role = String(item.role ?? 'user');
    const content = item.content;
    const text = typeof content === 'string'
      ? content
      : String((content as { text?: string } | undefined)?.text ?? '');
    return { role, text };
  }).filter(item => item.text.trim());
  if (!parsed.length) throw new Error('MCP prompts/get 未返回可用消息');
  return parsed;
}

/** 重连结果无法确认先前发出的工具调用是否已在服务端完成。 */
export class McpCallOutcomeUnknownError extends Error {
  override readonly name = 'McpCallOutcomeUnknownError';
}

/** 保存配置与实际连接必须一致，防止名单授权落到旧连接或已变更的服务。 */
export function mcpConnectionMatches(server: McpServerConfig): boolean {
  const connected = runtimeConfigs.get(server.id)?.server;
  if (!connected || remoteServers.has(server.id) !== (server.transport !== 'stdio')) return false;
  return (['endpoint', 'transport', 'args', 'env', 'headers', 'authMode', 'oauthClientId', 'oauthScopes', 'stateless', 'experimentalTasks'] as const)
    .every(key => connected[key] === server[key]);
}

export interface McpCallIntent {
  ticket?: string;
  remote?: RemoteMcpServer;
}

export async function discardMcpCall(intent: McpCallIntent): Promise<void> {
  if (intent.ticket) await invoke('mcp_discard_call', { ticket: intent.ticket }).catch(() => undefined);
}

export async function prepareMcpCall(serverId: string, toolName: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<McpCallIntent> {
  signal?.throwIfAborted();
  const remote = remoteServers.get(serverId);
  if (remote) return { remote };
  const ticket = await invoke<string>('mcp_prepare_call', { serverId, toolName, arguments: args });
  if (typeof ticket !== 'string' || !/^[a-f0-9]{64}$/.test(ticket)) throw new Error('MCP 调用凭据无效，尚未发送');
  if (signal?.aborted) {
    await discardMcpCall({ ticket });
    signal.throwIfAborted();
  }
  return { ticket };
}

export async function callMcpTool(serverId: string, toolName: string, args: Record<string, unknown>, signal?: AbortSignal,
  prepared?: McpCallIntent): Promise<unknown> {
  signal?.throwIfAborted();
  const startedAt = Date.now();
  const audit = (outcome: McpAuditOutcome, detail: string) => recordMcpAuditEntry({
    serverId,
    serverName: runtimeConfigs.get(serverId)?.server.name || remoteServers.get(serverId)?.name || serverId,
    toolName,
    durationMs: Date.now() - startedAt,
    outcome,
    detail,
  });
  let owned: McpCallIntent | undefined;
  try {
    const intent = prepared ?? (owned = await prepareMcpCall(serverId, toolName, args, signal));
    signal?.throwIfAborted();
    const remote = remoteServers.get(serverId);
    if (remote !== intent.remote) throw new Error('MCP 连接已变化，尚未发送，请重新确认');
    let result = remote
      ? await remoteRpc(remote, 'tools/call', { name: toolName, arguments: args }, signal)
      : await invokeNativeOperation('mcp_call_tool', { serverId, toolName, arguments: args, ticket: intent.ticket }, signal);
    if (result && typeof result==='object' && (result as any).resultType==='task') {
      if(!remote?.stateless||!remote.experimentalTasks||!remote.tasksSupported)throw Error('MCP服务返回了未协商的任务扩展；未将其作为完成结果');
      result=await settleMcpTask(result,(method,params,taskSignal)=>remoteRpc(remote,method,params,taskSignal),signal);
    }
    const toolFailed = result !== null && typeof result === 'object'
      && 'isError' in result && result.isError === true;
    audit(toolFailed ? 'failed' : 'succeeded', toolFailed ? '服务返回工具错误' : '调用完成');
    return result;
  } catch (error) {
    if (signal?.aborted) {
      audit('failed', '调用已取消，保留未知结果，未重连或重放');
      throw new McpCallOutcomeUnknownError('MCP 调用已取消，服务端结果待核对；未自动重连或重放', { cause: error });
    }
    if (!isRecoverableMcpError(error) || !runtimeConfigs.has(serverId)) {
      audit('failed', error instanceof Error && error.message.startsWith('MCP 返回错误') ? '服务返回工具错误' : '调用失败');
      throw error;
    }
    try {
      await reconnectMcpServer(serverId);
    } catch (reconnectError) {
      audit('failed', '连接中断，自动重连失败');
      const reason = reconnectError instanceof Error ? reconnectError.message : String(reconnectError);
      throw new McpCallOutcomeUnknownError(`MCP 连接中断且自动重连失败：${reason}`, { cause: error });
    }
    // tools/call 可能已经在服务端产生副作用。连接恢复后不自动重放，避免重复写入或发布。
    audit('recovered', '连接已恢复，未自动重放工具');
    throw new McpCallOutcomeUnknownError('MCP 连接已自动恢复；为避免重复执行有副作用的工具，本次调用未重试，请确认状态后重新运行', { cause: error });
  } finally {
    if (owned) await discardMcpCall(owned);
  }
}

export function isRecoverableMcpError(error: unknown): boolean {
  const name = error instanceof Error ? error.name : '';
  const message = error instanceof Error ? error.message : String(error);
  if (name === 'AbortError' || error instanceof TypeError) return true;
  return /MCP HTTP_(?:408|409|410|425|429|5\d\d)|MCP Server (?:已退出|在响应前退出)|MCP SSE (?:事件流已断开|连接失败|响应超时)|(?:写入|刷新|读取) MCP|MCP Server 尚未连接|network|fetch failed/i.test(message);
}

export async function reconnectMcpServer(serverId: string): Promise<McpServerSnapshot> {
  const active = reconnectingServers.get(serverId);
  if (active) return active;
  const config = runtimeConfigs.get(serverId);
  if (!config) throw new Error('没有可用于重连的 MCP 配置，请在设置中重新连接');

  const reconnect = (async () => {
    let lastError: unknown;
    for (const delay of RECONNECT_DELAYS_MS) {
      if (delay) await new Promise(resolve => setTimeout(resolve, delay));
      try {
        const previous = remoteServers.get(serverId);
        previous?.streamAbort?.abort();
        if (previous) rejectLegacyPending(previous, new Error('MCP SSE 正在重新连接'));
        remoteServers.delete(serverId);
        return await connectMcpServer(config.server, config.cwd);
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError || '未知错误'));
  })();
  reconnectingServers.set(serverId, reconnect);
  try {
    return await reconnect;
  } finally {
    reconnectingServers.delete(serverId);
  }
}

export async function disconnectMcpServer(serverId: string): Promise<void> {
  runtimeConfigs.delete(serverId);
  reconnectingServers.delete(serverId);
  const remote = remoteServers.get(serverId);
  if (remote) {
    remoteServers.delete(serverId);
    remote.streamAbort?.abort();
    rejectLegacyPending(remote, new Error('MCP SSE 已由用户断开'));
    if (remote.transport === 'http' && remote.sessionId) {
      await requestWithTimeout(remote.url, { method: 'DELETE', headers: remoteHeaders(remote) }).catch(() => undefined);
    }
    return;
  }
  return invoke('mcp_disconnect', { serverId });
}

async function connectRemoteMcpServer(config: McpServerConfig): Promise<McpServerSnapshot> {
  if (!config.endpoint.trim()) throw new Error(`请填写 ${config.transport === 'sse' ? 'SSE' : 'Streamable HTTP'} MCP URL`);
  const id = config.id.trim();
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw new Error('MCP Server ID 无效');
  const customHeaders = parseLines(config.headers || await loadMcpHeaders(id), ':');
  for (const key of Object.keys(customHeaders)) {
    if (['host', 'content-length', 'mcp-session-id'].includes(key.toLowerCase())) throw new Error(`不允许自定义请求头：${key}`);
  }
  const remote: RemoteMcpServer = {
    stateless: config.transport==='http' && config.stateless===true,
    experimentalTasks: config.experimentalTasks===true,
    id,
    name: config.name.trim() || id,
    transport: config.transport === 'sse' ? 'sse' : 'http',
    url: validateRemoteMcpUrl(config.endpoint),
    messageUrl: '',
    headers: customHeaders,
    accessToken: '',
    sessionId: '',
    nextId: 1,
    tools: [],
    capabilities: EMPTY_CAPABILITIES,
    pending: new Map(),
  };
  if (config.authMode === 'oauth') {
    const credential = await validMcpOAuthCredential(id);
    if (!credential) throw new Error('此 MCP Server 尚未完成 OAuth 授权，或授权已过期，请重新授权');
    remote.accessToken = credential.accessToken;
  }
  try {
    if (remote.transport === 'sse') await openLegacySse(remote);
    // 与 Rust 侧保持一致：声明 roots 能力，不开放 sampling（避免把用户模型额度借给 Server）。
    const initialized = remote.stateless ? await remoteRpc(remote,'server/discover',{}) : await remoteRpc(remote, 'initialize', {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: { roots: { listChanged: true } },
      clientInfo: { name: 'CodeGhost', version: '0.1.0' },
    });
    if (!initialized || typeof initialized !== 'object') throw new Error('MCP initialize 返回格式无效');
    if(remote.stateless && !Array.isArray((initialized as any).supportedVersions))throw Error('MCP无状态服务未声明支持版本');
    if(remote.stateless && !(initialized as any).supportedVersions.includes('2026-07-28'))throw Error('MCP服务不支持2026-07-28无状态版本；请显式选择兼容模式');
    remote.tasksSupported=Boolean((initialized as any).capabilities?.extensions?.['io.modelcontextprotocol/tasks']);
    remote.capabilities = parseMcpCapabilities((initialized as { capabilities?: unknown }).capabilities);
    if(!remote.stateless)await remoteNotification(remote, 'notifications/initialized', {});
    // 未声明 tools 的 Server 也尝试一次：这是本客户端的核心用途，
    // 失败时按"无工具"处理而不是判定连接失败。
    let listed: { tools?: Array<{ name?: string; description?: string; inputSchema?: Record<string, unknown> }> } = {};
    try {
      listed = await remoteRpc(remote, 'tools/list', {}) as typeof listed;
    } catch (error) {
      if (remote.capabilities.tools) throw error;
    }
    remote.tools = Array.isArray(listed?.tools)
      ? listed.tools.filter(tool => typeof tool.name === 'string' && tool.name.trim()).map(tool => ({
        server_id: id,
        server_name: remote.name,
        name: tool.name!.trim(),
        description: tool.description || 'MCP 工具',
        input_schema: tool.inputSchema || { type: 'object', properties: {} },
      }))
      : [];
    remoteServers.set(id, remote);
    return { server_id: id, name: remote.name, pid: 0, connected: true, tools: remote.tools, capabilities: remote.capabilities };
  } catch (error) {
    remote.streamAbort?.abort();
    rejectLegacyPending(remote, error instanceof Error ? error : new Error(String(error)));
    throw error;
  }
}

async function remoteRpc(server: RemoteMcpServer, method: string, params: unknown, signal?:AbortSignal): Promise<unknown> {
  if(server.stateless) params={...(params as object),_meta:{
    'io.modelcontextprotocol/protocolVersion':'2026-07-28',
    'io.modelcontextprotocol/clientInfo':{name:'CodeGhost',version:'0.0.5.0'},
    'io.modelcontextprotocol/clientCapabilities':{...(server.experimentalTasks?{extensions:{'io.modelcontextprotocol/tasks':{}}}:{})},
  }};
  const id = server.nextId++;
  const response = server.transport === 'sse'
    ? await legacySseRequest(server, { jsonrpc: '2.0', id, method, params }, id)
    : await remoteRequest(server, { jsonrpc: '2.0', id, method, params },false,signal);
  if (response?.id !== id) throw new Error('MCP 响应 ID 不匹配');
  if (response.error) throw new Error(`MCP 返回错误：${JSON.stringify(response.error)}`);
  if (!('result' in response)) throw new Error('MCP 响应缺少 result');
  return response.result;
}

async function remoteNotification(server: RemoteMcpServer, method: string, params: unknown): Promise<void> {
  const payload = { jsonrpc: '2.0', method, params };
  if (server.transport === 'sse') await legacySseRequest(server, payload);
  else await remoteRequest(server, payload, true);
}

interface ParsedSseEvent { event: string; data: string }

export function parseLegacySseBuffer(buffer: string): { events: ParsedSseEvent[]; remainder: string } {
  const normalized = buffer.replace(/\r\n/g, '\n');
  const blocks = normalized.split('\n\n');
  const remainder = blocks.pop() ?? '';
  const events = blocks.map(block => {
    let event = 'message';
    const data: string[] = [];
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim() || 'message';
      else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
    }
    return { event, data: data.join('\n') };
  }).filter(item => item.data);
  return { events, remainder };
}

async function openLegacySse(server: RemoteMcpServer): Promise<void> {
  const controller = new AbortController();
  server.streamAbort = controller;
  const request = mcpFetch;
  let response: Response;
  try {
    response = await request(server.url, {
      method: 'GET',
      headers: legacyHeaders(server, false),
      redirect: 'error',
      signal: controller.signal,
    });
  } catch (error) {
    throw new Error(`MCP SSE 连接失败：${error instanceof Error ? error.message : String(error)}`);
  }
  if (!response.ok) throw new Error(`MCP HTTP_${response.status}`);
  if (!(response.headers.get('content-type') || '').toLowerCase().includes('text/event-stream')) {
    throw new Error('MCP SSE 服务未返回 text/event-stream');
  }
  if (!response.body) throw new Error('MCP SSE 响应缺少事件流');

  let resolveEndpoint!: (value: string) => void;
  let rejectEndpoint!: (error: Error) => void;
  const endpoint = new Promise<string>((resolve, reject) => {
    resolveEndpoint = resolve;
    rejectEndpoint = reject;
  });
  void consumeLegacySse(server, response.body, resolveEndpoint, rejectEndpoint);
  const endpointTimeout = setTimeout(() => rejectEndpoint(new Error('MCP SSE 响应超时：未收到 endpoint 事件')), REMOTE_TIMEOUT_MS);
  try {
    server.messageUrl = await endpoint;
  } finally {
    clearTimeout(endpointTimeout);
  }
}

async function consumeLegacySse(
  server: RemoteMcpServer,
  body: ReadableStream<Uint8Array>,
  resolveEndpoint: (value: string) => void,
  rejectEndpoint: (error: Error) => void,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let endpointReady = false;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      if (buffer.length > MAX_SSE_BUFFER_CHARS) throw new Error('MCP SSE 单条事件超过 4 MiB 限制');
      const parsed = parseLegacySseBuffer(buffer);
      buffer = parsed.remainder;
      for (const event of parsed.events) {
        if (event.event === 'endpoint' && !endpointReady) {
          const announced = validateRemoteMcpUrl(new URL(event.data.trim(), server.url).toString());
          if (new URL(announced).origin !== new URL(server.url).origin) {
            throw new Error('MCP SSE endpoint 必须与事件流同源');
          }
          endpointReady = true;
          resolveEndpoint(announced);
          continue;
        }
        if (event.event !== 'message') continue;
        let message: any;
        try { message = JSON.parse(event.data); } catch { continue; }
        const id = typeof message?.id === 'number' ? message.id : null;
        if (id === null) continue;
        const pending = server.pending.get(id);
        if (!pending) continue;
        server.pending.delete(id);
        clearTimeout(pending.timeout);
        pending.resolve(message);
      }
    }
    throw new Error('MCP SSE 事件流已断开');
  } catch (error) {
    const reason = error instanceof Error ? error : new Error(String(error));
    if (!endpointReady) rejectEndpoint(reason);
    rejectLegacyPending(server, reason);
  } finally {
    reader.releaseLock();
  }
}

async function legacySseRequest(server: RemoteMcpServer, payload: unknown, responseId?: number): Promise<any> {
  if (!server.messageUrl) throw new Error('MCP SSE 尚未收到消息端点');
  let responsePromise: Promise<any> | undefined;
  if (responseId !== undefined) {
    responsePromise = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        server.pending.delete(responseId);
        reject(new Error('MCP SSE 响应超时'));
      }, REMOTE_TIMEOUT_MS);
      server.pending.set(responseId, { resolve, reject, timeout });
    });
  }
  try {
    const response = await requestWithTimeout(server.messageUrl, {
      method: 'POST',
      headers: legacyHeaders(server, true),
      body: JSON.stringify(payload),
      redirect: 'error',
    });
    if (!response.ok) throw new Error(`MCP HTTP_${response.status}`);
    if (responseId === undefined) return {};
    return await responsePromise!;
  } catch (error) {
    if (responseId !== undefined) {
      const pending = server.pending.get(responseId);
      if (pending) {
        clearTimeout(pending.timeout);
        server.pending.delete(responseId);
      }
    }
    throw error;
  }
}

function rejectLegacyPending(server: RemoteMcpServer, error: Error): void {
  for (const pending of server.pending.values()) {
    clearTimeout(pending.timeout);
    pending.reject(error);
  }
  server.pending.clear();
}

function legacyHeaders(server: RemoteMcpServer, includeContentType: boolean): Record<string, string> {
  return {
    Accept: 'text/event-stream',
    ...(includeContentType ? { 'Content-Type': 'application/json' } : {}),
    ...server.headers,
    ...(server.accessToken ? { Authorization: `Bearer ${server.accessToken}` } : {}),
  };
}

async function remoteRequest(server: RemoteMcpServer, payload: unknown, notification = false, signal?:AbortSignal): Promise<any> {
  const response = await requestWithTimeout(server.url, {
    method: 'POST',
    headers: remoteHeaders(server),
    body: JSON.stringify(payload),
    signal,
  });
  const sessionId = response.headers.get('mcp-session-id');
  if (sessionId && !server.stateless) server.sessionId = sessionId;
  if (!response.ok) throw new Error(`MCP HTTP_${response.status}`);
  if (notification || response.status === 202 || response.status === 204) return {};
  const text = await response.text();
  if (!text.trim()) throw new Error('MCP 返回空响应');
  return parseRemoteMcpResponse(text, response.headers.get('content-type') || '');
}

function remoteHeaders(server: RemoteMcpServer): Record<string, string> {
  return {
    Accept: 'application/json, text/event-stream',
    'Content-Type': 'application/json',
    ...server.headers,
    ...(server.stateless?{'MCP-Protocol-Version':'2026-07-28'}:{}),
    ...(server.accessToken ? { Authorization: `Bearer ${server.accessToken}` } : {}),
    ...(server.sessionId ? { 'MCP-Session-Id': server.sessionId } : {}),
  };
}

export function parseRemoteMcpResponse(text: string, contentType: string): any {
  if (!contentType.toLowerCase().includes('text/event-stream')) return JSON.parse(text);
  const events = text.split(/\r?\n\r?\n/);
  for (const event of events) {
    const data = event.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()).join('\n');
    if (!data || data === '[DONE]') continue;
    const value = JSON.parse(data);
    if (value && typeof value === 'object') return value;
  }
  throw new Error('MCP SSE 响应缺少 JSON-RPC 数据');
}

/**
 * 单次 MCP HTTP 请求的超时包装。
 *
 * 到时必须给出可诊断的原因：旧实现调用 `controller.abort()` 不带 reason，多数传输层会把它
 * 变成裸 AbortError，最终被上层当成「用户取消」，整轮任务显示已中断且看不到 MCP 超时。
 * 这里显式 abort 一个 MCP_TIMEOUT 错误，并兼容忽略 reason 的传输层（按定时器状态兜底）。
 * 只包短请求：SSE 后台长连接由 openLegacySse 自己的 controller 管理，不经过这里。
 */
async function requestWithTimeout(input: string, init: RequestInit): Promise<Response> {
  const controller = new AbortController();
  let timeoutError: Error | undefined;
  const timeout = setTimeout(() => {
    timeoutError = new Error(`MCP_TIMEOUT: 请求超过 ${Math.round(REMOTE_TIMEOUT_MS / 1000)} 秒未返回，已中止本次 MCP 调用`);
    controller.abort(timeoutError);
  }, REMOTE_TIMEOUT_MS);
  try {
    const request = mcpFetch;
    return await request(input, { ...init, signal: init.signal ? AbortSignal.any([init.signal,controller.signal]) : controller.signal });
  } catch (error) {
    if (!timeoutError) throw error;
    throw error === timeoutError ? error : new Error(timeoutError.message, { cause: error });
  } finally {
    clearTimeout(timeout);
  }
}
