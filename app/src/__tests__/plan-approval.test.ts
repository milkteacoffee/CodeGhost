import { nativeToolDelta } from './native-tool-fixture';
// ══════════════════════════════════════════════════
// 计划模式分步审批 + 工作区变更通知烟测（无浏览器依赖）
// 跑法：cd app && npx tsx src/__tests__/plan-approval.test.ts
// ══════════════════════════════════════════════════

interface Check {
  name: string;
  pass: boolean;
  detail?: string;
}

const checks: Check[] = [];

function ok(name: string, detail?: string) {
  checks.push({ name, pass: true, detail });
}
function fail(name: string, detail?: string) {
  checks.push({ name, pass: false, detail });
}

function assert(name: string, condition: boolean, detail?: string) {
  if (condition) ok(name, detail);
  else fail(name, detail);
}

function installLocalStorage() {
  const store = new Map<string, string>();
  (globalThis as Record<string, unknown>).localStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
    removeItem: (key: string) => { store.delete(key); },
    clear: () => store.clear(),
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    get length() { return store.size; },
  };
}

/** 真实桌面版只允许走 Keychain；测试也模拟该调用路径，禁止依赖 localStorage 密钥回退。 */
function installTauriKeychain() {
  const keys = new Map<string, string>();
  const invoke = async (command: string, args?: Record<string, unknown>) => {
    const providerId = String(args?.providerId ?? '');
    if (command === 'get_api_key') return keys.get(providerId) ?? null;
    if (command === 'set_api_key') { keys.set(providerId, String(args?.apiKey ?? '')); return null; }
    if (command === 'delete_api_key') { keys.delete(providerId); return null; }
    if (command === 'list_configured_providers') {
      return (args?.providerIds as string[] ?? []).map((id) => ({ id, has_key: keys.has(id) }));
    }
    throw new Error(`未知 Tauri 命令：${command}`);
  };
  (globalThis as Record<string, unknown>).window = { __TAURI__: { core: { invoke } }, __CODEGHOST_TEST__: true };
  return keys;
}

