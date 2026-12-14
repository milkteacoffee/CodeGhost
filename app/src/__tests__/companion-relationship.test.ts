import assert from 'node:assert/strict';
import {
  COMPANION_MEMORY_STORAGE_KEY,
  DEFAULT_COMPANION_NAME,
  LONG_TASK_COMPANION_DELAY_MS,
  companionBondLabel,
  companionContextAction,
  companionInteractionCount,
  companionInteractionLine,
  companionLongRunLine,
  companionRunEndLine,
  companionWelcomeLine,
  createCompanionMemory,
  normalizeCompanionName,
  readCompanionMemory,
  recordCompanionInteraction,
  recordCompanionRun,
  saveCompanionMemory,
  touchCompanionMemory,
} from '../data/companionRelationship';

const DAY = 24 * 60 * 60 * 1_000;
const MORNING = new Date(2026, 8, 9, 9).getTime();

function memoryStore(text: string | null = null) {
  const values = new Map<string, string>();
  if (text !== null) values.set(COMPANION_MEMORY_STORAGE_KEY, text);
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    text: () => values.get(COMPANION_MEMORY_STORAGE_KEY),
  };
}

assert.equal(normalizeCompanionName('  小\u0000幽\u202e  '), '小幽');
assert.equal(normalizeCompanionName(42), '');
assert.equal(Array.from(normalizeCompanionName('甲乙丙丁戊己庚辛壬癸子丑寅')).length, 12);

const emptyStore = memoryStore();
const empty = readCompanionMemory(emptyStore, MORNING);
assert.equal(empty.name, DEFAULT_COMPANION_NAME);
assert.equal(empty.lastSeenAt, 0, '首次见面必须能显示自我介绍');
assert.match(companionWelcomeLine(empty, MORNING), /认识一下/);

const corrupt = readCompanionMemory(memoryStore('{broken'), MORNING);
assert.equal(corrupt.name, DEFAULT_COMPANION_NAME);
const dirty = readCompanionMemory(memoryStore(JSON.stringify({
  name: '\u0000码灵',
  interactions: { hello: -2, pat: 3.8, cheer: Number.MAX_SAFE_INTEGER, highFive: '9' },
  sharedRuns: -1,
  completedRuns: 2.9,
  activeDays: ['bad', '2026-09-09', '2026-09-09'],
  recentRuns: ['bad run', '1:123', '1:123'],
  lastSeenAt: Number.NaN,
})), MORNING);
assert.equal(dirty.name, '码灵');
assert.deepEqual(dirty.activeDays, ['2026-09-09']);
assert.deepEqual(dirty.recentRuns, ['1:123']);
assert.equal(dirty.interactions.pat, 3);
assert.equal(dirty.interactions.cheer, 999_999);
assert.equal(dirty.interactions.highFive, 0);
assert.equal(dirty.completedRuns, 2);
for (const invalid of ['null', 'false', '42', '{"version":99}', '{"interactions":null}']) {
  assert.equal(readCompanionMemory(memoryStore(invalid), 0).name, DEFAULT_COMPANION_NAME);
}
assert.equal(normalizeCompanionName('   '), '');
assert.equal(readCompanionMemory(memoryStore('{"name":"", "recentRuns":["'+ 'a'.repeat(90) +'"]}'), 0).recentRuns.length, 0);
const roundTrip = { ...createCompanionMemory(MORNING), lastSeenAt: MORNING };
assert.equal(readCompanionMemory(memoryStore(JSON.stringify(roundTrip)), MORNING).lastSeenAt, MORNING);

const writable = memoryStore();
assert.equal(saveCompanionMemory(writable, empty), true);
assert.equal(JSON.parse(writable.text() || '{}').name, DEFAULT_COMPANION_NAME);
const failingStore = {
  getItem: () => { throw new Error('read failed'); },
  setItem: () => { throw new Error('write failed'); },
};
assert.equal(readCompanionMemory(failingStore, MORNING).lastSeenAt, 0);
assert.equal(saveCompanionMemory(failingStore, empty), false);

const touched = touchCompanionMemory(empty, MORNING);
assert.equal(touched.lastSeenAt, MORNING);
assert.equal(touchCompanionMemory(touched, MORNING - 1).lastSeenAt, MORNING);
const patted = recordCompanionInteraction(touched, 'pat', MORNING);
const highFived = recordCompanionInteraction(patted, 'highFive', MORNING + DAY);
assert.equal(companionInteractionCount(highFived), 2);
assert.deepEqual(highFived.activeDays, ['2026-09-09', '2026-09-10']);
assert.equal(empty.interactions.pat, 0, '互动记录不能修改旧快照');

