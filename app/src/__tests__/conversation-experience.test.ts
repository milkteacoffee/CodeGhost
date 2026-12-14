import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { conversationBlocks } from '../lib/conversationBlocks';
import { formatDuration, formatTokenCount } from '../lib/displayUnits';
import { createActivityStore } from '../api/agentActivity';
import type { Message } from '../data/types';

const tokens: Array<[number, string]> = [
  [0, '0'], [-1, '0'], [NaN, '—'], [Infinity, '—'], [1.9, '1'],
  [569, '569'], [999, '999'], [1000, '1K'], [18281, '18.28K'],
  [999994, '999.99K'], [999995, '1M'], [999999, '1M'], [1000000, '1M'], [1234567, '1.23M'],
];
tokens.forEach(([value, expected]) => assert.equal(formatTokenCount(value), expected));
const durations: Array<[number, string]> = [
  [NaN, '0 毫秒'], [Infinity, '0 毫秒'], [-1, '0 毫秒'], [0, '0 毫秒'], [999.9, '999 毫秒'],
  [1000, '1 秒'], [1250, '1.2 秒'], [59999, '59.9 秒'], [60000, '1 分'],
  [119999, '1 分 59 秒'], [120000, '2 分'], [107000, '1 分 47 秒'],
  [3599999, '59 分 59 秒'], [3600000, '1 小时'], [3660000, '1 小时 1 分'],
  [86400000, '1 天'], [90000000, '1 天 1 小时'],
];
durations.forEach(([value, expected]) => assert.equal(formatDuration(value), expected));

const store = createActivityStore(() => 100);
const handle = store.begin('test', '/fixture');
const activity: Message = { t: 'activity', activity: store.get('test') };
const user: Message = { t: 'user', text: '实现需求' };
const reply: Message = { t: 'text', text: '完成', thinking: '可展示摘要' };
assert.deepEqual(conversationBlocks([]), []);
const messages: Message[] = [user, activity, { t: 'plan' }, { t: 'tools' }, user, reply];
const original = structuredClone(messages);
const blocks = conversationBlocks(messages);
assert.equal(blocks.length, 2, '补充要求不拆开同轮分析、工具与回复');
assert.deepEqual(blocks[1].items.map(item => item.index), [1, 2, 3, 4, 5], '原始消息索引不变化');
assert.deepEqual(messages, original, '渲染分组不修改保存记录');
assert.equal(conversationBlocks([user, reply, user, reply]).length, 4, '历史会话仍逐轮分组');
assert.equal(conversationBlocks([reply])[0].kind, 'assistant', '兼容以 AI 回复开头的导入');
assert.equal(conversationBlocks([user, user, reply]).length, 3, '连续独立用户消息不丢失');
assert.equal(conversationBlocks([activity, activity]).length, 2, '独立运行不得混为一轮');
assert.equal(conversationBlocks([activity, user, { t: 'error' }, user]).length, 2);
assert.equal(conversationBlocks([activity, { t: 'done' }, user]).length, 2);
assert.equal(conversationBlocks([{ t: 'activity' }, user]).length, 1, '缺失旧时间线数据不崩溃');
handle.finish('stopped', '已停止');
const stopped: Message = { t: 'activity', activity: store.get('test') };
assert.equal(conversationBlocks([stopped, user, activity]).length, 3, '中断后新任务另起一轮');
assert.equal(conversationBlocks([stopped, user]).length, 2, '已结束后待发送新任务不会附到上一轮');

const chat = readFileSync('src/components/Chat.tsx', 'utf8');
assert.match(chat, /<AIMessage key=\{block\.key\}[\s\S]+?block\.items\.map[\s\S]+?hasStream && renderStream\(\)[\s\S]+?<\/AIMessage>/, '同轮内容与流式回复共用一个容器');
assert(chat.includes('hasStream && renderStream()') && !chat.includes('className="card streaming"'), '流式思考和输出共用原回复');
const title = readFileSync('src/components/SessionTitle.tsx', 'utf8');
assert(title.includes('isComposing') && title.includes("'Escape'") && title.includes('aria-invalid'), '标题支持输入法、取消和空名错误');
console.log('连续回复、自适应用量/耗时和标题改名合同测试通过');
