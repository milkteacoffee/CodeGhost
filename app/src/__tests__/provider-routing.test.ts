// ══════════════════════════════════════════════════
// 供应商路由与计费烟测（无浏览器依赖）
// 跑法：cd app && npx tsx src/__tests__/provider-routing.test.ts
// ══════════════════════════════════════════════════
import { streamMock } from '../api/chat';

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
  const config = await import('../api/providerConfig');

  console.log('1. 自定义请求头解析与回写');
  const headers = config.parseHeadersInput('HTTP-Referer: https://example.com\nX-Title: CodeGhost\n无效行');
  if (headers['HTTP-Referer'] === 'https://example.com' && headers['X-Title'] === 'CodeGhost' && Object.keys(headers).length === 2) {
    ok('请求头解析', JSON.stringify(headers));
  } else {
    fail('请求头解析', JSON.stringify(headers));
  }
  const roundTrip = config.parseHeadersInput(config.stringifyHeaders(headers));
  if (roundTrip['X-Title'] === 'CodeGhost') ok('请求头往返一致'); else fail('请求头往返一致');

  console.log('2. 连续失败计数达到 5 次');
  let count = 0;
  for (let i = 0; i < 5; i += 1) count = config.recordProviderFailure('deepseek');
  if (count === 5) ok('失败计数累计到 5', String(count)); else fail('失败计数累计到 5', String(count));
  config.recordProviderSuccess('deepseek');
  if (config.getFailureCount('deepseek') === 0) ok('成功后计数清零'); else fail('成功后计数清零');

  console.log('3. 自定义 Base URL 与端点推导');
  const completeUrls = [
    ['openai', 'https://gateway.example.com/v1/chat/completions', 'https://gateway.example.com/v1/chat/completions'],
    ['openai', 'https://gateway.example.com/v1/models', 'https://gateway.example.com/v1/chat/completions'],
    ['anthropic', 'https://gateway.example.com/v1/messages', 'https://gateway.example.com/v1/messages'],
    ['anthropic', 'https://gateway.example.com/v1/models', 'https://gateway.example.com/v1/messages'],
    ['responses', 'https://gateway.example.com/v1/responses', 'https://gateway.example.com/v1/responses'],
    ['responses', 'https://gateway.example.com/v1/models', 'https://gateway.example.com/v1/responses'],
  ] as const;
  for (const [protocol, pasted, expected] of completeUrls) {
    const normalized = config.normalizeModelBaseUrl(pasted, protocol);
    const actual = config.buildModelEndpoint(normalized, protocol);
    if (actual === expected) ok(`${protocol} 完整接口 URL 可直接粘贴`);
    else fail(`${protocol} 完整接口 URL 可直接粘贴`, actual);
  }
  const customPath = 'https://gateway.example.com/custom/v2';
  if (config.buildModelEndpoint(customPath, 'openai') === `${customPath}/chat/completions`) ok('保留供应商自定义 Base URL 路径');
  else fail('保留供应商自定义 Base URL 路径');
  config.saveProviderOverride('oneapi', { baseUrl: 'https://gateway.example.com/v1/', enabled: true });
  const endpoint = config.getEffectiveEndpoint('oneapi');
  if (endpoint === 'https://gateway.example.com/v1/chat/completions') ok('OpenAI 兼容端点', endpoint); else fail('OpenAI 兼容端点', endpoint);
  config.saveProviderOverride('anthropic', { baseUrl: 'https://relay.example.com/v1' });
  const anthropicEndpoint = config.getEffectiveEndpoint('anthropic');
  if (anthropicEndpoint === 'https://relay.example.com/v1/messages') ok('Anthropic 端点', anthropicEndpoint); else fail('Anthropic 端点', anthropicEndpoint);
  config.saveProviderOverride('oneapi', { baseUrl: 'http://127.0.0.1:4000/v1' });
  if (config.getEffectiveEndpoint('oneapi') === 'http://127.0.0.1:4000/v1/chat/completions') {
    ok('本机网关端点');
  } else {
    fail('本机网关端点', config.getEffectiveEndpoint('oneapi'));
  }
  config.saveProviderOverride('oneapi', { baseUrl: 'http://gateway.example.com/v1' });
  if (!config.getEffectiveEndpoint('oneapi')) ok('拒绝非加密远程网关'); else fail('拒绝非加密远程网关');
  if (!config.isSafeModelBaseUrl('file:///tmp/model')) ok('拒绝非网络协议'); else fail('拒绝非网络协议');
  if (config.getEffectiveEndpoint('qwen', 'sk-sp-demo') === 'https://coding.dashscope.aliyuncs.com/v1/chat/completions') ok('Coding Plan 使用套餐专用端点'); else fail('Coding Plan 端点推导');
  if (!config.getEffectiveEndpoint('qwen', 'sk-ws-demo')) ok('工作空间密钥不猜测套餐域名'); else fail('工作空间密钥错误路由');
  config.saveProviderOverride('qwen', { baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1' });
  if (!config.getEffectiveEndpoint('qwen', 'sk-ws-demo')) ok('工作空间密钥拒绝通用按量地址'); else fail('工作空间密钥误用按量地址');
  config.saveProviderOverride('qwen', { baseUrl: 'https://ws-g8ra7kulh3zt0a6v.cn-beijing.maas.aliyuncs.com/compatible-mode/v1' });
  if (config.getEffectiveEndpoint('qwen', 'sk-ws-demo') === 'https://ws-g8ra7kulh3zt0a6v.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/chat/completions') ok('专属业务空间地址优先'); else fail('专属地址被覆盖');

  console.log('4. 输入输出价格与余额提醒');
  config.saveProviderOverride('openai', {
    pricing: { 'GPT-5 Codex': { inputPerMillion: 10, outputPerMillion: 30, currency: 'CNY' } },
    balance: 1,
    budget: 5,
    enabled: true,
  });
  const cost = config.calculateCost('openai', 'GPT-5 Codex', 1_000_000, 1_000_000);
  if (Math.abs(cost - 40) < 1e-9) ok('成本计算', String(cost)); else fail('成本计算', String(cost));
  const billing = config.applyUsageCost('openai', 'GPT-5 Codex', 10_000, 10_000);
  if (billing.lowBalance && billing.balance !== undefined && billing.balance < 1) {
    ok('余额不足提醒', `剩余 ${billing.balance}`);
  } else {
    fail('余额不足提醒', JSON.stringify(billing));
  }

  console.log('5. 已启用供应商配置排序');
  const order = config.getConfiguredProviderIds();
  const enabledFirst = order.indexOf('openai') < order.indexOf('gemini');
  if (enabledFirst) ok('已启用供应商排在前面', order.slice(0, 4).join(' > ')); else fail('已启用供应商排在前面', order.slice(0, 4).join(' > '));

  console.log('6. 仅使用用户配置的默认模型');
  const { providerById } = await import('../data/providers');
  const flagship = config.getFlagshipModel(providerById('anthropic'));
  if (flagship === '') ok('未配置供应商不预选推荐模型'); else fail('未配置供应商不预选推荐模型', flagship);

  config.saveProviderOverride('deepseek', { models: [' model-a ', 'model-b', 'model-a'], flagshipModel: 'model-b' });
  const selectedModels = config.getConfiguredModels(providerById('deepseek'));
  if (selectedModels.join(',') === 'model-a,model-b' && config.getFlagshipModel(providerById('deepseek')) === 'model-b') {
    ok('多模型配置去重并保留默认模型', selectedModels.join(' / '));
  } else {
    fail('多模型配置去重并保留默认模型', selectedModels.join(' / '));
  }
  config.saveProviderOverride('deepseek', { models: ['model-a'], flagshipModel: 'missing-model' });
  if (config.getFlagshipModel(providerById('deepseek')) === 'model-a') ok('无效默认模型安全回退'); else fail('无效默认模型安全回退');

  console.log('7. 流式测试 fixture 可用');
  let lastPartial = '';
  const mockText = await streamMock([{ role: 'user', content: '你好' }], (partial) => { lastPartial = partial; });
  if (mockText.length > 50 && lastPartial === mockText) ok('流式测试 fixture', `${mockText.length} 字符`); else fail('流式测试 fixture', `${mockText.length}`);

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
