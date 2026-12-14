import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { taskBudgetApprovalRequest, createTaskBudgetApproval } from '../src/api/taskBudgetApproval.ts';
import { terminalApprovalPrompt } from '../src/api/terminalApproval.ts';
import { chatBudgetDecision, renderedBudgetModal } from './fixtures/task-budget-presentation.mjs';

const root = new URL('../', import.meta.url);
const source = name => readFileSync(new URL(name, root), 'utf8');
const notice = { spent: 1.25, limit: 1, increment: 1, unpriced: 0 };

test('花费上限提示使用大白话并保留账单边界', () => {
  const budget = source('src/components/UsageBudgetSettings.tsx');
  for (const label of ['每天花费上限（元）', '每月花费上限（元）', '每个任务花费上限（元）']) {
    assert.match(budget, new RegExp(label), `缺少花费上限标签：${label}`);
  }
  assert.match(budget, /key === 'daily'.*每天花费上限（元）.*key === 'monthly'.*每月花费上限（元）.*每个任务花费上限（元）/s);
  const note = budget.match(/<p className="usage-note">([^<]+)<\/p>/);
  assert.ok(note, '花费上限入口必须保留简短说明');
  assert.ok(Array.from(note[1]).length <= 25, note[1]);
  assert.match(note[1], /留空不设上限/);
  assert.match(note[1], /填0/);
  assert.match(budget, /厂商账单的硬上限/);
  assert.match(budget, /保存花费上限/);
  assert.doesNotMatch(budget, /单任务预算|自然日|跨进程协调|供应商硬封顶/);
});

test('花费提醒与任务确认使用同一套名称并说明零额度边界', () => {
  const status = source('src/components/UsageBudgetStatus.tsx');
  assert.match(status, /'今天' : '本月'.*花费/);
  for (const label of ['已到上限', '快到上限', '花费上限状态不可用']) {
    assert.ok(status.includes(label));
    assert.ok(Array.from(label).length <= 25);
  }
  assert.match(status, /正在处理的请求和估算可能让实际账单更高/);
  assert.match(status, /这不是厂商账单的硬上限/);
  assert.doesNotMatch(status, /预算|未定价|在途/);
  assert.match(source('src/api/dailyUsage.ts'), /点击查看用量和花费上限/);

  const approval = source('src/components/ModalApproval.tsx');
  const tip = approval.match(/taskBudget \? '([^']+)' : pending\.mandatory \? '[^']+' : metered \?/);
  assert.ok(tip, '任务花费确认必须保留费用与权限说明');
  assert.match(tip[1], /同样额度.*从当前位置继续/);
  assert.match(tip[1], /填0.*只允许当前这一次请求.*下一次仍会询问/);
  assert.match(tip[1], /每天、每月花费上限和工具权限确认仍然有效/);
  assert.match(tip[1], /实际账单更高/);
  assert.doesNotMatch(approval, /预算暂停|日\/月预算|追加一档|追加额度并继续/);
  for (const [label, fallback] of [['确认并继续', '允许执行'], ['停止任务', '拒绝这一步']]) {
    assert.ok(approval.includes(`label={taskBudget ? '${label}' : '${fallback}'}`));
    assert.ok(Array.from(label).length <= 25);
    assert.ok(source('src/__tests__/task-budget.browser.tsx').includes(label));
  }
  const summary = taskBudgetApprovalRequest({ spent: 1.25, limit: 1, increment: 1, unpriced: 0 }).summary;
  assert.ok(summary, '任务暂停必须提供当前花费说明');
  assert.match(summary, /本机已记录.*每天、每月花费上限仍然有效/);
  assert.doesNotMatch(summary, /已计价|一档|日\/月预算/);

  const overview = source('src/components/UsageOverview.tsx');
  for (const label of ['花费最高的十个会话', '每日已计价花费']) assert.ok(overview.includes(label));
  assert.doesNotMatch(overview, /成本/);
});



for (const sample of [notice, { ...notice, requested: 0.2 }, { spent: 0, limit: 0, increment: 0, unpriced: 2 }]) {
  test('真实桌面回调和CLI适配使用同一费用合同：' + JSON.stringify(sample), async () => {
    const expected = taskBudgetApprovalRequest(sample);
    let desktopCalls = 0;
    const decide = chatBudgetDecision({ controller: new AbortController(), approve: async request => {
      desktopCalls++;
      assert.deepEqual(request, expected);
      return 'approve';
    } });
    assert.equal(await decide(sample), true);
    assert.equal(desktopCalls, 1);
    let nativeCalls = 0;
    const native = createTaskBudgetApproval(async request => { nativeCalls++; assert.deepEqual(request, expected); return 'approve'; });
    assert.equal(await native(sample), true);
    assert.equal(nativeCalls, 1);
    const terminal = terminalApprovalPrompt(expected, false);
    assert.equal(terminal.summary, expected.summary);
    assert.doesNotMatch(terminal.choices, /全部/);
    const html = renderedBudgetModal(expected);
    assert.ok(html.includes(expected.summary), '生产弹窗须呈现完整金额与边界，不只检查源代码字符串');
    assert.ok(html.includes('role="dialog"'));
    assert.ok(html.includes('确认并继续'));
    assert.ok(html.includes('停止任务'));
    assert.ok(!html.includes('全部放行'));
  });
}

