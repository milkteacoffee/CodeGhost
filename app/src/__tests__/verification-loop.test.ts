import { nativeToolDelta } from './native-tool-fixture';
interface Check { name: string; pass: boolean; detail?: string }
const checks: Check[] = [];
const check = (name: string, pass: boolean, detail?: string) => checks.push({ name, pass, detail });

const storage = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value),
  removeItem: (key: string) => storage.delete(key),
};

const invoked: string[] = [];
const activityEvents: string[] = [];
const invokedArgs: Array<{ command: string; args?: Record<string, unknown> }> = [];
let incompleteOutput = false;
let discoveryReport: any = { checks: [{ label: '测试', cmd: 'npm', args: ['test'], source: 'package.json' }], unavailable: [] };
const invoke = async (command: string, args?: Record<string, unknown>) => {
  invoked.push(command);
  activityEvents.push(`invoke:${command}`);
  invokedArgs.push({ command, args });
  if (command === 'get_api_key') return 'test-key';
  if (command === 'create_checkpoint') return { runId: args?.runId, createdAt: new Date().toISOString(),
    label: args?.label, fileCount: args?.paths.length, paths: args?.paths, totalBytes: 0 };
  if (command === 'write_file') return { success: true };
  if (command === 'discover_project_checks') return [{ label: '测试', cmd: 'npm', args: ['test'], source: 'package.json' }];
  if (command === 'discover_project_check_report') return discoveryReport;
  if (command === 'exec_command') return { success: !incompleteOutput, stdout: incompleteOutput ? '[CodeGhost：输出管道尚未关闭，结果可能不完整]' : 'all tests passed', stderr: '', exit_code: 0, args,
    workspace_changes: { paths: [], total: 0, complete: true } };
  throw new Error(`unexpected invoke: ${command}`);
};
(globalThis as any).window = { __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke }, __CODEGHOST_TEST__: true };

