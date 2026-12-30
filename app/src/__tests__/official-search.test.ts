import assert from 'node:assert/strict';
import test, { afterEach, beforeEach } from 'node:test';

const storage = new Map<string, string>();
Object.assign(globalThis, { localStorage: {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value),
  removeItem: (key: string) => storage.delete(key), clear: () => storage.clear(),
}, window: { dispatchEvent: () => true, addEventListener: () => {}, removeEventListener: () => {} } });

const { activeSearchProvider, webSearch, saveSearchConfig, searchProviderStatus } = await import('../api/webSearch');
const { getAgentSettings, saveAgentSettings } = await import('../api/agentSettings');
const { OFFICIAL_SEARCH_ENDPOINT, OFFICIAL_SEARCH_STATUS_ENDPOINT, OFFICIAL_SEARCH_ERRORS,
  fetchOfficialSearchStatus, requestOfficialSearch } = await import('../api/officialSearch');
const { MAX_SEARCH_RESPONSE_BYTES } = await import('../api/searchHttp');
const originalFetch = globalThis.fetch;
const originalTimeout = globalThis.setTimeout;
const KEY = 'codeghost.agent-settings.v1';
const hit = { title: '公开文档', url: 'https://example.com/docs', snippet: '公开摘要' };
const success = () => Response.json({ code: 0, data: { results: [hit], cached: false } });

beforeEach(() => { storage.clear(); });
afterEach(() => { globalThis.fetch = originalFetch; globalThis.setTimeout = originalTimeout; });

test('全新默认官方搜索，未知/缺失供应商回退官方，显式关闭和已有配置不被覆盖', () => {
  assert.equal(getAgentSettings().webSearchEnabled, true);
  assert.equal(getAgentSettings().webSearchProvider, 'official');
  assert.equal(activeSearchProvider()?.apiKey, '');
  for (const config of [{}, { webSearchProvider: 'unknown' }, { webSearchEnabled: 'false' }]) {
    storage.set(KEY, JSON.stringify(config));
    assert.equal(getAgentSettings().webSearchProvider, 'official');
    assert.equal(getAgentSettings().webSearchEnabled, true);
  }
  storage.set(KEY, JSON.stringify({ webSearchEnabled: false, webSearchProvider: 'serper',
    webSearchApiKey: 'synthetic-local-key', webSearchEndpoint: 'https://custom.example/search' }));
  assert.equal(activeSearchProvider(), null);
  assert.equal(searchProviderStatus().ready, false);
  assert.equal(getAgentSettings().webSearchProvider, 'serper');
  assert.equal(getAgentSettings().webSearchApiKey, 'synthetic-local-key');
});

test('默认只发关键词和条数到固定官网，不发送旧Key、端点、登录信息和项目上下文', async () => {
  saveAgentSettings({ ...getAgentSettings(), webSearchApiKey: 'synthetic-old-custom-key',
    webSearchEndpoint: 'https://old-custom.example/search' });
  const calls: { url: string; init: RequestInit & { maxRedirections?: number } }[] = [];
  globalThis.fetch = async (url, init) => { calls.push({ url: String(url), init: init! }); return success(); };
  const outcome = await webSearch(' 公开文档 ', { limit: 99, apiKey: 'must-not-send', endpoint: 'https://evil.example/' });
  assert.equal(outcome.providerId, 'official');
  assert.equal(outcome.hits[0].title, hit.title);
  assert.equal(calls[0].url, OFFICIAL_SEARCH_ENDPOINT);
  assert.deepEqual(JSON.parse(String(calls[0].init.body)), { query: '公开文档', limit: 10 });
  assert.equal(calls[0].init.credentials, 'omit');
  assert.equal(calls[0].init.redirect, 'error');
  assert.equal(calls[0].init.maxRedirections, 0);
  assert.ok(!JSON.stringify(calls).includes('synthetic-old-custom-key'));
  assert.equal(activeSearchProvider()?.endpoint, OFFICIAL_SEARCH_ENDPOINT);
  assert.match(searchProviderStatus().reason, /尚需联网检测/);
});

