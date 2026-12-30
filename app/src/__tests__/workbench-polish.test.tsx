import './ssr-css-loader';
import React from 'react';
import test from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { FileIcon, fileIconKind } from '../components/FileIcon';
import { LocalFileTree } from '../components/LocalFileTree';
import { DESKTOP_EXECUTION_OPTIONS, IDE_EXECUTION_OPTIONS, ExecutionModeMenu } from '../components/ExecutionModeMenu';
import { ComposerModelButton, ComposerSendButton } from '../components/ComposerButtons';
import { checkedEnhancementTemplate, DEFAULT_ENHANCEMENT_TEMPLATE, enhancePromptDraft } from '../api/promptEnhancement';
import { promptEnhancementSettings, readPromptEnhancementSettings, savePromptEnhancementSettings } from '../api/promptEnhancementSettings';
import { persistentStorage } from '../api/persistentKv';
import { displayLocalPath, appendLocalFileReference } from '../api/localFileBrowser';
import { ideConfigurationSyncRevision } from '../api/ideSync';
Object.assign(globalThis, { React });

test('文件类型区分形状和颜色，兼容大小写、点文件和未知名称', () => {
  const examples = { 'Main.TS': 'typescript', 'app.tsx': 'react', 'index.jsx': 'react', 'index.mjs': 'javascript',
    'main.py': 'python', 'data.json': 'config', 'README.md': 'text', 'index.html': 'html', 'style.scss': 'css',
    'a.png': 'image', '.gitignore': 'git', '.gitattributes': 'git', '.env.local': 'settings', 'deps.lock': 'settings',
    'settings.conf': 'settings', 'settings.toml': 'config', 'main.rs': 'rust', 'main.cpp': 'code',
    'LICENSE': 'text', 'unknown.custom': 'file', '': 'file' };
  for (const [filename, kind] of Object.entries(examples)) {
    assert.equal(fileIconKind(filename), kind);
    assert.match(renderToStaticMarkup(<FileIcon filename={filename} />), new RegExp('data-file-type="' + kind + '"'));
  }
  const folder = renderToStaticMarkup(<FileIcon filename="src" isFolder />);
  const opened = renderToStaticMarkup(<FileIcon filename="src" isFolder expanded />);
  assert.notEqual(folder, opened); assert.match(opened, /data-file-type="folder"/);
});

test('未展开目录不渲染缓存的深层内容，树项保留可访问名称与操作', () => {
  const directory = { path: '', omitted: false, entries: [{ name: 'src', path: 'src', directory: true }] };
  const cache = { src: { path: 'src', omitted: false, entries: [{ name: 'main.ts', path: 'src/main.ts', directory: false }] } };
  const props = { directory, cache, selected: 'src/main.ts', root: 'D:/fixture', disabled: false,
    onOpen: () => assert.fail('渲染不能读取'), onMenu: () => assert.fail('渲染不能触发菜单') };
  assert.doesNotMatch(renderToStaticMarkup(<LocalFileTree {...props} expanded={new Set()} />), /main.ts/);
  const html = renderToStaticMarkup(<LocalFileTree {...props} expanded={new Set(['src'])} />);
  assert.match(html, /main.ts/); assert.match(html, /引用路径 main.ts/); assert.match(html, /aria-selected="true"/);
  assert.match(html, /aria-keyshortcuts="Shift\+F10 ContextMenu"/);
  assert.match(html, /aria-label="main.ts"/);
});

test('路径只清理展示前缀，引用完整保留空格引号和原草稿', () => {
  assert.equal(displayLocalPath('\\\\?\\D:\\fixture\\main.ts'), 'D:\\fixture\\main.ts');
  assert.equal(displayLocalPath('\\\\?\\UNC\\host\\share'), '\\\\host\\share');
  assert.equal(displayLocalPath('D:/fixture'), 'D:/fixture');
  const value = appendLocalFileReference('已有草稿', 'D:/fixture/a "name".ts');
  assert.ok(value.startsWith('已有草稿\n')); assert.ok(value.includes('\\"name\\"'));
  assert.equal(appendLocalFileReference('', 'D:/fixture'), '"D:/fixture"\n');
  assert.equal(appendLocalFileReference('line\n', 'D:/fixture'), 'line\n\n"D:/fixture"\n', '引用分隔行不能消耗用户原有换行');
});

