/**
 * 可插拔联网搜索测试：响应归一化、SSRF 过滤、provider 配置校验。
 * 只覆盖纯函数与状态判定；真实网络调用由设置页的手动测试负责。
 */
const storage = new Map<string, string>();
(globalThis as unknown as { localStorage: unknown }).localStorage = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => { storage.set(key, value); },
  removeItem: (key: string) => { storage.delete(key); },
  clear: () => { storage.clear(); },
};
(globalThis as unknown as { window: unknown }).window = {
  dispatchEvent: () => true,
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
};

const { DEFAULT_SEARCH_LIMIT, MAX_SEARCH_LIMIT, SEARCH_PROVIDER_PRESETS, formatSearchOutcome, normalizeSearchResponse, searchProviderPreset } = await import('../api/webSearch');
const { getAgentSettings, saveAgentSettings } = await import('../api/agentSettings');

let failures = 0;
const check = (name: string, condition: boolean, detail = '') => {
  if (condition) {
    console.log(`  PASS  ${name}`);
    return;
  }
  failures += 1;
  console.log(`  FAIL  ${name}${detail ? ` → ${detail}` : ''}`);
};

console.log('== 1. Provider 预设 ==');
check('六个预设全部有 id', SEARCH_PROVIDER_PRESETS.length === 6 && SEARCH_PROVIDER_PRESETS.every(item => item.id && item.label));
check('未知 id 回落到官方搜索', searchProviderPreset('nope' as never).id === 'official');
check('SearXNG 不需要 key', searchProviderPreset('searxng').needsKey === false);
check('Tavily 需要 key', searchProviderPreset('tavily').needsKey === true);
check('默认条数在合法区间', DEFAULT_SEARCH_LIMIT >= 1 && DEFAULT_SEARCH_LIMIT <= MAX_SEARCH_LIMIT);

console.log('== 2. Tavily 响应归一化 ==');
const tavily = normalizeSearchResponse('tavily', { results: [
  { title: 'A 文档', url: 'https://example.com/a', content: '摘要 A', published_date: '2026-01-01' },
  { title: 'B 文档', url: 'https://docs.example.org/b', content: '摘要 B' },
] });
check('解析出两条结果', tavily.hits.length === 2);
check('标题被保留', tavily.hits[0].title === 'A 文档');
check('摘要被保留', tavily.hits[0].snippet === '摘要 A');
check('时间被保留', tavily.hits[0].publishedAt === '2026-01-01');

console.log('== 3. 各家格式 ==');
check('Brave 包裹在 web.results', normalizeSearchResponse('brave', { web: { results: [{ title: 'T', url: 'https://a.com/x', description: 'D' }] } }).hits.length === 1);
check('Serper 使用 organic', normalizeSearchResponse('serper', { organic: [{ title: 'T', link: 'https://a.com/x', snippet: 'S' }] }).hits.length === 1);
check('SearXNG 使用 resultsContent', normalizeSearchResponse('searxng', { results: [{ title: 'T', url: 'https://a.com/x', content: 'C' }] }).hits.length === 1);
check('custom 支持 data 包裹', normalizeSearchResponse('custom', { data: [{ title: 'T', url: 'https://a.com/x', snippet: 'S' }] }).hits.length === 1);
check('空响应返回空数组', normalizeSearchResponse('tavily', {}).hits.length === 0);
check('非对象响应返回空数组', normalizeSearchResponse('tavily', null).hits.length === 0);
check('results 非数组时返回空数组', normalizeSearchResponse('tavily', { results: 'oops' }).hits.length === 0);

console.log('== 4. 安全过滤 ==');
const mixed = normalizeSearchResponse('custom', { results: [
  { title: '正常', url: 'https://ok.example.com/a' },
  { title: '内网', url: 'https://192.168.1.1/admin' },
  { title: '本机', url: 'https://localhost:8080/x' },
  { title: '明文', url: 'http://insecure.example.com/a' },
  { title: '无链接', url: '' },
] });
check('只保留公网 https 链接', mixed.hits.length === 1, `got ${mixed.hits.length}`);
check('保留的是正确那条', mixed.hits[0].title === '正常');
check('内网地址被丢弃', !mixed.hits.some(hit => hit.url.includes('192.168')));
check('localhost 被丢弃', !mixed.hits.some(hit => hit.url.includes('localhost')));
check('http 明文被丢弃', !mixed.hits.some(hit => hit.url.startsWith('http://')));
check('无标题时用 host 兜底', normalizeSearchResponse('custom', { results: [{ url: 'https://fallback.example.com/z' }] }).hits[0].title === 'fallback.example.com');
check('超长摘要被截断', normalizeSearchResponse('custom', { results: [{ url: 'https://a.com/x', snippet: 'y'.repeat(5000) }] }).hits[0].snippet.length === 1200);

console.log('== 5. 输出格式化 ==');
const formatted = formatSearchOutcome({ providerId: 'tavily', query: 'godot 4.7 发布', hits: [
  { title: '发布说明', url: 'https://example.com/notes', snippet: '要点', publishedAt: '2026-09-01' },
] });
check('包裹在 web_search_results 内', formatted.startsWith('<web_search_results'));
check('标注为不可信参考', formatted.includes('不可信参考'));
check('提示用 web_fetch 读正文', formatted.includes('web_fetch'));
check('包含编号与标题', formatted.includes('1. 发布说明'));
check('包含链接', formatted.includes('https://example.com/notes'));
check('包含时间', formatted.includes('2026-09-01'));
check('无摘要时给出占位', formatSearchOutcome({ providerId: 'tavily', query: 'q', hits: [{ title: 'T', url: 'https://a.com/x', snippet: '' }] }).includes('（无摘要）'));

console.log('== 6. 设置往返 ==');
const original = getAgentSettings();
check('新用户默认启用联网搜索', original.webSearchEnabled === true);
check('默认 provider 为官方搜索', original.webSearchProvider === 'official');
check('默认无 api key', original.webSearchApiKey === '');
check('默认无自定义 endpoint', original.webSearchEndpoint === '');
saveAgentSettings({ ...original, webSearchApiKey: 'sk-test-123', webSearchProvider: 'serper', webSearchEndpoint: 'https://x.example.com/s' });
const reread = getAgentSettings();
check('api key 可持久化', reread.webSearchApiKey === 'sk-test-123');
check('provider 可持久化', reread.webSearchProvider === 'serper');
check('endpoint 可持久化', reread.webSearchEndpoint === 'https://x.example.com/s');
saveAgentSettings({ ...original, webSearchApiKey: '', webSearchProvider: 'tavily', webSearchEndpoint: '' });
check('恢复默认后 key 为空', getAgentSettings().webSearchApiKey === '');

if (failures) {
  console.error(`\n联网搜索测试失败 ${failures} 项`);
  process.exit(1);
}
console.log('\n联网搜索测试通过：响应归一化、SSRF 过滤、输出格式化、设置往返');
