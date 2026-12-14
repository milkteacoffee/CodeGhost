import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { appendFile, mkdtemp, readFile, realpath, lstat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ExternalOperationJournal } from '../api/externalOperations';
import { prepareMcpOperation, inspectMcpOperation, recoveryAwareMcpCatalog } from '../api/mcpOperationRecovery';
import { parseMcpRecoveryRules, operationArgumentsDigest } from '../api/externalOperationProof';
import { recoveryServer, recoveryCall } from './mcp-recovery-fixture';

const server = recoveryServer();
const response = (proof: { operationId: string; argumentsDigest?: string }, state = 'completed') => ({ content: [
  { type: 'text', text: JSON.stringify({ operation_id: proof.operationId, arguments_digest: proof.argumentsDigest, state }) },
] });
const fixture = () => {
  const disk = new Map<string, string>();
  return { disk, store: { async read(key: string) { return disk.get(key) ?? null; }, async exchange(key: string, before: string | null, after: string) {
    if ((disk.get(key) ?? null) !== before) return { swapped: false }; disk.set(key, after); return { swapped: true };
  } } };
};

test('仅用户可信映射注入宿主ID，原调用不修改、参数只以摘要落盘', async () => {
  const { proof, call } = prepareMcpOperation(recoveryCall, [server])!;
  assert.notEqual(call.arguments.arguments, recoveryCall.arguments.arguments);
  assert.equal(recoveryCall.arguments.arguments.hasOwnProperty('operation_id'), false);
  assert.equal(call.arguments.arguments.operation_id, proof.operationId);
  assert.equal(call.arguments.arguments.arguments_digest, operationArgumentsDigest(recoveryCall.arguments.arguments));
  assert.equal(prepareMcpOperation(recoveryCall, []), undefined);
  const { disk, store } = fixture(); const journal = new ExternalOperationJournal('session', 'D:/fixture', store);
  await journal.begin(recoveryCall, undefined, proof);
  assert(![...disk.values()].join('').includes('synthetic_private_value'));
  const foreign = structuredClone(recoveryCall); foreign.arguments.arguments.version = 'different';
  await assert.rejects(journal.begin(foreign, undefined, proof), /核对证据无效/);
});
test('改连接、只读信任或适配器映射即失效，不能由普通参数启用', async () => {
  const { proof } = prepareMcpOperation(recoveryCall, [server])!;
  for (const altered of [{ ...server, endpoint: 'different' }, { ...server, codeModeReadOnlyTools: [] },
    { ...server, operationRecoveryTrustDigest: undefined }, { ...server, operationRecovery: [{ id: 'other', writeTool: 'deploy', statusTool: 'deployment_status' }] }]) {
    assert.equal(await inspectMcpOperation(proof, { servers: [altered], allowed: () => true, call: async () => { throw new Error('不应调用'); } }), false);
  }
  assert.throws(() => prepareMcpOperation({ ...recoveryCall, arguments: { ...recoveryCall.arguments, arguments: { operation_id: 'model-supplied' } } }, [server]), /宿主生成/);
});
test('状态服务须精确回显ID和参数摘要；错误、普通文字或其他任务不能解除未知', async () => {
  const { proof } = prepareMcpOperation(recoveryCall, [server])!;
  for (const value of [response(proof, 'pending'), { isError: true, ...response(proof) }, response({ ...proof, operationId: crypto.randomUUID() }),
    { ...response(proof), isError: 'false' }, { ...response(proof), structuredContent: { state: 'failed' } },
    response({ ...proof, argumentsDigest: 'f'.repeat(64) }), { content: [{ type: 'text', text: '全部完成' }] }, { success: true },
    { content: [{ type: 'text', text: 'x'.repeat(64001) }] }]) {
    assert.equal(await inspectMcpOperation(proof, { servers: [server], allowed: () => true, call: async () => value }), false);
  }
  assert.equal(await inspectMcpOperation(proof, { servers: [server], allowed: () => false, call: async () => { throw new Error('无权限不得调用'); } }), false);
  const structuredContent = JSON.parse(response(proof).content[0].text);
  assert.equal(await inspectMcpOperation(proof, { servers: [server], allowed: () => true,
    call: async () => ({ ...response(proof), isError: false, structuredContent }) }), true);
  assert.equal(await inspectMcpOperation(proof, { servers: [server], allowed: (_server, tool, args) => tool === 'deployment_status' && args.operation_id === proof.operationId,
    call: async () => response(proof) }), true);
});
test('新的未知或失败操作不会借用同参数的旧成功记录清除失败债务', async () => {
  const { store } = fixture(); const journal = new ExternalOperationJournal('session', 'D:/fixture', store);
  let plan = prepareMcpOperation(recoveryCall, [server])!; const first = await journal.begin(recoveryCall, undefined, plan.proof);
  await journal.settle(first, recoveryCall, { success: true }); assert.equal((await journal.confirmedMcpFailures()).length, 1);
  plan = prepareMcpOperation(recoveryCall, [server])!; const second = await journal.begin(recoveryCall, undefined, plan.proof);
  assert.equal((await journal.confirmedMcpFailures()).length, 0);
  await journal.settle(second, recoveryCall, { success: false, result: { isError: true }, error: 'synthetic failure' });
  assert.equal((await journal.confirmedMcpFailures()).length, 0);
});
test('目录展示去除宿主专有参数，保留原服务schema供实际RPC校验', () => {
  const tool = { server_id: server.id, server_name: server.name, name: 'deploy', description: 'deploy synthetic', input_schema: {
    type: 'object', properties: { artifact: { type: 'string' }, operation_id: { type: 'string' }, arguments_digest: { type: 'string' } },
    required: ['artifact', 'operation_id', 'arguments_digest'],
  } };
  const shown = recoveryAwareMcpCatalog([tool], [server])[0];
  assert.deepEqual(shown.input_schema.required, ['artifact']); assert.deepEqual(tool.input_schema.required, ['artifact', 'operation_id', 'arguments_digest']);
});
test('适配器格式与参数结构有界，不接受重复工具或同一读写工具', () => {
  for (const value of [null, [{ id: 'x', writeTool: 'a', statusTool: 'a' }], [...server.operationRecovery!, ...server.operationRecovery!]]) assert.throws(() => parseMcpRecoveryRules(value));
  assert.equal(operationArgumentsDigest({ a: 1, b: 2 }), operationArgumentsDigest({ b: 2, a: 1 }));
  let deep: unknown = {}; for (let index = 0; index < 35; index++) deep = { deep };
  assert.throws(() => operationArgumentsDigest(deep), /结构上限/); assert.throws(() => operationArgumentsDigest({ x: 'x'.repeat(64001) }), /字符上限/);
});
test('写入落盘后强制终止进程，多次重启只接受匹配的完成回执', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'codeghost-mcp-interrupt-'));
  const effects = path.join(directory, 'effects.jsonl');
  const filename = path.join(directory, 'journal.json');
  const worker = fileURLToPath(new URL('./mcp-operation-recovery.worker.ts', import.meta.url));
  const options = { cwd: fileURLToPath(new URL('../../', import.meta.url)), timeout: 15000, windowsHide: true };
  let writer: ReturnType<typeof execFile> | undefined;
  let interrupted = false;
  const queries: unknown[] = [];
  const service = createServer(async (request, reply) => {
    try {
      let body = '';
      for await (const chunk of request) body += chunk;
      const { tool, args } = JSON.parse(body);
      const proof = { operationId: args.operation_id, argumentsDigest: args.arguments_digest };
      if (tool === 'deploy') {
        await appendFile(effects, JSON.stringify(proof) + '\n', { flush: true });
        interrupted = writer?.kill('SIGKILL') === true;
        return;
      }
      if (tool !== 'deployment_status') throw new Error('Unexpected tool');
      queries.push(proof);
      const saved = JSON.parse((await readFile(effects, 'utf8')).trim());
      const result = queries.length === 1 ? response(saved, 'running')
        : queries.length === 2 ? response({ ...saved, operationId: crypto.randomUUID() })
        : queries.length === 3 ? response({ ...saved, argumentsDigest: '0'.repeat(64) })
        : response(saved);
      reply.end(JSON.stringify(result));
    } catch {
      reply.writeHead(500).end();
    }
  });
  try {
    await new Promise<void>((resolve, reject) => {
      service.once('error', reject);
      service.listen(0, '127.0.0.1', resolve);
    });
    const endpoint = 'http://127.0.0.1:' + (service.address() as import('node:net').AddressInfo).port;
    const args = (phase: string) => ['--import', 'tsx', worker, phase, filename, endpoint];
    const stopped = await new Promise<boolean>(resolve => {
      writer = execFile(process.execPath, args('interrupt'), options, error => resolve(!!error && interrupted));
    });
    assert.ok(stopped);
    const original = await readFile(effects, 'utf8');
    const saved = JSON.parse(original);
    for (const phase of ['unresolved', 'unresolved', 'unresolved', 'recover']) {
      await promisify(execFile)(process.execPath, args(phase), options);
      assert.equal(await readFile(effects, 'utf8'), original);
    }
    assert.deepEqual(queries, [saved, saved, saved, saved]);
    assert.ok(!(await readFile(filename, 'utf8')).includes('synthetic_private_value'));
  } finally {
    service.closeAllConnections();
    service.close();
    const actual = await realpath(directory);
    assert.equal(path.dirname(actual), await realpath(tmpdir()));
    assert.ok(path.basename(actual).startsWith('codeghost-mcp-interrupt-'));
    assert.equal((await lstat(directory)).isSymbolicLink(), false);
    await rm(actual, { recursive: true, force: true });
  }
});