test('旧版空SearXNG迁移官方，保留关闭开关与其他设置，保存后持久化迁移版本', () => {
  for (const empty of ['', '  ']) {
    storage.set(KEY, JSON.stringify({ webSearchProvider: 'searxng', webSearchEndpoint: empty,
      webSearchApiKey: empty, webSearchEnabled: false, autoDetectLocalComponents: false }));
    const settings = getAgentSettings();
    assert.equal(settings.webSearchProvider, 'official');
    assert.equal(settings.webSearchEnabled, false);
    assert.equal(settings.autoDetectLocalComponents, false);
    saveAgentSettings(settings);
    assert.equal(JSON.parse(storage.get(KEY)!).webSearchConfigVersion, 1);
    assert.equal(getAgentSettings().webSearchProvider, 'official');
  }
  storage.set(KEY, JSON.stringify({ webSearchProvider: 'searxng' }));
  assert.equal(activeSearchProvider()?.preset.id, 'official');
});

test('旧自定义地址和密钥不覆盖，新版主动选择空SearXNG可继续配置', () => {
  for (const config of [
    { webSearchProvider: 'searxng', webSearchEndpoint: 'https://own.example/search' },
    { webSearchProvider: 'searxng', webSearchApiKey: 'synthetic-preserve-key' },
    { webSearchProvider: 'custom' },
    { webSearchProvider: 'searxng', webSearchConfigVersion: 1 },
  ]) {
    storage.set(KEY, JSON.stringify(config));
    assert.equal(getAgentSettings().webSearchProvider, config.webSearchProvider);
    assert.equal(getAgentSettings().webSearchEndpoint, config.webSearchEndpoint ?? '');
    assert.equal(getAgentSettings().webSearchApiKey, config.webSearchApiKey ?? '');
  }
  storage.clear();
  saveSearchConfig({ providerId: 'searxng' });
  assert.equal(getAgentSettings().webSearchProvider, 'searxng');
  assert.match(searchProviderStatus().reason, /需要填写服务地址/);
  saveSearchConfig({ endpoint: 'https://own.example/search' });
  assert.equal(activeSearchProvider()?.endpoint, 'https://own.example/search');
});

test('官网旧部署404或405明确说明接口未上线，状态与真实搜索均不可假成功', async () => {
  for (const status of [404, 405]) {
    globalThis.fetch = async () => Response.json({ code: 1, message: 'Not Found' }, { status });
    await assert.rejects(webSearch('公开文档'), /尚未部署或接口版本不匹配/);
    await assert.rejects(fetchOfficialSearchStatus(), /尚未部署或接口版本不匹配/);
  }
});

test('官网全部已知错误白名单提示，不向用户/Agent回显上游正文和密钥', async () => {
  for (const [code, message] of Object.entries(OFFICIAL_SEARCH_ERRORS)) {
    globalThis.fetch = async () => Response.json({ code: 1, error_code: code,
      message: 'secret-server-key raw upstream body' }, { status: 503 });
    await assert.rejects(webSearch('public'), error => error instanceof Error && error.message === message);
  }
  for (const error_code of ['UNKNOWN', 'toString', '__proto__', null]) {
    globalThis.fetch = async () => Response.json({ code: 1, error_code, message: 'secret' }, { status: 429 });
    await assert.rejects(webSearch('public'), /HTTP 429/);
  }
});

