/**
 * 原生会话持久化测试（第七批：sessionPersistence 共享序列化）。
 *
 * 覆盖两处原生写入入口：
 * 1. nativeHeadless.persistNativeSession —— 落盘必须经过 serializeSessionStorage：
 *    凭据脱敏、内存原对象不变、其他会话与 code 旧模式保留、同 id 更新不重复。
 * 2. nativeCompact.compactNativeSession —— 身份校验用「原始 JSON 精确比较」，
 *    存储里凭据 A、传入同长度凭据 B 时必须在上网之前拒绝，且零 fetch。
 *
 * 约束：使用内存 localStorage 与网络夹具，不读真实密钥；除本文件外不改动任何源码。
 */
import assert from 'node:assert/strict';

const KEY = 'codeghost.sessions';
const storage = new Map<string, string>();

// 内存 localStorage（非 Tauri 分支：persistentKv 直接读写 localStorage）。
(globalThis as unknown as { localStorage: unknown }).localStorage = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => { storage.set(key, value); },
  removeItem: (key: string) => { storage.delete(key); },
  clear: () => storage.clear(),
};
// 最小 window：不注入 __TAURI__/__TAURI_INTERNALS__，保证 isTauri() 为 false 走 localStorage 分支。
(globalThis as unknown as { window: unknown }).window = {
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  dispatchEvent: () => true,
  setTimeout,
  clearTimeout,
};

// 网络夹具：任何真实网络尝试都计数并抛错，用于证明压缩在拒绝路径下零请求。
let fetchCount = 0;
(globalThis as unknown as { fetch: unknown }).fetch = async () => {
  fetchCount += 1;
  throw new Error('测试网络夹具：未预期的真实请求');
};

const { persistNativeSession } = await import('../api/nativeHeadless');
const { compactNativeSession } = await import('../api/nativeCompact');
const { sanitizeSessionStorage } = await import('../api/sessionPersistence');

const resetStorage = (value?: unknown) => {
  storage.clear();
  if (value !== undefined) storage.set(KEY, JSON.stringify(value));
};
const readStored = () => JSON.parse(storage.get(KEY)!) as { work: Array<Record<string, unknown>>; code?: Array<Record<string, unknown>> };
const session = (id: string, patch: Record<string, unknown> = {}) => ({
  id, title: id, model: 'fixture', time: '', status: 'done', badge: ['done', '完成'], meta: '',
  messages: [{ t: 'text', text: id }], files: [], chips: [], workspacePath: `D:/fixture/${id}`, ...patch,
});

// ── 1. persistNativeSession 实际落盘 ──────────────────────────────────────────
const credAuth = 'persistenceFixtureAuthBasic01';
const credApiKey = 'persistenceFixtureApiKey002';
const credToken = 'persistenceFixtureToken0003';
resetStorage({ work: [session('other')], code: [session('code-old')] });
const live = session('target', {
  createdAt: '2020-01-01T00:00:00.000Z',
  messages: [
    { t: 'text', text: `Authorization: Basic ${credAuth}` },
    { t: 'text', thinking: `api_key=${credApiKey}` },
  ],
  lastVerification: { status: 'failed', cmd: 'tool', args: ['--token', credToken], command: `tool --token=${credToken}` },
});

await persistNativeSession(live as never);

const savedRaw = storage.get(KEY)!;
const saved = readStored();
assert.ok(!savedRaw.includes(credAuth), 'Authorization Basic 凭据不得落盘');
assert.ok(!savedRaw.includes(credApiKey), 'api_key 凭据不得落盘');
assert.ok(!savedRaw.includes(credToken), '--token 参数凭据不得落盘');

// 内存原对象不被序列化过程改写。
assert.ok(live.messages[0].text.includes(credAuth), '内存消息原文保持完整');
assert.ok((live.messages[1] as { thinking?: string }).thinking!.includes(credApiKey), '内存 thinking 保持完整');
assert.equal(live.lastVerification.args[1], credToken, '内存 argv 身份保持完整');

// 其他会话与 code 旧模式必须保留；同 id 不重复。
assert.deepEqual(saved.work.map(item => item.id), ['other', 'target'], '追加新会话且保留其他会话');
assert.ok(saved.code && saved.code[0].id === 'code-old', 'code 旧模式数据必须保留');

const target = saved.work.find(item => item.id === 'target') as Record<string, unknown>;
assert.equal(target.createdAt, '2020-01-01T00:00:00.000Z', '同 id 更新沿用已有 createdAt');
assert.ok(typeof target.updatedAt === 'string' && target.updatedAt.length > 0, '写入刷新 updatedAt');
assert.equal((target.messages as Array<{ text: string }>)[0].text, 'Authorization: [REDACTED]', '落盘 Authorization 已脱敏');
assert.equal((target.messages as Array<{ thinking: string }>)[1].thinking, '[REDACTED]', '落盘 api_key 已脱敏');
const targetVerification = target.lastVerification as { args?: unknown; diagnosticPreview?: string[] };
assert.equal(targetVerification.args, undefined, '脱敏后命令身份变化，argv 从历史移除');
assert.ok(Array.isArray(targetVerification.diagnosticPreview) && targetVerification.diagnosticPreview!.length > 0,
  '移除命令时留下可读诊断提示');

