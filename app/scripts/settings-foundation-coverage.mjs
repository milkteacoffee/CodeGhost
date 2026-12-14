import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(new URL('../package.json', import.meta.url));
const { SourceMapConsumer } = require('source-map-js');
const ts = require('typescript');
const sourceFunctions = new Map();
// 不同打包器会把函数起点映射到 export、参数或箭头；按原始函数节点合并。
function functionId(file, mapping) {
  if (!sourceFunctions.has(file)) {
    const source = ts.createSourceFile(file, readFileSync(path.join(root, file), 'utf8'), ts.ScriptTarget.Latest, true,
      file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const functions = [];
    const visit = node => {
      if (ts.isArrowFunction(node) || ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isMethodDeclaration(node)) {
        functions.push({ start: node.getStart(source), end: node.end, line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1 });
      }
      ts.forEachChild(node, visit);
    };
    visit(source); sourceFunctions.set(file, { source, functions });
  }
  const { source, functions } = sourceFunctions.get(file);
  const offset = source.getPositionOfLineAndCharacter(mapping.line - 1, mapping.column);
  const sameLine = functions.filter(fn=>fn.line===mapping.line).sort((a,b)=>Math.abs(a.start-offset)-Math.abs(b.start-offset));
  const match = sameLine[0] ?? functions.filter(fn => fn.start <= offset && offset < fn.end).sort((a,b)=>(a.end-a.start)-(b.end-b.start))[0];
  return match ? `${match.start}:${match.end}` : undefined;
}
const evidence = path.join(root, '.dgb-local/global-ui-20261203');
const base = process.env.CODEGHOST_COVERAGE_BASE || '859330183b52cff02cbf09a0c10bbbe066975f38';
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', timeout: 20000, maxBuffer: 4000000 });
const changes = new Map();
let current;
for (const line of git('diff', base, '--unified=0', '--', 'app/src').split('\n')) {
  if (line.startsWith('+++ b/')) { current = line.slice(6).trim(); changes.set(current, new Set()); }
  const hunk = /^@@ .*\+(\d+)(?:,(\d+))? @@/.exec(line);
  if (hunk) for (let i = +hunk[1]; i < +hunk[1] + +(hunk[2] ?? 1); i++) changes.get(current).add(i);
}
for (const file of git('ls-files', '--others', '--exclude-standard', '--', 'app/src').trim().split('\n').filter(Boolean)) {
  if (!file.includes('__tests__') && /\.tsx?$/.test(file)) changes.set(file, new Set((await readFile(path.join(root, file), 'utf8')).split('\n').map((_, i) => i + 1)));
}
const modules = {};
for (const [directory, mapDirectory] of [['browser', 'browser'], ['ide', 'ide/browser-build']]) {
  const maps = new Map();
  for (const file of (await readdir(path.join(evidence, mapDirectory))).filter(file => file.endsWith('.map'))) {
    maps.set(file, new SourceMapConsumer(JSON.parse(await readFile(path.join(evidence, mapDirectory, file), 'utf8'))));
  }
  const coverage = JSON.parse(await readFile(path.join(evidence, directory, 'coverage.json'), 'utf8'));
  for (const script of coverage) {
    const mapName = /sourceMappingURL=([^\s]+)/.exec(script.source ?? '')?.[1];
    const consumer = maps.get(path.basename(mapName ?? ''));
    if (!consumer) continue;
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
    for (const fn of script.functions) for (const [index, range] of fn.ranges.entries()) {
      let line = 0;
      while (line + 1 < starts.length && starts[line + 1] <= range.startOffset) line++;
      const mapping = consumer.originalPositionFor({ line: line + 1, column: range.startOffset - starts[line] });
      if (!mapping.source) continue;
      const file = key(mapping.source);
      if (!changes.get(file)?.has(mapping.line) || file.includes('__tests__')) continue;
      const module = modules[file] ??= { lines: {}, functions: {}, blocks: {} };
      const bucket = index === 0 ? module.functions : module.blocks;
      const id = index === 0 ? functionId(file, mapping) : `${mapping.line}:${mapping.column}`;
      if (!id) continue;
      bucket[id] = (bucket[id] ?? false) || range.count > 0;
    }
  }
}
// SSR 同样执行真实组件，补充无记录、未知能力、只读和未提供功能等边界，单列证据来源。
for (const filename of await readdir(path.join(evidence, 'unit-coverage-final'))) {
  const data = JSON.parse(await readFile(path.join(evidence, 'unit-coverage-final', filename), 'utf8'));
  for (const script of data.result) {
    const cached = data['source-map-cache']?.[script.url];
    if (!cached?.data || !script.url.includes('/app/src/') || script.url.includes('/__tests__/')) continue;
    const file = 'app/src/' + script.url.split('/app/src/')[1];
    if (!changes.has(file)) continue;
    const consumer = new SourceMapConsumer(cached.data);
    const starts = [0];
    for (const length of cached.lineLengths) starts.push(starts.at(-1) + length + 1);
    const ranges = script.functions.flatMap(fn => fn.ranges).sort((a,b)=>(a.endOffset-a.startOffset)-(b.endOffset-b.startOffset));
    const count = at => ranges.find(range=>range.startOffset<=at&&range.endOffset>at)?.count??0;
    const module = modules[file] ??= {lines:{},functions:{},blocks:{}};
    consumer.eachMapping(mapping=>{
      if (!changes.get(file).has(mapping.originalLine)) return;
      const at=starts[mapping.generatedLine-1]+mapping.generatedColumn;
      module.lines[mapping.originalLine]=(module.lines[mapping.originalLine]??false)||count(at)>0;
    });
    for(const fn of script.functions)for(const [index,range]of fn.ranges.entries()){
      let line=0;while(line+1<starts.length&&starts[line+1]<=range.startOffset)line++;
      const mapping=consumer.originalPositionFor({line:line+1,column:range.startOffset-starts[line]});
      if(!mapping.source||!changes.get(file).has(mapping.line))continue;
      const bucket=index===0?module.functions:module.blocks;
      const id=index===0?functionId(file,mapping):`${mapping.line}:${mapping.column}`;
      if(!id)continue;
      bucket[id]=(bucket[id]??false)||range.count>0;
    }
  }
}
const metric = values => ({ covered: values.filter(Boolean).length, total: values.length, percent: values.length ? 100 * values.filter(Boolean).length / values.length : 100 });
const report = { scope: '本轮变更界面代码：桌面/插件浏览器与 Node SSR 的真实 V8 与 source map；按原始行/列合并，blocks 为 V8 块范围。CSS 由浏览器尺寸/颜色与截图检查。', modules: {}, metrics: {}, unmapped: [] };
for (const [file, buckets] of Object.entries(modules)) report.modules[file] = Object.fromEntries(Object.entries(buckets).map(([type, values]) => [type,
  { ...metric(Object.values(values)), missing: Object.keys(values).filter(key => !values[key]) }]));
report.unmapped = [...changes.keys()].filter(file => /\.tsx?$/.test(file) && !file.includes('__tests__') && !modules[file]);
for (const type of ['lines', 'functions', 'blocks']) report.metrics[type] = metric(Object.values(modules).flatMap(buckets => Object.values(buckets[type])));
const output = path.join(root, '.dgb-local/coverage/global-ui-20261203');
await mkdir(output, { recursive: true });
await writeFile(path.join(output, 'browser.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report));
if (!Object.keys(modules).length || report.metrics.lines.percent < 90 || report.metrics.functions.percent < 90 || report.metrics.blocks.percent < 80) process.exitCode = 1;