test('真实HTTP回执丢失后新Node进程仅查询状态，写入始终只有一次', async () => {
  let writes = 0, reads = 0; const operations = new Map<string, string>();
  const service = createServer((request, reply) => {
    let body = ''; request.on('data', chunk => { body += chunk; }); request.on('end', () => {
      const { tool, args } = JSON.parse(body);
      if (tool === 'deploy') { writes++; operations.set(args.operation_id, args.arguments_digest); request.socket.destroy(); return; }
      assert.equal(tool, 'deployment_status'); reads++;
      reply.setHeader('Content-Type', 'application/json'); reply.end(JSON.stringify(response({ operationId: args.operation_id, argumentsDigest: operations.get(args.operation_id) })));
    });
  });
  const directory = await mkdtemp(path.join(tmpdir(), 'codeghost-mcp-recovery-'));
  try {
    await new Promise<void>(resolve => service.listen(0, '127.0.0.1', resolve));
    const endpoint = 'http://127.0.0.1:' + (service.address() as import('node:net').AddressInfo).port;
    const worker = fileURLToPath(new URL('./mcp-operation-recovery.worker.ts', import.meta.url));
    const run = promisify(execFile); const filename = path.join(directory, 'journal.json');
    for (const phase of ['write', 'recover']) {
      await run(process.execPath, ['--import', 'tsx', worker, phase, filename, endpoint], { cwd: fileURLToPath(new URL('../../', import.meta.url)), timeout: 15000, windowsHide: true });
    }
    assert.equal(writes, 1); assert.equal(reads, 1); assert(!(await readFile(filename, 'utf8')).includes('synthetic_private_value'));
  } finally {
    service.closeAllConnections(); service.close();
    const actual = await realpath(directory), parent = await realpath(tmpdir());
    assert.equal(path.dirname(actual), parent);
    assert.ok(path.basename(actual).startsWith('codeghost-mcp-recovery-'));
    assert.equal((await lstat(directory)).isSymbolicLink(), false);
    await rm(actual, { recursive: true, force: true });
  }
});
