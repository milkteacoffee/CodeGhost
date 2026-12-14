// 本机预览地址识别
//
// 这块最容易出的两类问题：
//   1. 把局域网地址当成预览地址——dev server 带 --host 时会同时打印 192.168.x.x，
//      预览按钮如果把用户引到那里，等于在劝他把开发服务器暴露给整个网段；
//   2. 从长日志里瞎猜——把测试输出里的某个 localhost 当成服务地址。
// 所以这里重点验证「只认本机」与「只认最后一个本机地址」。
import assert from 'node:assert/strict';

const {
  PREVIEW_SCAN_LIMIT,
  collectPreviewCandidates,
  describePreviewDetection,
  detectPreviewFromResult,
  detectPreviewUrl,
  isLocalHost,
  normalizePreviewUrl,
  updatePreviewOutput,
} = await import('../api/previewServer');

// ── 一、回环判定 ─────────────────────────────────────────────────
for (const host of ['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0', '::', 'LocalHost']) {
  assert.equal(isLocalHost(host), true, `${host} 应视为本机`);
}
for (const host of ['192.168.1.5', '10.0.0.7', '172.16.3.9', 'example.com', 'localhost.evil.com', '127.0.0.1.evil.com']) {
  assert.equal(isLocalHost(host), false, `${host} 不是本机`);
}

// ── 二、地址归一 ─────────────────────────────────────────────────
assert.equal(normalizePreviewUrl('http://localhost:5173/'), 'http://localhost:5173/');
assert.equal(normalizePreviewUrl('http://0.0.0.0:5173/'), 'http://127.0.0.1:5173/', '监听全部网卡归一到回环，浏览器才连得上');
assert.equal(normalizePreviewUrl('http://[::]:5173/'), 'http://127.0.0.1:5173/');
assert.equal(normalizePreviewUrl('http://[::1]:4321/'), 'http://[::1]:4321/', 'IPv6 回环保持方括号写法');
assert.equal(normalizePreviewUrl('http://192.168.1.5:5173/'), undefined, '局域网地址不归一');
assert.equal(normalizePreviewUrl('https://example.com/'), undefined, '公网地址不归一');
assert.equal(normalizePreviewUrl('file:///C:/index.html'), undefined);
assert.equal(normalizePreviewUrl('不是地址'), undefined);

// ── 三、真实 dev server 输出 ─────────────────────────────────────
const vite = [
  '  VITE v8.2.2  ready in 321 ms',
  '',
  '  ➜  Local:   http://localhost:5173/',
  '  ➜  Network: http://192.168.1.5:5173/',
  '  ➜  press h + enter to show help',
].join('\n');
assert.equal(detectPreviewUrl(vite).url, 'http://localhost:5173/', 'Vite 选 Local 而不是 Network');
assert.equal(detectPreviewUrl(vite).rejectedHost, undefined, '有本机地址时不报拒绝');

const cra = [
  'Compiled successfully!',
  '',
  'You can now view my-app in the browser.',
  '',
  '  Local:            http://localhost:3000',
  '  On Your Network:  http://192.168.1.5:3000',
].join('\n');
assert.equal(detectPreviewUrl(cra).url, 'http://localhost:3000/', 'URL 归一后补上根路径');

const next = '  ▲ Next.js 15.0.0\n  - Local:        http://localhost:3001\n  - Network:      http://10.0.0.7:3001\n';
assert.equal(detectPreviewUrl(next).url, 'http://localhost:3001/');

const astro = '  ┃ Local    http://localhost:4321/\n  ┃ Network  http://192.168.0.9:4321/\n';
assert.equal(detectPreviewUrl(astro).url, 'http://localhost:4321/', '框线字符不能粘进地址');

// ── 四、只发现非本机地址 ─────────────────────────────────────────
const lanOnly = '  ➜  Network: http://192.168.1.5:5173/\n';
const lanDetection = detectPreviewUrl(lanOnly);
assert.equal(lanDetection.url, undefined, '只有局域网地址时不给预览入口');
assert.equal(lanDetection.rejectedHost, '192.168.1.5');
assert.match(describePreviewDetection(lanDetection), /非本机地址/);
assert.match(describePreviewDetection(lanDetection), /局域网/);

assert.deepEqual(detectPreviewUrl('编译完成，没有打印任何地址'), {}, '没有地址时不硬猜');
assert.match(describePreviewDetection({}), /没有可识别/);
assert.match(describePreviewDetection({ url: 'http://localhost:5173/' }), /已识别本机预览地址/);

