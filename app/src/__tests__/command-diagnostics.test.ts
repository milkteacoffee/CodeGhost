import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { createVerificationState } from '../api/verificationState';
import { parseCommandDiagnostics, parseCommandTestFailures } from '../api/diagnostics';

const secret = 'diagnosticFixture0123456789';
const unknownToken = 'xqU9mL4vB2cN7pR5tK8wY3zA';
const unknownDiagnostic = parseCommandDiagnostics(`src/main.ts(1,2): error TS2322: ${unknownToken}`, '');
assert.equal(unknownDiagnostic.length, 1);
assert.ok(!JSON.stringify(unknownDiagnostic).includes(unknownToken), 'standalone unknown token in diagnostic messages is redacted');
const unknownFailure = parseCommandTestFailures(`FAILED tests/test_api.py::${unknownToken}`, '');
assert.equal(unknownFailure.length, 1);
assert.ok(!JSON.stringify(unknownFailure).includes(unknownToken), 'standalone unknown token in test failure names is redacted');
const secretDiagnostic = parseCommandDiagnostics(`src/main.ts(1,2): error TS2322: Authorization: Basic ${secret}`, '');
assert.equal(secretDiagnostic.length, 1);
assert.ok(!JSON.stringify(secretDiagnostic).includes(secret), 'diagnostics redact header credentials');
const secretFailures = parseCommandTestFailures(`FAILED tests/test_api.py::test_token - api_key=${secret}`, '');
assert.equal(secretFailures.length, 1);
assert.ok(!JSON.stringify(secretFailures).includes(secret), 'failure details redact credentials');
const verificationState = createVerificationState('.');
const observed = verificationState.observe({ name: 'exec_command', arguments: { cmd: 'test', args: [] } },
  { status: 'failed', diagnosticPreview: [`Authorization: Basic ${secret}`], failedTests: [`credential=${secret}`] }, 0);
assert.ok(!JSON.stringify(observed).includes(secret), 'verification fallback previews are sanitized');
assert.equal(observed.verification.status, 'failed', 'redaction never changes verification outcome');

const output = [
  '\u001b[31msrc/main.ts(12,7): error TS2322: Type string is not assignable to number\u001b[0m',
  'error[E0308]: mismatched types',
  '  --> src/lib.rs:24:9',
  'C:\\demo\\eslint.ts',
  '  8:3  warning  Unexpected console statement  no-console',
  '  File "tests/test_api.py", line 41, in test_login',
  'src/main.go:17:5: undefined: result',
].join('\n');

const diagnostics = parseCommandDiagnostics('', output);
const failures = parseCommandTestFailures(`
❯ src/auth.test.ts > auth > rejects expired token 12ms
❯ src/profile.test.ts (2 tests | 1 failed) 18ms
  × profile > updates avatar 7ms
FAIL src/session.spec.ts
  ● session › restores checkpoint
FAILED tests/test_login.py::TestLogin::test_expired - AssertionError
test parser::tests::rejects_invalid ... FAILED
--- FAIL: TestAuthorize (0.01s)
`, '');
const has = (file: string, line: number, source: string) => diagnostics.some(item => item.file === file && item.line === line && item.source === source);

const checks = [
  ['解析 TypeScript/MSBuild 格式', has('src/main.ts', 12, 'typescript') && diagnostics.some(item => item.code === 'TS2322')],
  ['关联 Rust 错误标题与箭头位置', has('src/lib.rs', 24, 'rust') && diagnostics.some(item => item.code === 'E0308')],
  ['解析 ESLint stylish 格式', has('C:\\demo\\eslint.ts', 8, 'eslint')],
  ['解析 Python traceback 位置', has('tests/test_api.py', 41, 'python')],
  ['解析 Go/编译器位置', has('src/main.go', 17, 'compiler')],
  ['去除 ANSI 控制序列', diagnostics.every(item => !item.message.includes('\u001b'))],
  ['定位 Vitest 失败用例', failures.some(item => item.framework === 'vitest' && item.file === 'src/auth.test.ts' && item.testName.includes('expired token'))],
  ['关联 Vitest 分行文件与用例', failures.some(item => item.file === 'src/profile.test.ts' && item.testName.includes('updates avatar'))],
  ['关联 Jest 文件与用例', failures.some(item => item.framework === 'jest' && item.file === 'src/session.spec.ts' && item.testName.includes('restores checkpoint'))],
  ['定位 Pytest 失败用例', failures.some(item => item.framework === 'pytest' && item.file === 'tests/test_login.py')],
  ['定位 Rust 与 Go 失败用例', failures.some(item => item.framework === 'cargo') && failures.some(item => item.framework === 'go')],
] as const;

const rust = readFileSync(new URL('../../src-tauri/src/terminal.rs', import.meta.url), 'utf8');
checks.push(
  ['一次性命令并发排空 stdout/stderr', rust.includes('capture_command_pipe(child.stdout.take())') && rust.includes('capture_command_pipe(child.stderr.take())')],
  ['命令输出具有 1 MiB 上限和有界收尾', rust.includes('MAX_COMMAND_OUTPUT_BYTES') && rust.includes('Duration::from_millis(250)')],
);

for (const [name, pass] of checks) console.log(`${pass ? '✓' : '✗'} ${name}`);
if (checks.some(([, pass]) => !pass)) {
  console.error(JSON.stringify(diagnostics, null, 2));
  process.exit(1);
}
