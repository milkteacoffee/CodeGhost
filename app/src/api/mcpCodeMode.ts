import type { ToolCall, ToolResult } from './tools';
import type { McpServerConfig } from './agentSettings';
import { verificationDigest } from './verificationIdentity';
import { getStopUnconfirmed, getStopFailureContext, getStopFollowupFailures } from './executionFailure';

type Expression = { kind: 'literal'; value: unknown } | { kind: 'reference'; name: string; path: string[] }
  | { kind: 'array'; items: Expression[] } | { kind: 'object'; entries: Array<[string, Expression]> };
interface Statement { name?: string; tool?: string; value: Expression }
const FORBIDDEN = new Set(['__proto__', 'prototype', 'constructor']);
const RESERVED = new Set('arguments eval globalThis window self process require import await return const let var this new function class yield for while if else throw try catch finally switch case default do in of instanceof delete typeof void null true false break continue debugger extends super export with'.split(' '));
const MAX_SCRIPT_CHARS = 16000;
const MAX_VALUE_CHARS = 64000;

/** 解释有效 JavaScript 的有限子集；不使用 eval、Function、宿主 JS 或共享全局对象。 */
class ScriptParser {
  private readonly tokens: string[];
  private readonly names = new Set<string>();
  private position = 0;
  constructor(script: string) {
    if (typeof script !== 'string' || !script.trim() || script.length > MAX_SCRIPT_CHARS) throw new Error('Code Mode 脚本需为 1–16000 字符');
    this.tokens = script.match(/"(?:[^"\\]|\\.)*"|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?|[A-Za-z_$][A-Za-z0-9_$]*|[^\s]/g) || [];
    if (this.tokens.length > 4096) throw new Error('Code Mode 脚本超过语法预算');
  }
  private take(expected?: string): string {
    const token = this.tokens[this.position++];
    if (token === undefined || expected !== undefined && token !== expected) throw new Error('Code Mode 语法不支持；仅允许 const、await tools.call 和最终 return');
    return token;
  }
  private key(mode: 'object' | 'dot' | 'index' = 'object'): string {
    const token = this.take();
    const quoted = token.startsWith('"'), identifier = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(token), index = /^(?:0|[1-9][0-9]*)$/.test(token);
    if (mode === 'dot' ? !identifier : mode === 'index' ? !quoted && !index : !quoted && !identifier && !index) throw new Error('Code Mode 属性语法无效');
    const key: unknown = token.startsWith('"') ? JSON.parse(token) : token;
    if (typeof key !== 'string' || FORBIDDEN.has(key)) throw new Error('Code Mode 禁止原型或构造器访问');
    return key;
  }
  private expression(depth = 0): Expression {
    if (depth > 24) throw new Error('Code Mode 表达式嵌套超过上限');
    const token = this.tokens[this.position];
    if (token === '[') return this.array(depth);
    if (token === '{') return this.object(depth);
    if (token && (token.startsWith('"') || /^(?:-?[0-9]|true$|false$|null$)/.test(token))) {
      const value: unknown = JSON.parse(this.take());
      if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('Code Mode 不接受无穷数');
      return { kind: 'literal', value };
    }
    const name = this.take();
    if (!this.names.has(name)) throw new Error('Code Mode 仅允许访问此前声明的变量');
    const path: string[] = [];
    while (['.', '['].includes(this.tokens[this.position])) {
      const bracket = this.take() === '[';
      path.push(this.key(bracket ? 'index' : 'dot'));
      if (bracket) this.take(']');
    }
    return { kind: 'reference', name, path };
  }
  private array(depth: number): Expression {
    this.take('[');
    const items: Expression[] = [];
    while (this.tokens[this.position] !== ']') {
      items.push(this.expression(depth + 1));
      if (this.tokens[this.position] !== ']') this.take(',');
    }
    this.take(']'); return { kind: 'array', items };
  }
  private object(depth: number): Expression {
    this.take('{');
    const entries: Array<[string, Expression]> = [];
    while (this.tokens[this.position] !== '}') {
      const key = this.key(); this.take(':'); entries.push([key, this.expression(depth + 1)]);
      if (this.tokens[this.position] !== '}') this.take(',');
    }
    this.take('}'); return { kind: 'object', entries };
  }
  parse(): Statement[] {
    const statements: Statement[] = [];
    while (this.position < this.tokens.length && statements.length < 64) {
      const keyword = this.take();
      if (keyword === 'return') {
        statements.push({ value: this.expression() }); this.take(';');
        if (this.position !== this.tokens.length) throw new Error('Code Mode return 必须是最后语句');
        return statements;
      }
      if (keyword !== 'const') throw new Error('Code Mode 不支持循环、导入、函数、赋值或宿主访问');
      const name = this.take();
      if (!/^[A-Za-z_$][A-Za-z0-9_$]{0,47}$/.test(name) || this.names.has(name) || FORBIDDEN.has(name) || RESERVED.has(name)) throw new Error('Code Mode 变量名无效或重复');
      this.take('=');
      let tool: string | undefined;
      if (this.tokens[this.position] === 'await') {
        for (const token of ['await', 'tools', '.', 'call', '(']) this.take(token);
        tool = JSON.parse(this.take()) as string;
        if (typeof tool !== 'string' || tool.length > 256) throw new Error('Code Mode 工具 ID 必须是已发现的字符串常量');
        this.take(',');
      }
      const value = this.expression();
      if (tool !== undefined) this.take(')');
      this.take(';'); this.names.add(name); statements.push({ name, tool, value });
    }
    throw new Error('Code Mode 必须在 64 条语句内以 return 表达式; 结束');
  }
}