test('桌面环境走Tauri原生HTTP，固定网关、禁止重定向且不带供应商密钥（合成IPC）', async () => {
  const calls: { command: string; args: Record<string, unknown> }[] = [];
  let read = false;
  const runtime = window as unknown as Record<string, unknown>;
  runtime.__TAURI_INTERNALS__ = { invoke: async (command: string, args: Record<string, unknown>) => {
    calls.push({ command, args });
    if (command === 'plugin:http|fetch') return 7;
    if (command === 'plugin:http|fetch_send') return { status: 200, statusText: 'OK',
      url: OFFICIAL_SEARCH_ENDPOINT, headers: [['content-type', 'application/json']], rid: 8 };
    if (command === 'plugin:http|fetch_read_body') {
      if (read) return [1];
      read = true;
      return [...new TextEncoder().encode(JSON.stringify({ code: 0, data: { results: [hit] } })), 0];
    }
    if (command.startsWith('plugin:http|fetch_cancel')) return null;
    throw new Error('非预期IPC');
  } };
  globalThis.fetch = async () => { throw new Error('桌面不应使用浏览器fetch'); };
  try {
    assert.deepEqual(await requestOfficialSearch('public', 3), { results: [hit] });
    const config = calls.find(call => call.command === 'plugin:http|fetch')!.args.clientConfig as {
      url: string; method: string; maxRedirections: number; headers: string[][]; data: number[];
    };
    assert.equal(config.url, OFFICIAL_SEARCH_ENDPOINT);
    assert.equal(config.method, 'POST');
    assert.equal(config.maxRedirections, 0);
    assert.equal(new Headers(config.headers as [string, string][]).get('authorization'), null);
    assert.deepEqual(JSON.parse(new TextDecoder().decode(new Uint8Array(config.data))), { query: 'public', limit: 3 });
  } finally {
    delete runtime.__TAURI_INTERNALS__;
  }
});

test('成功空结果与损坏结构区分，结果仍过滤内网及非HTTPS', async () => {
  globalThis.fetch = async () => Response.json({ code: 0, data: { results: [] } });
  const empty = await webSearch('zero');
  assert.deepEqual(empty.hits, []);
  assert.match(empty.note!, /没有找到/);
  for (const data of [null, [], {}, { results: 'x' }]) {
    globalThis.fetch = async () => Response.json({ code: 0, data });
    await assert.rejects(webSearch('broken'), /无效结果/);
  }
  globalThis.fetch = async () => Response.json({ code: 0, data: { results: [null, { url: 'https://localhost/x' }] } });
  await assert.rejects(webSearch('unsafe'), /无效结果/);
  globalThis.fetch = async () => Response.json({ code: 0, data: { results: [null, hit, { url: 'http://example.com' }] } });
  assert.equal((await webSearch('mixed')).hits.length, 1);
  globalThis.fetch = async () => Response.json(null);
  await assert.rejects(webSearch('broken'), /HTTP 200/);
});

test('官网状态不发起上游搜索、不回显任意message、配置就绪不宣称真实请求已验证', async () => {
  globalThis.fetch = async (url, init) => {
    assert.equal(url, OFFICIAL_SEARCH_STATUS_ENDPOINT);
    assert.equal(init?.method, 'GET');
    assert.equal(init?.body, undefined);
    return Response.json({ code: 0, data: { ready: true, message: 'secret raw body' } });
  };
  assert.deepEqual(await fetchOfficialSearchStatus(), { ready: true, curated: false,
    message: '官网配置已就绪，实际可用性以搜索请求为准。' });
  globalThis.fetch = async () => Response.json({ code: 0, data: { ready: false,
    error_code: 'SEARCH_NOT_CONFIGURED', message: 'secret' } });
  assert.match((await fetchOfficialSearchStatus()).message, /尚未完成配置/);
  for (const data of [null, {}, { ready: 'true' }, { ready: false, error_code: 'unknown' },
    { ready: true, error_code: 'SEARCH_DISABLED' }]) {
    globalThis.fetch = async () => Response.json({ code: 0, data });
    await assert.rejects(fetchOfficialSearchStatus(), /状态响应无效/);
  }
  globalThis.fetch = async () => Response.json({ code: 1, error_code: 'SEARCH_DISABLED' }, { status: 503 });
  await assert.rejects(fetchOfficialSearchStatus(), /尚未启用/);
});

