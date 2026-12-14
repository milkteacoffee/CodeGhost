import assert from 'node:assert/strict';
import { companionEffectCount, COMPANION_EFFECTS, selectCompanionSpeech } from '../data/companionEffects';

assert.equal(companionEffectCount('done', false, false, true, true), 0, '恢复终态不得庆祝');
assert.equal(companionEffectCount('done', false, true, true, true), 4, '本轮新鲜终态有限反馈');
assert.equal(companionEffectCount('waiting', true, false, true, true), 0, '等待阶段无粒子');
assert.equal(companionEffectCount('responding', true, false, true, false), 0, '未观察思考时回复阶段不造假');
assert.equal(companionEffectCount('responding', true, false, true, true), 2);
assert.equal(companionEffectCount('coding', true, false, false, true), 0, '静态模式无粒子');
for (const effect of Object.values(COMPANION_EFFECTS)) {
  assert(effect.count <= 4 && effect.ttlMs > 0 && effect.cooldownMs >= effect.ttlMs);
}
const history = new Map<string, number>();
const first = selectCompanionSpeech('thinking', 0, history, 0)!;
const second = selectCompanionSpeech('thinking', 1, history, 0)!;
assert.notEqual(first.id, second.id, '冷却期轮换而非重复');
assert.equal(first.expiresAt, 6500);
assert.equal(selectCompanionSpeech('thinking', 2, history, 0), undefined);
assert.equal(selectCompanionSpeech('thinking', 12000, history, 0)?.id, first.id);
assert.equal(selectCompanionSpeech('waiting', 13000, history, 0), undefined, '审批阶段不给趣味文案');
for (const phase of ['error', 'stopped', 'attention', 'stopping'] as const) {
  assert.equal(companionEffectCount(phase, true, true, true, true), 0);
}
console.log('精灵效果阶段、上限、冷却、有效期与恢复边界测试通过');
