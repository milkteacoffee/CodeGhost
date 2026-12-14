import assert from 'node:assert/strict';
import { getModelPreferenceRules, preferredModelIds } from '../api/pasteConfig/modelPreferences';

const catalog = [
  { id: 'gpt-5' },
  { id: 'gpt-5-codex' },
  { id: 'gpt-5-codex-preview' },
  { id: 'gpt-5-nano' },
  { id: 'gpt-5-mini' },
  { id: 'gemini-2.5-pro' },
  { id: 'gemini-2.5-flash' },
  { id: 'qwen3.7-plus' },
  { id: 'qwen3-coder' },
];

assert.deepEqual(preferredModelIds(catalog, getModelPreferenceRules('openai').codingPrefer), [
  'gpt-5-codex', 'gpt-5-codex-preview', 'gpt-5',
]);
assert.deepEqual(preferredModelIds(catalog, getModelPreferenceRules('openai').economyPrefer), [
  'gpt-5-mini', 'gpt-5-nano',
]);
assert.deepEqual(preferredModelIds(catalog, getModelPreferenceRules('openrouter').economyPrefer), [
  'gpt-5-nano', 'gemini-2.5-flash', 'gpt-5-mini',
]);
assert.deepEqual(preferredModelIds(catalog, getModelPreferenceRules('qwen').codingPrefer), [
  'qwen3-coder', 'qwen3.7-plus',
]);
assert.deepEqual(preferredModelIds(catalog, getModelPreferenceRules('gemini').codingPrefer), [
  'gemini-2.5-pro',
]);
assert.deepEqual(preferredModelIds(catalog, getModelPreferenceRules('gemini').economyPrefer), [
  'gemini-2.5-flash',
]);
assert.deepEqual(preferredModelIds(catalog, getModelPreferenceRules('anthropic').codingPrefer), []);
assert.ok(getModelPreferenceRules('openrouter').codingPrefer?.some(rule => rule.test('anthropic/claude-sonnet-4.5')));
assert.ok(getModelPreferenceRules('siliconflow').codingPrefer?.some(rule => rule.test('Qwen/Qwen3-Coder')));
assert.deepEqual(
  { codingPrefer: getModelPreferenceRules('oneapi-custom-gateway').codingPrefer, economyPrefer: getModelPreferenceRules('oneapi-custom-gateway').economyPrefer },
  { codingPrefer: getModelPreferenceRules('oneapi').codingPrefer, economyPrefer: getModelPreferenceRules('oneapi').economyPrefer },
);
assert.deepEqual(getModelPreferenceRules('unknown-provider'), { codingPrefer: [], economyPrefer: [] });
assert.deepEqual(preferredModelIds(catalog, [/no-match/i]), []);

const statefulRule = /codex/gi;
assert.deepEqual(preferredModelIds([{ id: 'gpt-5-codex' }, { id: 'gpt-5-codex-next' }], [statefulRule]), [
  'gpt-5-codex', 'gpt-5-codex-next',
], 'stateful regex flags cannot make catalog matching skip entries');

console.log('PASS paste model preferences: provider-specific ordered catalog matching, relay profiles and unknown providers');
