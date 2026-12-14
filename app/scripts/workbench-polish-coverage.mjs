import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repository = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(new URL('../package.json', import.meta.url));
const { SourceMapConsumer } = require('source-map-js');
const ts = require('typescript');
const evidence = path.resolve(process.env.CODEGHOST_POLISH_EVIDENCE || path.join(repository, '.dgb-local/workbench-polish-20261205/browser'));
const changes = new Map(); let file;
const git = (...args) => execFileSync('git', args, { cwd: repository, encoding: 'utf8', timeout: 20000 });
for (const line of git('diff', '--unified=0', '--', 'app/src').split('\n')) {
  if (line.startsWith('+++ b/')) { file = line.slice(6).trim(); changes.set(file, new Set()); }
  const match = /^@@ .*\+(\d+)(?:,(\d+))? @@/.exec(line);
  if (match) for (let row = +match[1]; row < +match[1] + +(match[2] ?? 1); row++) changes.get(file).add(row);
}
for (const file of git('ls-files', '--others', '--exclude-standard', '--', 'app/src').trim().split('\n').filter(Boolean)) {
  if (/\.tsx?$/.test(file) && !file.includes('__tests__')) changes.set(file, new Set((await readFile(path.join(repository, file), 'utf8')).split('\n').map((_, index) => index + 1)));
}
const keyboard = path.join(repository, '.dgb-local/workbench-polish-20261205/keyboard');
const scripts = [...JSON.parse(await readFile(path.join(evidence, 'coverage.json'), 'utf8')),
  ...JSON.parse(await readFile(path.join(keyboard, 'coverage.json'), 'utf8'))];
