// ══════════════════════════════════════════════════
// 体验模式流式输出 + 无可用供应商行为烟测（无浏览器依赖）
// 跑法：cd app && npx tsx src/__tests__/stream-mock.test.ts
// ══════════════════════════════════════════════════
import { streamChat, streamMock } from '../api/chat';

interface Check {
  name: string;
  pass: boolean;
  detail?: string;
}

const checks: Check[] = [];

function ok(name: string, detail?: string) {
  checks.push({ name, pass: true, detail });
}
function fail(name: string, detail?: string) {
  checks.push({ name, pass: false, detail });
}

function installLocalStorage() {
  const data = new Map<string, string>();
  (globalThis as Record<string, unknown>).localStorage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
    clear: () => data.clear(),
    key: (index: number) => Array.from(data.keys())[index] ?? null,
    get length() { return data.size; },
  };
}

async function run() {
  installLocalStorage();

  console.log('1. 体验模式回复池（7 个场景）');

  const cases: { input: string; expected: string }[] = [
    { input: '你好', expected: 'greeting' },
    { input: '帮我做登录页', expected: 'login' },
    { input: 'git 提交代码', expected: 'git' },
    { input: '重构 store', expected: 'refactor' },
    { input: '补一下单测', expected: 'test' },
    { input: '有个 bug', expected: 'bug' },
    { input: '随便问点东西', expected: 'default' },
  ];

  for (const c of cases) {
    let lastDelta = '';
    const t0 = Date.now();
    try {
      const full = await streamMock(
        [{ role: 'user', content: c.input }],
        (partial: string) => { lastDelta = partial; },
      );
      const elapsed = Date.now() - t0;
      const hasMarkdown = /```|^\s*[-*]\s|^\s*\d+\.\s|>\s|\*\*/m.test(full);
      const monotonic = lastDelta === full;
      if (full.length > 50 && elapsed > 200 && monotonic) {
        ok(`体验模式「${c.input}」`, `${full.length} 字符, ${elapsed}ms, hasMD=${hasMarkdown}`);
      } else {
        fail(`体验模式「${c.input}」`, `len=${full.length}, time=${elapsed}ms, monotonic=${monotonic}`);
      }
    } catch (e) {
      fail(`体验模式「${c.input}」`, (e as Error).message);
    }
  }

  console.log('2. 中断测试（AbortSignal 100ms 后中断）');
  const controller = new AbortController();
  const promise = streamMock(
    [{ role: 'user', content: 'git 怎么提交' }],
    () => {},
    controller.signal,
  );
  setTimeout(() => controller.abort(), 100);
  try {
    await promise;
    fail('中断', '未抛 AbortError');
  } catch (e) {
    if ((e as Error).name === 'AbortError') {
      ok('中断', '正确抛 AbortError');
    } else {
      fail('中断', (e as Error).message);
    }
  }

  console.log('3. 无任何已配置供应商时必须报错，而不是伪造回复');
  try {
    await streamChat('anthropic', 'Claude Sonnet 4.5', [{ role: 'user', content: '你好' }], () => {});
    fail('无供应商保护', '未抛 NO_AVAILABLE_PROVIDER');
  } catch (e) {
    if ((e as Error).message === 'NO_AVAILABLE_PROVIDER') {
      ok('无供应商保护', '正确抛 NO_AVAILABLE_PROVIDER');
    } else {
      fail('无供应商保护', (e as Error).message);
    }
  }

  console.log('\n=========');
  const pass = checks.filter((c) => c.pass).length;
  const failed = checks.filter((c) => !c.pass).length;
  console.log(`结果: ${pass}/${pass + failed} 通过`);
  for (const item of checks) {
    console.log(`  ${item.pass ? '✓' : '✗'} ${item.name}${item.detail ? `: ${item.detail}` : ''}`);
  }
  if (failed > 0) (globalThis as { process?: { exit: (n: number) => void } }).process?.exit(1);
}

run().catch((e) => {
  console.error('烟测崩溃:', e);
  (globalThis as { process?: { exit: (n: number) => void } }).process?.exit(1);
});
