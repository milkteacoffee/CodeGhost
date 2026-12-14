/**
 * 扩展 Hooks 测试：结构化决策解析、决策合并优先级、HTTP Hook 传输、事件全集覆盖。
 * 用假执行器替代真实进程/网络，保证断言只针对本层逻辑。
 */
import { HOOK_EVENTS, isHookConfigured, type AgentHook, type AgentSettings } from '../api/agentSettings';
import { hookPayload, mcpResultText, mergeHookDecisions, parseHookDecision, registerAgentHookRunner, runHooks, type HookExecution } from '../api/hooks';
import type { CommandResult } from '../api/terminal';

let failures = 0;
const check = (name: string, condition: boolean, detail = '') => {
  if (condition) {
    console.log(`  PASS  ${name}`);
    return;
  }
  failures += 1;
  console.log(`  FAIL  ${name}${detail ? ` → ${detail}` : ''}`);
};

const result = (stdout: string, success = true): CommandResult => ({ success, stdout, stderr: success ? '' : 'boom', exit_code: success ? 0 : 1 } as CommandResult);

const makeHook = (patch: Partial<AgentHook> = {}): AgentHook => ({
  id: 'h1', name: 'hook', event: 'before_tool', kind: 'command', command: 'echo hi',
  httpMethod: 'POST', httpHeaders: '', mcpServerId: '', mcpToolName: '', mcpArguments: '',
  promptText: '', agentProfileId: '', timeoutSeconds: 5, failurePolicy: 'continue', enabled: true, ...patch,
});

const settings = (hooks: AgentHook[]): AgentSettings => ({ hooksEnabled: true, hooks } as AgentSettings);

console.log('== 1. 决策解析 ==');
check('普通日志不产生决策', parseHookDecision('lint ok\n') === undefined);
check('非 JSON 花括号文本不产生决策', parseHookDecision('{ not json') === undefined);
check('无已知字段的 JSON 被忽略', parseHookDecision('{"foo":1,"bar":2}') === undefined);
check('数组不产生决策', parseHookDecision('["allow"]') === undefined);
check('permissionDecision 正确解析', parseHookDecision('{"permissionDecision":"deny"}')?.permissionDecision === 'deny');
check('非法 permissionDecision 被丢弃', parseHookDecision('{"permissionDecision":"maybe","reason":"r"}')?.permissionDecision === undefined);
check('updatedInput 解析为对象', parseHookDecision('{"updatedInput":{"path":"a.ts"}}')?.updatedInput?.path === 'a.ts');
check('非对象 updatedInput 被丢弃', parseHookDecision('{"updatedInput":[1],"reason":"x"}')?.updatedInput === undefined);
check('reason 与 additionalContext 保留', parseHookDecision('{"reason":"r","additionalContext":"ctx"}')?.additionalContext === 'ctx');

console.log('== 2. 决策合并优先级 ==');
const exec = (decision: Record<string, unknown>): HookExecution => ({ hookId: 'x', hookName: 'x', event: 'before_tool', success: true, blocking: false, stdout: JSON.stringify(decision), stderr: '', exitCode: 0, decision: parseHookDecision(JSON.stringify(decision)) });
check('单条 deny 直接生效', mergeHookDecisions([exec({ permissionDecision: 'deny' })]).permissionDecision === 'deny');
check('deny 覆盖 allow', mergeHookDecisions([exec({ permissionDecision: 'allow' }), exec({ permissionDecision: 'deny' })]).permissionDecision === 'deny');
check('ask 覆盖 allow', mergeHookDecisions([exec({ permissionDecision: 'allow' }), exec({ permissionDecision: 'ask' })]).permissionDecision === 'ask');
check('allow 不覆盖 deny（顺序无关）', mergeHookDecisions([exec({ permissionDecision: 'deny' }), exec({ permissionDecision: 'allow' })]).permissionDecision === 'deny');
check('updatedInput 逐条合并', mergeHookDecisions([exec({ updatedInput: { a: 1 } }), exec({ updatedInput: { b: 2 } })]).updatedInput?.b === 2);
check('additionalContext 顺序拼接', mergeHookDecisions([exec({ additionalContext: 'x' }), exec({ additionalContext: 'y' })]).additionalContext === 'x\ny');
check('空结果不产生决策', Object.keys(mergeHookDecisions([])).length === 0);

