import './ssr-css-loader';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { addPromptHistory, legacyPromptHistoryKey, matchPromptHistory, navigatePromptHistory, normalizePromptHistory, promptHistoryKey } from '../api/promptHistory';
import { compactUsageNumber } from '../api/usagePresentation';
import { componentStatusBadge, localComponentGroup } from '../api/localComponentPresentation';
const { SettingsNavigation, SETTINGS_NAV_GROUPS, settingsNavigationTab } = await import('../components/SettingsNavigation');

test('本地历史最新优先、去重、仅保留50项，不更改正文内部换行', () => {
  const previous = Array.from({ length: 55 }, (_, i) => '任务' + i);
  const next = addPromptHistory(previous, ' 任务3 ');
  assert.equal(next.length, 50); assert.equal(next[0], '任务3');
  assert.equal(next.filter(item => item === '任务3').length, 1);
  assert.deepEqual(addPromptHistory([], ' A\n  B '), ['A\n  B']);
  assert.deepEqual(normalizePromptHistory([null, 2, {}, ' ', 'A', 'A']), ['A']);
  for (const value of [null, {}, '[]', 10]) assert.deepEqual(normalizePromptHistory(value), []);
});

test('输入前缀最多匹配5项，空输入及相同全文不弹出，项目隔离', () => {
  const entries = ['继续修复', '继续验证', '继续开发', '继续检查', '继续提交', '继续测试', '其他'];
  assert.equal(matchPromptHistory(entries, '继').length, 5);
  assert.deepEqual(matchPromptHistory(entries, ''), []);
  assert.deepEqual(matchPromptHistory(entries, '继续修复'), []);
  assert.deepEqual(matchPromptHistory(['Build UI'], 'build'), ['Build UI']);
  assert.equal(promptHistoryKey('D:\\Project\\'), promptHistoryKey('d:/project'));
  assert.notEqual(promptHistoryKey('D:/one'), promptHistoryKey('D:/two'));
  assert.notEqual(promptHistoryKey('/repo/Project'), promptHistoryKey('/repo/project'));
  assert.ok(promptHistoryKey('').endsWith('general'));
  for (const workspace of ['', 'D:/项目/含 空格%#/:', 'D:/' + 'long/'.repeat(100), '//server/share/项目']) {
    const key = promptHistoryKey(workspace);
    assert.match(key, /^codeghost\.[A-Za-z0-9._-]+$/);
    assert.ok(key.length <= 160);
    assert.ok(('codeghost.kv-migrated.' + key.slice('codeghost.'.length)).length <= 160);
    assert.ok(!key.includes(workspace) || !workspace);
  }
  assert.equal(legacyPromptHistoryKey('D:\\Project\\'), 'codeghost.prompt-history.v1:d%3A%2Fproject');
});

test('历史导航保留草稿，不抢占选区、多行编辑或边界按键', () => {
  const input = { history: ['最新', '较早'], cursor: { index: -1, draft: '' }, draft: '草稿',
    key: 'ArrowUp', selectionStart: 2, selectionEnd: 2 };
  const first = navigatePromptHistory(input)!;
  assert.equal(first.value, '最新'); assert.equal(first.cursor.draft, '草稿');
  const back = navigatePromptHistory({ ...input, draft: first.value, cursor: first.cursor, key: 'ArrowDown' })!;
  assert.equal(back.value, '草稿');
  const last = navigatePromptHistory({ ...input, cursor: first.cursor })!;
  assert.equal(last.value, '较早');
  for (const change of [{ key: 'Enter' }, { history: [] }, { selectionStart: 0 }, { key: 'ArrowDown' },
    { cursor: last.cursor }, { draft: '一\n二', selectionStart: 3, selectionEnd: 3 }]) {
    assert.equal(navigatePromptHistory({ ...input, ...change }), undefined);
  }
  assert.equal(navigatePromptHistory({ ...input, key: 'ArrowDown', cursor: first.cursor,
    draft: '一\n二', selectionStart: 0, selectionEnd: 0 }), undefined);
});

