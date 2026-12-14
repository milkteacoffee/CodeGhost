import path from 'node:path';
import * as fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
import { ensure, spec, strictParse, validatePackage, sha } from './schema.mjs';
import { execute, verifyPackage } from './engine.mjs';
import { readSafe, resolveBlobs, safePath, writeNew } from './files.mjs';
export function run(args) {
  ensure(spec.nodeMajors.includes(Number(process.versions.node.split('.')[0])),'Only existing compatible Node 22/24 supported; nothing installed automatically');
  const [command,packagePath,...options] = args; ensure(['inspect','verify','run'].includes(command) && packagePath,'Usage: runner.mjs inspect|verify|run ABS_PACKAGE [--allow-local --samples ABS_DIR --out ABS_EMPTY_DIR --input ABS_CSV ...]');
  const values = {inputs:[]};
  for (let index = 0; index < options.length; index += 1) {
    const option = options[index];
    if (option === '--allow-local') { ensure(!values.allowed,'Duplicate authorization'); values.allowed = true; continue; }
    ensure(['--samples','--out','--input'].includes(option) && options[index + 1],'Unknown or missing option'); const value = options[++index];
    if (option === '--input') values.inputs.push(value); else { const key = option.slice(2); ensure(!values[key],'Duplicate option'); values[key] = value; }
  }
  const raw = readSafe(packagePath,spec.packageBytes); const text = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(raw); const packageItem = validatePackage(strictParse(text));
  const sourceHash = sha(raw);
  if (command === 'inspect') { ensure(!values.allowed && !values.samples && !values.out && !values.inputs.length,'inspect only reads the package'); return {status:'review_only',packageSha256:sourceHash,package:packageItem,warning:'Not a signature. No sample paths, prior grants or historical passes are trusted. No execution or network.'}; }
  ensure(values.allowed,'Explicit --allow-local required before local sample verification/execution');
  ensure(command === 'run' || !values.out && !values.inputs.length,'verify does not write files or accept new batch input');
  const started = performance.now(); const check = () => ensure(performance.now() - started <= spec.executionMs,'Cooperative execution time limit');
  const samples = resolveBlobs(packageItem,values.samples,check); const proofs = verifyPackage(packageItem,samples,check); ensure(proofs.every(proof => proof.passed),'Independent local sample verification failed; no output');
  if (command === 'verify') return {status:'locally_verified',packageSha256:sourceHash,proofs,modelRequests:0};
  ensure(values.inputs.length >= 1 && values.inputs.length <= spec.inputFiles && values.out,'New authorized inputs and an empty output directory required');
  const out = safePath(values.out,true); ensure(fs.readdirSync(out.path).length === 0,'Output directory must be empty');
  const identities = new Set(); let total = 0;
  const inputs = values.inputs.map(input => { const metadata = safePath(input).metadata; const identity = metadata.dev + ':' + metadata.ino; ensure(!identities.has(identity),'Duplicate input file'); identities.add(identity); const bytes = readSafe(input,spec.fileBytes); total += bytes.length; ensure(total <= spec.sourceBytes,'Input total limit'); return bytes; });
  check(); const result = execute(packageItem.contract,inputs,check); ensure(result.output,'Batch rejected; no partial file'); check();
  const artifact = writeNew(out.path,'result.csv',result.output,out.metadata); return {status:'succeeded',packageSha256:sourceHash,modelRequests:0,counts:result.counts,artifact:{path:artifact.path,sha256:artifact.sha256,bytes:artifact.bytes},proofs};
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try { console.log(JSON.stringify(run(process.argv.slice(2)),null,2)); }
  catch (error) { console.error(JSON.stringify({status:'failed',error:error.message,modelRequests:0})); process.exitCode = 1; }
}
