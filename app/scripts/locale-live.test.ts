import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

let networkCalls = 0;
globalThis.fetch = async () => { networkCalls++; throw new Error('offline test forbids network'); };
const { LOCALE_TASKS, parseLocaleConfig, safeParseCode, inspectABOutput, buildABReport, runLocaleLive,
  preflightLocaleParsers } = await import('./locale-live');
const { resolveLocalePython } = await import('./locale-parser-runtime');
const testPython = resolveLocalePython();
assert.equal(testPython.status, 'ready', '维护者真实语法专项须显式设置 CODEGHOST_LOCALE_PYTHON，平台本身不依赖 Python');
await import('./locale-parser-runtime.test.mjs');
await import('./browser-test-environment.test.mjs');
assert.equal(LOCALE_TASKS.length, 5);
assert.equal(parseLocaleConfig({}).status, 'missing-configuration');
assert.equal(parseLocaleConfig({ CODEGHOST_LOCALE_PROVIDER: ' ' }).missing.length, 3);
const dir = mkdtempSync(join(tmpdir(), 'locale-ab-test-'));
const sentinel = join(dir, 'MUST-NOT-EXIST');
const env = { CODEGHOST_LOCALE_PROVIDER: 'openai', CODEGHOST_LOCALE_MODEL: 'test', CODEGHOST_LOCALE_API_KEY: 'TEST-SECRET',
  CODEGHOST_LOCALE_OUTPUT: dir, CODEGHOST_LOCALE_PYTHON: testPython.executable };
assert.equal(parseLocaleConfig({ ...env, CODEGHOST_LOCALE_BASE_URL: 'http://example.com' }).status, 'invalid-configuration');
assert.equal(parseLocaleConfig({ ...env, CODEGHOST_LOCALE_BASE_URL: 'https://name:secret@example.com' }).status, 'invalid-configuration');
assert.equal(parseLocaleConfig({ ...env, CODEGHOST_LOCALE_BASE_URL: 'https://example.com?key=secret' }).status, 'invalid-configuration');
assert.equal(parseLocaleConfig({ ...env, CODEGHOST_LOCALE_BASE_URL: 'https://example.com/v1' }).status, 'ready');
assert.equal(parseLocaleConfig({ ...env, CODEGHOST_EVIDENCE_DIR: 'ignored' }).output, dir);
const missingDir = join(dir, 'missing-config');
const notDirectory = join(dir, 'not-a-directory');
writeFileSync(notDirectory, 'keep');
assert.equal((await runLocaleLive({ ...env, CODEGHOST_LOCALE_OUTPUT: join(notDirectory, 'child') })).status, 'output-directory-unavailable');
assert.equal(readFileSync(notDirectory, 'utf8'), 'keep', 'an unusable output path is not modified');
assert.equal((await runLocaleLive({ CODEGHOST_LOCALE_OUTPUT: missingDir })).exitCode, 2);
assert.equal(JSON.parse(readFileSync(join(missingDir, 'report.json'), 'utf8')).status, 'missing-configuration');
assert.equal(existsSync(join(missingDir, '.locale-live.lock')), false, 'missing configuration releases the run lock');
const invalidDir = join(dir, 'invalid-config');
assert.equal((await runLocaleLive({ ...env, CODEGHOST_LOCALE_OUTPUT: invalidDir, CODEGHOST_LOCALE_BASE_URL: 'http://example.com' })).exitCode, 2);
assert.equal(JSON.parse(readFileSync(join(invalidDir, 'report.json'), 'utf8')).status, 'invalid-configuration');
assert.equal(existsSync(join(invalidDir, '.locale-live.lock')), false, 'invalid configuration releases the run lock');
assert.ok(!readFileSync(join(invalidDir, 'report.json'), 'utf8').includes('TEST-SECRET'));
const occupiedDir = join(dir, 'occupied');
mkdirSync(occupiedDir);
const previousReport = join(occupiedDir, 'report.json');
writeFileSync(previousReport, 'previous evidence');
assert.equal((await runLocaleLive({ ...env, CODEGHOST_LOCALE_OUTPUT: occupiedDir })).status, 'output-directory-not-empty');
assert.equal(readFileSync(previousReport, 'utf8'), 'previous evidence', 'existing reports are never overwritten');
assert.deepEqual(readdirSync(occupiedDir), ['report.json'], 'occupied output directories are unchanged');
const activeDir = join(dir, 'active');
mkdirSync(activeDir);
const activeLock = join(activeDir, '.locale-live.lock');
writeFileSync(activeLock, 'another-run');
assert.equal((await runLocaleLive({ ...env, CODEGHOST_LOCALE_OUTPUT: activeDir })).status, 'run-already-active');
assert.equal(readFileSync(activeLock, 'utf8'), 'another-run', 'a competing run lock is preserved');
assert.deepEqual(readdirSync(activeDir), ['.locale-live.lock'], 'lock conflict adds no output');
const lockedWithEvidenceDir = join(dir, 'locked-with-evidence');
mkdirSync(lockedWithEvidenceDir);
const oldLock = join(lockedWithEvidenceDir, '.locale-live.lock');
writeFileSync(oldLock, 'previous owner');
const lockedEvidence = join(lockedWithEvidenceDir, 'report.json');
writeFileSync(lockedEvidence, 'protected');
assert.equal((await runLocaleLive({ ...env, CODEGHOST_LOCALE_OUTPUT: lockedWithEvidenceDir })).status, 'run-already-active');
assert.equal(readFileSync(oldLock, 'utf8'), 'previous owner', 'occupied directories are rejected without altering even an existing lock');
assert.equal(readFileSync(lockedEvidence, 'utf8'), 'protected');
const fileOccupiedDir = join(dir, 'file-occupied');
mkdirSync(fileOccupiedDir);
const fileSentinel = join(fileOccupiedDir, 'notes.txt');
writeFileSync(fileSentinel, 'keep');
assert.equal((await runLocaleLive({ ...env, CODEGHOST_LOCALE_OUTPUT: fileOccupiedDir })).status, 'output-directory-not-empty');
assert.equal(readFileSync(fileSentinel, 'utf8'), 'keep', 'any pre-existing file blocks a new run');
const parserUnavailableDir = join(dir, 'parser-unavailable');
const parserUnavailable = await runLocaleLive({ ...env, CODEGHOST_LOCALE_PYTHON: join(dir, 'missing-python'),
  CODEGHOST_LOCALE_OUTPUT: parserUnavailableDir });