function sse(text: string): Response {
  return new Response(`data: ${JSON.stringify({ choices: [{ delta: nativeToolDelta(text) }] })}\n\ndata: [DONE]\n\n`, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

const replies = [
  '```tool\n{"name":"write_file","arguments":{"path":"src/demo.ts","content":"export const ok = true"}}\n```',
  '修改完成。',
  '```tool\n{"name":"exec_command","arguments":{"cmd":"npm","args":["test"]}}\n```',
  '修改与验证均已完成。',
];
let cursor = 0;
const outgoingRequests: any[] = [];
globalThis.fetch = async (_input, init) => {
  outgoingRequests.push(JSON.parse(String(init?.body)));
  return sse(replies[Math.min(cursor++, replies.length - 1)]);
};

(await import('./persistent-kv-fixture')).installPersistentKvFixture();
const { isVerificationCommand, runAgent } = await import('../api/agent');
check('识别测试/Lint/构建命令',
  isVerificationCommand({ name: 'exec_command', arguments: { cmd: 'npm', args: ['run', 'lint'] } })
  && isVerificationCommand({ name: 'exec_command', arguments: { cmd: 'cargo', args: ['test'] } })
  && !isVerificationCommand({ name: 'exec_command', arguments: { cmd: 'git', args: ['status'] } }));

const result = await runAgent('修改文件并确认没有回归', {
  providerId: 'deepseek',
  model: 'DeepSeek V3.2',
  mode: 'fullauto',
  maxIterations: 4,
  autoVerifyAfterEdits: true,
  onModelRequest: () => activityEvents.push('model-request'),
  onToolStart: tool => activityEvents.push(`start:${tool.name}`),
  onToolCall: tool => activityEvents.push(`end:${tool.name}`),
});

for (const name of ['write_file', 'discover_project_checks', 'exec_command']) {
  const start = activityEvents.indexOf(`start:${name}`);
  const invokeIndex = activityEvents.indexOf(`invoke:${name === 'discover_project_checks' ? 'discover_project_check_report' : name}`);
  const end = activityEvents.indexOf(`end:${name}`);
  check(`活动状态在实际 ${name} 调用前发布且在完成后收尾`, start >= 0 && start < invokeIndex && invokeIndex < end);
}
check('每轮模型请求前有活动事件', activityEvents.filter(event => event === 'model-request').length === 4);

check('文件修改后自动发现验证命令', invoked.includes('discover_project_check_report'), invoked.join(','));
const sentSystem = outgoingRequests[0].messages.find((message: any) => message.role === 'system')?.content || '';
check('真实请求构造包含原生编辑和跨平台命令指引', sentSystem.includes('原生 replace_text') && sentSystem.includes('不要假设存在 bash') && sentSystem.includes('检测程序是否存在使用 command_exists'));
check('工具指引保留审批及非 Git 项目边界', sentSystem.includes('仍必须遵循当前模式与审批策略') && sentSystem.includes('不得未经用户要求初始化仓库'));
const discoveryArgs = invokedArgs.find(item => item.command === 'discover_project_check_report')?.args as { changedFiles?: string[] } | undefined;
check('验证发现收到本轮改动文件', discoveryArgs?.changedFiles?.includes('src/demo.ts') === true, JSON.stringify(discoveryArgs));
check('Agent 在结束前实际运行验证', invoked.includes('exec_command'));
check('成功验证进入结构化运行结果', result.verification?.status === 'passed' && result.verification.exitCode === 0, JSON.stringify(result.verification));
check('验证轮计入工具审计', result.toolCalls === 3, String(result.toolCalls));
check('最终回答来自验证之后', result.text.includes('验证均已完成'), result.text);

incompleteOutput = true;
cursor = 0;
const incomplete = await runAgent('修改文件并确认没有回归', {
  providerId: 'deepseek', model: 'DeepSeek V3.2', mode: 'fullauto',
  maxIterations: 4, autoVerifyAfterEdits: true,
});
check('退出码为零但输出不完整时验证仍失败', incomplete.verification?.status === 'failed'
  && incomplete.verification.exitCode === 0, JSON.stringify(incomplete.verification));
const { taskOutcome } = await import('../api/taskOutcome');
check('模型声称完成不能覆盖失败的验证', taskOutcome(incomplete).incomplete && taskOutcome(incomplete).label === '验证失败');
const { projectTaskCompletion } = await import('../api/taskOutcome');
const projectedPassed = projectTaskCompletion({ rejectedCalls: 0, verification: { status: 'passed' } }, 3, { status: 'passed', command: 'npm test', exitCode: 0, attempts: 1 });
check('通过验证会持久化到会话状态投影', projectedPassed.status === 'done'
  && projectedPassed.badge[1] === '已完成'
  && projectedPassed.meta.includes('验证通过')
  && projectedPassed.lastVerification?.status === 'passed');
const projectedNotRun = projectTaskCompletion({ rejectedCalls: 0, verification: { status: 'not-run' } }, 1, { status: 'not-run' });
check('未执行验证不会被模型总结冒充完成', projectedNotRun.status === 'pending'
  && projectedNotRun.badge[1] === '待验证'
  && projectedNotRun.meta.includes('未验证'));
const projectedFailed = projectTaskCompletion({ rejectedCalls: 0, verification: { status: 'failed' } }, 2, { status: 'failed', exitCode: 1, diagnosticCount: 1 });
check('失败验证保留失败状态和摘要', projectedFailed.status === 'pending'
  && projectedFailed.badge[0] === 'warning' && projectedFailed.badge[1] === '执行结束 · 存在警告'
  && projectedFailed.lastVerification?.exitCode === 1);
replies[2] = '```tool\n{"name":"exec_command","arguments":{"cmd":"node","args":["verify.mjs"],"verification":true}}\n```';
for (const brokenOutput of [false, true]) {
  cursor = 0;
  incompleteOutput = brokenOutput;
  const custom = await runAgent('运行自定义项目验证', {
    providerId: 'deepseek', model: 'DeepSeek V3.2', mode: 'fullauto', maxIterations: 4, autoVerifyAfterEdits: true,
  });
  check(`自定义验证请求链输出完整=${!brokenOutput}`, custom.verification?.command === 'node verify.mjs'
    && custom.verification.status === (brokenOutput ? 'failed' : 'passed'));
}
const { executeTool } = await import('../api/tools');
for (const [cmd, args, expected] of [
  ['echo', ['test'], false], ['git', ['commit', '-m', 'build'], false],
  ['node', ['-e', 'console.log("test")'], false], ['node', ['--test'], true],
  ['python', ['-m', 'pytest'], true], ['npm', ['run', 'test:unit'], true],
  ['C:\\tools\\cargo.exe', ['test'], true], ['tsc', ['--version'], false],
] as const) check(`验证程序识别 ${cmd} ${args.join(' ')}`, isVerificationCommand({ name: 'exec_command', arguments: { cmd, args: [...args] } }) === expected);
check('兼容整条命令字符串的验证识别', isVerificationCommand({ name: 'exec_command', arguments: { cmd: 'node --test' } })
  && isVerificationCommand({ name: 'exec_command', arguments: { cmd: 'python -m pytest' } })
  && !isVerificationCommand({ name: 'exec_command', arguments: { cmd: 'echo test' } }));
const failedTool = await executeTool({ name: 'exec_command', arguments: { cmd: 'npm', args: ['test'] } });
check('自定义验证显式标记可识别', isVerificationCommand({ name: 'exec_command', arguments: { cmd: 'node', args: ['verify.mjs'], verification: true } }));
check('普通脚本不擅自声明为验证', !isVerificationCommand({ name: 'exec_command', arguments: { cmd: 'node', args: ['verify.mjs'] } }));
check('显式标记不能把输出或只读查询冒充验证', !isVerificationCommand({ name: 'exec_command', arguments: { cmd: 'echo', args: ['test'], verification: true } })
  && !isVerificationCommand({ name: 'exec_command', arguments: { cmd: 'git', args: ['status'], verification: true } }));
// 查询版本/帮助不能因为模型显式标记就变成项目验证；-v 对测试器仍是详细输出。
for (const [cmd, args] of [
  ['node', ['--version']], ['C:\\tools\\node.exe', ['-v']], ['tsc', ['--version']],
  ['npx', ['tsc', '--version']], ['npm', ['test', '--help']], ['cargo', ['test', '--help']],
  ['python', ['-V']], ['python', ['-m', 'pytest', '--help']], ['go', ['version']],
] as const) {
  for (const verification of [false, true]) {
    check(`版本帮助不算验证 ${cmd} ${args.join(' ')} marker=${verification}`,
      !isVerificationCommand({ name: 'exec_command', arguments: { cmd, args: [...args], verification } }));
  }
}
for (const [cmd, args] of [
  ['pytest', ['-v']], ['cargo', ['test', '-v']], ['node', ['verify.mjs']],
] as const) check(`保留真实验证 ${cmd} ${args.join(' ')}`,
  isVerificationCommand({ name: 'exec_command', arguments: { cmd, args: [...args], verification: true } }));

// 走真实 runAgent 状态链（模型与原生桥模拟），不能只测命令分类器。
incompleteOutput = false;
for (const cmd of ['node', 'tsc']) {
  replies.splice(0, replies.length,
    '```tool\n{"name":"write_file","arguments":{"path":"src/demo.ts","content":"export const ok = true"}}\n```',
    `\`\`\`tool\n${JSON.stringify({ name: 'exec_command', arguments: { cmd, args: ['--version'], verification: true } })}\n\`\`\``,
    '修改已完成，全部验证通过。',
  );
  cursor = 0;
  const versionOnly = await runAgent('修改并验证项目', {
    providerId: 'deepseek', model: 'DeepSeek V3.2', mode: 'fullauto',
    maxIterations: 4, autoVerifyAfterEdits: true,
  });
  const projection = projectTaskCompletion(versionOnly, versionOnly.toolCalls, versionOnly.verification);
  check(`${cmd} 版本查询后模型宣称完成仍保持待验证`, versionOnly.verification?.status === 'not-run'
    && projection.status === 'pending' && !projection.meta.includes('验证通过'), JSON.stringify(projection));
}
const callsBeforeInvalidMarker = invoked.length;
const invalidMarker = await executeTool({ name: 'exec_command', arguments: { cmd: 'node', args: ['verify.mjs'], verification: 'true' } });
check('无效验证标记不执行命令', !invalidMarker.success && invoked.length === callsBeforeInvalidMarker);
check('输出不完整的工具错误不能只显示退出码零', !failedTool.success && failedTool.error?.includes('输出收集未成功') === true);
await executeTool({ name: 'exec_command', arguments: { cmd: 'npm', args: ['test'], timeout_secs: 300 } });
check('验证命令超时参数传给原生执行层', invokedArgs.at(-1)?.args?.timeoutSecs === 300);
for (const timeout of [0, 601, -1, 1.5, '300', null]) {
  const count = invoked.length;
  const invalid = await executeTool({ name: 'exec_command', arguments: { cmd: 'npm', timeout_secs: timeout } });
  check(`无效超时不启动命令 ${JSON.stringify(timeout)}`, !invalid.success && invoked.length === count);
}

// 缺环境后模型继续运行替代验证；以及仅口头完成不能清除未验证状态。
for (const recover of [true, false]) {
  discoveryReport = { checks: [], unavailable: [{ check: { label: 'Python测试', cmd: 'python', args: ['-m', 'pytest'], source: 'pyproject.toml' }, reason: 'python_module_missing', requirement: 'python -m pytest' }] };
  replies.splice(0, replies.length,
    '```tool\n{"name":"write_file","arguments":{"path":"src/demo.ts","content":"export const ok = true"}}\n```',
    '修改完成。',
    ...(recover ? ['```tool\n{"name":"exec_command","arguments":{"cmd":"node","args":["verify.mjs"],"verification":true}}\n```'] : []),
    '完成。');
  cursor = 0; incompleteOutput = false; outgoingRequests.length = 0;
  const recovered = await runAgent('修改项目并验证', { providerId: 'deepseek', model: 'DeepSeek V3.2', mode: 'fullauto', maxIterations: 5, autoVerifyAfterEdits: true });
  const requests = JSON.stringify(outgoingRequests);
  check(`缺环境原因进入模型后续请求 recover=${recover}`, requests.includes('python_module_missing') && requests.includes('python -m pytest') && requests.includes('不能把缺环境等同项目无测试'));
  check(`恢复验证必须实际执行 recover=${recover}`, recovered.verification?.status === (recover ? 'passed' : 'not-run'), JSON.stringify(recovered.verification));
}
const beforeBadReport = invoked.length;
const badReport = await executeTool({ name: 'discover_project_checks', arguments: { include_unavailable: 'true' } });
check('报告开关非法时不调用原生桥', !badReport.success && invoked.length === beforeBadReport);
const legacy = await executeTool({ name: 'discover_project_checks', arguments: {} });
check('旧数组接口兼容', legacy.success && Array.isArray(legacy.result));

for (const item of checks) console.log(`${item.pass ? '✓' : '✗'} ${item.name}${item.detail ? `: ${item.detail}` : ''}`);
if (checks.some((item) => !item.pass)) process.exit(1);
await import(new URL('../../scripts/verification-observation.test.mjs', import.meta.url).href);