/** 用 OpenAI 兼容的 SSE 帧拼一个流式响应 */
function sseResponse(text: string): Response {
  const frames = [
    `data: ${JSON.stringify({ choices: [{ delta: nativeToolDelta(text) }] })}\n\n`,
    `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 12, completion_tokens: 8 } })}\n\n`,
    'data: [DONE]\n\n',
  ];
  return new Response(frames.join(''), {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

/** 按顺序回放若干轮模型回复；用完最后一条就重复最后一条 */
function installFetch(replies: string[]) {
  let cursor = 0;
  (globalThis as Record<string, unknown>).fetch = async () => {
    const reply = replies[Math.min(cursor, replies.length - 1)];
    cursor += 1;
    return sseResponse(reply);
  };
}

function toolBlock(name: string, args: Record<string, unknown>): string {
  return '```tool\n' + JSON.stringify({ name, arguments: args }) + '\n```';
}

const PLAN_REPLY = [
  '我先看一下现状。',
  '```plan',
  JSON.stringify({
    summary: '给登录页加上验证码',
    steps: ['读取登录页现状', '改造表单并接入短信接口', '补充测试'],
  }),
  '```',
].join('\n');

async function run() {
  installLocalStorage();
  installTauriKeychain().set('deepseek', 'test-key');

(await import('./persistent-kv-fixture')).installPersistentKvFixture();
  const { parsePlan, needsApproval, runAgent } = await import('../api/agent');

  console.log('1. 计划解析');
  const fromJson = parsePlan(PLAN_REPLY);
  assert('解析 ```plan JSON 块', !!fromJson && fromJson.steps.length === 3, fromJson ? `${fromJson.steps.length} 步` : '未解析');
  assert('解析计划说明', fromJson?.summary === '给登录页加上验证码', fromJson?.summary);

  const fromMd = parsePlan('先说明一下现状。\n\n1. 读取登录页\n2. 改造表单\n3. 补测试');
  assert('回退解析 Markdown 编号列表', !!fromMd && fromMd.steps.length === 3, fromMd?.steps.join(' / '));

  const fromBullets = parsePlan('- 读取配置\n- 修改实现');
  assert('回退解析项目符号列表', !!fromBullets && fromBullets.steps.length === 2, fromBullets?.steps.join(' / '));

  assert('普通回答不会被误判成计划', parsePlan('这个项目是一个桌面端编程助手。') === null);

  const long = parsePlan('```plan\n' + JSON.stringify({ summary: 'x', steps: Array.from({ length: 20 }, (_, i) => `步骤${i}`) }) + '\n```');
  assert('步骤数量被截断到 8 条', long?.steps.length === 8, `${long?.steps.length} 步`);

  console.log('2. 审批策略矩阵');
  assert('计划模式：任何改动都要确认', needsApproval('write_file', 'plan') && needsApproval('delete_file', 'plan'));
  assert('计划模式：只读工具免确认', !needsApproval('read_file', 'plan') && !needsApproval('git_status', 'plan'));
  assert('边做边问：写文件需要确认', needsApproval('write_file', 'autoedit'));
  assert('自动编辑：删除/提交/推送要确认', needsApproval('delete_file', 'autoedit') && needsApproval('git_push', 'autoedit'));
  assert('全自动：全部免确认', !needsApproval('delete_file', 'fullauto') && !needsApproval('exec_command', 'fullauto'));

  console.log('3. 计划模式：拒绝计划则不碰工作区');
  installFetch([toolBlock('read_file', { path: 'src/a.ts' }), PLAN_REPLY, toolBlock('write_file', { path: 'src/a.ts', content: 'x' })]);
  let approvalAsked = 0;
  const rejected = await runAgent('给登录页加验证码', {
    providerId: 'deepseek',
    model: 'DeepSeek V3.2',
    mode: 'plan',
    maxIterations: 3,
    onPlanReady: async () => ({ kind: 'reject', note: '先不要动' }),
    onApprovalRequest: async () => { approvalAsked += 1; return 'approve'; },
  });
  assert('拒绝计划保留此前一次只读调研计数', rejected.toolCalls === 1, `toolCalls=${rejected.toolCalls}`);
  assert('计划被拒绝后没有工作区改动', rejected.mutated === false);
  assert('计划被拒绝后没有任何审批请求', approvalAsked === 0, `asked=${approvalAsked}`);
  assert('返回 planRejected 标记', rejected.planRejected === true);
  assert('拒绝原因被回传', rejected.text.includes('先不要动'), rejected.text);

  console.log('4. 计划模式：批准后逐步确认');
  installFetch([
    toolBlock('read_file', { path: 'src/a.ts' }),
    PLAN_REPLY,
    `${toolBlock('update_plan_step', { stepId: 'step-0', status: 'doing' })}\n${toolBlock('write_file', { path: 'src/a.ts', content: 'x' })}`,
  ]);
  approvalAsked = 0;
  const asked: string[] = [];
  const steps: number[] = [];
  const started: string[] = [];
  const approved = await runAgent('给登录页加验证码', {
    providerId: 'deepseek',
    model: 'DeepSeek V3.2',
    mode: 'plan',
    maxIterations: 3,
    onPlanReady: async () => ({ kind: 'approve' }),
    onApprovalRequest: async (request) => {
      approvalAsked += 1;
      asked.push(request.tool.name);
      return 'reject';
    },
    onPlanStep: (index) => steps.push(index),
    onToolStart: tool => started.push(tool.name),
  });
  assert('批准后计划被记录', approved.planApproved === true && approved.plan?.steps.length === 3, `${approved.plan?.steps.length} 步`);
  assert('写文件前请求用户确认', approvalAsked === 1 && asked[0] === 'write_file', asked.join(','));
  assert('用户拒绝后计入 rejectedCalls', approved.rejectedCalls === 1, `rejected=${approved.rejectedCalls}`);
  assert('拒绝后不再继续自动推进', approved.mutated === false);
  assert('调研读取会发布开始事件，拒绝的编辑不会冒充正在编码', started.includes('read_file') && !started.includes('write_file'), started.join(','));
  assert('缺少批准身份的旧步骤更新被拒绝且不冒充完成', steps.length === 0 && approved.planIncomplete === true, `steps=${steps.join(',')}`);

  console.log('5. 边做边问模式：文件写入也需要用户确认');
  installFetch([toolBlock('write_file', { path: 'src/a.ts', content: 'x' }), '文件工具缺少执行环境，写入尚未完成。']);
  approvalAsked = 0;
  const auto = await runAgent('写个文件', {
    providerId: 'deepseek',
    model: 'DeepSeek V3.2',
    mode: 'autoedit',
    maxIterations: 1,
    onApprovalRequest: async () => { approvalAsked += 1; return 'approve'; },
  });

  assert('写文件先确认，缺少环境时保留失败', auto.toolCalls === 1 && approvalAsked === 1
    && auto.editIncomplete === true, JSON.stringify({ toolCalls: auto.toolCalls, approvalAsked, editIncomplete: auto.editIncomplete }));

  installFetch([toolBlock('delete_file', { path: 'src/a.ts' })]);
  approvalAsked = 0;
  const risky = await runAgent('删掉这个文件', {
    providerId: 'deepseek',
    model: 'DeepSeek V3.2',
    mode: 'autoedit',
    maxIterations: 1,
    onApprovalRequest: async () => { approvalAsked += 1; return 'reject'; },
  });
  assert('删除文件必须确认', approvalAsked === 1, `asked=${approvalAsked}`);
  assert('拒绝删除后没有执行', risky.toolCalls === 0 && risky.rejectedCalls === 1, `toolCalls=${risky.toolCalls}`);
  assert('主动拒绝不会误报模型空回复或要求调整思考强度', risky.text.includes('被拒绝的操作未执行') && !risky.text.includes('降低思考强度'));
  assert('已有操作后拒绝仍明确保留此前变更', approved.text.includes('不会自动撤销') && approved.text.includes('停止本轮执行'));

  console.log('6. 计划模式调研阶段拦截写操作');
  installFetch([toolBlock('write_file', { path: 'src/a.ts', content: 'x' })]);
  approvalAsked = 0;
  let planReadyCalled = false;
  await runAgent('直接改吧', {
    providerId: 'deepseek',
    model: 'DeepSeek V3.2',
    mode: 'plan',
    maxIterations: 3,
    onPlanReady: async () => { planReadyCalled = true; return { kind: 'reject' }; },
    onApprovalRequest: async () => { approvalAsked += 1; return 'approve'; },
  });
  assert('调研阶段的写操作不会弹审批', approvalAsked === 0, `asked=${approvalAsked}`);

  console.log('\n=========');
  const pass = checks.filter((c) => c.pass).length;
  const failed = checks.filter((c) => !c.pass).length;
  console.log(`结果: ${pass}/${pass + failed} 通过`);
  for (const item of checks) {
    console.log(`  ${item.pass ? '✓' : '✗'} ${item.name}${item.detail ? `: ${item.detail}` : ''}`);
  }
  if (failed > 0) (globalThis as { process?: { exit: (n: number) => void } }).process?.exit(1);
}

run().catch((e) => {
  console.error('烟测崩溃:', e);
  (globalThis as { process?: { exit: (n: number) => void } }).process?.exit(1);
});