test('自建编程资料库只展示已确认的收录范围和有效统计，空索引不能误报可用', async () => {
  const status = (data: Record<string, unknown>) => {
    globalThis.fetch = async () => Response.json({ code: 0, data: {
      ready: true, error_code: null, scope: 'programming-curated', indexed_pages: 32, active_sources: 2,
      last_indexed_at: 1_700_000_000, message: 'secret', ...data,
    } });
    return fetchOfficialSearchStatus();
  };
  assert.deepEqual(await status({}), {
    ready: true, curated: true, message: '资料库已就绪，已收录 32 页，来自 2 个来源。',
  });
  for (const indexed_pages of ['secret', -1, 1.3, 1, undefined]) {
    assert.equal((await status({ indexed_pages })).message, '资料库已就绪。');
  }
  assert.equal((await status({ indexed_pages: 0 })).ready, false);
  assert.equal((await status({ active_sources: 0 })).ready, false);
  const empty = await status({ ready: false, error_code: 'SEARCH_NOT_CONFIGURED', indexed_pages: 0 });
  assert.equal(empty.ready, false);
  assert.match(empty.message, /资料库暂不可用/);
  const disabled = await status({ ready: false, error_code: 'SEARCH_DISABLED' });
  assert.equal(disabled.message, OFFICIAL_SEARCH_ERRORS.SEARCH_DISABLED);
  assert.equal((await status({ scope: 'unknown' })).curated, false);
});

test('自建编程资料库兼容原搜索请求和结果，忽略服务端自由文本', async () => {
  globalThis.fetch = async (url, init) => {
    assert.equal(url, OFFICIAL_SEARCH_ENDPOINT);
    assert.deepEqual(JSON.parse(String(init?.body)), { query: '公开文档', limit: 5 });
    return Response.json({ code: 0, data: { scope: 'programming-curated', cached: false, note: 'secret',
      results: [{ ...hit, scope: 'programming-curated', fetchedAt: 1_700_000_000 }] } });
  };
  const result = await webSearch('公开文档');
  assert.equal(result.hits[0]?.title, hit.title);
  assert.equal(result.hits[0]?.url, hit.url);
  assert.equal(result.hits[0]?.snippet, hit.snippet);
  assert.doesNotMatch(JSON.stringify(result), /secret/);
});

test('空关键词、过长关键词、非有限条数、关闭状态在发请求前失败', async () => {
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; return success(); };
  await assert.rejects(webSearch(' '), /不能为空/);
  await assert.rejects(webSearch('a'.repeat(401)), /400/);
  await assert.rejects(webSearch('public', { limit: NaN }), /有限数字/);
  await assert.rejects(webSearch('public', { limit: Infinity }), /有限数字/);
  saveSearchConfig({ enabled: false });
  await assert.rejects(webSearch('public'), /已在设置中关闭/);
  assert.equal(calls, 0);
});

test('高级供应商保留配置与请求协议，不错误继承其他供应商端点/密钥', async () => {
  const shapes = {
    tavily: { results: [{ ...hit, content: 'T' }] },
    brave: { web: { results: [{ ...hit, description: 'B' }] } },
    serper: { organic: [{ title: 'S', link: hit.url, snippet: 'S' }] },
    searxng: { results: [{ ...hit, content: 'X' }] }, custom: { results: [hit] },
  };
  for (const providerId of Object.keys(shapes) as (keyof typeof shapes)[]) {
    saveSearchConfig({ enabled: true, providerId, apiKey: 'synthetic-custom-key', endpoint: 'https://custom.example/search' });
    globalThis.fetch = async (url, init) => {
      assert.ok(String(url).startsWith('https://custom.example/search'));
      assert.equal(init?.redirect, 'error');
      if (providerId === 'brave') assert.equal(new URL(String(url)).searchParams.get('count'), '1');
      if (providerId === 'searxng') assert.equal(new URL(String(url)).searchParams.get('format'), 'json');
      return Response.json(shapes[providerId]);
    };
    assert.equal((await webSearch('public', { limit: 0 })).providerId, providerId);
    assert.equal(getAgentSettings().webSearchApiKey, 'synthetic-custom-key');
  }
  saveSearchConfig({ providerId: 'official' });
  assert.equal(getAgentSettings().webSearchApiKey, 'synthetic-custom-key');
  globalThis.fetch = async (url, init) => {
    assert.equal(url, 'https://api.tavily.com/search');
    assert.equal(JSON.parse(String(init?.body)).api_key, 'explicit-test-key');
    return Response.json(shapes.tavily);
  };
  await webSearch('public', { providerId: 'tavily', apiKey: 'explicit-test-key' });
});