// 第二次写入同一 id：更新而非重复。
await persistNativeSession({ ...live, title: 'target-renamed' } as never);
const savedAgain = readStored();
assert.deepEqual(savedAgain.work.map(item => item.id), ['other', 'target'], '同 id 二次写入不重复');
assert.equal(savedAgain.work.filter(item => item.id === 'target').length, 1, '同 id 仅一条记录');
assert.equal((savedAgain.work.find(item => item.id === 'target') as { title: string }).title, 'target-renamed', '同 id 写入覆盖为新内容');

// ── 2. compactNativeSession：同长度不同凭据在联网之前拒绝 ─────────────────────
const credA = 'credentialAlphaSameLen1';
const credB = 'credentialBravoSameLen1';
const compactBase = session('cs', { messages: [{ t: 'text', text: `Authorization: Basic ${credA}` }] });
resetStorage({ work: [compactBase] });
const compactLive = structuredClone(compactBase);
compactLive.messages[0].text = `Authorization: Basic ${credB}`;

assert.equal(credA.length, credB.length, '两个凭据长度一致（脱敏后无法区分）');
assert.notEqual(JSON.stringify(compactBase), JSON.stringify(compactLive), '原始会话 JSON 确实不同');
assert.equal(
  JSON.stringify(sanitizeSessionStorage({ work: [compactBase] })),
  JSON.stringify(sanitizeSessionStorage({ work: [compactLive] })),
  '脱敏后等值：若用脱敏后比较则无法识别差异，必须用原始 JSON 比较',
);

fetchCount = 0;
await assert.rejects(
  () => compactNativeSession(compactLive as never, { providerId: 'p', model: 'm', apiKey: 'k', focus: '' }),
  /会话已变化/,
  '同长度不同凭据必须被拒绝，不得进入压缩请求',
);
assert.equal(fetchCount, 0, '拒绝路径必须零 fetch 请求');
assert.ok(storage.get(KEY)!.includes(credA), '拒绝路径不得改写存储（仍为原始凭据 A）');

// ── 3. 对照组：等值会话不会误拒 ──────────────────────────────────────────────
// 3a. 等值 + 消息过少：通过身份校验，直接返回 droppedCount 0，零网络。
resetStorage({ work: [compactBase] });
fetchCount = 0;
const noop = await compactNativeSession(structuredClone(compactBase) as never, { providerId: 'p', model: 'm', apiKey: 'k', focus: '' });
assert.equal(noop.droppedCount, 0, '等值会话且无压缩空间时返回 droppedCount 0');
assert.equal(fetchCount, 0, '无压缩空间时不发起网络请求');

// 3b. 等值 + 有压缩空间：通过身份校验并进入真实请求（证明拒绝路径的零 fetch 不是因为没有请求路径）。
const compactWorth = session('cs', {
  messages: Array.from({ length: 6 }, (_, index) => ({ t: 'text', text: `message number ${index}` })),
});
resetStorage({ work: [compactWorth] });
fetchCount = 0;
await assert.rejects(
  () => compactNativeSession(structuredClone(compactWorth) as never, { providerId: 'p', model: 'm', apiKey: 'k', focus: '' }),
  error => !/会话已变化/.test((error as Error).message),
  '等值会话通过身份校验，失败来自请求层而非身份校验',
);
assert.ok(fetchCount > 0, '等值且可压缩时会发起网络请求，佐证拒绝路径的零 fetch 有区分力');

// ── 4. 真实压缩调用链 + 协议响应夹具：摘要落盘清理及请求中并发冲突 ─────────────
const summaryCredential = 'summaryFixtureCredential012345';
let changeDuringRequest = false;
globalThis.fetch = async () => {
  fetchCount++;
  if (changeDuringRequest) storage.set(KEY, JSON.stringify({ work: [{ ...compactWorth, title: 'parallel update' }] }));
  return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: `摘要 api_key=${summaryCredential}` } }] })}\n\ndata: [DONE]\n\n`,
    { headers: { 'content-type': 'text/event-stream' } });
};
resetStorage({ work: [compactWorth] });
fetchCount = 0;
const compressed = await compactNativeSession(structuredClone(compactWorth) as never,
  { providerId: 'deepseek', model: 'fixture', apiKey: 'fixture-key', focus: '' });
assert.ok(compressed.droppedCount > 0);
assert.equal(fetchCount, 1, 'successful compaction uses one request');
assert.ok(JSON.stringify(compressed.session).includes(summaryCredential), 'live summary remains unchanged');
assert.ok(!storage.get(KEY)!.includes(summaryCredential), 'summary credentials are cleaned before persistence');
assert.equal(readStored().work[0].id, 'cs');
resetStorage({ work: [compactWorth] });
changeDuringRequest = true;
fetchCount = 0;
await assert.rejects(() => compactNativeSession(structuredClone(compactWorth) as never,
  { providerId: 'deepseek', model: 'fixture', apiKey: 'fixture-key', focus: '' }), /压缩期间会话存储已变化/);
assert.equal(fetchCount, 1, 'conflict does not repeat the paid request');
assert.equal(readStored().work[0].title, 'parallel update', 'conflict never overwrites concurrent change');
console.log('会话持久化（原生）：保存脱敏、内存身份、旧模式保留、同id更新、压缩精确快照、成功摘要落盘及并发冲突不重放全部通过（网络与存储为夹具）');
