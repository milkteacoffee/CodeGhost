import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Message, Session } from '../data/types';
import { activeChatTask, readingChatTask, CHAT_TASK_PAGE_SIZE, chatTaskOutline, visibleChatTasks } from '../lib/chatTaskOutline';
import { createActivityStore } from '../api/agentActivity';

const session = (messages: Message[], status: Session['status'] = 'done') => ({ messages, status });
const user = (text = '用户要求'): Message => ({ t: 'user', text, time: '17:30' });

test('目录按全部用户消息建立锚点，补充要求和原始索引均保留，不修改消息', () => {
  const messages: Message[] = [{ t: 'agent', text: '旧导入' }, user('  修复\n 导航  '), { t: 'thinking' },
    user('补充要求'), { t: 'text', text: '结论' }];
  const original = structuredClone(messages);
  const tasks = chatTaskOutline(session(messages));
  assert.deepEqual(tasks.map(task => [task.index, task.ordinal, task.title, task.state]),
    [[1, 1, '修复 导航', 'unanswered'], [3, 2, '补充要求', 'replied']]);
  assert.deepEqual(messages, original);
  assert.deepEqual(chatTaskOutline(session([])), []);
});

test('归档不冒充空记录，附件、Unicode和缺失标题都有可见回退', () => {
  const reference = { sessionId: 's', page: 'a'.repeat(64), index: 0, position: 0, digest: 'b'.repeat(64) };
  const tasks = chatTaskOutline(session([{ t: 'user', historyRef: reference }, { t: 'user',
    attachments: [{ name: '说明.pdf', kind: 'text', size: 1 }] }, user('🦀'.repeat(120)), user('')]));
  assert.equal(tasks[0].archived, true);
  assert.equal(tasks[0].state, 'archived');
  assert.match(tasks[0].title, /点击读取原文/);
  assert.equal(tasks[1].title, '附件：说明.pdf');
  assert.equal([...tasks[2].title].length, 100);
  assert.match(tasks[3].title, /历史任务/);
});

test('状态来自执行证据；失败、未完成和待确认不会被普通回复洗成成功', () => {
  const store = createActivityStore(() => 100);
  const run = store.begin('outline', 'D:/fixture');
  const trace = () => store.get('outline')!;
  const state = (messages: Message[], status: Session['status'] = 'done') => chatTaskOutline(session([user(), ...messages], status))[0].state;
  assert.equal(state([{ t: 'activity', activity: trace() }]), 'running');
  run.publish({ phase: 'waiting', detail: '待确认' });
  assert.equal(state([{ t: 'activity', activity: trace() }]), 'waiting');
  run.finish('done', '工具结束');
  assert.equal(state([{ t: 'activity', activity: trace() }]), 'recorded');
  assert.equal(state([{ t: 'activity', activity: { ...trace(), phase: 'stopped' } }]), 'attention');
  assert.equal(state([{ t: 'activity', activity: { ...trace(), failedTools: 1 } }]), 'attention');
  assert.equal(state([{ t: 'activity', activity: { ...trace(), blockedTools: 1 } }]), 'attention');
  for (const message of [{ t: 'error' }, { t: 'agent', partialResponse: true },
    { t: 'text', taskInterruption: 'stalled' }, { t: 'text', verification: { status: 'failed' } }] as Message[]) {
    assert.equal(state([message, { t: 'text', text: '普通结论' }]), 'attention');
  }
  assert.equal(state([{ t: 'plan', plan: { summary: '审批', status: 'pending', steps: [] } }]), 'waiting');
  assert.equal(state([{ t: 'done' }]), 'replied');
  for (const [status, expected] of [['run', 'running'], ['pending', 'waiting'], ['err', 'attention']] as const) {
    assert.equal(state([], status), expected);
  }
});

test('数千条历史目录分页有界，标题和序号筛选可到达每项，空结果不假称全文无匹配', () => {
  const tasks = chatTaskOutline(session(Array.from({ length: 4097 }, (_, index) => user(`任务 ${index} 查找标题`))));
  const seen = new Set<number>();
  for (let page = 0; page < Math.ceil(tasks.length / CHAT_TASK_PAGE_SIZE); page++) {
    const result = visibleChatTasks(tasks, '', page);
    assert.ok(result.items.length <= CHAT_TASK_PAGE_SIZE);
    result.items.forEach(task => seen.add(task.index));
  }
  assert.equal(seen.size, 4097);
  assert.equal(visibleChatTasks(tasks, '任务 4096', 0).items[0].index, 4096);
  assert.equal(visibleChatTasks(tasks, 'CHA找', 0).total, 0);
  assert.equal(visibleChatTasks(tasks, '查找标题', 0).total, 4097);
  assert.equal(visibleChatTasks(tasks, '', -20).page, 0);
  assert.equal(visibleChatTasks(tasks, '', 1000).page, 68);
  assert.equal(visibleChatTasks([], '', 0).pages, 1);
  assert.equal(visibleChatTasks(tasks, 'TASK', 0).total, 0);
  assert.equal(visibleChatTasks(chatTaskOutline(session([user('Task Case')])), 'task', 0).total, 1);
});

test('阅读位置按可见锚点决定，不用任务完成率或工具计数冒充阅读进度', () => {
  assert.equal(activeChatTask([], 0), -1);
  const positions = [{ index: 0, top: 10 }, { index: 4, top: 110 }, { index: 8, top: 310 }];
  assert.equal(activeChatTask(positions, 0), 0);
  assert.equal(activeChatTask(positions, 110), 4);
  assert.equal(activeChatTask(positions, 300), 4);
  assert.equal(activeChatTask(positions, 1000), 8);
});

test('阅读中线归属当前轮次而非上一轮，到底后最新短任务也高亮，兼容缩放与无效分页锚点', () => {
  const positions = [{ index: 230, top: -100 }, { index: 234, top: 400 }];
  assert.equal(activeChatTask(positions, 56), 230, '复现旧的顶部取点会错选上一轮');
  assert.equal(readingChatTask(positions, { top: 0, height: 900, atEnd: false, lastIndex: 234 }), 234);
  assert.equal(readingChatTask([{ index: 230, top: -100 }, { index: 234, top: 850 }],
    { top: 0, height: 900, atEnd: true, lastIndex: 234 }), 234, '底部任务再短也归属最新轮次');
  for (const zoom of [0.8, 1, 1.25, 1.5, 2]) {
    assert.equal(readingChatTask(positions.map(position => ({ ...position, top: position.top * zoom + 100 })),
      { top: 100, height: 900 * zoom, atEnd: false, lastIndex: 234 }), 234);
  }
  assert.equal(readingChatTask([{ index: -1, top: 200 }, { index: 0.5, top: 0 }, { index: 2, top: NaN }],
    { top: 0, height: 500, atEnd: false, lastIndex: 2 }), -1);
  assert.equal(readingChatTask([{ index: 4, top: 900 }, { index: 2, top: 10 }, { index: 1, top: 10 }],
    { top: 0, height: 500, atEnd: false, lastIndex: 4 }), 2);
});
