import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { pathToFileURL } from 'node:url';

const [runnerPath, packagePath, input, directory, mode, phase = 'scan:1'] = process.argv.slice(2);
const allowedModes = ['populate', 'replace', 'replace-empty'];
const allowedPhases = ['scan:1', 'scan:2', 'scan:3', 'sync'];
if (!allowedModes.includes(mode) || !allowedPhases.includes(phase)) throw Error('Unsupported mutation probe');
const originalScan = fs.readdirSync;
const originalSync = fs.fsyncSync;
let scans = 0;
let mutationApplied = false;
const mutationSource = [
  "import fs from 'node:fs';",
  "import path from 'node:path';",
  'const [directory, mode] = process.argv.slice(1);',
  "if (mode !== 'populate') { fs.renameSync(directory, directory + '-original'); fs.mkdirSync(directory); }",
  "if (mode !== 'replace-empty') fs.writeFileSync(path.join(directory, 'unrelated.txt'), 'keep foreign file');",
].join('');
function mutate() {
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', mutationSource, directory, mode], {
    encoding: 'utf8', windowsHide: true, timeout: 10000,
  });
  if (child.error || child.status !== 0) throw Error(child.error?.message || child.stderr || 'Mutation child failed');
  mutationApplied = true;
}
try {
  const { run } = await import(pathToFileURL(runnerPath));
  fs.readdirSync = (target, ...parameters) => {
    const entries = originalScan(target, ...parameters);
    if (path.resolve(target) === path.resolve(directory)) {
      scans += 1;
      if (!mutationApplied && phase === 'scan:' + scans) mutate();
    }
    return entries;
  };
  fs.fsyncSync = descriptor => {
    const result = originalSync(descriptor);
    if (!mutationApplied && phase === 'sync') mutate();
    return result;
  };
  syncBuiltinESMExports();
  const receipt = run(['run', packagePath, '--allow-local', '--input', input, '--out', directory]);
  if (!mutationApplied) throw Error('Scheduled mutation did not run');
  console.log(JSON.stringify({ ...receipt, mutationApplied }));
} catch (error) {
  console.error(JSON.stringify({ status: 'failed', error: error.message, mutationApplied, modelRequests: 0,
    causes: error.errors?.map(cause => cause.message) }));
  process.exitCode = 1;
} finally {
  fs.readdirSync = originalScan;
  fs.fsyncSync = originalSync;
  syncBuiltinESMExports();
}
