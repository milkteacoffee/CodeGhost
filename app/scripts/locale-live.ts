import { closeSync, mkdirSync, openSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import ts from 'typescript';
import { inspectCodeFences } from './locale-output-check';
import { localeParserEnvironment, resolveLocalePython } from './locale-parser-runtime';

export const LOCALE_TASKS = [
  { language: 'json', prompt: '用中文解释 pull request、commit、branch、merge、rebase，给一个JSON代码块列出术语对应译法。' },
  { language: 'json', prompt: '用中文解释 repository、deploy、rollback、dependency、refactor，并给一个有效JSON代码块术语表。' },
  { language: 'typescript', prompt: '用中文解释 hook、props、state、middleware、cache，并写带中文注释的TypeScript计数函数，放typescript代码块中。' },
  { language: 'python', prompt: '用中文解释 thread、socket、token、payload、fallback，并给Python求和函数，放python代码块中。' },
  { language: 'javascript', prompt: '用中文说明 debounce、throttle、idempotent、race condition，并给JavaScript防抖函数，放javascript代码块中。正文使用2026-09-22日期。' },
] as const;
export type Profile = 'off' | 'strict';
export type ParseResult = { passed: boolean; language: string; method: string; error?: string };
export type ABResult = {
  task: number; profile: Profile; providerId: string; model: string; usage?: unknown;
  scan: ReturnType<typeof inspectCodeFences>; syntax: ParseResult[]; expectedLanguagePresent: boolean;
};
export function normalizeLanguage(language: string) {
  const value = language.trim().split(/\s+/)[0].toLowerCase();
  return ({ js: 'javascript', ts: 'typescript', py: 'python' } as Record<string, string>)[value] || value;
}

/** Parse only: generated source is data on stdin; never evaluated or imported. */
export function safeParseCode(language: string, code: string, pythonExecutable?: string): ParseResult {
  language = normalizeLanguage(language);
  const fail = (error: string, method = 'unsupported'): ParseResult => ({ passed: false, language, method, error });
  if (!code.trim()) return fail('代码块为空', 'empty');
  if (Buffer.byteLength(code) > 256 * 1024) return fail('代码块超过256KiB解析上限', 'size-limit');
  try {
    if (language === 'json') {
      JSON.parse(code);
      return { passed: true, language, method: 'JSON.parse' };
    }
    if (language === 'typescript') {
      const result = ts.transpileModule(code, { fileName: 'model-output.ts', reportDiagnostics: true,
        compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.ESNext } });
      const errors = (result.diagnostics || []).filter(item => item.category === ts.DiagnosticCategory.Error);
      return { passed: errors.length === 0, language, method: 'typescript.transpileModule (syntax only)',
        ...(errors.length ? { error: errors.map(item => ts.flattenDiagnosticMessageText(item.messageText, '\n')).join('\n') } : {}) };
    }
    if (language === 'javascript' || language === 'python') {
      let executable = process.execPath;
      const method = language === 'javascript' ? 'node --check' : 'python ast.parse (-I -S -B)';
      if (language === 'python') {
        const python = resolveLocalePython({ env: pythonExecutable === undefined ? process.env :
          { CODEGHOST_LOCALE_PYTHON: pythonExecutable } });
        if (python.status !== 'ready') return fail(python.error, method);
        executable = python.executable;
      }
      const args = language === 'javascript' ? ['--check', '--input-type=module'] :
        ['-I', '-S', '-B', '-c', 'import ast,sys\nast.parse(sys.stdin.buffer.read().decode("utf-8"), filename="model-output.py")'];
      const result = spawnSync(executable, args, { input: code, encoding: 'utf8', timeout: 10000,
        maxBuffer: 1024 * 1024, windowsHide: true, shell: false, env: localeParserEnvironment() });
      if (result.error || result.status !== 0 || result.signal) {
        return fail(result.error?.message || result.stderr || `parser exit=${result.status} signal=${result.signal}`, method);
      }
      return { passed: true, language, method };
    }
    return fail(`不支持的代码语言：${language || '(未标注)'}`);
  } catch (error) { return fail(String(error), `${language} parser`); }
}

export function preflightLocaleParsers(env: NodeJS.ProcessEnv = process.env) {
  const python = resolveLocalePython({ env });
  const checks = [
    safeParseCode('json', '{}'),
    safeParseCode('typescript', 'const value: number = 1;'),
    safeParseCode('javascript', 'export {};'),
    safeParseCode('python', 'value = 1', python.status === 'ready' ? python.executable : ''),
  ];
  return { passed: python.status === 'ready' && checks.every(check => check.passed), python, checks };
}

