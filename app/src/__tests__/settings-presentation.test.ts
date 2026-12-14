import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { registerHooks } from 'node:module';

const react = await import('react');
(globalThis as any).React = react;
const hook = registerHooks({ load(url, context, nextLoad) {
  return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : nextLoad(url, context);
} });
const { renderToStaticMarkup } = await import('react-dom/server');
const { SettingsNavigation, SETTINGS_SECTIONS, SETTINGS_NAV_GROUPS, settingsNavigationTab } = await import('../components/SettingsNavigation');
const { SettingTip, TipText } = await import('../components/Tooltip');
const { I } = await import('../components/Icons');
hook.deregister();

for (const selected of ['general', 'language', 'mcp', 'shortcuts'] as const) {
  const markup = renderToStaticMarkup(react.createElement(SettingsNavigation, {
    selected, onSelect() {},
  }));
  const ids: readonly string[] = SETTINGS_NAV_GROUPS.flatMap(group => [...group.ids]);
  const expected = SETTINGS_SECTIONS.filter(section => ids.includes(section.id));
  assert.equal((markup.match(/role="tab"/g) || []).length, expected.length);
  assert.equal((markup.match(/aria-selected="true"/g) || []).length, 1);
  assert.equal((markup.match(/tabindex="0"/g) || []).length, 1);
  assert.doesNotMatch(markup, /高级功能|settings-advanced-control/);
  assert.ok(markup.includes(`id="settings-tab-${settingsNavigationTab(selected)}" aria-controls="settings-panel" aria-selected="true"`));
  for (const section of expected) {
    assert.ok(markup.includes('id="settings-tab-' + section.id + '"'));
    const button = markup.match(new RegExp(`<button[^>]*id="settings-tab-${section.id}"[\\s\\S]*?<\\/button>`))?.[0];
    assert.ok(button?.includes('<svg') && button.includes('aria-hidden="true"'), section.id);
    assert.ok(markup.includes('aria-controls="settings-panel"'));
  }
}

for (const Component of [SettingTip, TipText]) {
  const markup = renderToStaticMarkup(react.createElement(Component, {
    label: '配置说明', description: '按需查看，不发送请求。', children: react.createElement('span', null, '配置说明'),
  }));
  assert.match(markup, /<svg/);
  assert.match(markup, /aria-hidden="true"/);
  assert.match(markup, /tabindex="0"/);
  assert.doesNotMatch(markup, />i</);
}

const sprite = renderToStaticMarkup(react.createElement(I, { name: 'i-info' }));
assert.doesNotMatch(sprite, /|\{\/\*/);
assert.match(sprite, /<svg[^>]*aria-hidden="true"/);
const design = readFileSync('src/design.css', 'utf8');
assert.doesNotMatch(design, /content:\s*['"]i['"]/);
assert.doesNotMatch(design, /\.settings-tabs\s*\{[^}]*flex-wrap:\s*wrap/);
for (const file of readdirSync('src/components').filter(name => name.endsWith('.tsx'))) {
  const source = readFileSync('src/components/' + file, 'utf8');
  assert.doesNotMatch(source, / i<\/TipText>/, file + ' 不再把字母 i 当图标');
}
console.log('PASS: grouped settings, accessible tabs and shared SVG help markers');
