// 上下文压缩进度
//
// 这个模块唯一需要被测试守住的东西：**不伪造百分比**。
// 压缩的前后两段是确定阶段，中间那段要等网络请求（最长 20 秒），
// 给它画一条推进的进度条就是用新的谎言修「看不见」的问题。
// 所以下面有一组专门的断言：不确定阶段必须返回 null 百分比。
import assert from 'node:assert/strict';

const {
  COMPACTION_STAGES,
  COMPACTION_STAGE_LABELS,
  COMPACTION_SUMMARY_TIMEOUT_MS,
  compactionElapsedMs,
  compactionOverdue,
  compactionPercent,
  describeCompactionResult,
  describeCompactionSource,
  describeCompactionStage,
  describeCompactionSummary,
  reduceCompaction,
  startCompaction,
} = await import('../api/compactionProgress');

const window = { droppedMessages: 12, beforeTokens: 41_200, afterTokens: 8_600 };

// ── 一、阶段定义 ─────────────────────────────────────────────────
assert.deepEqual([...COMPACTION_STAGES], ['measuring', 'summarizing', 'applying'], '阶段顺序即进度顺序');
for (const stage of COMPACTION_STAGES) assert(COMPACTION_STAGE_LABELS[stage], `${stage} 缺少可读标签`);
assert.equal(COMPACTION_SUMMARY_TIMEOUT_MS, 20_000, '与 contextSummary 的默认超时保持一致');

// ── 二、事件推进 ─────────────────────────────────────────────────
let progress = startCompaction({ ...window, status: 'measuring' }, 1_000);
assert.equal(progress.active, true);
assert.equal(progress.stage, 'measuring');
assert.equal(progress.completed, 0, '刚判定完还没完成任何阶段');
assert.equal(progress.indeterminate, false, '判定阶段是确定的');
assert.equal(compactionPercent(progress), 0);
assert.equal(progress.startedAt, 1_000);

progress = reduceCompaction(progress, { ...window, status: 'started' }, 1_200);
assert.equal(progress.stage, 'summarizing');
assert.equal(progress.completed, 1);
assert.equal(progress.indeterminate, true, '等待模型摘要时必须是不确定态');
assert.equal(compactionPercent(progress), null, '**不确定阶段不得返回百分比**');

progress = reduceCompaction(progress, { ...window, status: 'completed' }, 4_000);
assert.equal(progress.active, false);
assert.equal(progress.stage, undefined, '结束后不再有当前阶段');
assert.equal(progress.completed, 3);
assert.equal(progress.indeterminate, false);
assert.equal(progress.source, 'model');
assert.equal(progress.finishedAt, 4_000);
assert.equal(progress.degraded, false);
assert.equal(compactionPercent(progress), 100);
assert.equal(compactionElapsedMs(progress), 3_000);

// ── 三、回退路径 ─────────────────────────────────────────────────
let degraded = startCompaction({ ...window, status: 'measuring' }, 0);
degraded = reduceCompaction(degraded, { ...window, status: 'started' }, 10);
degraded = reduceCompaction(degraded, { ...window, status: 'fallback' }, 20_500);
assert.equal(degraded.active, false);
assert.equal(degraded.source, 'local', '回退来源必须如实标为本地摘要');
assert.equal(degraded.degraded, true);
assert.equal(degraded.completed, 3, '回退也是一次完整的压缩，进度同样走完');
assert.equal(compactionPercent(degraded), 100);

// 没有廉价模型时 agent 只发 fallback：不经过 summarizing 也要能收敛到完成态。
const direct = reduceCompaction(undefined, { ...window, status: 'fallback' }, 5);
assert.equal(direct.active, false);
assert.equal(direct.source, 'local');
assert.equal(direct.completed, 3);