test('共享执行方式保留真实语义，不将旧安全模式静默扩大权限', () => {
  assert.deepEqual(DESKTOP_EXECUTION_OPTIONS.map(item => item.name), ['边问边审', '先出计划', '放手去做', '许愿模式']);
  assert.deepEqual(IDE_EXECUTION_OPTIONS.map(item => item.name), ['先出计划', '边问边审', '放手去做']);
  assert.equal(DESKTOP_EXECUTION_OPTIONS[3].id, 'wish');
  assert.equal(IDE_EXECUTION_OPTIONS[1].id, 'confirm-changes');
  assert.equal(IDE_EXECUTION_OPTIONS[2].id, 'fullauto'); assert.notEqual(IDE_EXECUTION_OPTIONS[2].disabled, true);
  assert.equal(IDE_EXECUTION_OPTIONS[2].desc, DESKTOP_EXECUTION_OPTIONS[2].desc);
  const html = renderToStaticMarkup(<ExecutionModeMenu ide value="safe" onChange={() => assert.fail('不得自动更改权限')} />);
  assert.match(html, /安全自动/); assert.match(html, /cg-execution-trigger/);
  const legacy = renderToStaticMarkup(<ExecutionModeMenu value="legacy-mode" onChange={() => undefined} />);
  assert.match(legacy, /执行方式：legacy-mode/); assert.match(legacy, /legacy-mode/);
});

test('双端共享模型与发送按钮的真实结构与停止状态', () => {
  const model = renderToStaticMarkup(<ComposerModelButton model="fixture" label="合成模型 · 高" />);
  assert.match(model, /cg-model-trigger/); assert.match(model, /合成模型 · 高/);
  assert.match(renderToStaticMarkup(<ComposerSendButton />), /send-action/);
  assert.match(renderToStaticMarkup(<ComposerSendButton stopping disabled />), /stop-action/);
});

test('本地模板替换保留全部原文，不将输入内的占位符递归执行', () => {
  assert.equal(enhancePromptDraft('test {{prompt}}', '目标：{{prompt}}'), '目标：test {{prompt}}');
  assert.equal(checkedEnhancementTemplate('{{prompt}}'), '{{prompt}}');
  for (const value of [undefined, null, '', '丢弃原文', '{{prompt}}\0', '{{prompt}}' + 'x'.repeat(6000)]) {
    assert.throws(() => checkedEnhancementTemplate(value), /模板须包含/);
  }
  assert.equal(promptEnhancementSettings({}).template, DEFAULT_ENHANCEMENT_TEMPLATE);
  assert.throws(() => promptEnhancementSettings({ promptEnhancement: null }), /模板须包含/);
});

test('模板保存合并最新偏好，双端探针感知变化并拒绝过期覆盖', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const memory = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => memory.get(key) ?? null, setItem: (key: string, value: string) => memory.set(key, value),
    removeItem: (key: string) => memory.delete(key),
  } });
  const key = 'codeghost.prefs.v1'; const before = persistentStorage.getItem(key);
  try {
    persistentStorage.setItem(key, JSON.stringify({ model: 'fixture', unrelated: { retained: true } }));
    const original = await readPromptEnhancementSettings();
    const revision = ideConfigurationSyncRevision(null, persistentStorage.getItem(key));
    await savePromptEnhancementSettings({ template: '定制：{{prompt}}' }, original.template);
    assert.equal((await readPromptEnhancementSettings()).template, '定制：{{prompt}}');
    assert.deepEqual(JSON.parse(persistentStorage.getItem(key)!).unrelated, { retained: true });
    assert.notEqual(ideConfigurationSyncRevision(null, persistentStorage.getItem(key)), revision);
    await assert.rejects(savePromptEnhancementSettings({ template: '旧窗口：{{prompt}}' }, original.template), /另一端修改/);
    persistentStorage.setItem(key, '[]');
    await assert.rejects(savePromptEnhancementSettings({ template: '{{prompt}}' }, original.template), /偏好格式/);
  } finally {
    if (before === null) persistentStorage.removeItem(key); else persistentStorage.setItem(key, before);
    if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
    else delete (globalThis as { localStorage?: unknown }).localStorage;
  }
});