// ── 五、多种地址混排 ─────────────────────────────────────────────
const mixed = [
  'waiting on http://127.0.0.1:8080/health',
  'proxy target http://192.168.1.5:8080',
  'ready on http://localhost:8080/app?debug=1',
].join('\n');
assert.equal(detectPreviewUrl(mixed).url, 'http://localhost:8080/app?debug=1', '取最后一个本机地址并保留路径与查询');

// ── 六、端口与截断 ───────────────────────────────────────────────
assert.deepEqual(detectPreviewUrl('http://localhost:0/'), {}, '端口 0 不是可访问地址');
assert.deepEqual(detectPreviewUrl('http://localhost:70000/'), {}, '端口越界不算地址');
assert.equal(detectPreviewUrl('http://localhost:65535/').url, 'http://localhost:65535/');
assert.equal(detectPreviewUrl('http://localhost/').url, 'http://localhost/', '省略端口按默认端口处理');
assert.equal(detectPreviewUrl('(http://localhost:5173/)').url, 'http://localhost:5173/', '括号包裹时不能把括号带进去');
assert.equal(detectPreviewUrl('地址：http://localhost:5173/。').url, 'http://localhost:5173/', '中文句号也要切掉');

const long = `${'填充日志\n'.repeat(2000)}http://localhost:9999/`;
assert.equal(long.indexOf('http://localhost:9999/') > PREVIEW_SCAN_LIMIT, true, '构造的地址必须在扫描范围之外');
assert.deepEqual(detectPreviewUrl(long), {}, '超出扫描范围的长日志不瞎猜');

// ── 七、从工具结果对象里取 ───────────────────────────────────────
assert.equal(detectPreviewFromResult({ stdout: '  ➜  Local:   http://localhost:5173/' }).url, 'http://localhost:5173/');
assert.equal(detectPreviewFromResult({ stderr: 'listening on http://127.0.0.1:8000' }).url, 'http://127.0.0.1:8000/');
assert.equal(detectPreviewFromResult({ output: 'ready http://localhost:3000' }).url, 'http://localhost:3000/');
assert.deepEqual(detectPreviewFromResult(null), {}, '空结果不抛异常');
assert.deepEqual(detectPreviewFromResult({ id: 'proc-1' }), {}, '没有输出文本时不猜');
assert.deepEqual(detectPreviewFromResult({ stdout: 42 }), {}, '非字符串字段忽略');

// ── 八、候选收集保留非本机项，供界面解释 ─────────────────────────
const candidates = collectPreviewCandidates(vite);
assert.deepEqual(candidates.map(item => [item.host, item.local]), [['localhost', true], ['192.168.1.5', false]]);
assert.equal(collectPreviewCandidates(vite).length, 2, '同一 host:port 去重');

let output = { stdoutTail: '', stderrTail: '' };
let incremental = updatePreviewOutput(output, { stdout: 'server ready at http://local' });
output = incremental.state;
assert.equal(incremental.detection.url, undefined, 'URL 尚未完整时不识别');
incremental = updatePreviewOutput(output, { stdout: 'host:5173/app\n', stderr: '' });
output = incremental.state;
assert.equal(incremental.detection.url, 'http://localhost:5173/app', '跨轮询分块的 URL 被识别');
output = { stdoutTail: 'server at http://local', stderrTail: '' };
incremental = updatePreviewOutput(output, { stdout: '', stderr: 'host:5173/app\n' });
output = incremental.state;
assert.equal(incremental.detection.url, undefined, 'stdout 与 stderr 状态互不拼接');
incremental = updatePreviewOutput(output, { stdout: '', stderr: 'http://192.168.1.5:8080/\n' });
output = incremental.state;
assert.equal(incremental.detection.url, undefined, '异步输出仍拒绝局域网地址');
assert.equal(incremental.detection.rejectedHost, '192.168.1.5');
incremental = updatePreviewOutput(output, { stdout: 'late http://localhost:1111/', output_truncated: true });
output = incremental.state;
assert.deepEqual(incremental.detection, {}, '无法证明连续性的截断输出不会触发预览');
assert.deepEqual(output, { stdoutTail: '', stderrTail: '' }, '截断后丢弃旧尾部，不跨缺口拼接');
incremental = updatePreviewOutput(output, { stdout: `${'log line\n'.repeat(1500)}http://localhost:2222/\n`, output_reset: true, output_truncated: true });
assert.equal(incremental.detection.url, 'http://localhost:2222/', 'reset 后的有界重叠窗口能发现较晚的完整 ready 行');
incremental = updatePreviewOutput(output, { stdout: 'http://localhost:3333/', output_reset: true });
assert.deepEqual(incremental.detection, {}, 'reset 窗口末尾不完整的行不触发预览');

console.log('本机预览地址识别：回环白名单、局域网拒绝、归一、端口、扫描上限与异步分块通过');