test('已记录、额度预占和未定价次数分别展示，不把估算冒充实际扣费', () => {
  const recorded = taskBudgetApprovalRequest({ ...notice, unpriced: 3 }).summary;
  assert.match(recorded, /本机已记录花费 ¥1\.2500 \/ 当前额度 ¥1\.0000/);
  assert.match(recorded, /3 次请求未定价，未计入上述金额/);
  assert.doesNotMatch(recorded, /本次预占/);
  const reserved = taskBudgetApprovalRequest({ ...notice, requested: 0.2 }).summary;
  assert.match(reserved, /本机已占用额度 ¥1\.2500/);
  assert.match(reserved, /本次预占 ¥0\.200000（估算，不是实际扣费）/);
  assert.doesNotMatch(reserved, /本机已记录花费/);
  for (const summary of [recorded, reserved]) {
    assert.match(summary, /每天、每月花费上限仍然有效/);
    assert.match(summary, /不授予文件写入或命令权限/);
    assert.match(summary, /不保证实际费用硬封顶/);
    assert.match(summary, /不重放已执行的工具/);
  }
});

for (const [spent, requested] of [[1e-7, 1e-9], [Number.MIN_VALUE, Number.MIN_VALUE], [1.25, 0.125]]) {
  test('正数金额不会因小数截断显示成零：' + spent, () => {
    const request = taskBudgetApprovalRequest({ spent, limit: spent, increment: spent, unpriced: 0, requested });
    const values = [...request.summary.matchAll(/¥([0-9.e+-]+)/g)].map(match => Number(match[1]));
    assert.deepEqual(values, [spent, spent, requested, spent]);
    assert.ok(values.every(value => value > 0));
  });
}

for (const field of ['spent', 'limit', 'increment', 'requested', 'unpriced']) {
  for (const value of [NaN, Infinity, -1]) {
    test('无效费用数据不产生确认或放行：' + field + '=' + value, async () => {
      const invalid = { ...notice, [field]: value };
      assert.throws(() => taskBudgetApprovalRequest(invalid), /任务花费确认数据无效/);
      let approvals = 0;
      const decide = createTaskBudgetApproval(async () => { approvals++; return 'approve'; });
      await assert.rejects(decide(invalid), /任务花费确认数据无效/);
      assert.equal(approvals, 0);
    });
  }
}
for (const unpriced of [0.5, Number.MAX_SAFE_INTEGER + 1]) {
  test('未定价请求数必须为安全整数：' + unpriced, () => {
    assert.throws(() => taskBudgetApprovalRequest({ ...notice, unpriced }), /任务花费确认数据无效/);
  });
}

for (const decision of ['reject', 'approve-all']) {
  test('桌面费用确认不接受拒绝或全部放行：' + decision, async () => {
    let calls = 0;
    const decide = chatBudgetDecision({ controller: new AbortController(), approve: async () => { calls++; return decision; } });
    assert.equal(await decide(notice), false);
    assert.equal(calls, 1);
  });
}

test('桌面准备取消与确认期间取消均不放行，异常不自动重试', async () => {
  const waitingController = new AbortController();
  const waitingFailure = new Error('等待界面确认通道时取消');
  let waitingCalls = 0;
  const waiting = chatBudgetDecision({ controller: waitingController, ready: new Promise(() => {}),
    approve: async () => { waitingCalls++; return 'approve'; } })(notice);
  waitingController.abort(waitingFailure);
  await assert.rejects(waiting, error => error === waitingFailure);
  assert.equal(waitingCalls, 0);
  for (const stage of ['before', 'during']) {
    const controller = new AbortController();
    const reason = new Error('明确取消 ' + stage);
    let calls = 0;
    if (stage === 'before') controller.abort(reason);
    const decide = chatBudgetDecision({ controller, approve: async () => { calls++; controller.abort(reason); return 'approve'; } });
    await assert.rejects(decide(notice), error => error === reason);
    assert.equal(calls, stage === 'before' ? 0 : 1);
  }
  let calls = 0;
  const failure = new Error('审批失败');
  const decide = chatBudgetDecision({ controller: new AbortController(), approve: async () => { calls++; throw failure; } });
  await assert.rejects(decide(notice), error => error === failure);
  assert.equal(calls, 1);
});
