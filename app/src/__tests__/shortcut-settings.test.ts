import assert from 'node:assert/strict';

const values = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', { value: {
  getItem: (key: string) => values.get(key) ?? null,
  setItem: (key: string, value: string) => values.set(key, value),
} });
Object.defineProperty(globalThis, 'window', { value: {
  dispatchEvent: () => true,
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
} });
if (!globalThis.CustomEvent) Object.defineProperty(globalThis, 'CustomEvent', { value: class<T> { detail: T; constructor(_name: string, init: { detail: T }) { this.detail = init.detail; } } });

const module = await import('../api/shortcutSettings');

assert.equal(module.getShortcutSettings().palette, 'Ctrl+K', '命令面板默认快捷键正确');
assert.equal(module.getShortcutSettings().new, 'Ctrl+N', '新建会话默认快捷键正确');
assert.equal(module.shortcutFromKeyboardEvent({ key: 'm', ctrlKey: true, altKey: true, shiftKey: false, metaKey: false } as KeyboardEvent), 'Ctrl+Alt+M', '键盘事件转换为稳定组合键');
assert.equal(module.shortcutFromKeyboardEvent({ key: 'm', ctrlKey: false, altKey: false, shiftKey: true, metaKey: false } as KeyboardEvent), null, '拒绝只有 Shift 的组合');

const configured = module.setShortcut('models', 'Ctrl+Alt+M');
assert.equal(configured.models, 'Ctrl+Alt+M', '自定义快捷键持久化');
assert.throws(() => module.setShortcut('history', 'Ctrl+Alt+M'), /已用于/, '拒绝命令间快捷键冲突');
assert.throws(() => module.setShortcut('history', 'Ctrl+C'), /保留快捷键/, '拒绝覆盖复制等系统快捷键');
for (const key of ['Ctrl+Shift+V', 'Ctrl+Shift+Z', 'Alt+Up', 'Alt+Down', 'Meta+X', 'Shift+Meta+Z']) {
  assert.throws(() => module.setShortcut('history', key), /保留快捷键/, '拒绝覆盖编辑快捷键 ' + key);
}
assert.equal(module.setShortcut('new', '').new, '', '允许清除非必要快捷键');
assert.deepEqual(module.resetShortcutSettings(), module.DEFAULT_SHORTCUTS, '可恢复全部默认快捷键');

values.set('codeghost.shortcuts.v1', JSON.stringify({ palette: 'Ctrl+A', new: 'Ctrl+K' }));
const sanitized = module.getShortcutSettings();
assert.equal(sanitized.palette, 'Ctrl+K', '损坏或受保护配置回退到安全默认值');
assert.equal(sanitized.new, 'Ctrl+N', '读取时把冲突配置恢复为安全默认值');

console.log('shortcut settings smoke: passed');