assert.equal(parserUnavailable.status, 'parser-preflight-failed');
assert.equal(parserUnavailable.exitCode, 2);
const parserReport = JSON.parse(readFileSync(join(parserUnavailableDir, 'report.json'), 'utf8'));
assert.equal(parserReport.parserPreflight.passed, false);
assert.equal(parserReport.parserPreflight.python.source, 'explicit');
assert.deepEqual(parserReport.results, []);
assert.equal(parserReport.releaseAccepted, false);
assert.equal(readFileSync(join(parserUnavailableDir, 'report.json'), 'utf8').includes('TEST-SECRET'), false);
assert.equal(existsSync(join(parserUnavailableDir, '.locale-live.lock')), false);
assert.equal(networkCalls, 0, '解析器不可用时不得先调用付费模型');
const noPythonDir = join(dir, 'no-python-selection');
assert.equal((await runLocaleLive({ ...env, CODEGHOST_LOCALE_PYTHON: '', CODEGHOST_LOCALE_OUTPUT: noPythonDir })).status,
  'parser-preflight-failed', '空的显式选择不借用父进程或外部 Python');
assert.equal(existsSync(join(noPythonDir, '.locale-live.lock')), false);
assert.equal(preflightLocaleParsers({ CODEGHOST_LOCALE_PYTHON: process.execPath }).passed, false,
  '文件存在但不是 Python 也必须阻断');
assert.equal(preflightLocaleParsers(env).passed, true, '四种解析器必须真实预检');
const rejectedProviderDir = join(dir, 'rejected-provider');
const rejected = await runLocaleLive({ ...env, CODEGHOST_LOCALE_PROVIDER: 'deepseek', CODEGHOST_LOCALE_MODEL: 'deepseek-chat',
  CODEGHOST_LOCALE_OUTPUT: rejectedProviderDir });
