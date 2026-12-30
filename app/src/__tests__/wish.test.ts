import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DEFAULT_WISH, MAX_WISH_MINUTES, MAX_WISH_TOKENS, WishRun, validWishLimits, wishMinutesFromInput, wishTimeInput,
} from '../api/wish';
import { createRequestReporter, type RequestObservation } from '../api/requestObservation';

const response: RequestObservation = {
  providerId: 'fixture', model: 'fixture', outcome: 'success', durationMs: 60, probe: false,
  usage: { inputTokens: 80, outputTokens: 20 },
};

test('时间和 Token 必须是范围内的正整数，不能隐式扩大或降级无效预算', () => {
  assert.ok(validWishLimits(DEFAULT_WISH));
  assert.ok(validWishLimits({ minutes: 1, tokens: 1 }));
  assert.ok(validWishLimits({ minutes: MAX_WISH_MINUTES, tokens: MAX_WISH_TOKENS }));
  for (const invalid of [undefined, null, {}, '1', false, 0, -1, 0.1, 2.01, Infinity, NaN]) {
    assert.equal(validWishLimits({ minutes: invalid, tokens: 3 }), false);
    assert.equal(validWishLimits({ minutes: 2, tokens: invalid }), false);
  }
  assert.equal(validWishLimits({ ...DEFAULT_WISH, tokens: MAX_WISH_TOKENS + 1 }), false);
  assert.throws(() => new WishRun({ minutes: MAX_WISH_MINUTES + 1, tokens: 1 }, new AbortController()), /无效/);
});

test('小时输入精确换算整分钟，旧任务保留原有时长', () => {
  assert.deepEqual(wishTimeInput(DEFAULT_WISH.minutes), { minutes: 30, unit: 'hours', text: '0.5' });
  assert.deepEqual(wishTimeInput(7), { minutes: 7, unit: 'minutes', text: '7' });
  for (const [hours, minutes] of [['0.5', 30], ['1.25', 75], ['2', 120], ['2.05', 123], ['168', 10080]] as const) {
    assert.equal(wishMinutesFromInput(hours, 'hours'), minutes);
  }
  for (let minutes = 1; minutes <= MAX_WISH_MINUTES; minutes++) {
    for (const unit of ['hours', 'minutes'] as const) {
      assert.equal(wishMinutesFromInput(wishTimeInput(minutes, unit).text, unit), minutes);
    }
  }
  for (const text of ['', '-0.5', '0', '0.01', '1.001', '168.01', 'Infinity', 'NaN']) {
    assert.equal(wishMinutesFromInput(text, 'hours'), 0);
  }
  for (const text of ['', '-1', '0', '1.25', '10081']) assert.equal(wishMinutesFromInput(text, 'minutes'), 0);
});

test('超过一天的许愿精确到分钟，提示与执行终止时间一致', t => {
  let now = 0;
  const run = new WishRun({ minutes: wishMinutesFromInput('24.5', 'hours'), tokens: 1500 }, new AbortController(), () => now);
  t.after(() => run.dispose());
  assert.match(run.summary(), /24 小时 30 分/);
  assert.match(run.instructions(), /最多 24 小时 30 分/);
  now = 24.5 * 3_600_000 - 1;
  run.check();
  now += 1;
  assert.throws(() => run.check(), /已到开发时限/);
});

test('先扣预计输入，按回执累计实际输入输出，同一请求只计一次，达到上限取消任务', t => {
  const controller = new AbortController();
  const run = new WishRun({ minutes: 1, tokens: 200 }, controller);
  t.after(() => run.dispose());
  assert.equal(run.limitOutput(120, 500), 80);
  const report = createRequestReporter(event => run.record(event, 120, 80));
  report(response);
  report({ ...response, outcome: 'cancelled', usage: undefined });
  assert.deepEqual(run.usage(), { tokenLimit: 200, usedTokens: 100, estimated: false });
  assert.equal(run.limitOutput(80, 10), 10);
  assert.equal(run.limitOutput(80, 1000), 20);
  run.record(response, 80, 20);
  assert.equal(run.stopped, 'tokens');
  assert.equal(controller.signal.aborted, true);
  assert.throws(() => run.check(), /已达 Token 上限/);
});

test('剩余额度不足启用模型思考时暂停，不自动降低用户选择的思考能力', t => {
  const run = new WishRun({ minutes: 1, tokens: 1200 }, new AbortController());
  t.after(() => run.dispose());
  assert.equal(run.limitOutput(175, 6000, 1025), 1025);
  assert.throws(() => run.limitOutput(176, 6000, 1025), /剩余 Token 不足/);
  assert.equal(run.stopped, 'insufficient');
  assert.match(run.shortfallHint, /本次请求未发出，预计至少需要 1,201 Token，剩余 1,200 Token/);
  assert.equal(run.usage().usedTokens, 0);
});

test('缺少用量的失败和部分回执保守计入预算并标记估算，后续请求不能抹去估算状态', t => {
  const run = new WishRun({ minutes: 1, tokens: 500 }, new AbortController());
  t.after(() => run.dispose());
  run.record({ ...response, outcome: 'failure', usage: undefined }, 50, 40);
  run.record({ ...response, usage: { inputTokens: 120, outputTokens: 0, estimated: true } }, 100, 40);
  run.record(response, 80, 20);
  assert.deepEqual(run.usage(), { tokenLimit: 500, usedTokens: 350, estimated: true });
  assert.match(run.summary(), /约 /);
  assert.equal(run.limitOutput(100, 5000), 50);
});

test('时限覆盖等待中的工具或审批，手动停止和已结束的任务不被定时器重写', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const controller = new AbortController();
  const manual = new AbortController();
  const disposed = new AbortController();
  const run = new WishRun({ minutes: 1, tokens: 1500 }, controller);
  const stopped = new WishRun({ minutes: 1, tokens: 1500 }, manual);
  new WishRun({ minutes: 1, tokens: 1500 }, disposed).dispose();
  t.mock.timers.tick(59_999);
  assert.equal(controller.signal.aborted, false);
  manual.abort();
  t.mock.timers.tick(1);
  assert.equal(controller.signal.aborted, true);
  assert.equal(run.stopped, 'time');
  assert.throws(() => run.check(), /已到开发时限/);
  assert.equal(disposed.signal.aborted, false);
  assert.equal(stopped.stopped, undefined);
  assert.throws(() => stopped.check(), { name: 'AbortError' });
});
