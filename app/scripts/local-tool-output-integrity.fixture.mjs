import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { pathToFileURL } from 'node:url';

const [operation, entryPath, packagePath, input, directory, mode, phase = 'sync'] = process.argv.slice(2);
const originalSync = fs.fsyncSync;
const originalRead = fs.readSync;
const originalStat = fs.statSync;
const target = path.resolve(directory, 'result.csv');
let outputDescriptor;
let mutationApplied = false;
const mutationSource = [
  "import fs from 'node:fs';",
  'const [target, mode] = process.argv.slice(1);',
  "if (mode === 'append') fs.appendFileSync(target, Buffer.from([50, 13, 10]));",
  "else if (mode === 'truncate') fs.truncateSync(target, fs.statSync(target).size - 1);",
  'else { const bytes = fs.readFileSync(target); bytes[0] ^= 1; fs.writeFileSync(target, bytes); }',
].join('');

function mutate() {
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', mutationSource, target, mode], {
    encoding: 'utf8', windowsHide: true, timeout: 10000,
  });
  if (child.error || child.status !== 0) {
    throw Error(child.error?.message || child.stderr || 'Mutation subprocess failed');
  }
  mutationApplied = true;
}

function installHooks() {
  fs.fsyncSync = descriptor => {
    const result = originalSync(descriptor);
    outputDescriptor = descriptor;
    if (!mutationApplied && phase === 'sync') { mutate(); }
    return result;
  };
  fs.readSync = (descriptor, ...parameters) => {
    const result = originalRead(descriptor, ...parameters);
    if (!mutationApplied && phase === 'read' && descriptor === outputDescriptor) { mutate(); }
    return result;
  };
  fs.statSync = (filename, ...parameters) => {
    if (!mutationApplied && phase === 'final-stat' && outputDescriptor !== undefined
      && typeof filename === 'string' && path.resolve(filename) === target) { mutate(); }
    return originalStat(filename, ...parameters);
  };
  syncBuiltinESMExports();
}

try {
  if (!['run', 'writer'].includes(operation) || !['append', 'truncate', 'overwrite'].includes(mode)
    || !['sync', 'read', 'final-stat'].includes(phase)) { throw Error('Unsupported output integrity probe'); }
  const entry = await import(pathToFileURL(entryPath));
  installHooks();
  const receipt = operation === 'run'
    ? entry.run(['run', packagePath, '--allow-local', '--input', input, '--out', directory])
    : { status: 'succeeded', modelRequests: 0,
      artifact: entry.writeNew(directory, 'result.csv', fs.readFileSync(input)) };
  if (!mutationApplied) { throw Error('Scheduled mutation did not run'); }
  console.log(JSON.stringify({ ...receipt, mutationApplied }));
} catch (error) {
  console.error(JSON.stringify({ status: 'failed', error: error.message, mutationApplied, modelRequests: 0,
    causes: error.errors?.map(cause => cause.message) }));
  process.exitCode = 1;
} finally {
  fs.fsyncSync = originalSync;
  fs.readSync = originalRead;
  fs.statSync = originalStat;
  syncBuiltinESMExports();
}
