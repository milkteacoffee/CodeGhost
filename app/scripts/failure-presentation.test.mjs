import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { installGlobals } from './headless-run.mjs';

installGlobals(fs.mkdtempSync(path.join(tmpdir(), 'failure-presentation-')), true);
window.__CODEGHOST_TEST__ = true;

const { formatProviderFailureMessage, streamChatDetailed } = await import('../src/api/chat.ts');
const { presentFailure, retryFailureSource, formatPreparationFailure } = await import('../src/api/failurePresentation.ts');
const { UsageBudgetExceeded } = await import('../src/api/usageBudget.ts');
const config = await import('../src/api/providerConfig.ts');

const PROVIDER = '测试供应商';
/** 真实 formatter 生成对话里持久化的失败文案；meta 模拟 chat.ts 抛错时附带的降级信息。 */
const format = (message, meta = {}) => formatProviderFailureMessage(Object.assign(new Error(message), meta), PROVIDER);

test('本地准备失败只引导检查输入，不误判厂商或重用上一轮任务', () => {
  for (const detail of ['API_402: insufficient balance', 'NO_KEY', 'TRANSPORT_TIMEOUT', '上下文记录损坏']) {
    const text = formatPreparationFailure(new Error(detail));
    const failure = presentFailure(text);
    assert.equal(failure.action, 'input'); assert.equal(failure.label, '返回输入框');
    assert.match(failure.summary, /准备失败.*尚未开始执行/);
    assert.ok(failure.detail.includes(detail));
    assert.equal(retryFailureSource([{ t: 'user', id: 'old', text: '上一轮已完成任务' }, { t: 'error', text }], 1), undefined);
  }
  const raw = new Error('fixture api_key=preparation-only-test-value path=src/example.ts');
  const formatted = formatPreparationFailure(raw);
  assert.ok(!formatted.includes('preparation-only-test-value'));
  assert.ok(formatted.includes('src/example.ts')); assert.ok(raw.message.includes('preparation-only-test-value'));
});

test('401 与普通 403 都指向密钥，不指向余额', () => {
  for (const [raw, detailMarker] of [
    ['API_401: {"error":{"message":"Incorrect API key provided"}}', /供应商原始信息/],
    ['API_403: {"error":{"message":"Forbidden"}}', /接口原始信息/],
  ]) {
    const text = format(raw);
    const result = presentFailure(text);
    assert.equal(result.action, 'credentials');
    assert.equal(result.label, '重新粘贴密钥');
    assert.match(result.summary, /密钥/);
    assert.doesNotMatch(result.summary, /余额|预算/);
    assert.match(result.detail, detailMarker);
    assert.equal(result.detail, text, '没有凭据语法时详情原样保留');
  }
});

test('402、403 余额与 429 insufficient_quota 都归为余额耗尽', () => {
  for (const raw of [
    'API_402: {"error":{"message":"Insufficient Balance"}}',
    'API_403: {"error":{"message":"余额不足，请充值"}}',
    'API_429: {"error":{"message":"You exceeded your current quota","code":"insufficient_quota"}}',
  ]) {
    const result = presentFailure(format(raw));
    assert.equal(result.action, 'models');
    assert.equal(result.label, '换一个模型');
    assert.match(result.summary, /余额/);
    assert.doesNotMatch(result.summary, /密钥|预算/);
  }
});

test('429 普通限流仍按稍后重试，不误判余额', () => {
  const result = presentFailure(format('API_429: {"error":{"message":"Rate limit reached for requests"}}'));
  assert.equal(result.action, 'review');
  assert.equal(result.label, '检查后重试');
  assert.match(result.summary, /频繁/);
  assert.doesNotMatch(result.summary, /余额/);
});

test('404 区分模型缺失与连接地址缺失', () => {
  const missingModel = presentFailure(format('API_404: {"error":{"message":"model gpt-5 not found"}}'));
  const missingEndpoint = presentFailure(format('API_404: {"error":{"message":"Not Found"}}'));
  assert.equal(missingModel.action, 'models');
  assert.match(missingModel.summary, /模型/);
  assert.equal(missingEndpoint.action, 'models');
  assert.match(missingEndpoint.summary, /连接地址/);
  assert.notEqual(missingModel.summary, missingEndpoint.summary, '两类 404 必须给出不同结论');
});

test('只有网络传输失败才提示网络问题', () => {
  const samples = [
    [format('TRANSPORT_NETWORK: fetch failed'), /网络连接失败/],
    [format('TRANSPORT_TIMEOUT: request timed out'), /连接超时/],
    [format('TRANSPORT_TLS: certificate has expired'), /TLS\/证书握手失败/],
  ];
  for (const [text, detailMarker] of samples) {
    const result = presentFailure(text);
    assert.equal(result.action, 'review');
    assert.equal(result.label, '检查后重试');
    assert.match(result.summary, /网络/);
    assert.match(result.detail, detailMarker, '详情要保留真实失败原因');
  }
});