function evaluate(expression: Expression, values: Map<string, unknown>): unknown {
  if (expression.kind === 'literal') return expression.value;
  if (expression.kind === 'array') return expression.items.map(item => evaluate(item, values));
  if (expression.kind === 'object') return Object.fromEntries(expression.entries.map(([key, value]) => [key, evaluate(value, values)]));
  let value = values.get(expression.name);
  for (const key of expression.path) {
    if (value === null || typeof value !== 'object' || !Object.hasOwn(value, key)) throw new Error('Code Mode 结果字段不存在');
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}

function boundedJson(value: unknown): unknown {
  let remaining = MAX_VALUE_CHARS;
  const inspect = (item: unknown, depth: number): void => {
    if (depth > 48 || remaining <= 0) throw new Error('Code Mode 数据超过大小或嵌套上限');
    if (item === null || ['string', 'number', 'boolean'].includes(typeof item)) {
      if (typeof item === 'number' && !Number.isFinite(item)) throw new Error('Code Mode 不接受非有限数');
      if (typeof item === 'string' && item.length > MAX_VALUE_CHARS) throw new Error('Code Mode 数据超过大小上限');
      remaining -= JSON.stringify(item).length; return;
    }
    if (typeof item !== 'object') throw new Error('Code Mode 仅接受 JSON 数据');
    const entries = Object.entries(item as Record<string, unknown>);
    if (entries.length > 4096) throw new Error('Code Mode 数据成员过多');
    remaining -= 2;
    for (const [key, entry] of entries) { remaining -= key.length + 4; inspect(entry, depth + 1); }
  };
  inspect(value, 0);
  const text = JSON.stringify(value);
  if (text === undefined || text.length > MAX_VALUE_CHARS) throw new Error('Code Mode 数据超过 64000 字符或不是 JSON');
  return JSON.parse(text);
}

/** 只读信任绑定准确连接配置；修改地址、启动命令、环境或认证方式后自动失效。 */
export function codeModeTrustIdentity(server: McpServerConfig): string {
  return verificationDigest(JSON.stringify([server.id, server.transport, server.endpoint, server.args, server.env,
    server.authMode, server.oauthClientId, server.oauthScopes, server.stateless === true, server.experimentalTasks === true]));
}

export function trustedCodeModeTool(server: McpServerConfig, id: string): boolean {
  return server.enabled && server.codeModeTrustDigest === codeModeTrustIdentity(server) && Array.isArray(server.codeModeReadOnlyTools)
    && server.codeModeReadOnlyTools.length <= 64 && server.codeModeReadOnlyTools.some(name => typeof name === 'string' && id === server.id + '/' + name);
}

export interface CodeModeContext {
  discovered: ReadonlySet<string>;
  trusted: (id: string) => boolean;
  invoke: (call: ToolCall, signal?: AbortSignal) => Promise<ToolResult>;
  signal?: AbortSignal;
  remaining: number;
}

/** 整段脚本先解析后执行；每次调用重新核对本轮发现、可信只读名单及预算。 */
export async function executeMcpCodeMode(script: string, context: CodeModeContext): Promise<ToolResult> {
  let completedCalls = 0;
  const controller = new AbortController();
  const cancel = () => controller.abort(context.signal?.reason);
  context.signal?.addEventListener('abort', cancel, { once: true });
  if (context.signal?.aborted) cancel();
  const timer = setTimeout(() => controller.abort(new Error('Code Mode 执行超时')), 30000);
  try {
    const statements = new ScriptParser(script).parse();
    const calls = statements.filter(item => item.tool !== undefined);
    if (calls.length > 16 || calls.length > context.remaining) throw new Error('Code Mode 超出本轮工具调用预算');
    for (const statement of calls) {
      if (!context.discovered.has(statement.tool!) || !context.trusted(statement.tool!)) throw new Error('Code Mode 工具未经本轮发现或未列入用户可信只读名单');
    }
    const values = new Map<string, unknown>();
    const deadline = Date.now() + 30000;
    for (const statement of statements) {
      controller.signal.throwIfAborted();
      if (Date.now() >= deadline) throw new Error('Code Mode 执行超时，未启动后续调用');
      let value = evaluate(statement.value, values);
      if (statement.tool !== undefined) {
        if (!context.trusted(statement.tool)) throw new Error('Code Mode 只读授权已撤销');
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Code Mode 工具参数必须是对象');
        const separator = statement.tool.indexOf('/');
        if (separator < 1) throw new Error('Code Mode 工具 ID 无效');
        context.remaining--;
        const outcome = await context.invoke({ name: 'mcp_call_tool', arguments: { server_id: statement.tool.slice(0, separator), tool_name: statement.tool.slice(separator + 1), arguments: value } }, controller.signal);
        completedCalls++;
        if (!outcome.success || outcome.result?.isError === true) return { ...outcome, success: false, changed: false,
          error: outcome.error || 'Code Mode 内部工具未成功，已停止后续调用', result: { completedCalls, remainingCalls: context.remaining } };
        value = outcome.result;
      }
      value = boundedJson(value);
      if (!statement.name) return { success: true, changed: false, result: { value, completedCalls, remainingCalls: context.remaining } };
      values.set(statement.name, value);
    }
    throw new Error('Code Mode 缺少返回结果');
  } catch (error) {
    const stopped = getStopUnconfirmed(error) ? error : controller.signal.reason;
    const stopFailure = getStopUnconfirmed(stopped);
    return { success: false, changed: false, error: error instanceof Error ? error.message : 'Code Mode 未完成',
      ...(stopFailure ? { stopFailure, stopContext: getStopFailureContext(stopped), stopFollowupFailures: getStopFollowupFailures(stopped) } : {}),
      result: { completedCalls, remainingCalls: context.remaining } };
  } finally {
    clearTimeout(timer); context.signal?.removeEventListener('abort', cancel);
  }
}

export function discoverCodeModeTools(call: ToolCall, result: ToolResult, discovered: Set<string>): void {
  if (!result.success || !['mcp_list_tools', 'mcp_search_tools'].includes(call.name)) return;
  const tools: unknown = Array.isArray(result.result) ? result.result : result.result?.progressive === false ? result.result.tools : [];
  if (!Array.isArray(tools)) return;
  for (const tool of tools) {
    if (typeof tool?.server_id === 'string' && typeof tool?.name === 'string' && discovered.size < 256) discovered.add(tool.server_id + '/' + tool.name);
  }
}