const modules = {};
const sourceFunctions = new Map();
const key = source => { const value = source.replaceAll('\\', '/'); return value.includes('/src/') ? 'app/src/' + value.split('/src/')[1] : value; };
function functionsFor(filename) {
  if (sourceFunctions.has(filename)) return sourceFunctions.get(filename);
  const source = ts.createSourceFile(filename, readFileSync(path.join(repository, filename), 'utf8'), ts.ScriptTarget.Latest, true,
    filename.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const functions = [];
  const visit = node => {
    if (ts.isFunctionLike(node) && node.body) {
      const start = node.getStart(source), end = node.getEnd();
      const from = source.getLineAndCharacterOfPosition(start), to = source.getLineAndCharacterOfPosition(end);
      if ([...changes.get(filename)].some(line => line >= from.line + 1 && line <= to.line + 1)) {
        const id = (from.line + 1) + ':' + from.character;
        functions.push({ start, end, id, line: from.line });
        (modules[filename] ??= { lines: {}, functions: {}, blocks: {} }).functions[id] ??= false;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source); const result = { source, functions }; sourceFunctions.set(filename, result); return result;
}
function collect(script, map, starts) {
  const consumer = new SourceMapConsumer(map);
  const ranges = script.functions.flatMap(fn => fn.ranges).sort((a, b) => a.startOffset - b.startOffset || b.endOffset - a.endOffset);
  let cursor = 0; const active = [];
  consumer.eachMapping(mapping => {
    const at = starts[mapping.generatedLine - 1] + mapping.generatedColumn;
    while (cursor < ranges.length && ranges[cursor].startOffset <= at) active.push(ranges[cursor++]);
    for (let i = active.length - 1; i >= 0; i--) if (active[i].endOffset <= at) active.splice(i, 1);
    const current = active.reduce((smallest, range) => !smallest || range.endOffset - range.startOffset < smallest.endOffset - smallest.startOffset ? range : smallest, null);
    const filename = key(mapping.source ?? '');
    if (!changes.get(filename)?.has(mapping.originalLine) || filename.includes('__tests__')) return;
    const module = modules[filename] ??= { lines: {}, functions: {}, blocks: {} };
    module.lines[mapping.originalLine] = (module.lines[mapping.originalLine] ?? false) || (current?.count ?? 0) > 0;
  });
  for (const fn of script.functions) for (const [index, range] of fn.ranges.entries()) {
    let low = 0, high = starts.length - 1;
    while (low < high) { const middle = Math.ceil((low + high) / 2); if (starts[middle] <= range.startOffset) low = middle; else high = middle - 1; }
    const mapping = consumer.originalPositionFor({ line: low + 1, column: range.startOffset - starts[low] });
    const filename = key(mapping.source ?? '');
    if (!changes.has(filename) || filename.includes('__tests__') || !mapping.line) continue;
    if (index !== 0 && !changes.get(filename).has(mapping.line)) continue;
    const module = modules[filename] ??= { lines: {}, functions: {}, blocks: {} };
    let id = mapping.line + ':' + mapping.column;
    if (index === 0) {
      // 两种编译器生成的包装与闭包起点不同，按原始TS函数归并，避免重复计算未执行的同一回调。
      const { source, functions } = functionsFor(filename);
      const at = source.getPositionOfLineAndCharacter(mapping.line - 1, mapping.column);
      const owner = functions.filter(item => item.line === mapping.line - 1 && item.start >= at && item.start - at <= 32)
        .sort((a, b) => a.start - b.start)[0]
        ?? functions.filter(item => item.start <= at && item.end >= at).sort((a, b) => a.end - a.start - (b.end - b.start))[0];
      if (!owner) continue;
      id = owner.id;
    }
    const bucket = index === 0 ? module.functions : module.blocks;
    bucket[id] = (bucket[id] ?? false) || range.count > 0;
  }
}
for (const script of scripts) {
  const mapName = /sourceMappingURL=([^\r\n]+)/.exec(script.source ?? '')?.[1];
  if (!mapName || !script.url.startsWith('http://127.0.0.1:')) continue;
  const mapFile = script.url.includes('/mini/') || mapName.startsWith('index-') ? path.join(keyboard, path.basename(mapName))
    : script.url.includes('/ide/') ? path.join(evidence, 'ide', path.basename(mapName)) : path.join(evidence, path.basename(mapName));
  const map = JSON.parse(await readFile(mapFile, 'utf8'));
  const starts = [0]; for (let i = 0; i < script.source.length; i++) if (script.source[i] === '\n') starts.push(i + 1);
  collect(script, map, starts);
}
const nodeDirectory = path.join(repository, '.dgb-local/workbench-polish-20261205/node-coverage-final');
for (const filename of (await readdir(nodeDirectory)).filter(file => file.endsWith('.json'))) {
  const document = JSON.parse(await readFile(path.join(nodeDirectory, filename), 'utf8'));
  for (const script of document.result) {
    if (!changes.has(key(script.url)) || script.url.includes('__tests__')) continue;
    const cache = document['source-map-cache']?.[script.url];
    if (!cache?.data || !cache.lineLengths) continue;
    const starts = [0]; for (const length of cache.lineLengths) starts.push(starts.at(-1) + length + 1);
    collect(script, cache.data, starts);
  }
}
const metric = values => ({ covered: values.filter(Boolean).length, total: values.length, percent: values.length ? values.filter(Boolean).length / values.length * 100 : 100 });
const report = { scope: '本轮变更TS/TSX的双端Chrome及Node单元/关联回归V8 source-map联合映射，blocks是V8块而非语言级分支', metrics: {}, modules: {} };
for (const [file, buckets] of Object.entries(modules)) report.modules[file] = Object.fromEntries(Object.entries(buckets).map(([type, values]) => [type,
  { ...metric(Object.values(values)), missing: Object.keys(values).filter(key => !values[key]) }]));
for (const type of ['lines', 'functions', 'blocks']) report.metrics[type] = metric(Object.values(modules).flatMap(buckets => Object.values(buckets[type])));
const out = path.join(repository, '.dgb-local/coverage/workbench-polish-20261205'); await mkdir(out, { recursive: true });
await writeFile(path.join(out, 'changed-scope.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report.metrics));
if (report.metrics.lines.percent < 90 || report.metrics.functions.percent < 90 || report.metrics.blocks.percent < 80) process.exitCode = 1;
