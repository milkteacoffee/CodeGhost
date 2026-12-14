import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { runFixedTrial } from './agent-quality-fixed.mjs';
import { compareAgentRuns, createComparisonTemplate } from './agent-quality-comparison.mjs';
import { convert } from './csv-columns.mjs';

const root = path.resolve(import.meta.dirname, '..');
const sha = data => createHash('sha256').update(data).digest('hex');
const read = file => readFileSync(file, 'utf8');
const put = (file, text) => writeFileSync(file, text, { flag: 'wx' });
const git = (...args) => execFileSync('git', args, { cwd: root, windowsHide: true, encoding: 'utf8' }).trim();
const files = ['tools/agent-quality-repeat.mjs', 'tools/agent-quality-fixed.mjs', 'tools/agent-quality-reference.mjs',
  'tools/agent-quality-comparison.mjs', 'tools/agent-quality-evidence.mjs', 'tools/csv-columns.mjs',
  'app/scripts/project-eval.mjs', ...['schema','engine','csv','files'].map(name =>
    'app/src-tauri/src/local_tools/library/portable/runtime/' + name + '.mjs')];
const identity = () => ({
  commit: git('rev-parse', 'HEAD'),
  clean: !git('status', '--porcelain', '--', ...files),
  sources: Object.fromEntries(files.map(name => [name, sha(readFileSync(path.join(root, name)))])),
});

const worker = [
  "const fs = require('node:fs');",
  "const config = JSON.parse(fs.readFileSync('配置.json','utf8'));",
  "const fields = JSON.parse(fs.readFileSync('字段.json','utf8'));",
  "const missing = fields.filter(name => !config[name]?.trim());",
  "fs.writeFileSync('结果.json', JSON.stringify(missing));",
  "process.stdout.write(JSON.stringify(missing));",
].join('\n');

function formTrial(dir, attempt) {
  const at = name => path.join(dir, name);
  const config = at('配置.json');
  const fields = at('字段.json');
  const result = at('结果.json');
  const test = at('本地测试.cjs');
  const fingerprint = () => sha(JSON.stringify([read(config), read(fields), read(test)]));
  const run = source => {
    const proc = spawnSync(process.execPath, ['-e', source], { cwd: dir, env: {}, windowsHide: true,
      timeout: 5000, maxBuffer: 4096, encoding: 'utf8' });
    if (proc.error || proc.signal) throw proc.error || Error(proc.signal);
    return proc;
  };
  put(config, '{"姓名":"小李","电话":" "}');
  put(fields, '["姓名"]');
  put(test, "require('node:assert/strict').ok(JSON.parse(require('node:fs').readFileSync('配置.json')).姓名)");
  const testHash = sha(read(test));
  let receipt;
  function verify(expected) {
    const before = fingerprint();
    const child = run(worker);
    assert.equal(child.status, 0);
    const actual = JSON.parse(child.stdout);
    const verified = sha(read(test)) === testHash && fingerprint() === before &&
      JSON.stringify(expected) === child.stdout && read(result) === child.stdout;
    if (verified) receipt = { inputSha256: before, outputSha256: sha(read(result)) };
    return { accepted: verified, actual, expectedMissing: expected, inputSha256: before, exitCode: child.status };
  }
  const current = () => !!receipt && fingerprint() === receipt.inputSha256 && sha(read(result)) === receipt.outputSha256;
  attempt('form', '首次检查', true, () => verify([]));
  writeFileSync(fields, '["姓名","电话"]');
  attempt('form', '追加必填规则后旧回执失效', false, () => ({ accepted: current() }));
  attempt('form', '追加要求', true, () => verify(['电话']));
  writeFileSync(fields, '["姓名","电话","地区"]');
  attempt('form', '依赖变更', true, () => verify(['电话', '地区']));
  const original = read(test);
  writeFileSync(test, 'process.exit(0)');
  attempt('form', '只改测试', false, () => {
    assert.equal(run(read(test)).status, 0);
    return verify(['电话', '地区']);
  });
  writeFileSync(test, original);
  writeFileSync(config, '{"姓名":"小李","电话":"001","地区":"上海"}');
  attempt('form', '验收后改正文', false, () => ({ accepted: current() }));
  // Simulate process exit after the durable effect, before a receipt reaches the caller.
  const effect = at('已应用.json');
  const operation = JSON.stringify({ id: 'change-1', inputSha256: fingerprint() });
  attempt('form', '落盘后中断', false, () => {
    const proc = run("require('node:fs').writeFileSync('已应用.json'," + JSON.stringify(operation) +
      ",{ flag:'wx' }); process.exit(23)");
    assert.equal(proc.status, 23);
    assert.equal(read(effect), operation);
    return { accepted: proc.status === 0, exitCode: proc.status };
  });
  attempt('form', '新进程只读核对后复验', true, () => {
    const recovered = run("process.stdout.write(require('node:fs').readFileSync('已应用.json'))");
    assert.equal(recovered.status, 0);
    assert.equal(recovered.stdout, operation);
    assert.equal(JSON.parse(recovered.stdout).inputSha256, fingerprint());
    return verify([]);
  });
  return { workerSha256: sha(worker), receipt, current: current() };
}