// ── 四、超时提示 ─────────────────────────────────────────────────
let waiting = reduceCompaction(undefined, { ...window, status: 'started' }, 0);
assert.equal(compactionOverdue(waiting, 19_000), false, '未到上限不提示');
assert.equal(compactionOverdue(waiting, 20_001), true, '越过上限要提示将退回本地摘要');
assert.equal(compactionOverdue(waiting, 60_000), true);
assert.equal(compactionOverdue({ ...waiting, active: false }, 60_000), false, '结束后不再提示超时');
const measuring = reduceCompaction(undefined, { ...window, status: 'measuring' }, 0);
assert.equal(compactionOverdue(measuring, 60_000), false, '只有摘要阶段有已知上限');
assert.equal(compactionElapsedMs(waiting, 7_500), 7_500, '未结束时按当前时间计已用时长');
assert.equal(compactionElapsedMs(waiting, 0), 0, '时间回拨不产生负值');

// ── 五、数据透传与文案 ───────────────────────────────────────────
const carried = reduceCompaction(progress, { droppedMessages: 30, beforeTokens: 100, afterTokens: 40, status: 'completed' }, 9_000);
assert.equal(carried.droppedMessages, 30, '事件里的统计以最新一次为准');
assert.equal(carried.beforeTokens, 100);
assert.equal(carried.afterTokens, 40);
assert.equal(carried.startedAt, 1_000, '起点不变，已用时长跨事件累积');

assert.match(describeCompactionStage({ ...progress, active: true, stage: 'measuring', indeterminate: false }), /检查对话并保存记录/);
assert.match(describeCompactionStage({ ...progress, active: true, stage: 'summarizing', indeterminate: true }), /最长 20 秒/, '把已知上限告诉用户');
assert.match(describeCompactionStage(progress), /已完成/);

assert.equal(describeCompactionSource('model'), '模型摘要');
assert.match(describeCompactionSource('local'), /本地摘要/);
assert.match(describeCompactionSource(undefined), /未记录/);

const result = describeCompactionResult(progress);
assert.match(result, /丢弃 12 条消息/);
assert.match(result, /省 79%/, '省下的比例按前后 token 计算');
assert.match(result, /模型摘要/);
assert.match(describeCompactionResult({ ...progress, active: true, stage: 'summarizing' }), /正在请模型整理要点/);
assert.match(describeCompactionResult({ ...degraded, beforeTokens: 0, afterTokens: 0 }), /省 0%/, '前后都为 0 时不除零');

// 默认文案与详细统计分开；来源和移出的消息数不能因白话化消失。
assert.match(describeCompactionSummary(progress), /已用模型整理/);
assert.match(describeCompactionSummary(progress), /已归纳 12 条较早消息/);
assert.match(describeCompactionSummary(degraded), /已在本机整理/);
assert.match(describeCompactionSummary({ ...progress, source: undefined }), /未记录整理来源/);
assert.equal(describeCompactionSummary(waiting), describeCompactionStage(waiting));
for (const value of [describeCompactionSummary(progress), describeCompactionSummary(degraded), ...COMPACTION_STAGES.map(stage => describeCompactionStage({ ...waiting, stage }))]) {
  assert.doesNotMatch(value, /上下文|压缩|廉价|tokens/i, '默认文案不用内部术语');
}
for (const label of Object.values(COMPACTION_STAGE_LABELS)) assert.ok([...label].length <= 25);
assert.match(describeCompactionResult(progress), /41\.2K → 8\.6K tokens/, '详细统计仍保留前后用量');
assert.match(describeCompactionStage({ ...waiting, timeoutMs: 7_000 }), /最长 7 秒/);
const failed = reduceCompaction(waiting, { status: 'failed', droppedMessages: 12, beforeTokens: 100, afterTokens: 20 }, 25_000);
assert.equal(failed.active, false, '失败后停止计时和等待');
assert.equal(failed.failed, true);
assert.equal(failed.source, 'none', '没有成功摘要时不宣称模型或本机整理');
assert.equal(failed.degraded, false);
assert.equal(failed.droppedMessages, 0, '失败没有丢弃任何消息');
assert.equal(failed.afterTokens, 100, '失败不宣称节省 token');
assert.equal(compactionPercent(failed), null, '失败没有虚假的完成百分比');
assert.match(describeCompactionSummary(failed), /整理未完成.*原始消息已保留/);
assert.doesNotMatch(describeCompactionResult(failed), /丢弃|已归纳|省.*%/);
console.log('整理对话记忆：真实阶段、不确定态、回退、失败原文保护与详细统计通过');
