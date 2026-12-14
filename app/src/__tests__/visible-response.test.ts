import assert from 'node:assert/strict';
import { visibleResponse } from '../lib/visibleResponse';

assert.equal(visibleResponse('说明\n```plan\n{"steps":[]}\n```\n结果'), '说明\n\n结果');
assert.equal(visibleResponse('说明\n```tool\n{"name":"exec_command"}'), '说明');
assert.equal(visibleResponse('```ts\nconst plan = 1;\n```'), '```ts\nconst plan = 1;\n```');
assert.equal(visibleResponse('已请求执行工具：write_file\n结束'), '结束');
assert.equal(visibleResponse('说明\n```pl'), '说明');
// Plain prose and inline code use the fast path but retain exact whitespace semantics.
for (const text of ['', '普通正文', '中文😀\n正文\u00a0\t\r\n', '`code` and ``value``  ', '工具提示：保持原文']) {
  assert.equal(visibleResponse(text), text.trimEnd());
}
// Both protocol markers still reach the established filter, including partial fences.
for (const prefix of ['t', 'to', 'too', 'tool', 'p', 'pl', 'pla', 'plan']) {
  assert.equal(visibleResponse('说明\n```' + prefix), '说明');
}
assert.equal(visibleResponse('说明\n```TOOL\n{}\n```\n结束'), '说明\n\n结束');
assert.equal(visibleResponse('正文\n已请求执行工具:read_file\n结束'), '正文\n结束');
const longPlain = '普通😀x'.repeat(524288);
assert.equal(visibleResponse(longPlain + '\n\t'), longPlain);
assert.equal(visibleResponse(longPlain + '\n```tool\n{}\n```\n结果'), longPlain + '\n\n结果');
console.log('可见回复协议过滤通过');
