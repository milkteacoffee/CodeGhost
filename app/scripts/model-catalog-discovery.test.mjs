import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { createModelCatalogDiscovery, modelBaseUrlInput, modelCatalogDraftIdentity,
  prepareModelCatalog, requestModelCatalog } from '../src/api/modelCatalogDiscovery.ts';

const draft = (patch = {}) => ({ providerId: 'oneapi-fixture', apiKey: 'synthetic-key',
  baseUrl: 'https://relay.example.test/v1', protocol: 'openai', headers: {}, ...patch });
const entries = [{ id: 'synthetic-text', capabilities: { outputType: 'text' } }];
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((success, failure) => { resolve = success; reject = failure; });
  return { promise, resolve, reject };
};
const fixture = (request = async () => entries, options = {}) => {
  const states = [], catalogs = [], requests = [];
  const controller = createModelCatalogDiscovery({ debounceMs: 5, timeoutMs: 100,
    onState: (state, source) => states.push({ state, source }),
    onCatalog: (catalog, source) => catalogs.push({ catalog, source }),
    request: config => { requests.push(config); return request(config); }, ...options });
  return { controller, states, catalogs, requests };
};
const until = async (condition) => {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (condition()) { return; }
    await wait(5);
  }
  assert.fail('合成目录状态等待超时');
};

test('地址输入补 HTTPS/本机 HTTP，保留明确协议，不放宽凭据边界', () => {
  for (const [input, expected] of [['', ''], [' relay.example.test/v1 ', 'https://relay.example.test/v1'],
    ['localhost:8080/v1', 'http://localhost:8080/v1'], ['127.0.0.1:80', 'http://127.0.0.1:80'],
    ['[::1]:8080/v1', 'http://[::1]:8080/v1'], ['https://relay.example.test/v1', 'https://relay.example.test/v1']]) {
    assert.deepEqual(modelBaseUrlInput(input), { value: expected, error: '' });
  }
  for (const input of ['http://relay.example.test', 'file:///secret', 'relay', 'relay.example.test?key=secret',
    'https://user:secret@relay.example.test', 'https://relay.example.test#fragment', 'http://127.0.0.1.evil.test:80',
    '//relay.example.test', 'https://relay.example.test/?secret=key', 'ftp://relay.example.test']) {
    assert.ok(modelBaseUrlInput(input).error, input);
  }
});

test('准备目录遵循当前供应商、协议和精确地址，不猜测其他端点', () => {
  assert.equal(prepareModelCatalog(draft()).request.baseUrl, 'https://relay.example.test/v1');
  assert.equal(prepareModelCatalog(draft({ baseUrl: 'relay.example.test/v1/models' })).request.baseUrl,
    'https://relay.example.test/v1');
  const anthropic = prepareModelCatalog(draft({ protocol: 'anthropic', baseUrl: 'https://relay.example.test' }));
  assert.equal(anthropic.request.directoryProviderId, 'anthropic');
  assert.equal(anthropic.request.baseUrl, 'https://relay.example.test/v1');
  assert.equal(prepareModelCatalog(draft({ protocol: 'anthropic' })).request.baseUrl, 'https://relay.example.test/v1');
  assert.equal(prepareModelCatalog(draft({ protocol: 'responses', baseUrl: 'relay.example.test/v1/responses' })).request.baseUrl,
    'https://relay.example.test/v1');
  assert.equal(prepareModelCatalog(draft({ providerId: 'openai', baseUrl: '' })).request.baseUrl, 'https://api.openai.com/v1');
  assert.equal(prepareModelCatalog(draft({ providerId: 'qwen', baseUrl: '', apiKey: 'sk-sp-synthetic' })).request.baseUrl,
    'https://coding.dashscope.aliyuncs.com/v1');
});

