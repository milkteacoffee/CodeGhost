import test from 'node:test';
import assert from 'node:assert/strict';
import { createTaskBudgetApproval, taskBudgetApprovalRequest } from '../src/api/taskBudgetApproval.ts';
import { terminalApproval, terminalApprovalPrompt } from '../src/api/terminalApproval.ts';

const zero = { spent: 2, limit: 1, increment: 0, unpriced: 2 };
const tool = { tool: { name: 'delete_file', arguments: { path: 'fixture.txt' } }, summary: '普通工具确认', highRisk: true };
const budget = taskBudgetApprovalRequest(zero);
const runInput = (request, lines) => {
  const prompts = [];
  return { prompts, pending: terminalApproval(request, {
    poll: () => { assert.ok(lines.length, '测试输入不可无限等待'); return lines.shift(); },
    signal: new AbortController().signal,
    prompt: (item, invalid) => prompts.push(terminalApprovalPrompt(item, invalid)),
  }) };
};

test('零额度按固定increment识别逐请求模式，不从已增长limit猜测', () => {
  assert.equal(budget.tool.name, 'task_budget_continue');
  assert.equal(budget.highRisk, true);
  assert.deepEqual(budget.tool.arguments, {});
  assert.match(budget.summary, /每次模型请求需要单独确认/);
  assert.match(budget.summary, /本次只允许下一次请求/);
  assert.match(budget.summary, /2 次请求未定价/);
  assert.match(budget.summary, /每天、每月/);
  assert.match(budget.summary, /不授予文件写入或命令权限/);
  assert.match(budget.summary, /不保证实际费用硬封顶/);
});

test('正额度明确追加档位、不重放工具，微小档位不显示成零', () => {
  const request = taskBudgetApprovalRequest({ spent: 2, limit: 1, increment: 0.0000001, unpriced: 0 });
  assert.match(request.summary, /追加 ¥1e-7 额度/);
  assert.match(request.summary, /不重放已执行的工具/);
  assert.doesNotMatch(request.summary, /每次模型请求|未定价/);
});

test('无交互回调不创建预算续额决策', () => {
  assert.equal(createTaskBudgetApproval(), undefined);
});

for (const decision of ['approve', 'reject', 'approve-all']) {
  test('预算适配仅接受单次approve：' + decision, async () => {
    const decide = createTaskBudgetApproval(async request => {
      assert.deepEqual(request, budget); return decision;
    });
    assert.equal(await decide(zero), decision === 'approve');
  });
}

test('预算回调异常原样传播，不能当作允许或自动重试', async () => {
  const failure = new Error('显式审批失败');
  let calls = 0;
  const decide = createTaskBudgetApproval(async () => { calls++; throw failure; });
  await assert.rejects(decide(zero), error => error === failure);
  assert.equal(calls, 1);
});

for (const [answer, expected] of [[' Y ', 'approve'], ['n', 'reject']]) {
  test('预算终端只展示y/n并识别 ' + answer, async () => {
    const { pending, prompts } = runInput(budget, [answer]);
    assert.equal(await pending, expected);
    assert.equal(prompts.length, 1);
    assert.equal(prompts[0].choices, '[y 允许 / n 拒绝] > ');
    assert.equal(prompts[0].type, 'approval');
    assert.deepEqual(prompts[0].tool, budget.tool);
  });
}

test('预算终端输入a无许可，必须重新确认；普通工具a仍全部允许', async () => {
  const single = runInput(budget, ['a', 'y']);
  assert.equal(await single.pending, 'approve');
  assert.equal(single.prompts.length, 2);
  assert.ok(single.prompts[1].summary.includes('请输入 y/n；预算确认不支持全部允许'));
  assert.doesNotMatch(single.prompts[1].choices, /a 本轮/);
  const ordinary = runInput(tool, ['a']);
  assert.equal(await ordinary.pending, 'approve-all');
  assert.equal(ordinary.prompts[0].choices, '[y 允许 / n 拒绝 / a 本轮全部允许] > ');
});

test('逐项审批只显示 y/n，全选无效且必须等到明确答复', async () => {
  for (const [answer, expected] of [['y', 'approve'], ['n', 'reject']]) {
    const { pending, prompts } = runInput({ ...tool, mandatory: true }, ['a', answer]);
    assert.equal(await pending, expected);
    assert.equal(prompts.length, 2);
    assert.ok(prompts.every(prompt => prompt.choices === '[y 允许 / n 拒绝] > '));
    assert.match(prompts[1].summary, /单独确认/);
  }
});

test('空轮询及普通工具无效输入不授权，重新显示正确选项', async () => {
  const { pending, prompts } = runInput(tool, [null, undefined, 'wrong', 'n']);
  assert.equal(await pending, 'reject');
  assert.equal(prompts.length, 2);
  assert.ok(prompts[1].summary.startsWith('请输入 y/n/a。'));
});

test('开始前取消不显示提示、不消费输入且保留取消原因', async () => {
  const controller = new AbortController();
  const reason = new Error('显式提前取消');
  controller.abort(reason);
  let polls = 0, prompts = 0;
  await assert.rejects(terminalApproval(budget, { signal: controller.signal,
    poll: () => { polls++; return 'y'; }, prompt: () => { prompts++; } }), error => error === reason);
  assert.equal(polls, 0);
  assert.equal(prompts, 0);
});

test('提示时取消不消费下一条输入', async () => {
  const controller = new AbortController();
  const reason = new Error('显式提示时取消');
  let polls = 0;
  await assert.rejects(terminalApproval(budget, { signal: controller.signal,
    poll: () => { polls++; return 'y'; }, prompt: () => controller.abort(reason) }), error => error === reason);
  assert.equal(polls, 0);
});

test('异步等待输入时取消，迟到输入留给下一次操作', async () => {
  const controller = new AbortController();
  const reason = new Error('显式等待取消');
  const lines = [];
  let polls = 0;
  const pending = terminalApproval(budget, { signal: controller.signal,
    poll: () => { polls++; return lines.shift(); }, prompt: () => {} });
  controller.abort(reason);
  lines.push('y');
  await assert.rejects(pending, error => error === reason);
  assert.equal(polls, 1);
  assert.deepEqual(lines, ['y']);
});
