import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, realpath, lstat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ExternalOperationJournal } from '../api/externalOperations';
import { prepareShellOperation, inspectShellOperation, shellOperationApprovalReason } from '../api/shellOperationRecovery';
import { parseShellRecoveryRules, shellRuleMatches, shellArgumentsDigest, validShellOperationProof } from '../api/externalShellProof';
import { shellCall, shellServer, shellWorkspace, shellResponse } from './shell-recovery-fixture';

const fixture = () => {
  const disk = new Map<string, string>();
  return { disk, store: { async read(key: string) { return disk.get(key) ?? null; }, async exchange(key: string, before: string | null, after: string) {
    if ((disk.get(key) ?? null) !== before) return { swapped: false }; disk.set(key, after); return { swapped: true };
  } } };
};
test('规则严格拒绝坏格式、越界项目、逃逸cwd、超限和重复项', () => {
  const rule = shellServer().shellRecovery![0];
  for (const value of [undefined, null, false, 1, '[]', {}, [null], ['x'], Array(17).fill(rule)]) assert.throws(() => parseShellRecoveryRules(value));
  for (const workspace of ['/', 'D:/', 'relative/project', 'D:/project/../outside', 'D:/project ']) assert.throws(() => parseShellRecoveryRules([{ ...rule, workspace }]));
  for (const cwd of ['../outside', 'deploy/../../outside', 'D:/outside', '/outside', '\\outside', ' deploy']) assert.throws(() => parseShellRecoveryRules([{ ...rule, cwd }]));
  for (const args of [Array(33).fill('x'), ['x'.repeat(2049)], ['bad\narg']]) assert.throws(() => parseShellRecoveryRules([{ ...rule, args }]));
  assert.throws(() => parseShellRecoveryRules([rule, { ...rule, id: 'different' }]));
  assert.throws(() => parseShellRecoveryRules([rule, { ...rule, args: ['different'] }]));
  assert.deepEqual(parseShellRecoveryRules([]), []);
});
test('准确调用按实际cwd匹配；Windows身份规范化但参数保持精确', () => {
  const server = shellServer(), rule = server.shellRecovery![0];
  const before = JSON.stringify([server, shellCall]);
  assert(shellRuleMatches(rule, { name: 'exec_command', arguments: { cmd: 'NODE', args: shellCall.arguments.args, cwd: 'D:\\SHELL-recovery-fixture' } }, 'd:\\shell-recovery-fixture'));
  for (const call of [{ ...shellCall, arguments: { ...shellCall.arguments, args: ['changed'] } }, { ...shellCall, arguments: { ...shellCall.arguments, cwd: 'other' } }, { ...shellCall, name: 'start_process' }]) assert.equal(shellRuleMatches(rule, call, shellWorkspace), false);
  assert.equal(shellRuleMatches(rule, shellCall, 'D:/other'), false);
  assert.equal(JSON.stringify([server, shellCall]), before);
  assert.equal(shellArgumentsDigest(shellCall, shellWorkspace), shellArgumentsDigest({ ...shellCall, arguments: { ...shellCall.arguments, cwd: shellWorkspace } }, shellWorkspace));
});
test('只有宿主可生成操作ID与最小环境，发布调用不能伪装成验证', () => {
  const server = shellServer(), before = JSON.stringify(shellCall);
  const plan = prepareShellOperation(shellCall, shellWorkspace, [server])!;
  assert(validShellOperationProof(plan.proof));
  assert.deepEqual(Object.keys(plan.environment).sort(), ['CODEGHOST_ARGUMENTS_DIGEST', 'CODEGHOST_OPERATION_ID']);
  assert.equal(plan.environment.CODEGHOST_OPERATION_ID, plan.proof.operationId);
  assert.equal(plan.environment.CODEGHOST_ARGUMENTS_DIGEST, plan.proof.argumentsDigest);
  assert.equal(JSON.stringify(shellCall), before);
  for (const patch of [{ env: {} }, { operation_id: 'model' }, { arguments_digest: 'model' }, { verification: true }]) {
    assert.throws(() => prepareShellOperation({ ...shellCall, arguments: { ...shellCall.arguments, ...patch } }, shellWorkspace, [server]));
  }
  assert.equal(prepareShellOperation(shellCall, shellWorkspace, []), undefined);
});
test('停用连接保留强制审批，多适配器歧义和信任变化阻止写入', () => {
  const server = shellServer();
  assert(shellOperationApprovalReason(shellCall, shellWorkspace, [{ ...server, enabled: false }]));
  for (const changed of [{ ...server, enabled: false }, { ...server, endpoint: 'different' }, { ...server, shellRecoveryTrustDigest: undefined }, { ...server, codeModeReadOnlyTools: [] }]) assert.throws(() => prepareShellOperation(shellCall, shellWorkspace, [changed]));
  assert.throws(() => prepareShellOperation(shellCall, shellWorkspace, [server, { ...server, id: 'another' }]), /多个/);
});
test('回执必须来自当前项目、连接、规则、只读信任及权限', async () => {
  const server = shellServer(), { proof } = prepareShellOperation(shellCall, shellWorkspace, [server])!;
  let calls = 0;
  const call = async () => { calls++; return shellResponse(proof); };
  for (const changed of [{ ...server, endpoint: 'different' }, { ...server, codeModeReadOnlyTools: [] }, { ...server, shellRecoveryTrustDigest: undefined }, { ...server, shellRecovery: [{ ...server.shellRecovery![0], args: ['changed'] }] }]) {
    assert.equal(await inspectShellOperation(proof, { workspace: shellWorkspace, servers: [changed], allowed: () => true, call }), false);
  }
  assert.equal(await inspectShellOperation(proof, { workspace: 'D:/other', servers: [server], allowed: () => true, call }), false);
  assert.equal(await inspectShellOperation(proof, { workspace: shellWorkspace, servers: [server], allowed: () => false, call }), false);
  assert.equal(calls, 0);
  assert.equal(await inspectShellOperation(proof, { workspace: shellWorkspace, servers: [server], allowed: (_server, tool, args) => tool === 'deployment_status' && Object.keys(args).length === 2, call }), true);
  assert.equal(calls, 1);
});
test('旧成功、其他任务、普通文字、错误、pending均不能确认', async () => {
  const server = shellServer(), { proof } = prepareShellOperation(shellCall, shellWorkspace, [server])!;
  for (const value of [shellResponse(proof, 'pending'), shellResponse(proof, 'failed'), { ...shellResponse(proof), isError: true }, shellResponse({ ...proof, operationId: crypto.randomUUID() }), shellResponse({ ...proof, argumentsDigest: 'f'.repeat(64) }), { content: [{ type: 'text', text: '全部完成' }] }, { success: true }, { content: [{ type: 'text', text: 'x'.repeat(64001) }] }, { content: [...shellResponse(proof).content, ...shellResponse(proof).content] }]) {
    assert.equal(await inspectShellOperation(proof, { workspace: shellWorkspace, servers: [server], allowed: () => true, call: async () => value }), false);
  }
  const abort = new AbortController(); abort.abort();
  await assert.rejects(inspectShellOperation(proof, { workspace: shellWorkspace, servers: [server], signal: abort.signal, allowed: () => true }));
});
test('写前日志仅持久化摘要并拒绝不同命令或项目的证明', async () => {
  const { disk, store } = fixture(), journal = new ExternalOperationJournal('shell-session', shellWorkspace, store);
  const { proof } = prepareShellOperation(shellCall, shellWorkspace, [shellServer()])!;
  await assert.rejects(journal.begin({ ...shellCall, arguments: { ...shellCall.arguments, args: ['other'] } }, undefined, undefined, proof), /证据无效/);
  await assert.rejects(new ExternalOperationJournal('shell-session', 'D:/other', store).begin(shellCall, undefined, undefined, proof), /证据无效/);
  await journal.begin(shellCall, undefined, undefined, proof);
  assert(![...disk.values()].join('').includes('synthetic_private_value'));
  await assert.rejects(journal.begin({ ...shellCall, arguments: { ...shellCall.arguments, cmd: 'NODE' } }, undefined, undefined, proof), /OPERATION_OUTCOME_UNKNOWN/);
});
test('新实例只核对指定Shell记录，不能借旧成功确认新未知或清MCP债务', async () => {
  const { store } = fixture(), journal = new ExternalOperationJournal('shell-session', shellWorkspace, store);
  const plan = prepareShellOperation(shellCall, shellWorkspace, [shellServer()])!;
  const first = await journal.begin(shellCall, undefined, undefined, plan.proof);
  await journal.settle(first, shellCall, { success: true });
  const next = prepareShellOperation(shellCall, shellWorkspace, [shellServer()])!;
  const second = await journal.begin(shellCall, undefined, undefined, next.proof);
  const restored = new ExternalOperationJournal('shell-session', shellWorkspace, store);
  assert.deepEqual(await restored.confirmedShellOperations([second]), []);
  assert.deepEqual(await restored.confirmedMcpFailures(), []);
  await restored.reconcile(async () => false, { inspectShell: async proof => proof.operationId === next.proof.operationId });
  assert.deepEqual(await restored.confirmedShellOperations([second]), [second]);
  assert.deepEqual(await restored.confirmedMcpFailures(), []);
});
test('注册恢复协议不绕过旧版无证明的同调用未知记录', async () => {
  const { store } = fixture(), journal = new ExternalOperationJournal('shell-legacy', shellWorkspace, store);
  const call = { ...shellCall, arguments: { ...shellCall.arguments, cmd: 'NODE' } };
  await journal.begin(call);
  const plan = prepareShellOperation(call, shellWorkspace, [shellServer()])!;
  await assert.rejects(journal.begin(call, undefined, undefined, plan.proof), /OPERATION_OUTCOME_UNKNOWN/);
});
test('Shell状态查询共享恢复次数及墙钟预算，预算耗尽保留全部未知', async () => {
  const { store } = fixture(), journal = new ExternalOperationJournal('shell-budget', shellWorkspace, store);
  for (let index = 0; index < 5; index++) {
    const call = { ...shellCall, arguments: { ...shellCall.arguments, args: ['publish.mjs', String(index)] } };
    const plan = prepareShellOperation(call, shellWorkspace, [shellServer('synthetic', call)])!;
    await journal.begin(call, undefined, undefined, plan.proof);
  }
  let calls = 0;
  await journal.reconcile(async () => false, { maximumQueries: 2, inspectShell: async () => { calls++; return false; } });
  assert.equal(calls, 2); assert.equal((await journal.pending()).length, 5);
  await journal.reconcile(async () => false, { maximumMs: 20, inspectShell: async (_proof, signal) => new Promise<boolean>(resolve => signal.addEventListener('abort', () => resolve(false), { once: true })) });
  assert.equal((await journal.pending()).length, 5);
});
test('核对期间证明漂移不确认，取消和查询预算保留未知', async () => {
  const { disk, store } = fixture(), journal = new ExternalOperationJournal('shell-session', shellWorkspace, store);
  const plan = prepareShellOperation(shellCall, shellWorkspace, [shellServer()])!;
  await journal.begin(shellCall, undefined, undefined, plan.proof);
  await journal.reconcile(async () => false, { inspectShell: async () => {
    const value = JSON.parse(disk.get(journal.key)!); value.entries[0].shellProof.ruleDigest = 'a'.repeat(64); value.revision++;
    disk.set(journal.key, JSON.stringify(value)); return true;
  } });
  assert.equal((await journal.pending()).length, 1);
  const abort = new AbortController(); abort.abort();
  await assert.rejects(journal.reconcile(async () => false, { signal: abort.signal, inspectShell: async () => true }));
  assert.equal((await journal.pending()).length, 1);
});
test('真实Shell发布丢失回执后由新进程只查权威状态，写次数保持一', async () => {
  let writes = 0, reads = 0; const completed = new Map<string, string>();
  const service = createServer((request, reply) => {
    let body = ''; request.on('data', chunk => { body += chunk; }); request.on('end', () => {
      const args = JSON.parse(body);
      if (request.url === '/publish') { writes++; completed.set(args.operation_id, args.arguments_digest); request.socket.destroy(); return; }
      assert.equal(request.url, '/status'); reads++;
      reply.setHeader('Content-Type', 'application/json');
      reply.end(JSON.stringify(shellResponse({ operationId: args.operation_id, argumentsDigest: completed.get(args.operation_id) ?? '' }, completed.has(args.operation_id) ? 'completed' : 'pending')));
    });
  });
  const directory = await mkdtemp(path.join(tmpdir(), 'codeghost-shell-recovery-'));
  try {
    await new Promise<void>(resolve => service.listen(0, '127.0.0.1', resolve));
    const endpoint = 'http://127.0.0.1:' + (service.address() as import('node:net').AddressInfo).port;
    const worker = fileURLToPath(new URL('./shell-operation-recovery.worker.ts', import.meta.url));
    const filename = path.join(directory, 'journal.json');
    const inheritedImports = process.execArgv.filter((_arg, index, all) => all[index - 1] === '--import' || all[index] === '--import');
    for (const phase of ['write', 'recover']) await promisify(execFile)(process.execPath, [...inheritedImports, worker, phase, filename, endpoint], { cwd: fileURLToPath(new URL('../../', import.meta.url)), timeout: 20000, windowsHide: true, env: process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {} });
    assert.equal(writes, 1); assert.equal(reads, 1);
    assert(!(await readFile(filename, 'utf8')).includes('/publish'));
  } finally {
    service.closeAllConnections(); service.close();
    const actual = await realpath(directory), parent = await realpath(tmpdir());
    assert.equal(path.dirname(actual), parent); assert(path.basename(actual).startsWith('codeghost-shell-recovery-'));
    assert.equal((await lstat(directory)).isSymbolicLink(), false); await rm(actual, { recursive: true, force: true });
  }
});