test('用量缩写有界，零、小数、负值和非有限值不造成溢出或假零', () => {
  for (const [value, expected] of [[0, '0'], [9999, '9,999'], [10000, '10K'], [615789462, '615.8M'],
    [1200000000, '1.2B'], [2e12, '2T'], [-1200000, '-1.2M']] as const) {
    assert.equal(compactUsageNumber(value), expected);
  }
  assert.equal(compactUsageNumber(NaN), '—'); assert.equal(compactUsageNumber(Infinity), '—');
});

test('设置四组入口没有重复，进阶功能沿用开发者或技能分类', () => {
  assert.deepEqual(SETTINGS_NAV_GROUPS.map(group => group.label), ['基础设置', 'Agent 能力', '数据与统计', '帮助']);
  assert.equal(new Set(SETTINGS_NAV_GROUPS.flatMap(group => [...group.ids])).size, 17);
  const html = renderToStaticMarkup(createElement(SettingsNavigation, { selected: 'shortcuts', onSelect: () => {} }));
  assert.equal((html.match(/role="tab"/g) ?? []).length, 17);
  assert.match(html, /id="settings-tab-appearance"/); assert.match(html, /id="settings-tab-skills"/);
  assert.match(html, /id="settings-tab-developer"[^>]*aria-selected="true"/);
  assert.doesNotMatch(html, /高级功能|id="settings-tab-(?:shortcuts|language|mcp)"/);
  for (const tab of ['language', 'shortcuts'] as const) assert.equal(settingsNavigationTab(tab), 'developer');
  assert.equal(settingsNavigationTab('mcp'), 'skills');
  assert.equal(settingsNavigationTab('generation'), 'models'); assert.equal(settingsNavigationTab('usage'), 'usage');
});

test('本机组件分组不把发现、停用、忽略和SDK未验收误标成已验证', () => {
  for (const name of ['Node.js', 'npm', 'pnpm', 'TypeScript / JavaScript']) assert.equal(localComponentGroup({ id: name, name }), 'frontend');
  for (const name of ['Python', 'Java', 'Cargo', '.NET', 'Go']) assert.equal(localComponentGroup({ id: name, name }), 'backend');
  assert.equal(localComponentGroup({ id: 'git', name: 'Git' }), 'tools');
  assert.deepEqual(componentStatusBadge('已接入命令解析 · 使用时验证'), { label: '已接入', available: true });
  assert.deepEqual(componentStatusBadge('已自动配置 · 按需启动验证'), { label: '已配置', available: true });
  assert.deepEqual(componentStatusBadge('已配置 · 用户已停用'), { label: '已停用', available: false });
  assert.equal(componentStatusBadge('未发现 · 不自动安装').available, false);
  assert.equal(componentStatusBadge('已忽略自动配置').available, false);
});

test('历史只在接受用户输入后写入，IME、草稿恢复和显式补全接入真实输入区', () => {
  const source = readFileSync(new URL('../components/Chat.tsx', import.meta.url), 'utf8');
  const accepted = source.indexOf("message: { t: 'user', text: displayText");
  const remember = source.indexOf('promptHistory.remember(text, executionWorkspacePath)');
  assert.ok(accepted > 0 && remember > accepted);
  assert.equal(source.split('promptHistory.remember(text, executionWorkspacePath)').length, 2);
  assert.ok(source.includes('promptHistory.handleKey(e, draft, replaceHistoryPrompt)'));
  assert.ok(source.includes('onCompositionStart={() => promptHistory.setComposing(true)}'));
  assert.ok(source.includes('onCompositionEnd={() => promptHistory.setComposing(false)}'));
  const hook = readFileSync(new URL('../components/usePromptHistory.ts', import.meta.url), 'utf8');
  assert.match(hook, /event\.nativeEvent\.isComposing/); assert.match(hook, /navigatePromptHistory/);
  assert.doesNotMatch(hook, /fetch\(|invoke\(|console\./);
});
