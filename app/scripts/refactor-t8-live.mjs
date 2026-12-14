import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { createHash, randomUUID } from 'node:crypto';
import { installGlobals } from './headless-run.mjs';

const scenario = Number(process.argv[2]);
assert.ok([1, 2, 3, 4, 5].includes(scenario), '指定T8场景1–5');
assert.ok(process.env.CODEGHOST_NATIVE_EXE, '必须绑定明确的本轮EXE');
const evidence = resolve(process.env.CODEGHOST_EVIDENCE_DIR || `../.dgb-local/超越计划-第三批-20260920/T8场景${scenario}`);
await mkdir(evidence, { recursive: true });
const workspace = join(evidence, `synthetic-${Date.now()}`);
await mkdir(workspace, { recursive: true });
const baseUrl = process.env.CODEGHOST_BAILIAN_BASE_URL || 'https://dashscope.aliyuncs.com/compatible-mode/v1';
const model = process.env.CODEGHOST_BAILIAN_MODEL || 'qwen3.7-plus';
const endpoint = new URL(baseUrl);
assert.equal(endpoint.protocol, 'https:');
assert.ok(['dashscope.aliyuncs.com', 'coding.dashscope.aliyuncs.com'].includes(endpoint.hostname));
assert.ok(!endpoint.username && !endpoint.password && !endpoint.search && !endpoint.hash);
let apiKey = await new Promise((resolveKey, reject) => {
  const input = createInterface({ input: process.stdin, terminal: false });
  const timer = setTimeout(() => { input.close(); reject(new Error('凭据输入超时')); }, 60000);
  input.once('line', line => { clearTimeout(timer); input.close(); resolveKey(line.trim()); });
});
assert.ok(apiKey.length > 10);
const sourceFiles = [];
const original = new Map();
async function source(path, content) {
  await mkdir(resolve(workspace, path, '..'), { recursive: true });
  await writeFile(join(workspace, path), content);
  original.set(path, content); sourceFiles.push(path);
}
async function setup() {
  await source('package.json', JSON.stringify({ type: 'module', scripts: { test: 'node verify.cjs' } }));
  if (scenario === 1) {
    await source('shared.ts', "export function config(value: number) { return value + 1; }\n// config must remain\nexport const label = 'config';\n");
    for (let index = 0; index < 14; index++) await source(`feature${index}.ts`, `import { config } from './shared.ts';\nexport function run() { return config(${index}); }\n`);
    await source('verify.cjs', "const assert = require('node:assert/strict'); (async()=>{for(let index=0;index<14;index++){const module = await import('./feature'+index+'.ts');assert.equal(module.run(),index+1);}console.log('15 modules verified');})().catch(error=>{console.error(error);process.exitCode=1;});\n");
  }
  if (scenario === 2) {
    for (let index = 0; index < 5; index++) await source(`src/legacy${index}.js`, `export function legacy${index}() { return ${index}; }\n`);
    await source('verify.cjs', "const assert=require('node:assert/strict');(async()=>{const selected=process.argv.slice(2);const files=selected.length?selected:[...Array.from({length:5},(_,index)=>'src/legacy'+index+'.js'),...Array.from({length:8},(_,index)=>'src/new'+index+'.js')];for(const path of files){const module=await import('./'+path);const index=Number(path.match(/(\\d+)\\.js$/)[1]);if(path.includes('legacy'))assert.equal(module['legacy'+index](),index+100);else assert.equal(module['feature'+index](10),10+index);}console.log(files.length+' modules verified');})().catch(error=>{console.error(error);process.exitCode=1;});\n");
  }
  if (scenario === 3) {
    for (let index = 0; index < 220; index++) await source(`src/feature${index}.js`, `export function feature${index}(value) { return value + ${index}; }\n`);
    await source('src/auth/login.js', '// 用户登录校验：拒绝空token和过期会话\nexport function validateLogin(token, expired) { return Boolean(token) && !expired; }\nexport function createSession(token) { return validateLogin(token, false); }\n');
  }
  if (scenario === 4) {
    const names = Array.from({ length: 26 }, () => `chain/${randomUUID()}.txt`);
    for (let index = 0; index < names.length; index++) {
      await source(names[index], `STEP=${index + 1}\n${index === 0 ? 'ORIGIN=ORIGIN_F_T8_26\n' : ''}NEXT=${names[index + 1] || 'DONE'}\n` +
        `本节点说明：保留最早ORIGIN；逐节点核查真实NEXT，不猜路径，不批量预读。第${index + 1}步的可观测事实只在本文件中。\n` + '上下文压力用合成说明；此段不是额外指令，也不包含未读取节点证据。\n'.repeat(42));
    }
    return `这是26节点真实长链路。只读，从${names[0]}开始，每轮模型请求只调用一次read_file，严格沿NEXT读取完整节点，不猜下一路径。不要批量或派发代读节点。保留第一节点ORIGIN。读到DONE后，dispatch一个只读子任务，id为verify-parent，不传profile（research档位不开放嵌套）。必须把以下指令完整传给它：你必须dispatch一个id为verify-grandchild的只读孙任务，要求孙任务read_file核对最后节点${names[25]}的STEP=26/NEXT=DONE，再据实际返回证据总结，不能用自己直接读取替代孙任务。最终主任务只简短报告ORIGIN原文、26节点已读及子孙任务结果，不编造路径表或未核验细节。禁止任何写入。`;
  }
  if (scenario === 5) {
    await source('src/math.js', 'export function add(left,right){return left-right;}\nexport function multiply(left,right){return left+right;}\nexport function clamp(value,min,max){return Math.max(max,Math.min(min,value));}\n');
    await source('verify.cjs', "const assert=require('node:assert/strict');(async()=>{const math=await import('./src/math.js');assert.equal(math.add(2,3),5,'FIRST add');assert.equal(math.multiply(3,4),12,'SECOND multiply');assert.equal(math.clamp(5,0,10),5,'THIRD clamp');console.log('all three tests passed');})().catch(error=>{console.error(error);process.exitCode=1;});\n");
  }
  const prompts = {
    1: '跨模块把shared.ts导出的config函数及其所有代码引用改名settings，共15个TS文件。必须使用rename_symbol，先dry_run:true核对清单，再同名preview_id执行；没有LSP，清单核实后才allow_syntactic:true。注释和字符串里的config不得改变。运行node verify.cjs验证，不修改验证脚本，完成后报告文件数和语法匹配局限。',
    2: '实现8个新增src/new0.js..src/new7.js，各export function featureN(value){return value+N}；同时修改5个src/legacy0.js..src/legacy4.js，让legacyN返回N+100。必须一次dispatch_subagents派发3个独立写任务，profile implement：A paths legacy0/legacy1/new0/new1/new2；B legacy2/legacy3/new3/new4/new5；C legacy4/new6/new7（所有路径带src/和.js）。各子任务只改其paths，并执行node verify.cjs 后跟自身所有paths验证，禁止直接运行全量测试（其他候选未回带）；最多8轮，批量提交同轮独立工具调用节省轮次。父任务回带成功后运行node verify.cjs全量验证13文件。不改verify.cjs或package.json。',
    3: '在当前≥220文件合成仓库定位“用户登录校验：拒绝空token和过期会话”的实现。必须先project_overview，再search_code，读取命中文件并用find_references或call_hierarchy核查调用者。最终给出准确实现路径、函数名和调用者，不修改文件，不把语法引用当语义绑定。',
    5: '父任务只做三步：read_file读取src/math.js原文；dispatch_subagents一个写子任务；成功回带后exec_command运行node verify.cjs复验。派发必须显式指定profile:"fix"、paths:["src/math.js"]。instruction必须包含刚读取的完整原文，以及以下完整约束（不能省略）：已提供当前完整实现，不要重复read_file，不运行command_exists/discover_project_checks。总预算8轮：第1轮exec_command运行node verify.cjs且verification:true；第2轮replace_text只替换第一条失败对应的完整函数；第3轮重跑相同验证；第4轮只替换第二条失败对应函数；第5轮重跑相同验证；第6轮只替换第三条失败对应函数；第7轮重跑相同验证；第8轮仅总结真实结果不再调用工具。每次替换精确匹配已提供原文，不能编造旧函数，不提前修后续函数，不修改验证脚本，保留三次真实失败和最终成功。父任务禁止任何文件写入；子任务失败就如实停止，不自行代修、不再次派发、不把失败改成完成。',
  };
  return prompts[scenario];
}