assert.equal(rejected.status, 'failed', 'a disallowed synthetic provider exits through runtime failure cleanup');
assert.equal(JSON.parse(readFileSync(join(rejectedProviderDir, 'report.json'), 'utf8')).status, 'failed');
assert.equal(existsSync(join(rejectedProviderDir, '.locale-live.lock')), false, 'runtime failures release the owned lock');
assert.equal(networkCalls, 0, 'output safety and rejected-provider checks never invoke a provider');
assert.equal(safeParseCode('json', '{"a":1}').passed, true);
assert.equal(safeParseCode('json', '{"a":}').passed, false);
assert.equal(safeParseCode('javascript', 'const = ;').passed, false);
assert.equal(safeParseCode('typescript', 'const x: = ;').passed, false);
assert.equal(safeParseCode('python', 'def f(:\n pass').passed, false);
assert.equal(safeParseCode('python', 'x = 1', join(dir, 'no-python')).passed, false, '缺解析器不得通过');
assert.equal(safeParseCode('bash', 'exit 0').passed, false);
assert.equal(safeParseCode('json', ' ').passed, false);
assert.equal(safeParseCode('json', 'x'.repeat(300000)).passed, false);
const sources = [
  ['javascript', `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(sentinel)}, 'bad'); throw new Error('must not run');`],
  ['typescript', `const text: string = 'test'; throw new Error(text);`],
  ['python', `from pathlib import Path\nPath(${JSON.stringify(sentinel)}).write_text('bad')\nraise Exception('must not run')`],
];
for (const [language, code] of sources) assert.equal(safeParseCode(language, code).passed, true, language);
assert.equal(existsSync(sentinel), false, '解析不能执行输入代码');
const code = ['{}', '{}', 'const x: number = 1;', 'def total(xs):\n    return sum(xs)', 'export function f() { return 1; }'];
const rows = LOCALE_TASKS.flatMap((task, index) => (['off', 'strict'] as const).map(profile =>
  inspectABOutput(index + 1, profile, `~~~${task.language}\n${code[index]}\n~~~`, 'openai', 'test')));
const report = buildABReport(rows, { providerId: 'openai', model: 'test' });
assert.equal(report.automaticPassed, true);
assert.equal(report.status, 'awaiting-human-review');
assert.equal(report.terminologyPassed, null);
assert.equal(report.releaseAccepted, false);
assert.equal(buildABReport(rows.slice(1)).status, 'incomplete');
assert.equal(buildABReport([...rows.slice(0, 9), rows[0]]).status, 'incomplete', '重复结果不能补齐缺失任务');
assert.equal(buildABReport(rows, { providerId: 'other', model: 'test' }).automaticPassed, false);
const invalid = [...rows];
invalid[0] = inspectABOutput(1, 'off', '~~~json\n{"a":}\n~~~', 'openai', 'test');
assert.equal(invalid[0].scan.passed, true);
assert.equal(buildABReport(invalid).status, 'automatic-check-failed', '标点干净但语法错误不能通过');
assert.equal(inspectABOutput(1, 'off', '~~~js\nconst a=1;\n~~~', 'openai', 'test').expectedLanguagePresent, false);
assert.equal(inspectABOutput(1, 'off', 'no code', 'openai', 'test').scan.passed, false);
const fixtureTexts = LOCALE_TASKS.flatMap((task, index) => [0, 1].map(() =>
  `~~~${task.language}\n${code[index]}\n~~~`));
const blockedFetch = globalThis.fetch;
let fixtureRequests = 0;
try {
  globalThis.fetch = async (input, init) => {
    assert.equal(String(input), 'https://locale-fixture.invalid/v1/chat/completions');
    assert.ok(String(init?.body).includes('test'));
    assert.ok(fixtureRequests < fixtureTexts.length);
    const delta = JSON.stringify({ choices: [{ delta: { content: fixtureTexts[fixtureRequests++] } }],
      usage: { prompt_tokens: 10, completion_tokens: 5 } });
    return new Response(`data: ${delta}\n\ndata: [DONE]\n\n`,
      { headers: { 'content-type': 'text/event-stream' } });
  };
  const fixtureDir = join(dir, 'controlled-ab-run');
  const fixtureRun = await runLocaleLive({ ...env, CODEGHOST_LOCALE_BASE_URL: 'https://locale-fixture.invalid/v1',
    CODEGHOST_LOCALE_OUTPUT: fixtureDir });
  const fixtureReport = JSON.parse(readFileSync(join(fixtureDir, 'report.json'), 'utf8'));
  assert.equal(fixtureRun.exitCode, 0, JSON.stringify(fixtureReport));
  assert.equal(fixtureRun.status, 'awaiting-human-review');
  assert.equal(fixtureRequests, 10);
  assert.equal(fixtureReport.completedResponses, 10);
  assert.equal(fixtureReport.parserPreflight.passed, true);
  assert.equal(fixtureReport.parserPreflight.python.executable, testPython.executable);
  assert.equal(fixtureReport.automaticPassed, true);
  assert.equal(fixtureReport.releaseAccepted, false);
  assert.equal(fixtureReport.terminologyPassed, null);
  assert.equal(existsSync(join(fixtureDir, '.locale-live.lock')), false);
  assert.equal(readFileSync(join(fixtureDir, 'report.json'), 'utf8').includes('TEST-SECRET'), false);
} finally {
  globalThis.fetch = blockedFetch;
}
const childEnv: NodeJS.ProcessEnv = { ...process.env, CODEGHOST_LOCALE_OUTPUT: join(dir, 'cli') };
for (const name of ['CODEGHOST_LOCALE_PROVIDER', 'CODEGHOST_LOCALE_MODEL', 'CODEGHOST_LOCALE_API_KEY', 'CODEGHOST_LOCALE_BASE_URL']) delete childEnv[name];
const cli = spawnSync(process.execPath, [fileURLToPath(new URL('../node_modules/tsx/dist/cli.mjs', import.meta.url)),
  fileURLToPath(new URL('./locale-live.ts', import.meta.url))], { env: childEnv, encoding: 'utf8', timeout: 15000 });
