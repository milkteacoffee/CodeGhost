import assert from 'node:assert/strict';
import { readFile, writeFile, rename } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ExternalOperationJournal } from '../api/externalOperations';
import { prepareShellOperation, inspectShellOperation } from '../api/shellOperationRecovery';
import { shellServer, shellWorkspace } from './shell-recovery-fixture';

const [phase, filename, endpoint] = process.argv.slice(2);
const read = async (): Promise<Record<string, string>> => {
  try { return JSON.parse(await readFile(filename, 'utf8')); } catch (error: any) { if (error.code === 'ENOENT') return {}; throw error; }
};
const store = { async read(key: string) { return (await read())[key] ?? null; }, async exchange(key: string, before: string | null, after: string) {
  const disk = await read(); if ((disk[key] ?? null) !== before) return { swapped: false };
  disk[key] = after; await writeFile(filename + '.pending', JSON.stringify(disk)); await rename(filename + '.pending', filename); return { swapped: true };
} };
const source = "await fetch(process.argv[1]+'/publish',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({operation_id:process.env.CODEGHOST_OPERATION_ID,arguments_digest:process.env.CODEGHOST_ARGUMENTS_DIGEST})})";
const call = { name: 'exec_command', arguments: { cmd: process.execPath, args: ['--input-type=module', '-e', source, endpoint], cwd: '.' } };
const server = shellServer(endpoint, call), journal = new ExternalOperationJournal('shell-restart', shellWorkspace, store);
if (phase === 'write') {
  const plan = prepareShellOperation(call, shellWorkspace, [server])!;
  await journal.begin(call, undefined, undefined, plan.proof);
  await assert.rejects(promisify(execFile)(call.arguments.cmd, call.arguments.args, { timeout: 10000, windowsHide: true,
    env: { ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}), ...plan.environment } }));
  assert.equal((await journal.pending()).length, 1);
} else if (phase === 'recover') {
  const pending = await journal.pending(), plan = prepareShellOperation(call, shellWorkspace, [server])!;
  await assert.rejects(journal.begin(call, undefined, undefined, plan.proof), /OPERATION_OUTCOME_UNKNOWN/);
  await journal.reconcile(async () => false, { inspectShell: (proof, signal) => inspectShellOperation(proof, { workspace: shellWorkspace, signal, servers: [server], allowed: () => true,
    call: async (_server, _tool, args) => { const response = await fetch(endpoint + '/status', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(args), signal }); assert.equal(response.status, 200); return response.json(); },
  }) });
  assert.equal((await journal.pending()).length, 0);
  assert.deepEqual(await journal.confirmedShellOperations(pending.map(entry => entry.id)), pending.map(entry => entry.id));
} else throw new Error('Unknown fixture phase');
