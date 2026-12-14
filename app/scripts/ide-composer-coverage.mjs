import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(new URL('../package.json', import.meta.url));
const { SourceMapConsumer } = require('source-map-js');
const evidence = path.resolve(root, process.env.CODEGHOST_IDE_EVIDENCE || '.dgb-local/idea-composer-20261203');
const coverage = JSON.parse(await readFile(path.join(evidence, 'coverage.json'), 'utf8'));
const map = JSON.parse(await readFile(path.join(evidence, 'browser-build/workbench.js.map'), 'utf8'));
const base = process.env.CODEGHOST_COVERAGE_BASE || '4cc57588e13e1a63db3b61774805bcf5ac15ac1b';
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 4000000, timeout: 20000 });
const changes = new Map();
let file;
for (const line of git('diff', base, '--unified=0', '--', 'app/src').split('\n')) {
  if (line.startsWith('+++ b/')) { file = line.slice(6).trim(); changes.set(file, new Set()); }
  const hunk = /^@@ .*\+(\d+)(?:,(\d+))? @@/.exec(line);
  if (hunk) for (let i = +hunk[1]; i < +hunk[1] + +(hunk[2] ?? 1); i++) changes.get(file).add(i);
}
for (const file of git('ls-files', '--others', '--exclude-standard', '--', 'app/src').trim().split('\n').filter(Boolean)) {
  if (!file.includes('__tests__') && /\.tsx?$/.test(file)) changes.set(file, new Set((await readFile(path.join(root, file), 'utf8')).split('\n').map((_, i) => i + 1)));
}
const modules = {};
const consumer = new SourceMapConsumer(map);
for (const script of coverage.filter(item => item.source?.includes('sourceMappingURL=workbench.js.map'))) {
  const starts = [0];
  for (let i = 0; i < script.source.length; i++) if (script.source[i] === '\n') starts.push(i + 1);
  const ranges = script.functions.flatMap(fn => fn.ranges).sort((a, b) => (a.endOffset - a.startOffset) - (b.endOffset - b.startOffset));
  const count = at => ranges.find(range => range.startOffset <= at && range.endOffset > at)?.count ?? 0;
  const key = source => source.includes('/src/') ? 'app/src/' + source.split('/src/')[1] : source;
  consumer.eachMapping(mapping => {
    if (!mapping.source || !mapping.originalLine) return;
    const file = key(mapping.source);
    if (!changes.get(file)?.has(mapping.originalLine) || file.includes('__tests__')) return;
    const module = modules[file] ??= { lines: {}, functions: {}, blocks: {} };
    const at = starts[mapping.generatedLine - 1] + mapping.generatedColumn;
    module.lines[mapping.originalLine] = (module.lines[mapping.originalLine] ?? false) || count(at) > 0;
  });
  for (const fn of script.functions) for (const [i, range] of fn.ranges.entries()) {
    let line = 0;
    while (line + 1 < starts.length && starts[line + 1] <= range.startOffset) line++;
    const mapping = consumer.originalPositionFor({ line: line + 1, column: range.startOffset - starts[line] });
    if (!mapping.source) continue;
    const file = key(mapping.source);
    if (!changes.get(file)?.has(mapping.line) || file.includes('__tests__')) continue;
    const module = modules[file] ??= { lines: {}, functions: {}, blocks: {} };
    const bucket = i === 0 ? module.functions : module.blocks;
    const id = mapping.line + ':' + range.startOffset;
    bucket[id] = (bucket[id] ?? false) || range.count > 0;
  }
}
const metric = values => ({ covered: values.filter(Boolean).length, total: values.length, percent: values.length ? 100 * values.filter(Boolean).length / values.length : 100 });
const report = { scope: '本轮变更可执行界面代码的真实浏览器 V8 覆盖，经 source map 映射；blocks 为 V8 块范围。', modules: {}, metrics: {} };
for (const [file, buckets] of Object.entries(modules)) report.modules[file] = Object.fromEntries(Object.entries(buckets).map(([type, data]) => [type,
  { ...metric(Object.values(data)), missing: Object.keys(data).filter(key => !data[key]) }]));
for (const type of ['lines', 'functions', 'blocks']) report.metrics[type] = metric(Object.values(modules).flatMap(buckets => Object.values(buckets[type])));
const output = path.join(root, '.dgb-local/coverage/idea-composer-20261203');
await mkdir(output, { recursive: true });
await writeFile(path.join(output, 'browser.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report));
if (!Object.keys(modules).length) throw new Error('缺少可映射的运行覆盖数据');
if (report.metrics.lines.percent < 90 || report.metrics.functions.percent < 90 || report.metrics.blocks.percent < 80) process.exitCode = 1;