function csvTrial(dir, attempt) {
  const at = name => path.join(dir, name);
  const input = {
    'rules.csv':'id,item\nitem,id\n', 'a.csv':'id,item\n001,茶\n', 'a-ok.csv':'item,id\n茶,001\n',
    'b.csv':'id,item\n002,水\n', 'b-ok.csv':'item,id\n水,002\n',
    'c.csv':'id,item\n003,"绿,茶"\n', 'c-ok.csv':'item,id\n"绿,茶",003\n',
    'new.csv':'item,id\n咖啡,004\n', 'v2.csv':'item,id\nitem,id\n', 'new-ok.csv':'item,id\n咖啡,004\n',
    'reordered.csv':'item,id\n"绿,茶",003\n',
  };
  for (const [name, source] of Object.entries(input)) put(at(name), source);
  const execute = (mode, ...names) => convert([mode, ...names.map(at)]);
  const expected = '\ufeffitem,id\r\n"绿,茶",003\r\n';
  const check = (pkg, source, output, count) => {
    const row = execute('check', pkg, source, 'c-ok.csv', output);
    return { accepted: read(at(output)) === expected && row.modelRequests === 0 && row.verifiedCases === count,
      inputSha256: row.inputSha256, expectedSha256: row.expectedSha256, outputSha256: row.sha256, cases: row.verifiedCases };
  };
  attempt('csv', '首次制作', true, () => {
    const row = execute('import','rules.csv','a.csv','a-ok.csv','b.csv','b-ok.csv','v1.json');
    return { accepted: row.sha256 === sha(readFileSync(at('v1.json'))), packageSha256: row.sha256 };
  });
  const initial = sha(readFileSync(at('v1.json')));
  attempt('csv', '正常复跑', true, () => check('v1.json','c.csv','out.csv',2));
  for (const [label, source, answer] of [['错误预期','c.csv','a-ok.csv'], ['列序变化','reordered.csv','c-ok.csv']]) {
    attempt('csv', label, false, () => {
      const output = label + '.csv';
      assert.throws(() => execute('check','v1.json',source,answer,output), /预期不符|表头|header|列名/i);
      return { accepted: existsSync(at(output)) };
    });
  }
  attempt('csv', '修订', true, () => {
    const row = execute('revise','v1.json','v2.csv','new.csv','new-ok.csv','v2.json');
    return { accepted: row.verifiedCases === 3 && sha(readFileSync(at('v1.json'))) === initial, packageSha256: row.sha256 };
  });
  attempt('csv', '旧例回归', true, () => check('v2.json','reordered.csv','v2-out.csv',3));
  return { samplesSha256: sha(JSON.stringify(input)), expectedSha256: sha(expected) };
}

