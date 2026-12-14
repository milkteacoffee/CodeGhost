import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PERSONALIZATION_LANGUAGES, PERSONALIZATION_DIALECTS, personalizationLanguageInstruction } from '../api/personalizationLanguage';
import { DEFAULT_PERSONALIZATION, checkedPersonalization, withPersonalization } from '../api/personalization';

test('全部语言与方言可以持久化，预览与注入保留表达约束', () => {
  for (const language of PERSONALIZATION_LANGUAGES) {
    for (const dialect of PERSONALIZATION_DIALECTS) {
      const value = { ...DEFAULT_PERSONALIZATION, language: language.id, dialect: dialect.id };
      assert.equal(checkedPersonalization(value).language, language.id);
      assert.equal(checkedPersonalization(value).dialect, dialect.id);
      assert.ok(withPersonalization('固定任务边界', value).includes(personalizationLanguageInstruction(language.id, dialect.id)));
      assert.ok(withPersonalization('固定任务边界', value).endsWith('固定任务边界'));
      assert.ok(language.keywords && dialect.keywords);
    }
  }
  assert.equal(new Set(PERSONALIZATION_LANGUAGES.map(item => item.id)).size, 7);
  assert.equal(new Set(PERSONALIZATION_DIALECTS.map(item => item.id)).size, 8);
});

test('旧方言模式默认白话文时继续生效，显式语言优先；未知输入不能静默保存', () => {
  assert.match(withPersonalization('', { ...DEFAULT_PERSONALIZATION, style: 'dialect', dialect: 'northeast' }), /东北口吻/);
  assert.match(withPersonalization('', { ...DEFAULT_PERSONALIZATION, style: 'dialect', language: 'english' }), /Respond in English/);
  assert.throws(() => checkedPersonalization({ ...DEFAULT_PERSONALIZATION, language: 'unknown' }));
  assert.throws(() => checkedPersonalization({ ...DEFAULT_PERSONALIZATION, dialect: 'unknown' }));
});
