import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runRepeatTrial } from './agent-quality-repeat.mjs';

test('重复修改与 CSV 复验保留各组分母，反例不计为合格交付', () => {
  const base = path.resolve(import.meta.dirname, '../.dgb-local/agent-quality');
  const { directory, report } = runRepeatTrial(base);
  assert.equal(report.passed, true);
  assert.equal(report.superiorityEstablished, false);
  assert.equal(report.contract.maxRequests, 0);
  assert.equal(report.form.current, true);
  assert.deepEqual(report.fixed.rows.map(row => [row.tasksPassed, row.failed, row.tasksTotal]), [[4,0,4],[0,4,4]]);
  assert.deepEqual(report.summary.map(row => [row.suite, row.accepted, row.rejected, row.mismatches]),
    [['form',4,4,0],['csv',4,2,0],['accounting',0,2,0]]);
  const saved = JSON.parse(fs.readFileSync(path.join(directory, 'report.json'), 'utf8'));
  assert.deepEqual(saved, report);
  assert.equal(saved.attempts.length, 16);
  assert.ok(saved.attempts.every(row => row.accepted === row.expected && row.durationMs >= 0));
  assert.equal(saved.attempts.find(row => row.phase === '落盘后中断').exitCode, 23);
  assert.equal(saved.attempts.find(row => row.phase === '失败后重试缺用量').costMicros, null);
  assert.equal(saved.attempts.find(row => row.phase === '只改测试').accepted, false);
});