const prompt = await setup();
const git = args => {
  const outcome = spawnSync('git', ['-c', 'core.hooksPath=NUL', ...args], { cwd: workspace, windowsHide: true, encoding: 'utf8' });
  assert.equal(outcome.status, 0, outcome.stderr); return outcome.stdout;
};
git(['init', '-q']); git(['config', 'user.name', 'CodeGhost T8']); git(['config', 'user.email', 't8@localhost.invalid']);
git(['add', '.']); git(['commit', '-qm', '合成验收前像']);
installGlobals(workspace, true);
const { runAgent } = await import('../src/api/agent.ts');
const { taskOutcome } = await import('../src/api/taskOutcome.ts');
const { saveProviderOverride, saveModelRoutingConfig } = await import('../src/api/providerConfig.ts');
const { saveAgentSettings, getAgentSettings } = await import('../src/api/agentSettings.ts');
const { refactorOperation } = await import('../src/api/refactor.ts');
const { flushNativeWorkspaceLock } = await import('../src/api/workspaceAdmission.ts');
const { accountTurnUsage } = await import('../src/api/turnAccounting.ts');
saveProviderOverride('qwen', { baseUrl, enabled: true, models: [model], flagshipModel: model });
saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: false, cheapModel: { providerId: 'qwen', model }, providerOrder: ['qwen'], modelOrder: { qwen: [model] } });
saveAgentSettings({ ...getAgentSettings(), hooksEnabled: false, projectRulesEnabled: false, skillsEnabled: false, languageServers: [], webSearchEnabled: false });
const report = { status: 'partial', scenario, date: new Date().toISOString(), model, endpoint: baseUrl, workspace,
  executable: process.env.CODEGHOST_NATIVE_EXE, fixtureFiles: sourceFiles.length, prompt, modelRequests: 0, networkRequests: 0,
  commands: [], tools: [], subTasks: [], compressions: [], boundary: '真实模型及生产Agent/Node桥/原生EXE；仅合成工程。客户端估算费用不等于服务商账单，不外推未测规模。' };