export function parseLocaleConfig(env: NodeJS.ProcessEnv = process.env) {
  const output = resolve(env.CODEGHOST_LOCALE_OUTPUT || env.CODEGHOST_EVIDENCE_DIR || `../outputs/locale-live-${Date.now()}`);
  const providerId = env.CODEGHOST_LOCALE_PROVIDER?.trim();
  const model = env.CODEGHOST_LOCALE_MODEL?.trim();
  const key = env.CODEGHOST_LOCALE_API_KEY?.trim();
  const baseUrl = env.CODEGHOST_LOCALE_BASE_URL?.trim();
  const missing = ['CODEGHOST_LOCALE_PROVIDER', 'CODEGHOST_LOCALE_MODEL', 'CODEGHOST_LOCALE_API_KEY'].filter(name => !env[name]?.trim());
  let error: string | undefined;
  if (baseUrl) {
    try {
      const url = new URL(baseUrl);
      if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) error = '真实验收端点须为不含凭据、查询参数或片段的HTTPS URL';
    } catch { error = '真实验收端点URL无效'; }
  }
  return { output, providerId, model, key, baseUrl, missing, error,
    status: missing.length ? 'missing-configuration' : error ? 'invalid-configuration' : 'ready' };
}

export function inspectABOutput(task: number, profile: Profile, text: string, providerId: string, model: string,
  usage?: unknown, pythonExecutable?: string): ABResult {
  const scan = inspectCodeFences(text);
  return { task, profile, providerId, model, usage, scan,
    syntax: scan.blocks.map(block => safeParseCode(block.language, block.code, pythonExecutable)),
    expectedLanguagePresent: scan.blocks.some(block => normalizeLanguage(block.language) === LOCALE_TASKS[task - 1]?.language) };
}

export function buildABReport(results: ABResult[], expected?: { providerId: string; model: string }) {
  const complete = results.length === LOCALE_TASKS.length * 2 && LOCALE_TASKS.every((_, index) =>
    (['off', 'strict'] as const).every(profile => results.filter(row => row.task === index + 1 && row.profile === profile).length === 1));
  const automaticPassed = complete && results.every(row => row.scan.passed && row.expectedLanguagePresent &&
    row.syntax.length === row.scan.blocks.length && row.syntax.length > 0 && row.syntax.every(item => item.passed) &&
    (!expected || (row.providerId === expected.providerId && row.model === expected.model)));
  return { status: !complete ? 'incomplete' : automaticPassed ? 'awaiting-human-review' : 'automatic-check-failed',
    expectedResponses: LOCALE_TASKS.length * 2, completedResponses: results.length, automaticPassed,
    terminologyPassed: null, releaseAccepted: false,
    boundary: '仅检查代码围栏标点及语法，不执行代码、不证明语义或模型能力；两组原始结果均保留，自动失败不等于增强无效。',
    humanReview: '逐份核对至少20个术语及中英混排，记录改善/无差异/退化；注释或字符串中的全角标点须人工判断。', results };
}

