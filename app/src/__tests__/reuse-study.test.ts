import assert from 'node:assert/strict';
import test from 'node:test';
import { reviseStudy, studyRows, studySummary } from '../api/reuseStudy';

const answers = { source: 'github', first: 'done', second: 'pending', failure: 'setup', rework: 'none', followup: 'pending' } as const;
const start = 1700000000000;
const end = start + 28 * 86400000;
test('未同意不存储，删除最后一份后完全移除，非固定字段和未知值拒绝', () => {
  assert.throws(() => reviseStudy(null, 0, answers, false));
  const raw = reviseStudy(null, 0, answers, true, start);
  assert.equal(reviseStudy(raw, 0, null, false), null);
  for (const extra of [{ path: 'D:/fixture' }, { source: 'private' }, { rework: 'constructor' }, { since: end }]) {
    assert.throws(() => studyRows(JSON.stringify([{ ...answers, since: start, ...extra }]), start));
  }
  assert.throws(() => reviseStudy(null, 0, { ...answers, first: 'pending', second: 'done' }, true));
});
test('四周从首次完成登记计时，修订不重置，分渠道且不混合失访和确认未回访', () => {
  let raw: string | null = null;
  for (let i = 0; i < 4; i++) raw = reviseStudy(raw, i, answers, true, start);
  raw = reviseStudy(raw, 4, { ...answers, source: 'website', first: 'pending' }, true, start);
  assert.throws(() => reviseStudy(raw, 0, { ...answers, followup: 'absent' }, true, end - 1));
  raw = reviseStudy(raw, 0, { ...answers, second: 'done' }, true, end - 1);
  assert.equal(studySummary(raw, end - 1)[0].观察期未满, 4);
  for (const [i, followup] of (['reused', 'absent', 'lost'] as const).entries()) {
    raw = reviseStudy(raw, i, { ...answers, second: i ? 'pending' : 'done', followup }, true, end);
  }
  const result = studySummary(raw, end);
  assert.deepEqual(result[0].四周回访, { 待回访: 1, 再次使用: 1, 确认未再使用: 1, 失访: 1 });
  assert.equal(result[0].第二次修改.已完成, 1);
  assert.equal(result[1].来源, '官网');
  assert.equal(result[1].已满四周, 0);
  assert.doesNotMatch(JSON.stringify(result), /since|1700000000000|fixture/);
});