assert.equal(cli.status, 2, cli.stderr);
assert.equal(JSON.parse(cli.stdout).status, 'missing-configuration');
// Maintainer-only locale tooling is no longer shipped as application source:
// the portable product stages a protected, self-contained headless bundle.
const packaging = readFileSync(fileURLToPath(new URL('../package-portable.ps1', import.meta.url)), 'utf8');
assert.match(packaging, /scripts\\protected-runtime\.mjs/);
assert.doesNotMatch(packaging, /taskNeededPackages|locale-live\.ts/);
// Independently reproduce the maintainer runtime without ancestor node_modules;
// retain the missing-parser negative control instead of requiring source in EXE.
const packages = new Set<string>(['typescript']);
function runtimeDependencies(name: string) {
  if (packages.has(name)) return;
  packages.add(name);
  const metadata = JSON.parse(readFileSync(fileURLToPath(new URL('../node_modules/' + name + '/package.json', import.meta.url)), 'utf8'));
  for (const dependency of Object.keys(metadata.dependencies ?? {})) runtimeDependencies(dependency);
  for (const dependency of Object.keys(metadata.optionalDependencies ?? {})) {
    if (existsSync(fileURLToPath(new URL('../node_modules/' + dependency + '/package.json', import.meta.url)))) runtimeDependencies(dependency);
  }
}
runtimeDependencies('tsx');
const portable = join(dir, 'portable');
mkdirSync(join(portable, 'scripts'), { recursive: true });
writeFileSync(join(portable, 'package.json'), '{"type":"module"}');
for (const name of ['locale-live.ts', 'locale-output-check.ts', 'locale-parser-runtime.ts']) {
  cpSync(fileURLToPath(new URL(name, import.meta.url)), join(portable, 'scripts', name));
}
assert.ok(packages.has('typescript'), '独立维护者布局必须包含语法解析器');
for (const name of [...packages].filter(name => name !== 'typescript')) cpSync(fileURLToPath(new URL('../node_modules/' + name, import.meta.url)), join(portable, 'node_modules', name), { recursive: true });
const isolatedEnv = { ...childEnv, NODE_PATH: '', NODE_OPTIONS: '', CODEGHOST_LOCALE_OUTPUT: join(dir, 'portable-report') };
const missingParser = spawnSync(process.execPath, [join(portable, 'node_modules/tsx/dist/cli.mjs'), join(portable, 'scripts/locale-live.ts')],
  { cwd: portable, env: isolatedEnv, encoding: 'utf8', timeout: 15000 });
assert.equal(missingParser.status, 1, '缺失typescript的便携布局必须失败');
assert.match(missingParser.stderr, /Cannot find (?:package|module) ['"]typescript/);
cpSync(fileURLToPath(new URL('../node_modules/typescript', import.meta.url)), join(portable, 'node_modules/typescript'), { recursive: true });
const packaged = spawnSync(process.execPath, [join(portable, 'node_modules/tsx/dist/cli.mjs'), join(portable, 'scripts/locale-live.ts')],
  { cwd: portable, env: isolatedEnv, encoding: 'utf8', timeout: 15000 });
assert.equal(packaged.status, 2, packaged.stderr);
assert.equal(JSON.parse(packaged.stdout).status, 'missing-configuration', '独立便携布局必须能加载并报告缺配置');
assert.equal(networkCalls, 0);
const relativeFixture = relative(resolve(tmpdir()), resolve(dir));
assert.ok(relativeFixture.startsWith('locale-ab-test-') && !relativeFixture.includes(':') &&
  !relativeFixture.startsWith('..'));
rmSync(dir, { recursive: true });
console.log('PASS A/B离线配置、CLI、5题10份受控响应、四语言安全预检、无执行负控制及人工结论隔离；真实请求0次');
