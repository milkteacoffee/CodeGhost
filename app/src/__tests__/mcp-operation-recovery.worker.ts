import assert from 'node:assert/strict';
import { readFile, writeFile, rename } from 'node:fs/promises';
import { ExternalOperationJournal } from '../api/externalOperations';
import { prepareMcpOperation, inspectMcpOperation } from '../api/mcpOperationRecovery';
import { recoveryServer, recoveryCall } from './mcp-recovery-fixture';

const [phase, filename, endpoint] = process.argv.slice(2);
const read = async (): Promise<Record<string, string>> => {
  try { return JSON.parse(await readFile(filename, 'utf8')); } catch (error: any) { if (error.code === 'ENOENT') return {}; throw error; }
};
const store = { async read(key: string) { return (await read())[key] ?? null; },
  async exchange(key: string, before: string | null, after: string) {
    const disk = await read(); if ((disk[key] ?? null) !== before) return { swapped: false };
    disk[key] = after; await writeFile(filename + '.pending', JSON.stringify(disk)); await rename(filename + '.pending', filename); return { swapped: true };
  } };
const journal = new ExternalOperationJournal('restart-fixture', 'D:/recovery-fixture', store);
const server = recoveryServer(endpoint);
const rpc = async (_server: string, tool: string, args: Record<string, unknown>) => {
  const response = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tool, args }) });
  assert.equal(response.status, 200); return response.json();
};
if (phase === 'write' || phase === 'interrupt') {
  const plan = prepareMcpOperation(recoveryCall, [server])!;
  const id = await journal.begin(recoveryCall, undefined, plan.proof);
  if (phase === 'interrupt') {
    await rpc(server.id, 'deploy', plan.call.arguments.arguments);
    assert.fail('Interrupted writer received a reply');
  }
  await assert.rejects(rpc(server.id, 'deploy', plan.call.arguments.arguments));
  await journal.settle(id, recoveryCall);
  assert.equal((await journal.pending()).length, 1);
  console.log(JSON.stringify({ phase, pending: 1 }));
} else if (phase === 'recover' || phase === 'unresolved') {
  const another = prepareMcpOperation(recoveryCall, [server])!;
  await assert.rejects(journal.begin(recoveryCall, undefined, another.proof), /OPERATION_OUTCOME_UNKNOWN/);
  await journal.reconcile(async () => false, { inspectMcp: (proof, signal) => inspectMcpOperation(proof, {
    signal, servers: [server], allowed: () => true, call: rpc,
  }) });
  if (phase === 'unresolved') {
    assert.equal((await journal.pending()).length, 1);
    assert.deepEqual(await journal.confirmedMcpFailures(), []);
    await assert.rejects(journal.begin(recoveryCall, undefined, another.proof), /OPERATION_OUTCOME_UNKNOWN/);
  } else {
    assert.equal((await journal.pending()).length, 0);
    assert.equal((await journal.confirmedMcpFailures()).length, 1);
    console.log(JSON.stringify({ phase, pending: 0, confirmed: 1, replayBlockedBeforeQuery: true }));
  }
} else throw new Error('Unknown fixture phase');