test('缺凭据、错误协议、套餐或不提供目录时显式等待，不请求', () => {
  const cases = [
    [{ apiKey: '' }, /密钥/], [{ baseUrl: '' }, /地址/], [{ baseUrl: 'http://relay.example.test' }, /允许 HTTP 明文连接/],
    [{ apiKey: 'sk-sp-synthetic' }, /百炼/], [{ providerId: 'qwen', apiKey: 'sk-ws-synthetic', baseUrl: '' }, /地址/],
    [{ providerId: 'qwen', apiKey: 'sk-ws-synthetic', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1' }, /专属/],
    [{ protocol: 'anthropic', baseUrl: 'https://relay.example.test/apps/anthropic' }, /不提供/],
    [{ protocol: 'openai', baseUrl: 'https://relay.example.test/v1/responses' }, /协议/],
    [{ headers: { 'X-Test': '' } }, /请求头/], [{ headers: { '': 'synthetic-header' } }, /请求头/],
    [{ headers: { 'X-Test': 'line\r\nbreak' } }, /请求头/],
  ];
  for (const [patch, expected] of cases) {
    const result = prepareModelCatalog(draft(patch));
    assert.equal(result.ready, false); assert.match(result.message, expected);
  }
});

test('用户确认的远程HTTP仅对精确来源生效，Mac与Windows发送相同目录参数', () => {
  const approved = prepareModelCatalog(draft({ baseUrl: 'http://relay.example.test:3000/v1', insecureHttpOrigin: 'http://relay.example.test:3000' }));
  assert.equal(approved.ready, true);
  assert.equal(approved.request.baseUrl, 'http://relay.example.test:3000/v1');
  assert.equal(approved.request.insecureHttpOrigin, 'http://relay.example.test:3000');
  for (const baseUrl of ['http://other.example.test:3000/v1', 'http://relay.example.test:3001/v1']) {
    assert.equal(prepareModelCatalog(draft({ baseUrl, insecureHttpOrigin: 'http://relay.example.test:3000' })).ready, false);
  }
});

test('目录身份覆盖供应商、密钥、地址、协议及请求头，头顺序不重复拉取', () => {
  const original = modelCatalogDraftIdentity(draft());
  for (const patch of [{ providerId: 'openai' }, { apiKey: 'synthetic-next' }, { baseUrl: 'https://next.example.test' },
    { protocol: 'responses' }, { headers: { 'X-Group': 'synthetic-header' } }]) {
    assert.notEqual(modelCatalogDraftIdentity(draft(patch)), original);
  }
  assert.equal(modelCatalogDraftIdentity(draft({ headers: { first: '1', second: '2' } })),
    modelCatalogDraftIdentity(draft({ headers: { second: '2', first: '1' } })));
  assert.equal(modelCatalogDraftIdentity(null), 'null');
});

test('输入防抖只发最后一次，不自动保存、测试或重复获取', async () => {
  const probe = fixture();
  probe.controller.update(null); probe.controller.update(draft({ apiKey: '' }));
  assert.equal(probe.requests.length, 0);
  probe.controller.update(draft({ apiKey: 'synthetic-first' }));
  probe.controller.update(draft({ apiKey: 'synthetic-last' }));
  await until(() => probe.catalogs.length === 1);
  probe.controller.update(draft({ apiKey: 'synthetic-last' })); await wait(15);
  assert.equal(probe.requests.length, 1); assert.equal(probe.requests[0].apiKey, 'synthetic-last');
  assert.equal(probe.states.at(-1).state.phase, 'ready'); assert.equal(probe.states.at(-1).state.count, 1);
  probe.controller.dispose();
});

test('失败不循环重试，手动刷新立即重试且在途连点不会重复发起', async () => {
  const pending = deferred(); let fail = true;
  const probe = fixture(() => fail ? Promise.reject(new Error('CATALOG_HTTP_401: synthetic-key')) : pending.promise);
  probe.controller.update(draft()); await until(() => probe.states.at(-1)?.state.phase === 'error');
  await wait(20); assert.equal(probe.requests.length, 1);
  fail = false; probe.controller.refresh(); probe.controller.refresh();
  await until(() => probe.requests.length === 2); assert.equal(probe.states.at(-1).state.phase, 'loading');
  pending.resolve(entries); await until(() => probe.catalogs.length === 1);
  assert.equal(probe.requests.length, 2); probe.controller.dispose();
});

test('目录为空或超时有失败状态，迟到结果不能覆盖超时失败', async () => {
  const empty = fixture(async () => []);
  empty.controller.update(draft()); await until(() => empty.states.at(-1)?.state.phase === 'error');
  assert.match(String(empty.states.at(-1).state.error), /CATALOG_EMPTY/); empty.controller.dispose();
  const pending = deferred(); const probe = fixture(() => pending.promise, { timeoutMs: 10 });
  probe.controller.update(draft()); await until(() => probe.states.at(-1)?.state.phase === 'error');
  assert.match(String(probe.states.at(-1).state.error), /CATALOG_TIMEOUT/);
  pending.resolve(entries); await wait(15); assert.equal(probe.catalogs.length, 0); probe.controller.dispose();
});

test('编辑URL/Key/协议/请求头、换供应商会作废旧成功和旧失败', async () => {
  for (const patch of [{ apiKey: 'synthetic-next' }, { baseUrl: 'https://next.example.test/v1' },
    { protocol: 'responses' }, { headers: { 'X-Group': 'synthetic-next' } }, { providerId: 'openai' }]) {
    for (const fail of [false, true]) {
      const old = deferred(); let initial = true;
      const probe = fixture(() => { if (initial) { initial = false; return old.promise; } return Promise.resolve(entries); });
      probe.controller.update(draft()); await until(() => probe.requests.length === 1);
      probe.controller.update(draft(patch)); await until(() => probe.catalogs.length === 1);
      if (fail) { old.reject(new Error('CATALOG_HTTP_503: obsolete')); } else { old.resolve([{ id: 'obsolete', capabilities: {} }]); }
      await wait(8); assert.equal(probe.catalogs.length, 1); assert.equal(probe.states.at(-1).state.phase, 'ready');
      assert.equal(probe.catalogs[0].source.apiKey, draft(patch).apiKey); probe.controller.dispose();
    }
  }
});

test('无效编辑与离开会作废在途；卸载清除防抖，之后刷新不执行', async () => {
  const pending = deferred(); const probe = fixture(() => pending.promise);
  probe.controller.update(draft()); await until(() => probe.requests.length === 1);
  probe.controller.update(draft({ apiKey: '' })); pending.resolve(entries); await wait(10);
  assert.equal(probe.catalogs.length, 0); assert.equal(probe.states.at(-1).state.phase, 'waiting');
  probe.controller.refresh(); probe.controller.update(null); assert.match(probe.states.at(-1).state.message, /读取/);
  probe.controller.dispose(); probe.controller.update(draft()); probe.controller.refresh();
  const cancelled = fixture(); cancelled.controller.update(draft()); cancelled.controller.dispose();
  await wait(15); assert.equal(cancelled.requests.length, 0);
  const late = deferred(); const gone = fixture(() => late.promise);
  gone.controller.update(draft()); await until(() => gone.requests.length === 1);
  gone.controller.dispose(); late.reject(Error('obsolete')); await wait(10);
  assert.equal(gone.catalogs.length, 0);
});

test('桌面桥接只发目录命令和指定参数，浏览器无桥接明确拒绝', async () => {
  const calls = [];
  globalThis.window = {};
  await assert.rejects(() => requestModelCatalog(prepareModelCatalog(draft()).request), /PLATFORM_NOT_TAURI/);
  globalThis.window = { __TAURI_INTERNALS__: { invoke: async (command, args) => { calls.push({ command, args }); return entries; } } };
  const result = await requestModelCatalog(prepareModelCatalog(draft({ protocol: 'anthropic',
    headers: { 'X-Group': 'synthetic-header' } })).request);
  assert.deepEqual(result, entries); assert.equal(calls.length, 1);
  assert.equal(calls[0].command, 'discover_model_catalog'); assert.equal(calls[0].args.providerId, 'anthropic');
  assert.deepEqual(calls[0].args.headers, ['X-Group: synthetic-header']);
  const states = [];
  const native = createModelCatalogDiscovery({ debounceMs: 0, onState: state => states.push(state), onCatalog: () => {} });
  native.update(draft()); await until(() => states.at(-1)?.phase === 'ready'); native.dispose();
  delete globalThis.window;
});