test('高级供应商缺配置、安全校验、HTTP错误、空结果均明确报错，不回显响应正文', async () => {
  saveSearchConfig({ providerId: 'custom', endpoint: '', apiKey: '' });
  assert.equal(activeSearchProvider(), null);
  assert.match(searchProviderStatus().reason, /服务地址/);
  await assert.rejects(webSearch('x', { providerId: 'custom' }), /未配置服务地址/);
  saveSearchConfig({ providerId: 'tavily', endpoint: '', apiKey: '' });
  assert.equal(activeSearchProvider(), null);
  assert.match(searchProviderStatus().reason, /API Key/);
  await assert.rejects(webSearch('x', { providerId: 'tavily' }), /未配置 API Key/);
  saveSearchConfig({ apiKey: 'synthetic', endpoint: 'https://custom.example/search' });
  assert.match(searchProviderStatus().reason, /未验证实际连接/);
  await assert.rejects(webSearch('x', { endpoint: 'https://127.0.0.1' }));
  globalThis.fetch = async () => new Response('secret raw body', { status: 403 });
  await assert.rejects(webSearch('x'), /HTTP 403/);
  globalThis.fetch = async () => Response.json({ results: [] });
  await assert.rejects(webSearch('x'), /没有返回可用/);
  saveSearchConfig({ providerId: 'searxng', endpoint: 'https://custom.example/search', apiKey: '' });
  globalThis.fetch = async (_url, init) => {
    assert.equal(new Headers(init?.headers).get('authorization'), null);
    return Response.json({ results: [{ ...hit, content: 'S' }] });
  };
  await webSearch('x');
});

test('响应头和流式正文均有大小上限，损坏JSON/网络错误不泄露原文', async () => {
  globalThis.fetch = async () => new Response('{}', { headers: { 'content-length': String(MAX_SEARCH_RESPONSE_BYTES + 1) } });
  await assert.rejects(webSearch('large'), /响应过大/);
  let cancelled = false;
  globalThis.fetch = async () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(MAX_SEARCH_RESPONSE_BYTES)); controller.enqueue(new Uint8Array(1)); },
    cancel() { cancelled = true; },
  }));
  await assert.rejects(webSearch('stream'), /响应过大/);
  assert.equal(cancelled, true);
  globalThis.fetch = async () => new Response('broken secret json');
  await assert.rejects(webSearch('json'), /未返回有效 JSON/);
  globalThis.fetch = async () => new Response(null);
  await assert.rejects(webSearch('bodyless'), /未返回有效 JSON/);
  globalThis.fetch = async () => { throw new Error('secret network proxy token'); };
  await assert.rejects(webSearch('network'), error => error instanceof Error && error.message === '搜索服务连接失败，请检查网络或代理后重试');
});

test('用户取消含请求前已取消和进行中取消，超时与取消明确区分', async () => {
  const before = new AbortController(); before.abort();
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; return success(); };
  await assert.rejects(webSearch('before', { signal: before.signal }), /搜索已取消/);
  assert.equal(calls, 0);
  const active = new AbortController();
  globalThis.fetch = async (_url, init) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new Error('secret abort')), { once: true });
    active.abort();
  });
  await assert.rejects(webSearch('active', { signal: active.signal }), /搜索已取消/);
  globalThis.setTimeout = ((callback: () => void) => originalTimeout(callback, 1)) as typeof setTimeout;
  globalThis.fetch = async (_url, init) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new Error('secret timeout')), { once: true });
  });
  await assert.rejects(webSearch('timeout'), /搜索请求超时/);
  globalThis.fetch = async () => new Promise(() => {});
  await assert.rejects(webSearch('uncooperative-fetch'), /搜索请求超时/);
  let cancelledBody = false;
  globalThis.fetch = async () => new Response(new ReadableStream({
    pull: () => new Promise(() => {}), cancel: () => { cancelledBody = true; },
  }));
  await assert.rejects(webSearch('stalled-body'), /搜索请求超时/);
  assert.equal(cancelledBody, true);
});