test('本地时限与流空闲不能断言网络故障，也不自动重放已有操作', () => {
  for (const text of ['FAILOVER_DEADLINE: budget reached', format('FAILOVER_DEADLINE: budget reached')]) {
    const result = presentFailure(text);
    assert.match(result.summary, /单次模型调用.*时限/);
    assert.doesNotMatch(result.summary, /连不上|网络/);
    assert.equal(result.action, 'review');
    assert.match(result.detail, /FAILOVER_DEADLINE/);
  }
  for (const text of ['STREAM_IDLE_TIMEOUT', format('STREAM_IDLE_TIMEOUT')]) {
    const result = presentFailure(text);
    assert.match(result.summary, /90 秒.*没有返回数据/);
    assert.doesNotMatch(result.summary, /连不上|网络/);
    assert.equal(result.action, 'review');
  }
});

test('错误正文读取不完整时不推断额度、密钥或模型', () => {
  for (const status of [401, 402, 404, 429]) {
    const text = formatProviderFailureMessage(Object.assign(new Error('socket hang up'), { errorResponseStatus: status }), PROVIDER);
    assert.match(text, new RegExp(`已返回 HTTP ${status}，但错误正文读取未完成`));
    const result = presentFailure(text);
    assert.equal(result.action, 'review');
    assert.doesNotMatch(result.summary, /余额|密钥|模型|预算/);
    assert.match(result.detail, /未据不完整正文判断额度或模型状态/);
  }
});

test('本地流回调异常即使含 API_402 也不判余额', async () => {
  config.saveProviderOverride('qwen', {
    enabled: true, protocol: 'openai', baseUrl: 'https://failure-presentation.invalid/v1',
    models: ['first'], modelCapabilities: { first: { tools: true, contextTokens: 200000 } },
  });
  config.resetProviderFailure('qwen');
  const frame = `data: ${JSON.stringify({ choices: [{ delta: { content: 'x' } }] })}\n\n`;
  globalThis.fetch = async () => new Response(new ReadableStream({
    start(stream) { stream.enqueue(new TextEncoder().encode(frame)); stream.close(); },
  }));
  const thrown = new Error('API_402 insufficient balance');
  let caught;
  try {
    await streamChatDetailed('qwen', 'first', [{ role: 'user', content: 'fixture' }],
      () => { throw thrown; }, undefined, [], 'explicit-presentation-key', () => {}, undefined, { maxAttempts: 1 });
  } catch (error) {
    caught = error;
  }
  assert.equal(caught, thrown, '回调异常必须保持原对象');
  const text = formatProviderFailureMessage(caught, PROVIDER);
  assert.match(text, /^本地流回调执行失败：API_402 insufficient balance/);
  const result = presentFailure(text);
  assert.equal(result.action, 'review');
  assert.doesNotMatch(result.summary, /余额/);
  assert.match(result.detail, /API_402 insufficient balance/, '本地详情仍保留，便于排查');
});

test('日预算与月预算走用量设置，不是余额不足', () => {
  for (const [scope, spent, limit, marker] of [['daily', 0.1, 0.05, /日预算已达上限/], ['monthly', 9, 1, /月预算已达上限/]]) {
    const text = formatProviderFailureMessage(new UsageBudgetExceeded(scope, spent, limit), PROVIDER);
    const result = presentFailure(text);
    assert.equal(result.action, 'budget');
    assert.equal(result.label, '查看用量设置');
    assert.match(result.summary, /上限/);
    assert.doesNotMatch(result.summary, /余额/);
    assert.match(result.detail, marker);
    assert.match(result.detail, /¥/, '预算金额保留在详情里');
  }
});

test('尾部降级记录不污染主分类', () => {
  const traceAfter401 = format('API_401: {"error":{"message":"bad key"}}', {
    failoverTrace: 'qwen→deepseek：API_429 insufficient_quota',
  });
  const primaryCredentials = presentFailure(traceAfter401);
  assert.equal(primaryCredentials.action, 'credentials');
  assert.match(primaryCredentials.detail, /降级记录：/, '降级记录仍保留在详情');
  assert.doesNotMatch(primaryCredentials.summary, /余额/);

  const traceAfter402 = format('API_402: {"error":{"message":"Insufficient Balance"}}', {
    failoverTrace: 'qwen：API_401 unauthorized',
  });
  const primaryQuota = presentFailure(traceAfter402);
  assert.equal(primaryQuota.action, 'models');
  assert.match(primaryQuota.summary, /余额/);

  const exhausted = format('API_401: {"error":{"message":"bad key"}}', {
    failoverTrace: 'API_402', failoverBudgetExhausted: true,
  });
  const primaryBeforeBudgetLine = presentFailure(exhausted);
  assert.equal(primaryBeforeBudgetLine.action, 'credentials');
  assert.match(primaryBeforeBudgetLine.detail, /本次调用已用满上游请求预算/);
});