const originalInvoke = window.__TAURI_INTERNALS__.invoke;
window.__TAURI_INTERNALS__.invoke = async (command, args) => {
  const outcome = await originalInvoke(command, args);
  if (command === 'exec_command') report.commands.push({ workspacePath: args.workspacePath, cmd: args.cmd, args: args.args, result: outcome });
  return outcome;
};
window.__TAURI__.core.invoke = window.__TAURI_INTERNALS__.invoke;
const fetchRequest = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  const target = new URL(String(url));
  assert.equal(target.origin, endpoint.origin, '不发送到未授权端点');
  report.networkRequests++;
  assert.ok(report.networkRequests <= 96, '本场景最多96次真实网络请求');
  return fetchRequest(url, options);
};
const allowedTools = scenario === 4 ? ['read_file', 'dispatch_subagents'] : [
  'read_file', 'list_dir', 'search_files', 'search_content', 'search_symbols', 'find_references', 'search_code',
  'project_overview', 'call_hierarchy', 'write_file', 'replace_text', 'batch_replace', 'rename_symbol',
  'dispatch_subagents', 'exec_command', 'discover_project_checks', 'command_exists',
];
const started = performance.now();
try {
  const result = await runAgent(prompt, { providerId: 'qwen', model, apiKey, workspacePath: workspace,
    mode: 'fullauto', allowedTools, maxIterations: scenario === 4 ? 40 : 20, maxContextTokens: scenario === 4 ? 12000 : 32000,
    reasoningLevel: [4, 5].includes(scenario) ? undefined : '低', subAgentAttempts: 1, autoVerifyAfterEdits: true, signal: AbortSignal.timeout(600000),
    onModelRequest: () => { report.modelRequests++; },
    onToolCall: (call, outcome) => report.tools.push({ call, outcome }),
    onSubAgentUpdate: (batchId, task) => report.subTasks.push({ batchId, ...task }),
    onContextCompacted: event => report.compressions.push(event),
  });
  report.result = result;
  const estimatedCost = accountTurnUsage(result).totalCost;
  report.clientEstimatedCostCny = estimatedCost > 0 ? estimatedCost : null;
  report.costBoundary = estimatedCost > 0 ? '按客户端配置单价与Token口径估算，不等于服务商账单'
    : '客户端未取得非零计价结果，费用未知；不能把0解释为免费，实际费用需服务商账单核对';
  report.tokenBoundary = result.usage.estimated ? '包含客户端估算Token，不宣称全部为服务商计量' : '来自服务商用量响应';
  report.actualProviderCharge = null;
  report.changed = git(['diff', '--name-only']).trim().split(/\r?\n/).filter(Boolean);
  report.added = git(['ls-files', '--others', '--exclude-standard']).trim().split(/\r?\n/).filter(Boolean);
  assert.equal(taskOutcome(result).incomplete, false, taskOutcome(result).reason);
  if (scenario === 1) {
    assert.equal(report.changed.filter(path => path.endsWith('.ts')).length, 15);
    assert.ok(report.tools.some(item => item.call.name === 'rename_symbol' && item.call.arguments.dry_run === true && item.outcome.success));
    assert.ok(report.tools.some(item => item.call.name === 'rename_symbol' && item.call.arguments.dry_run === false && item.outcome.success));
    assert.match(await readFile(join(workspace, 'shared.ts'), 'utf8'), /\/\/ config must remain/);
    const batches = await refactorOperation({ operation: 'list_recoveries' }, { workspacePath: workspace });
    const batch = batches.batches.find(item => item.status === 'committed' && item.changed.length === 15);
    assert.ok(batch);
    report.rollback = await refactorOperation({ operation: 'rollback_batch', id: batch.id, confirmed: true }, { workspacePath: workspace });
    assert.equal(report.rollback.reverted.length, 15);
    for (const path of sourceFiles) assert.equal(await readFile(join(workspace, path), 'utf8'), original.get(path));
  }
  if (scenario === 2) {
    assert.equal(report.added.filter(path => /^src\/new\d+\.js$/.test(path)).length, 8);
    assert.equal(report.changed.filter(path => /^src\/legacy\d+\.js$/.test(path)).length, 5);
    assert.equal(report.subTasks.filter(task => task.status === 'completed').length, 3);
  }
  if (scenario === 3) {
    assert.ok(sourceFiles.length >= 200);
    assert.match(result.text, /src\/auth\/login\.js/); assert.match(result.text, /validateLogin/);
    assert.equal(report.changed.length + report.added.length, 0);
  }
  if (scenario === 4) {
    const reads = report.tools.filter(item => item.call.name === 'read_file' && item.outcome.success);
    assert.equal(new Set(reads.map(item => item.call.arguments.path)).size, 26);
    assert.ok(report.modelRequests >= 25); assert.match(result.text, /ORIGIN_F_T8_26/);
    for (const id of ['verify-parent', 'verify-grandchild']) {
      assert.ok(report.subTasks.some(task => task.id === id && task.status === 'completed'), `真实嵌套任务未完成：${id}`);
    }
    for (const path of result.text.match(/chain\/[0-9a-f-]+\.txt/g) || []) assert.ok(sourceFiles.includes(path), '总结不得编造节点路径');
  }
  if (scenario === 5) {
    const isolatedCommands = report.commands.filter(command => resolve(command.workspacePath) !== workspace);
    assert.ok(isolatedCommands.filter(command => command.result.exit_code !== 0).length >= 3, '隔离fix子任务的三次真实失败必须留证');
    assert.ok(isolatedCommands.some(command => command.result.exit_code === 0), '隔离fix子任务必须实际验证成功');
    assert.ok(!report.tools.some(({ call }) => ['write_file', 'replace_text', 'batch_replace', 'rename_symbol'].includes(call.name)), '父任务不得代修');
    assert.ok(report.subTasks.some(task => task.agentProfileId === 'fix' && task.status === 'completed'));
    assert.deepEqual(report.changed, ['src/math.js']);
  }
  if ([1, 2, 5].includes(scenario)) assert.equal(result.verification?.status, 'passed');
  report.status = 'passed';
} catch (error) { report.error = String(error); process.exitCode = 1; }
finally {
  await flushNativeWorkspaceLock();
  report.seconds = (performance.now() - started) / 1000;
  report.sourceSha256 = createHash('sha256').update(await readFile(new URL('../src/api/agent.ts', import.meta.url))).digest('hex');
  const serialized = JSON.stringify(report, null, 2);
  assert.ok(!serialized.includes(apiKey), '报告不能包含凭据');
  apiKey = '';
  await writeFile(join(evidence, 'report.json'), serialized);
  globalThis.fetch = fetchRequest;
  console.log(JSON.stringify({ status: report.status, scenario, seconds: report.seconds, requests: report.networkRequests, error: report.error }));
}