assert.strictEqual(recordCompanionRun(highFived, '1:100', 'coding', MORNING), highFived);
assert.strictEqual(recordCompanionRun(highFived, 'bad run', 'done', MORNING), highFived);
assert.strictEqual(recordCompanionRun(highFived, 'x'.repeat(81), 'done', MORNING), highFived);
const failedRun = recordCompanionRun(highFived, '1:100', 'error', MORNING);
assert.equal(failedRun.sharedRuns, 1);
assert.equal(failedRun.completedRuns, 0);
assert.strictEqual(recordCompanionRun(failedRun, '1:100', 'done', MORNING), failedRun, '同一轮只记录一次');
const completedRun = recordCompanionRun(failedRun, '2:200', 'done', MORNING);
assert.equal(completedRun.sharedRuns, 2);
assert.equal(completedRun.completedRuns, 1);
let bounded = createCompanionMemory(MORNING);
for (let index = 0; index < 150; index++) {
  bounded = recordCompanionRun(bounded, `${index}:100`, 'done', MORNING + DAY * index);
}
assert.equal(bounded.recentRuns.length, 128);
assert.equal(bounded.activeDays.length, 30);
assert.equal(bounded.sharedRuns, 150);
assert.equal(readCompanionMemory(memoryStore(JSON.stringify(bounded)), MORNING).recentRuns.length, 128);

assert.equal(companionBondLabel(createCompanionMemory(0)), '初次见面');
assert.equal(companionBondLabel({ ...completedRun, sharedRuns: 2, interactions: { ...completedRun.interactions, pat: 1 } }), '渐渐熟悉');
assert.equal(companionBondLabel({ ...completedRun, sharedRuns: 8, interactions: { ...completedRun.interactions, pat: 0, highFive: 0 } }), '默契搭档');
assert.equal(companionBondLabel({ ...completedRun, sharedRuns: 20, interactions: { ...completedRun.interactions, pat: 0, highFive: 0 } }), '老搭档');

assert.match(companionWelcomeLine({ ...empty, lastSeenAt: MORNING - DAY }, MORNING), /欢迎回来/);
assert.match(companionWelcomeLine({ ...empty, lastSeenAt: MORNING - 1, sharedRuns: 3 }, MORNING), /3 轮/);
assert.match(companionWelcomeLine({ ...empty, lastSeenAt: MORNING - 1 }, MORNING), /早上好/);
for (const [hour, text] of [[2, '还没睡'], [14, '下午好'], [20, '晚上好']] as const) {
  const time = new Date(2026, 8, 9, hour).getTime();
  assert.ok(companionWelcomeLine({ ...empty, lastSeenAt: time - 1 }, time).includes(text));
}
assert.equal(companionLongRunLine('coding', LONG_TASK_COMPANION_DELAY_MS - 1), '');
assert.match(companionLongRunLine('coding', LONG_TASK_COMPANION_DELAY_MS), /照实记下来/);
assert.match(companionLongRunLine('waiting', LONG_TASK_COMPANION_DELAY_MS), /不替你点头/);
assert.equal(companionLongRunLine('done', LONG_TASK_COMPANION_DELAY_MS), '');

assert.equal(companionContextAction('done', '小幽').interaction, 'highFive');
assert.equal(companionContextAction('error', '小幽').interaction, 'comfort');
assert.equal(companionContextAction('waiting', '小幽').label, '陪我一会儿');
assert.equal(companionContextAction('idle', '小幽').interaction, 'cheer');
assert.equal(companionContextAction('coding', '小幽').label, '给小幽打气');
assert.match(companionInteractionLine('hello', 'idle', '码灵'), /码灵在呢/);
assert.match(companionInteractionLine('pat', 'coding', '码灵'), /摸摸/);
assert.notEqual(companionInteractionLine('pat', 'coding', '码灵', 0), companionInteractionLine('pat', 'coding', '码灵', 1));
assert.equal(companionInteractionLine('pat', 'coding', '码灵', NaN), companionInteractionLine('pat', 'coding', '码灵', 0));
assert.equal(companionInteractionLine('pat', 'coding', '码灵', -3), companionInteractionLine('pat', 'coding', '码灵', 0));
assert.match(companionInteractionLine('highFive', 'done', '码灵'), /啪/);
assert.match(companionInteractionLine('comfort', 'error', '码灵'), /问题还在/);
assert.match(companionInteractionLine('comfort', 'waiting', '码灵'), /不替你做决定/);
assert.match(companionInteractionLine('cheer', 'idle', '码灵'), /码灵上线/);
assert.match(companionInteractionLine('cheer', 'coding', '码灵'), /继续盯紧/);
assert.match(companionRunEndLine('done', '码灵'), /击个掌/);
assert.match(companionRunEndLine('attention', '码灵'), /真实证据/);
assert.match(companionRunEndLine('error', '码灵'), /真实证据/);
assert.match(companionRunEndLine('stopped', '码灵'), /由你决定/);
assert.equal(companionRunEndLine('coding', '码灵'), '');

console.log('精灵互动：记忆迁移、命名、去重计数、问候、长任务边界与状态化动作测试通过');
