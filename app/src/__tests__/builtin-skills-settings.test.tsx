import assert from 'node:assert/strict';
import { test } from 'node:test';
import './ssr-css-loader';
import { createElement, isValidElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { getAgentSettings } from '../api/agentSettings';
const { Switch } = await import('../components/ui/Switch');
const { BuiltinSkillsSettings } = await import('../components/BuiltinSkillsSettings');
Object.assign(globalThis, { React: { createElement } });

function skillSwitches(node: ReactNode): Array<Record<string, unknown>> {
  if (Array.isArray(node)) return node.flatMap(skillSwitches);
  if (!isValidElement<Record<string, unknown>>(node)) return [];
  if (node.type === Switch) return [node.props];
  return skillSwitches(node.props.children as ReactNode);
}

test('设置内嵌十项技能、标准源文和资源查看，无新页面或自动脚本执行', () => {
  const text = renderToStaticMarkup(createElement(BuiltinSkillsSettings, { settings: getAgentSettings(), onChange: () => undefined }));
  assert.match(text, /CodeGhost 内置 Skills/);
  assert.match(text, /启用内置 Skill：阿里编码规范（实践摘要）/);
  assert.equal((text.match(/role="switch"/g) ?? []).length, 10);
  assert.equal((text.match(/aria-checked="true"/g) ?? []).length, 10);
  assert.match(text, /查看 SKILL.md/);
  assert.ok(text.includes('references/format.md'));
  assert.match(text, /按需读取/);
});

test('全局关闭时开关不可操作，但源文仍可查看；逐项关闭不改变其他项', () => {
  const off = renderToStaticMarkup(createElement(BuiltinSkillsSettings, { settings: { ...getAgentSettings(), skillsEnabled: false }, onChange: () => undefined }));
  const controls = off.match(/<button[^>]*role="switch"[^>]*>/g) ?? [];
  assert.equal(controls.length, 10);
  assert.ok(controls.every(control => control.includes('disabled=""')));
  assert.equal((off.match(/aria-checked="false"/g) ?? []).length, 10);
  const one = renderToStaticMarkup(createElement(BuiltinSkillsSettings, { settings: { ...getAgentSettings(), disabledBuiltinSkills: ['codeghost-debug'] }, onChange: () => undefined }));
  assert.equal((one.match(/aria-checked="false"/g) ?? []).length, 1);
  assert.equal((one.match(/aria-checked="true"/g) ?? []).length, 9);
});

test('实际开关回调精确停用与恢复一项，并保留其他停用项', () => {
  const changes: unknown[] = [];
  const settings = { ...getAgentSettings(), disabledBuiltinSkills: ['codeghost-review'] };
  const switches = skillSwitches(BuiltinSkillsSettings({ settings, onChange: patch => changes.push(patch) }));
  const debug = switches.find(props => props['aria-label'] === '启用内置 Skill：缺陷定位与修复')!;
  assert.equal(switches.length, 10);
  (debug.onCheckedChange as (checked: boolean) => void)(false);
  assert.deepEqual(changes.at(-1), { disabledBuiltinSkills: ['codeghost-review', 'codeghost-debug'] });
  const disabled = { ...settings, disabledBuiltinSkills: ['codeghost-review', 'codeghost-debug'] };
  const restored = skillSwitches(BuiltinSkillsSettings({ settings: disabled, onChange: patch => changes.push(patch) }));
  const restoreDebug = restored.find(props => props['aria-label'] === '启用内置 Skill：缺陷定位与修复')!;
  (restoreDebug.onCheckedChange as (checked: boolean) => void)(true);
  assert.deepEqual(changes.at(-1), { disabledBuiltinSkills: ['codeghost-review'] });
});
