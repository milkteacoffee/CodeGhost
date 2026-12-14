import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { CURRENT_VERSION } from '../data/versionHistory.generated';

// 裸 tsx 命令不读取 tsconfig.app.json 的构建别名；测试仍加载同一真实生成模块。
const versionHistoryHook = registerHooks({
  resolve(specifier, context, nextResolve) {
    return specifier === '@generated/version-history'
      ? { url: new URL('../data/versionHistory.generated.ts', import.meta.url).href, shortCircuit: true }
      : nextResolve(specifier, context);
  },
});
const { checkForCodeGhostUpdate, compareVersions, fetchCodeGhostClientConfig, getAutoUpdateCheck, getCurrentClientVersion, setAutoUpdateCheck } = await import('../api/clientConfig');
versionHistoryHook.deregister();
const storage = new Map<string, string>();
Object.assign(globalThis, { localStorage: {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => { storage.set(key, value); },
  removeItem: (key: string) => { storage.delete(key); },
} });

const cases: Array<[string, string, number]> = [
  ['0.1.1', '0.1.0', 1],
  ['v1.0.0', '1.0.0', 0],
  ['1.2.0', '1.10.0', -1],
  ['2.0.0-preview', '1.9.9', 1],
  ['0.0.0.321', 'v0.0.0.317', 1],
  ['0.0.1.0', '0.0.0.397', 1],
  ['0.0.1.1', '0.0.1.0', 1],
  ['v0.0.1.0', '0.0.1.0', 0],
  ['0.0.0.9', '0.0.0.10', -1],
  ['0.0.0.321', '0.0.0.321', 0],
  ['0.0.1', '0.0.0.999', 1],
  ['1.0.0.0', '1.0.0', 0],
];

for (const [left, right, expected] of cases) {
  const actual = compareVersions(left, right);
  if (actual !== expected) throw new Error(`${left} 与 ${right} 比较错误：${actual}`);
}

console.log('✓ 官网发布版本比较支持 v 前缀与预览版后缀');
for (const invalid of ['', '1.2', '0.0.bad.4', '0.0.0.1.2', '0.0.0.999999999999999999999']) {
  let rejected = false;
  try { compareVersions(invalid, '0.0.0.321'); } catch { rejected = true; }
  if (!rejected) throw new Error('无效版本不能静默比较：' + invalid);
}
console.log('✓ 更新检查模块固定读取 CodeGhost 公共配置入口');

const nextVersionParts = CURRENT_VERSION.replace(/^v/, '').split('.').map(Number);
nextVersionParts[nextVersionParts.length - 1] += 1;
const nextVersion = nextVersionParts.join('.');
assert.equal(compareVersions(nextVersion, CURRENT_VERSION), 1, '更新夹具必须严格高于当前真实生成版本');
const official = {
  code: 0,
  data: {
    product: 'codeghost', docs_url: 'https://modelghost.cn/docs', changelog_url: 'https://modelghost.cn/changelog',
    support_url: 'https://modelghost.cn/contact', privacy_url: 'https://modelghost.cn/privacy',
    release: { version: nextVersion, published: true, channel: 'preview', format: 'portable-exe', signed: false,
      download_url: 'https://modelghost.cn/downloads/CodeGhost.exe', sha256: 'A'.repeat(64), released_at: '2026-11-02T00:00:00Z' },
  },
};
const originalFetch = globalThis.fetch;
let body: unknown = official;
let httpStatus = 200;
globalThis.fetch = async (input, options) => {
  assert.equal(input, 'https://modelghost.cn/api/public/client-config/codeghost');
  assert.equal(options?.method, 'GET');
  assert.equal(options?.redirect, 'error');
  assert.equal(options?.headers && (options.headers as Record<string, string>)['Cache-Control'], 'no-cache');
  assert.ok(options?.signal);
  return new Response(JSON.stringify(body), { status: httpStatus });
};
try {
  assert.equal(getAutoUpdateCheck(), true);
  setAutoUpdateCheck(false);
  assert.equal(await getCurrentClientVersion(), CURRENT_VERSION);
  assert.equal((await fetchCodeGhostClientConfig()).release.sha256, 'a'.repeat(64));
  assert.equal((await checkForCodeGhostUpdate()).updateAvailable, true);
  const proof = { signature: 'b'.repeat(128), source_commit: 'c'.repeat(40), target: 'windows-x86_64' };
  body = { ...official, data: { ...official.data, release: { ...official.data.release, manifest_signature: proof } } };
  assert.deepEqual((await fetchCodeGhostClientConfig()).release.manifestProof,
    { signature: proof.signature, sourceCommit: proof.source_commit });
  for (const [field, value] of [
    ['manifest_signature', null], ['manifest_signature', { ...proof, target: 'macos' }],
    ['manifest_signature', { ...proof, source_commit: 'abc' }], ['manifest_signature', { ...proof, signature: 'b' }],
    ['version', 'bad'], ['version', ''], ['sha256', 'bad'], ['download_url', 'http://modelghost.cn/downloads/CodeGhost.exe'],
    ['download_url', 'https://untrusted.invalid/CodeGhost.exe'], ['channel', 'stable'], ['format', 'zip'], ['signed', true],
  ] as const) {
    body = { ...official, data: { ...official.data, release: { ...official.data.release, [field]: value } } };
    await assert.rejects(fetchCodeGhostClientConfig(), undefined, field);
  }
  for (const invalid of [null, { code: 0 }, { ...official, code: 500 }, { ...official, data: { ...official.data, product: 'other' } },
    { ...official, data: { ...official.data, docs_url: 'http://modelghost.cn/docs' } }, { ...official, data: { ...official.data, release: null } }]) {
    body = invalid;
    await assert.rejects(fetchCodeGhostClientConfig());
  }
  body = official; httpStatus = 503;
  await assert.rejects(checkForCodeGhostUpdate(), /HTTP 503/);
  httpStatus = 200;
  body = { ...official, data: { ...official.data, release: { ...official.data.release, published: false, sha256: '', download_url: '' } } };
  assert.equal((await checkForCodeGhostUpdate()).updateAvailable, false);
  body = { ...official, data: { ...official.data, release: { ...official.data.release, version: CURRENT_VERSION } } };
  assert.equal((await checkForCodeGhostUpdate()).updateAvailable, false);
  globalThis.fetch = async () => { throw new Error('独立测试：官网连接超时'); };
  await assert.rejects(checkForCodeGhostUpdate(), /官网连接超时/);
} finally {
  globalThis.fetch = originalFetch;
}
console.log('✓ 官网清单合同、网络失败、固定下载域和当前产品版本专项通过（无外网）');