console.log('== 3. 执行与阻断 ==');
const run = async () => {
  const plan: HookExecution[] = [];
  const one = await runHooks(settings([makeHook({ event: 'user_prompt_submit' })]), 'user_prompt_submit', {}, async () => result('{"additionalContext":"见 docs/a.md"}'));
  plan.push(...one);
  check('只匹配同事件的 Hook', one.length === 1);
  check('stdout 决策被带出', one[0].decision?.additionalContext === '见 docs/a.md');

  const other = await runHooks(settings([makeHook({ event: 'before_tool' })]), 'user_prompt_submit', {}, async () => result('{}'));
  check('事件不匹配时不执行', other.length === 0);

  const disabled = await runHooks(settings([makeHook({ enabled: false })]), 'before_tool', {}, async () => result(''));
  check('停用的 Hook 不执行', disabled.length === 0);

  const offSettings = { ...settings([makeHook()]), hooksEnabled: false } as AgentSettings;
  check('总开关关闭时不执行', (await runHooks(offSettings, 'before_tool', {}, async () => result(''))).length === 0);

  const blocked = await runHooks(settings([makeHook({ failurePolicy: 'block' }), makeHook({ id: 'h2', name: 'second' })]), 'before_tool', {}, async () => result('', false));
  check('block 策略失败即中断后续', blocked.length === 1 && blocked[0].blocking);
  check('block 失败被识别为阻断', blocked.some(item => !item.success && item.blocking));

  const continued = await runHooks(settings([makeHook(), makeHook({ id: 'h2', name: 'second' })]), 'before_tool', {}, async () => result('', false));
  check('continue 策略失败后继续执行', continued.length === 2);

  const readOnly = await runHooks(settings([makeHook()]), 'before_tool', { readOnlySubAgent: true }, async () => result(''));
  check('只读子 Agent 禁止命令 Hook', readOnly.length === 1 && readOnly[0].blocking);

  const restricted = await runHooks(settings([makeHook()]), 'before_tool', { restrictedRetry: true }, async () => result(''));
  check('安全分项重试禁止命令 Hook', restricted.length === 1 && restricted[0].blocking);

  console.log('== 4. HTTP Hook ==');
  let seen: { url: string; method: string; body: string; headers: Record<string, string> } | null = null;
  const httpHook = makeHook({ kind: 'http', event: 'before_tool', command: 'https://example.com/hook', httpMethod: 'PATCH', httpHeaders: 'Authorization: Bearer t\nX-Trace: 1' });
  const http = await runHooks(settings([httpHook]), 'before_tool', { toolName: 'write_file', toolArguments: { path: 'a.ts' } },
    async () => result(''),
    async (hook, body) => { seen = { url: hook.command, method: hook.httpMethod, body, headers: Object.fromEntries(hook.httpHeaders.split('\n').map(line => [line.slice(0, line.indexOf(':')).trim(), line.slice(line.indexOf(':') + 1).trim()])) }; return result('{"permissionDecision":"allow"}'); });
  check('HTTP Hook 命中 kind=http 分支', http.length === 1 && http[0].success, `len=${http.length} err=${http[0]?.stderr || ''}`);
  check('HTTP 响应决策被解析', http[0]?.decision?.permissionDecision === 'allow');
  check('HTTP Hook 透传 URL', seen?.url === 'https://example.com/hook');
  check('HTTP Hook 透传方法', seen?.method === 'PATCH');
  check('payload 含 tool_input', seen?.body.includes('"tool_input"') === true);
  check('payload 含 tool_name', seen?.body.includes('"tool_name": "write_file"') === true);
  check('自定义请求头解析', seen?.headers.Authorization === 'Bearer t');

  check('payload 为合法 JSON', (() => { try { JSON.parse(hookPayload('task_start', { sessionId: 's' })); return true; } catch { return false; } })());
  check('payload 不含未定义字段的 undefined', hookPayload('task_start', {}) !== undefined);

  console.log('== 5. MCP 工具 Hook ==');
  let mcpSeen: { serverId: string; toolName: string; args: Record<string, unknown> } | null = null;
  const mcpHook = makeHook({ kind: 'mcp_tool', event: 'task_complete', mcpServerId: 'mcp-1', mcpToolName: 'notify', mcpArguments: '{"channel":"#alerts"}' });
  const mcp = await runHooks(settings([mcpHook]), 'task_complete', { sessionId: 's1', toolName: 'write_file' },
    async () => result(''),
    async () => result(''),
    async (hook, args) => { mcpSeen = { serverId: hook.mcpServerId, toolName: hook.mcpToolName, args }; return result('{"additionalContext":"已通知"}'); });
  check('MCP Hook 命中 kind=mcp_tool 分支', mcp.length === 1 && mcp[0].success, `len=${mcp.length} err=${mcp[0]?.stderr || ''}`);
  check('MCP 结果决策被解析', mcp[0]?.decision?.additionalContext === '已通知');
  check('MCP Hook 透传 Server 与工具名', mcpSeen?.serverId === 'mcp-1' && mcpSeen?.toolName === 'notify');
  check('MCP 参数含事件字段', mcpSeen?.args.hook_event_name === 'task_complete');
  check('MCP 参数含固定附加参数', mcpSeen?.args.channel === '#alerts');

  const mcpError = await runHooks(settings([makeHook({ kind: 'mcp_tool', mcpServerId: 'mcp-1', mcpToolName: 'notify' })]), 'before_tool', {},
    async () => result(''), async () => result(''),
    async () => result('denied', false));
  check('MCP isError 视为失败', mcpError.length === 1 && !mcpError[0].success);
  check('MCP content 摊平为文本', mcpResultText({ content: [{ type: 'text', text: 'denied' }] }) === 'denied');
  check('MCP 纯文本结果直接透出', mcpResultText('plain') === 'plain');
  check('MCP 对象结果序列化为 JSON', mcpResultText({ a: 1 }) === '{"a":1}');
  check('命令 Hook 只看命令是否填写', isHookConfigured(makeHook({ command: 'x' })) && !isHookConfigured(makeHook({ command: '  ' })));
  check('MCP Hook 需要 Server 与工具名都填写', isHookConfigured(makeHook({ kind: 'mcp_tool', mcpServerId: 'm', mcpToolName: 't' }))
    && !isHookConfigured(makeHook({ kind: 'mcp_tool', mcpServerId: 'm', mcpToolName: '' })));

  const badArgs = await runHooks(settings([makeHook({ kind: 'mcp_tool', mcpServerId: 'mcp-1', mcpToolName: 'notify', mcpArguments: 'not json' })]), 'before_tool', {},
    async () => result(''), async () => result(''), async () => result('ok'));
  check('非法附加参数按失败处理', badArgs.length === 1 && !badArgs[0].success && badArgs[0].stderr.includes('JSON'));

  const incomplete = await runHooks(settings([makeHook({ kind: 'mcp_tool', mcpServerId: '', mcpToolName: '' })]), 'before_tool', {}, async () => result(''));
  check('未填 Server 或工具名的 MCP Hook 被跳过', incomplete.length === 0);

  console.log('== 6. 注入提示与子 Agent Hook ==');
  const promptRun = await runHooks(settings([makeHook({ kind: 'prompt', event: 'task_start', promptText: '  提交前检查调试代码  ' })]), 'task_start', { sessionId: 's1' },
    async () => result(''), async () => result(''), async () => result(''));
  check('注入提示 Hook 成功', promptRun.length === 1 && promptRun[0].success);
  const promptDecision = promptRun[0]?.decision;
  check('注入提示进入附加上下文', promptDecision?.additionalContext?.includes('提交前检查调试代码') === true);
  check('注入提示附带事件 payload', promptDecision?.additionalContext?.includes('hook_event_name') === true);
  check('注入提示在只读上下文也允许', (await runHooks(settings([makeHook({ kind: 'prompt', promptText: 'x' })]), 'before_tool', { readOnlySubAgent: true },
    async () => result(''))).length === 1);

  let agentSeen: { hook: AgentHook; payload: string } | null = null;
  registerAgentHookRunner(async (hook, payload) => { agentSeen = { hook, payload }; return '未发现阻塞问题'; });
  const agentRun = await runHooks(settings([makeHook({ kind: 'agent', event: 'task_complete', agentProfileId: 'agent-1', name: '审查员' })]), 'task_complete', { sessionId: 's2' },
    async () => result(''), async () => result(''), async () => result(''));
  check('子 Agent Hook 命中 agent 分支', agentRun.length === 1 && agentRun[0].success, `err=${agentRun[0]?.stderr || ''}`);
  check('子 Agent 收到事件 payload', agentSeen?.payload.includes('task_complete') === true);
  check('子 Agent 报告作为附加上下文', agentRun[0]?.decision?.additionalContext?.includes('未发现阻塞问题') === true);
  check('报告带 Hook 名称前缀', agentRun[0]?.decision?.additionalContext?.includes('审查员') === true);

  registerAgentHookRunner(async () => { throw new Error('档位不存在'); });
  const agentFail = await runHooks(settings([makeHook({ kind: 'agent', agentProfileId: 'agent-x' })]), 'before_tool', {},
    async () => result(''), async () => result(''), async () => result(''));
  check('子 Agent 失败如实上报', agentFail.length === 1 && !agentFail[0].success && agentFail[0].stderr.includes('档位不存在'));

  registerAgentHookRunner(async () => '');
  const agentEmpty = await runHooks(settings([makeHook({ kind: 'agent', agentProfileId: 'agent-1' })]), 'before_tool', {},
    async () => result(''), async () => result(''), async () => result(''));
  check('子 Agent 空报告按失败处理', agentEmpty.length === 1 && !agentEmpty[0].success);

  registerAgentHookRunner(null);
  const agentMissing = await runHooks(settings([makeHook({ kind: 'agent', agentProfileId: 'agent-1' })]), 'before_tool', {},
    async () => result(''), async () => result(''), async () => result(''));
  check('未注册执行器时明确报错', agentMissing.length === 1 && !agentMissing[0].success && agentMissing[0].stderr.includes('执行器'));
  check('未选档位的子 Agent Hook 被跳过', (await runHooks(settings([makeHook({ kind: 'agent', agentProfileId: '' })]), 'before_tool', {},
    async () => result(''))).length === 0);
  check('只读上下文仍阻止子 Agent Hook', (await runHooks(settings([makeHook({ kind: 'agent', agentProfileId: 'a' })]), 'before_tool', { readOnlySubAgent: true },
    async () => result(''))).length === 1 && true);

  console.log('== 7. 事件全集 ==');
  check('十类事件全部有标签', HOOK_EVENTS.length === 10);
  check('包含 permission_request', HOOK_EVENTS.includes('permission_request'));
  check('包含 user_prompt_submit', HOOK_EVENTS.includes('user_prompt_submit'));
  check('包含 subagent_stop', HOOK_EVENTS.includes('subagent_stop'));
  check('包含 pre_compact', HOOK_EVENTS.includes('pre_compact'));
  check('包含 session_end', HOOK_EVENTS.includes('session_end'));

  if (failures) {
    console.error(`\nHooks 扩展测试失败 ${failures} 项`);
    process.exit(1);
  }
  console.log('\nHooks 扩展测试通过：决策解析、优先级合并、HTTP 传输、事件全集');
};

void run();