test('详情保留普通信息但脱敏凭据语法', () => {
  const secret = 'sk-live-abc123';
  const bearer = 'sk-live-def456';
  const password = 'proxy-pass-789';
  const text = format(`API_401: {"error":{"message":"bad key api_key=${secret}","headers":"Authorization: Bearer ${bearer}","proxy":"https://user:${password}@proxy.test/v1"}}`);
  const result = presentFailure(text);
  assert.equal(result.action, 'credentials');
  assert.match(result.detail, /配置的接口返回 HTTP 401|返回 HTTP 401/, '普通结论保留');
  assert.match(result.detail, /供应商原始信息/, '普通详情标题保留');
  for (const raw of [secret, bearer, password]) {
    assert.ok(!result.detail.includes(raw), `详情不得包含原始凭据：${raw}`);
  }
  assert.match(result.detail, /\[REDACTED\]|Authorization: \[REDACTED\]|\*{3,}/);
  assert.match(result.detail, /proxy\.test\/v1/, 'URL 主机与路径保留');
  assert.ok(text.includes(secret), 'presentFailure 不得改写原输入');
});

test('presentFailure 无副作用且结果稳定', () => {
  const before = JSON.stringify(config.getProviderOverride('qwen'));
  const text = format('API_402: {"error":{"message":"Insufficient Balance"}}');
  const first = presentFailure(text);
  const second = presentFailure(text);
  assert.deepEqual(second, first);
  assert.deepEqual(Object.keys(first).sort(), ['action', 'detail', 'label', 'summary']);
  assert.equal(typeof first.summary, 'string');
  assert.equal(typeof first.detail, 'string');
  assert.equal(JSON.stringify(config.getProviderOverride('qwen')), before, '展示层不得改动供应商状态');
  assert.equal(text, format('API_402: {"error":{"message":"Insufficient Balance"}}'), '输入文本保持不变');
});

test('retry 只复用最新错误前的最近一条正常 user 文本', () => {
  const older = { t: 'user', id: 'u-1', text: '更早的问题' };
  const latest = { t: 'user', id: 'u-2', text: '  继续修复登录  ', attachments: [], references: [] };
  const error = { t: 'error', text: 'API_401: bad key' };
  const messages = [older, latest, error];
  const snapshot = JSON.stringify(messages);
  const source = retryFailureSource(messages, 2);
  assert.equal(source, latest, '必须返回原消息对象');
  assert.equal(source.text, '  继续修复登录  ', '用户文本原样保留，不做 trim 归一');
  assert.equal(JSON.stringify(messages), snapshot, '判定过程不得改动消息列表');
});

test('retry 拒绝错误之后又出现 user、结果或新错误', () => {
  const base = [{ t: 'user', id: 'u-1', text: '继续修复登录' }, { t: 'error', text: 'API_401: bad key' }];
  for (const t of ['user', 'error', 'agent', 'text', 'done', 'plan']) {
    const messages = [...base, { t, text: '后续记录' }];
    assert.equal(retryFailureSource(messages, 1), undefined, `错误后出现 ${t} 不得准备重试`);
  }
  const older = [...base, { t: 'user', id: 'u-2', text: '下一轮' }, { t: 'error', text: 'API_402' }];
  assert.equal(retryFailureSource(older, 1), undefined, '旧错误不得复用');
  assert.equal(retryFailureSource(older, 3)?.id, 'u-2', '最新错误仍可复用最近 user');
});

test('retry 拒绝停止记录、附件、缺 id 与空文本', () => {
  const error = { t: 'error', text: 'API_401: bad key' };
  const cases = [
    [{ t: 'user', id: 'u-1', text: '继续', attachments: [{ name: 'a.png', kind: 'image', size: 1 }] }, error],
    [{ t: 'user', text: '继续' }, error],
    [{ t: 'user', id: 'u-1', text: '   ' }, error],
  ];
  for (const messages of cases) assert.equal(retryFailureSource(messages, 1), undefined);
  assert.equal(retryFailureSource([{ t: 'user', id: 'u-1', text: '继续' }, { ...error, stopRecord: { kind: 'stop_unconfirmed' } }], 1), undefined);
});

test('引用和续做消息可重试，引用内容与身份保持不变', () => {
  for (const context of [undefined, 'history']) {
    const source = { t: 'user', id: 'u-1', text: '继续处理', references: [{ sessionId: 's', messageId: 'm', block: 'text', text: '引用', context }] };
    const messages = [source, { t: 'error', text: 'TOOL_FORMAT_RECOVERY_EXHAUSTED: fixture' }];
    const before = JSON.stringify(messages);
    assert.equal(retryFailureSource(messages, 1), source);
    assert.equal(JSON.stringify(messages), before);
    assert.equal(presentFailure(messages[1].text).label, '重试');
  }
});

test('retry 拒绝非错误消息、越界索引与缺少前置 user', () => {
  assert.equal(retryFailureSource([{ t: 'user', id: 'u-1', text: '继续' }], 0), undefined);
  assert.equal(retryFailureSource([{ t: 'user', id: 'u-1', text: '继续' }], 5), undefined);
  assert.equal(retryFailureSource([{ t: 'user', id: 'u-1', text: '继续' }], -1), undefined);
  assert.equal(retryFailureSource([{ t: 'error', text: 'API_401' }], 0), undefined, '没有 user 时不能凭错误文本重试');
});