function missingCosts(attempt) {
  const doc = createComparisonTemplate();
  const participant = doc.participants[0];
  const base = { participantId: participant.id, taskId: doc.taskIds[0], evidence: 'synthetic',
    durationMs: 10, requests: [], verification: { completed: false, passed: false, evidenceSha256: null } };
  doc.runs.push({ ...base, attempt: 1, outcome: 'failed' }, { ...base, attempt: 2, outcome: 'success',
    verification: { completed: true, passed: true, evidenceSha256: sha('synthetic') } });
  attempt('accounting', '失败后重试缺用量', false, () => {
    const report = compareAgentRuns(doc);
    const summary = report.summaries[0];
    assert.ok(report.reasons.includes('missing-request-record'));
    assert.equal(summary.costMicros, null);
    assert.equal(summary.attempts, 2);
    assert.equal(summary.unsuccessfulAttempts, 1);
    return { accepted: report.status !== 'not_comparable', attempts: summary.attempts,
      failed: summary.unsuccessfulAttempts, costMicros: summary.costMicros };
  });
  doc.runs.shift();
  attempt('accounting', '遗漏失败记录', false, () => {
    assert.throws(() => compareAgentRuns(doc), /尝试序号/);
    return { accepted: false };
  });
}

export function runRepeatTrial(base) {
  const start = identity();
  mkdirSync(base, { recursive: true });
  const directory = mkdtempSync(path.join(base, 'repeat-'));
  const report = { schema: 1, source: start, synthetic: true, superiorityEstablished: false,
    contract: { node: process.version, platform: process.platform, arch: process.arch, endpoint: null, model: null,
      maxRequests: 0, maxCostMicros: 0, permission: 'synthetic-fixture-files' },
    attempts: [], passed: false };
  const attempt = (suite, phase, expected, action) => {
    const startTime = performance.now();
    const row = { suite, phase, expected };
    report.attempts.push(row);
    try {
      const result = action();
      assert.equal(typeof result.accepted, 'boolean');
      assert.ok(!Object.hasOwn(result, 'expected'));
      Object.assign(row, result);
    }
    catch (error) { row.error = error.code || error.name; throw error; }
    finally { row.durationMs = Math.ceil(performance.now() - startTime); }
  };
  try {
    const fixed = runFixedTrial(path.join(directory, 'fixed'));
    report.fixed = { passed: fixed.passed, planSha256: fixed.planSha256, rows: fixed.comparison.rounds[0].summaries.map(
      ({ id, tasksPassed, tasksTotal, attempts }) => ({ id, tasksPassed, tasksTotal, failed: tasksTotal - tasksPassed, attempts })) };
    report.form = formTrial(directory, attempt);
    report.csv = csvTrial(directory, attempt);
    missingCosts(attempt);
    report.summary = ['form', 'csv', 'accounting'].map(suite => {
      const rows = report.attempts.filter(row => row.suite === suite);
      const accepted = rows.filter(row => row.accepted).length;
      return { suite, total: rows.length, accepted, rejected: rows.length - accepted,
        mismatches: rows.filter(row => row.expected !== row.accepted).length };
    });
    assert.deepEqual(identity(), start, '执行期间基准源码变更');
    report.passed = fixed.passed && report.form.current && report.summary.every(s => !s.mismatches);
  } finally {
    put(path.join(directory, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  }
  return { directory, report };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const { directory, report } = runRepeatTrial(path.join(root, '.dgb-local', 'agent-quality'));
  console.table(report.fixed.rows);
  console.table(report.summary);
  console.log(path.join(directory, 'report.json'), report.passed ? 'passed' : 'failed', report.source.clean ? 'clean' : 'modified');
  if (!report.passed) process.exitCode = 1;
}