export async function runLocaleLive(env: NodeJS.ProcessEnv = process.env) {
  const config = parseLocaleConfig(env);
  const { output, providerId, model, key, baseUrl } = config;
  try {
    mkdirSync(output, { recursive: true });
  } catch {
    return { status: 'output-directory-unavailable', output, exitCode: 2 };
  }
  const lockPath = join(output, '.locale-live.lock');
  const reportPath = join(output, 'report.json');
  let lockDescriptor: number | undefined;
  const lockToken = randomUUID();
  let ownsLock = false;
  let lockReady = false;
  let reportSaved = false;
  let report: Record<string, unknown> | undefined;
  const results: ABResult[] = [];
  const redact = (text: string) => key ? text.split(key).join('[REDACTED]') : text;
  const releaseLock = () => {
    if (!ownsLock) return;
    try {
      if (readFileSync(lockPath, 'utf8') === lockToken) unlinkSync(lockPath);
    } catch { /* Preserve a lock that cannot be verified as ours. */ }
  };
  try {
    const contents = readdirSync(output);
    if (contents.includes('.locale-live.lock')) return { status: 'run-already-active', output, exitCode: 2 };
    if (contents.length) return { status: 'output-directory-not-empty', output, exitCode: 2 };
    lockDescriptor = openSync(lockPath, 'wx', 0o600);
    ownsLock = true;
    writeFileSync(lockDescriptor, lockToken, 'utf8');
    closeSync(lockDescriptor);
    lockDescriptor = undefined;
    lockReady = true;
    const saveInitialReport = (report: unknown) => {
      writeFileSync(reportPath, redact(JSON.stringify(report, null, 2)), { flag: 'wx' });
      reportSaved = true;
    };
    if (config.status !== 'ready' || !providerId || !model || !key) {
      const report = { status: config.status, missing: config.missing, error: config.error, results: [], releaseAccepted: false };
      saveInitialReport(report);
      return { status: report.status, output, exitCode: 2 };
    }
    const parserPreflight = preflightLocaleParsers(env);
    if (!parserPreflight.passed) {
      saveInitialReport({ status: 'parser-preflight-failed', parserPreflight, results: [], releaseAccepted: false });
      return { status: 'parser-preflight-failed', output, exitCode: 2 };
    }
    report = { ...buildABReport(results, { providerId, model }), parserPreflight };
    saveInitialReport(report);
    const { installGlobals } = await import('./headless-run.mjs');
    installGlobals(output, false);
    const { streamChatDetailed } = await import('../src/api/chat');
    const { saveProviderOverride, saveModelRoutingConfig } = await import('../src/api/providerConfig');
    const { shouldEnhance } = await import('../src/api/localeEnhancement');
    const enhancement = { profile: 'strict' as const, autoByProvider: true, glossaryOverrides: {}, stacks: [] };
    if (!shouldEnhance(providerId, model, enhancement)) throw new Error('需要海外模型；国产模型不能替代海外A/B验收');
    saveProviderOverride(providerId, { enabled: true, models: [model], ...(baseUrl ? { baseUrl } : {}) });
    saveModelRoutingConfig({ strategy: 'standard', failoverEnabled: false, providerOrder: [providerId], modelOrder: {} });
    for (let index = 0; index < LOCALE_TASKS.length; index++) {
      for (const profile of ['off', 'strict'] as const) {
        const result = await streamChatDetailed(providerId, model, [{ role: 'user', content: LOCALE_TASKS[index].prompt }], () => {},
          AbortSignal.timeout(90000), [], key, undefined, undefined,
          { singleProvider: true, maxAttempts: 1, maxOutputTokens: 1800, localeEnhancement: { ...enhancement, profile } });
        writeFileSync(join(output, `${index + 1}-${profile}.txt`), redact(result.text), { flag: 'wx' });
        results.push(inspectABOutput(index + 1, profile, result.text, result.providerId, result.model, result.usage,
          parserPreflight.python.status === 'ready' ? parserPreflight.python.executable : ''));
        report = { ...buildABReport(results, { providerId, model }), parserPreflight };
        writeFileSync(reportPath, redact(JSON.stringify(report, null, 2)));
      }
    }
    return { status: report.status, output, exitCode: report.automaticPassed ? 0 : 1 };
  } catch (error) {
    if (!lockReady) {
      if (lockDescriptor !== undefined) {
        try { closeSync(lockDescriptor); } catch { /* Keep the original lock error. */ }
      }
      releaseLock();
      const code = (error as NodeJS.ErrnoException).code;
      const status = code === 'EEXIST' ? 'run-already-active' : ownsLock ? 'output-lock-failed' : 'output-directory-unavailable';
      return { status, output, exitCode: 2 };
    }
    const failedReport = { ...(report || {}), status: 'failed', completedResponses: results.length, results,
      releaseAccepted: false, error: redact(String(error)) };
    try {
      writeFileSync(reportPath, redact(JSON.stringify(failedReport, null, 2)), reportSaved ? undefined : { flag: 'wx' });
    } catch { /* Keep the original error. */ }
    return { status: failedReport.status, output, exitCode: 1 };
  } finally {
    if (lockDescriptor !== undefined) {
      try { closeSync(lockDescriptor); } catch { /* Preserve the original outcome. */ }
    }
    releaseLock();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = await runLocaleLive();
    console.log(JSON.stringify(result));
    process.exitCode = result.exitCode;
  } catch (error) {
    const key = process.env.CODEGHOST_LOCALE_API_KEY?.trim();
    console.error(key ? String(error).split(key).join('[REDACTED]') : String(error));
    process.exitCode = 1;
  }
}
