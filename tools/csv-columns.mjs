import path from 'node:path';
import { mkdtempSync, renameSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { ensure, spec, sha, strictParse, validatePackage, validateContract, references } from '../app/src-tauri/src/local_tools/library/portable/runtime/schema.mjs';
import { parseCsv, encodeCsv } from '../app/src-tauri/src/local_tools/library/portable/runtime/csv.mjs';
import { verifyPackage, formula, execute } from '../app/src-tauri/src/local_tools/library/portable/runtime/engine.mjs';
import { readSafe, safePath, resolveBlobs, writeNew } from '../app/src-tauri/src/local_tools/library/portable/runtime/files.mjs';

function checked(pkg) {
  validatePackage(pkg);
  const c = pkg.contract;
  ensure(c.delimiter === 'comma' && !c.filters.length && !c.uniqueKey.length
    && c.fields.every(f => f.kind === 'string' && !f.required && !formula(f.name))
    && c.output.every(m => m.from === m.to), 'Only simple comma-separated column selection is supported');
  const samples = resolveBlobs(pkg, undefined, () => {});
  ensure(verifyPackage(pkg, samples).every(p => p.passed), 'Sample verification failed');
  return c;
}

const decode = bytes => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
function makePackage([rule, input, expected, holdout, answer]) {
  const rows = parseCsv(readSafe(path.resolve(rule), spec.fileBytes), ',');
  ensure(rows.length === 2, 'Expected two CSV records');
  const [header, selected] = rows;
  const contract = validateContract({
    schemaVersion: 1, toolId: 'columns', name: 'CSV columns', delimiter: 'comma',
    fields: header.map(name => ({ name, kind: 'string', required: false })),
    output: selected.map(from => ({ from, to: from })), filters: [], uniqueKey: [],
    policies: { unknownColumns: 'reject', invalidRows: 'fail', duplicateKeys: 'fail',
      blankRows: 'reject', formulaCells: 'reject' },
  });
  const blobs = new Map();
  function blob(file) {
    const data = readSafe(path.resolve(file), spec.fileBytes);
    const ref = { sha256: sha(data), bytes: data.length };
    blobs.set(ref.sha256, { ...ref, name: ref.sha256 + '.csv', content: decode(data) });
    return ref;
  }
  const pairs = [[input, expected], [holdout, answer]].map(pair => pair.map(blob));
  const parsed = pairs.map(([ref]) => parseCsv(Buffer.from(blobs.get(ref.sha256).content), ','));
  ensure(parsed.every(batch => batch.length > 1) && JSON.stringify(parsed[0]) !== JSON.stringify(parsed[1]),
    'Supply two distinct nonempty input batches');
  const sourceId = sha(Buffer.from(JSON.stringify({ contract, pairs })));
  const cases = pairs.map(([source, result], index) => {
    const role = index ? 'holdout' : 'protected';
    return { id: role, label: role, role, originVersion: sourceId, revisions: [],
      inputs: [source], expected: { kind: 'output', blob: result } };
  });
  const pkg = { schemaVersion: 1, format: spec.format, engine: spec.engine, runtime: spec.runtime,
    license: 'UNLICENSED', sourceId, version: 1, highWatermark: 1, contract, cases,
    lineage: [{ sourceId, parentId: null, version: 1, payloadIncluded: true }], blobs: [...blobs.values()] };
  checked(pkg);
  const result = Buffer.from(JSON.stringify(pkg));
  ensure(result.length <= spec.packageBytes, 'Package size limit');
  return { data: result, contract };
}

export function revisionPlan(filename) {
  const raw = readSafe(path.resolve(filename), spec.packageBytes);
  const pkg = strictParse(decode(raw));
  const contract = checked(pkg);
  ensure(pkg.cases.length < spec.cases && pkg.highWatermark < spec.versions
    && pkg.cases.every(c => c.inputs.length === 1 && c.expected.kind === 'output' && c.revisions.length < spec.revisions),
    '仅支持单输入且有输出预期的样本，请检查版本、修订和样本数量上限。');
  return { pkg, contract, hash:sha(raw) };
}

export function inspectRevision(contract, rule) {
  const raw = readSafe(path.resolve(rule), spec.fileBytes);
  const rows = parseCsv(raw, ',');
  const previousInput = contract.fields.map(f => f.name);
  ensure(rows.length === 2 && rows[0].length === previousInput.length
    && new Set(rows[0]).size === previousInput.length && rows[0].every(name => previousInput.includes(name)),
    '修订只允许调整输入列顺序，不能新增、缺少、改名或重复列。');
  const order = rows[0].map(name => previousInput.indexOf(name));
  const reordered = order.some((index, i) => index !== i);
  const previous = contract.output.map(m => m.from);
  const changedOutput = JSON.stringify(previous) !== JSON.stringify(rows[1]);
  ensure(reordered || changedOutput, '输入和输出列没有变化。');
  const fields = order.map(index => contract.fields[index]);
  const output = rows[1].map(from => ({ from, to:from }));
  validateContract({ ...contract, fields, output });
  return { previousInput, previous, order, reordered, changedOutput, fields, output, ruleHash:sha(raw) };
}

function revise([filename, rule, ...args], expectedHash, expectedRuleHash) {
  const { pkg, contract, hash } = revisionPlan(filename);
  ensure(!expectedHash || hash === expectedHash, '工具包已变化，请重新选择。');
  const { previousInput, previous, order, reordered, changedOutput, fields, output, ruleHash } = inspectRevision(contract,rule);
  ensure(!expectedRuleHash || expectedRuleHash === ruleHash, '列规则已变化，请重新选择。');
  ensure(args.length === (changedOutput ? pkg.cases.length + 2 : 2),
    changedOutput ? '请按原顺序提供每组历史预期，最后提供一组新输入和预期。' : '仅换序时只需新输入和预期。');
  Object.assign(contract,{ fields, output });
  const blobs = new Map(pkg.blobs.map(b => [b.sha256,b]));
  const add = file => register(readSafe(path.resolve(file), spec.fileBytes));
  function register(bytes) {
    const ref = { sha256:sha(bytes), bytes:bytes.length };
    blobs.set(ref.sha256, { ...ref, name:ref.sha256+'.csv', content:decode(bytes) });
    return ref;
  }
  if (reordered) {
    for (const item of pkg.cases) {
      const old = parseCsv(Buffer.from(blobs.get(item.inputs[0].sha256).content), ',');
      item.inputs = [register(encodeCsv(old.map(row => order.map(index => row[index])), ','))];
    }
  }
  const fresh = add(args.at(-2));
  const signature = ref => {
    const parsed = parseCsv(Buffer.from(blobs.get(ref.sha256).content), ',');
    ensure(parsed.length > 1, '输入只有表头。');
    return sha(Buffer.from(JSON.stringify(parsed)));
  };
  const freshId = signature(fresh);
  ensure(pkg.cases.every(c => signature(c.inputs[0]) !== freshId), '新输入与历史样本重复。');
  const at = Date.now();
  for (const [i,c] of pkg.cases.entries()) {
    if (!changedOutput) continue;
    c.revisions.push({ previous:c.expected, reason:'用户重新提供列选择预期', at });
    c.expected = { kind:'output', blob:add(args[i]) };
  }
  const parentId = pkg.sourceId;
  const version = pkg.highWatermark + 1;
  const expected = { kind:'output', blob:add(args.at(-1)) };
  const sourceId = sha(Buffer.from(JSON.stringify({ hash, contract, fresh, expected, outputs:pkg.cases.map(c=>c.expected) })));
  pkg.cases.push({ id:'batch-'+sourceId, label:'批次 '+version, role:'holdout', originVersion:sourceId,
    revisions:[], inputs:[fresh], expected });
  const used = new Set(pkg.cases.flatMap(references).map(ref => ref.sha256));
  pkg.blobs = [...blobs.values()].filter(blob => used.has(blob.sha256));
  pkg.lineage.forEach(node=>{ node.payloadIncluded = false; });
  pkg.lineage.push({ sourceId, parentId, version, payloadIncluded:true });
  Object.assign(pkg,{version,highWatermark:version,sourceId});
  checked(pkg);
  const data = Buffer.from(JSON.stringify(pkg));
  ensure(data.length <= spec.packageBytes,'Package size limit');
  return { data, contract, revision:{ previous, previousInput, reordered, changedOutput, version, verifiedCases:pkg.cases.length, modelRequests:0 } };
}

function checkExpected(rows, filename) {
  const bytes = readSafe(path.resolve(filename), spec.outputBytes);
  const expected = parseCsv(bytes, ',');
  for (let i = 0; i < Math.max(rows.length, expected.length); i++) {
    const actual = rows[i], wanted = expected[i];
    ensure(actual && wanted, '记录数不符（含表头），实际 '+rows.length+' 条，预期 '+expected.length+' 条。');
    for (let j = 0; j < Math.max(actual.length, wanted.length); j++) {
      ensure(actual[j] === wanted[j], '新批次与预期不符（含表头），第 '+(i+1)+' 条记录，第 '+(j+1)+' 列。');
    }
  }
  return sha(bytes);
}

function undoFor(artifact, parent) {
  const directory = path.dirname(artifact.path);
  let used = false;
  return () => {
    ensure(!used, '本次撤销已处理。');
    used = true;
    const matches = (a,b) => a.ino === b.ino && a.dev === b.dev && a.birthtimeMs === b.birthtimeMs;
    const verify = () => {
      ensure(matches(parent,safePath(directory,true).metadata), '输出目录已变化。');
      ensure(matches(artifact.identity,safePath(artifact.path).metadata), '输出文件已替换。');
      ensure(sha(readSafe(artifact.path,artifact.bytes)) === artifact.sha256, '输出内容已变化。');
    };
    verify();
    const backup = mkdtempSync(path.join(directory,'CodeGhost-undo-'));
    const destination = path.join(backup,path.basename(artifact.path));
    safePath(backup,true);
    verify();
    renameSync(artifact.path,destination);
    return destination;
  };
}

export function prepareConversion([mode, ...args], expectedHash, expectedRuleHash) {
  ensure((mode === 'import' && args.length === 5) || (mode === 'export' && args.length === 1)
    || (mode === 'run' && args.length === 2) || (mode === 'check' && args.length === 3)
    || (mode === 'revise' && args.length >= 4),
    'import columns.csv input.csv expected.csv holdout.csv answer.csv new.json | export tool.json new.csv | run tool.json input.csv result.csv | check tool.json input.csv expected.csv result.csv | revise tool.json columns.csv [expected1.csv expected2.csv ...] fresh.csv answer.csv new.json');
  let data, contract, batch, revision;
  if (mode === 'import') ({ data, contract } = makePackage(args));
  else if (mode === 'revise') ({ data, contract, revision } = revise(args, expectedHash, expectedRuleHash));
  else {
    const raw = readSafe(path.resolve(args[0]), spec.packageBytes);
    const pkg = strictParse(decode(raw));
    contract = checked(pkg);
    if (mode === 'run' || mode === 'check') {
      const input = readSafe(path.resolve(args[1]), spec.fileBytes);
      const result = execute(contract, [input]);
      ensure(result.output, '整批未写入，存在列数不符或疑似公式的记录。拒绝行数 '+result.counts.rejected);
      ensure(result.counts.accepted > 0, '输入只有表头，没有数据行。');
      data = result.output;
      batch = { counts:result.counts, packageSha256:sha(raw), inputSha256:sha(input),
        expectedSha256:mode === 'check' ? checkExpected(result.rows,args[2]) : null,
        verifiedCases:pkg.cases.length, modelRequests:0 };
    } else {
      data = encodeCsv([contract.fields.map(f => f.name), contract.output.map(m => m.from)], ',');
    }
  }
  const summary = { mode, bytes: data.length, sha256: sha(data), containsSamples: mode === 'import' || !!revision, ...batch, ...revision };
  return {
    revision: structuredClone(revision),
    batch: structuredClone(batch),
    input: contract.fields.map(f => f.name), output: contract.output.map(m => m.from),
    save(filename, withUndo = false) {
      const output = path.resolve(filename);
      const parent = safePath(path.dirname(output), true).metadata;
      ensure(/^[^:]+$/.test(path.basename(output)), 'Invalid output name');
      const previousMask = process.umask(0o077);
      try {
        const artifact = writeNew(path.dirname(output), path.basename(output), data);
        if (withUndo) return { ...summary, undo:undoFor(artifact,parent) };
      }
      finally { process.umask(previousMask); }
      return summary;
    },
  };
}

export function convert(argv) {
  return prepareConversion(argv.slice(0, -1)).save(argv.at(-1));
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try { console.log(JSON.stringify(convert(process.argv.slice(2)))); }
  catch (error) {
    console.error(error instanceof SyntaxError ? 'Invalid JSON' : error.code || error.message);
    process.exitCode = 1;
  }
}
