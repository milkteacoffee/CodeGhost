import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { addPromptHistory, legacyPromptHistoryKey, mergeRecoveredPromptHistory, promptHistoryKey, readPromptHistory, recoverPromptHistoryKey } from '../api/promptHistory';

test('只恢复可往返解码的旧输入键，普通键、凭据键和损坏编码保持拒绝', () => {
  for (const workspace of ['', 'D:/项目/含 空格#%/demo', '//server/share/project', '/repo/' + 'long/'.repeat(300)]) {
    assert.equal(recoverPromptHistoryKey(legacyPromptHistoryKey(workspace)), promptHistoryKey(workspace));
  }
  for (const key of ['codeghost.sessions', 'codeghost.key.fixture', 'codeghost.prompt-history.v1:',
    'codeghost.prompt-history.v1:%ZZ', 'codeghost.prompt-history.v1:%64emo', 'codeghost.prompt-history.v1:a b']) {
    assert.equal(recoverPromptHistoryKey(key), undefined);
  }
});

test('恢复合并保留新版优先级、去重和50项上限；损坏内容不被当作空记录', () => {
  assert.equal(mergeRecoveredPromptHistory(null, '["旧输入"]'), '["旧输入"]');
  assert.equal(mergeRecoveredPromptHistory('["新输入","重复"]', '["重复","旧输入"]'), '["新输入","重复","旧输入"]');
  assert.equal(JSON.parse(mergeRecoveredPromptHistory(JSON.stringify(Array.from({ length: 50 }, (_, index) => String(index))), '["更早"]')).length, 50);
  for (const [current, legacy] of [['{broken', '[]'], ['[]', '{broken'], ['{}', '[]'], ['[]', '[1]']]) {
    assert.throws(() => mergeRecoveredPromptHistory(current, legacy));
  }
});

const acceptsNativeKey = (key: string) => key.length <= 160 && /^codeghost\.[A-Za-z0-9._-]+$/.test(key)
  && !key.startsWith('codeghost.key.');

test('旧输入历史键必然被原生拒绝，新键和迁移标记在各类项目路径下均有效', () => {
  for (const workspace of ['', 'D:/项目/含 空格#%/demo', '//server/share/project', '/repo/' + 'long/'.repeat(300)]) {
    assert.equal(acceptsNativeKey(legacyPromptHistoryKey(workspace)), false);
    const key = promptHistoryKey(workspace);
    assert.ok(acceptsNativeKey(key));
    assert.ok(acceptsNativeKey('codeghost.kv-migrated.' + key.slice('codeghost.'.length)));
  }
  assert.equal(promptHistoryKey('D:/项目'), 'codeghost.prompt-history.v2.'
    + createHash('sha256').update('d:/项目').digest('hex'));
});

test('旧历史只走旧存储读取，追加后只写合法新键，原副本和项目隔离保留', () => {
  const workspace = 'D:/项目', legacyKey = legacyPromptHistoryKey(workspace), currentKey = promptHistoryKey(workspace);
  const browser = new Map([[legacyKey, JSON.stringify(['旧输入', '更早输入'])]]), disk = new Map<string, string>();
  const calls: string[] = [];
  const readers = { current: (key: string) => { assert.ok(acceptsNativeKey(key)); calls.push(key); return disk.get(key) ?? null; },
    legacy: (key: string) => { assert.equal(key, legacyKey); return browser.get(key) ?? null; } };
  const first = readPromptHistory(workspace, readers);
  assert.deepEqual(first, ['旧输入', '更早输入']);
  const next = addPromptHistory(first, '新输入');
  disk.set(currentKey, JSON.stringify(next));
  assert.deepEqual(readPromptHistory(workspace, { ...readers, legacy: () => { throw Error('新值存在时不应读取旧副本'); } }), next);
  assert.equal(browser.get(legacyKey), JSON.stringify(['旧输入', '更早输入']));
  assert.notEqual(currentKey, promptHistoryKey('D:/另一个项目'));assert.ok(calls.every(acceptsNativeKey));
});

test('空值、损坏内容和读取异常不覆盖或删除原记录', () => {
  const invalid = '{broken-json', data = new Map([[promptHistoryKey(''), invalid]]);
  assert.deepEqual(readPromptHistory('', { current: key => data.get(key) ?? null, legacy: () => null }), []);
  assert.equal(data.get(promptHistoryKey('')), invalid);
  assert.deepEqual(readPromptHistory('', { current: () => null, legacy: () => null }), []);
  assert.deepEqual(readPromptHistory('', { current: () => { throw Error('合成读取失败'); }, legacy: () => null }), []);
  assert.deepEqual(readPromptHistory('', { current: () => null, legacy: () => '{broken-legacy' }), []);
});
