import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { canRestoreDialogFocus } from '../lib/dialogRestore';

const parentDialog = Symbol('parent');
const replacementDialog = Symbol('replacement');
assert.equal(canRestoreDialogFocus(true, undefined, undefined, true), true, '最后一个弹窗关闭后恢复页面焦点');
assert.equal(canRestoreDialogFocus(true, parentDialog, parentDialog, true), true, '嵌套弹窗关闭后恢复父弹窗焦点');
assert.equal(canRestoreDialogFocus(true, undefined, replacementDialog, true), false, '加载窗口不得抢走正式窗口焦点');
assert.equal(canRestoreDialogFocus(true, parentDialog, replacementDialog, true), false, '新顶层弹窗优先');
assert.equal(canRestoreDialogFocus(false, parentDialog, parentDialog, true), false, '后台弹窗卸载不能恢复焦点');
assert.equal(canRestoreDialogFocus(true, undefined, undefined, false), false, '延迟期间移除的节点不能恢复焦点');
import { keyboardPanelWidth, normalizePanelWidth } from '../lib/panelWidth';

assert.equal(keyboardPanelWidth('left', 220, 'ArrowRight'), 230);
assert.equal(keyboardPanelWidth('right', 380, 'ArrowRight'), 370);
assert.equal(keyboardPanelWidth('left', 180, 'ArrowLeft'), 180);
assert.equal(keyboardPanelWidth('right', 520, 'ArrowLeft'), 520);
assert.equal(keyboardPanelWidth('left', 220, 'Home'), 180);
assert.equal(keyboardPanelWidth('right', 380, 'End'), 520);
assert.equal(keyboardPanelWidth('left', 220, 'Tab'), null);
assert.equal(normalizePanelWidth('left', Infinity), 248);
assert.equal(normalizePanelWidth('right', -1), 320);
assert.equal(normalizePanelWidth('right', 380), 380, '保留用户已保存的自定义宽度');
assert.equal(normalizePanelWidth('left', 9000), 420);

const hook = fs.readFileSync(path.resolve('src/components/useDialogFocus.ts'), 'utf8');
const app = fs.readFileSync(path.resolve('src/App.tsx'), 'utf8');
const settings = fs.readFileSync(path.resolve('src/components/Modals.tsx'), 'utf8');
const models = fs.readFileSync(path.resolve('src/components/ModalModels.tsx'), 'utf8');
const settingsFrame = fs.readFileSync(path.resolve('src/components/SettingsWorkspaceFrame.tsx'), 'utf8');
const approval = fs.readFileSync(path.resolve('src/components/ModalApproval.tsx'), 'utf8');
const chat = fs.readFileSync(path.resolve('src/components/Chat.tsx'), 'utf8');
const palette = fs.readFileSync(path.resolve('src/components/CommandPalette.tsx'), 'utf8');
const css = fs.readFileSync(path.resolve('src/design.css'), 'utf8');

assert(hook.includes("event.key !== 'Tab'") && hook.includes('dialogStack.at(-1)') && hook.includes('previous?.isConnected'), '共享焦点管理包含嵌套栈、Tab 循环与焦点恢复');
assert(hook.includes("event.key === 'Escape'") && hook.includes('dismissRef.current()'), '共享焦点管理支持 Esc 关闭最上层弹窗');
assert(hook.includes("querySelector<HTMLElement>('[data-dialog-initial]')") && approval.includes('data-dialog-initial'), '高风险审批默认聚焦明确的允许按钮');
for (const [name, source] of [['全屏设置', settingsFrame], ['上下文', settings], ['审批', approval], ['Worktree', chat], ['命令面板', palette]] as const) {
  assert(source.includes('useDialogFocus'), `${name}接入共享焦点管理`);
  assert(source.includes('aria-modal="true"'), `${name}声明模态语义`);
}
assert(settings.includes('<SettingsWorkspaceFrame') && settings.includes('<ModalModels advanced='), '模型配置嵌入共享设置壳');
assert(models.includes('onBeforeLeave') && settings.includes('modelLeaveGuard.current()'), '嵌入模型设置仍保留未保存草稿离开检查');
assert(app.includes('className="skip-link"') && app.includes("href={automation ? '#automation-title' : '#chatInput'}"), '键盘入口按当前工作台跳到自动化或任务输入框');
assert(css.includes('prefers-reduced-motion: reduce') && css.includes('transition-duration: .01ms'), '减少动态效果覆盖全界面动画与过渡');
assert(['input:focus-visible', 'textarea:focus-visible', 'select:focus-visible', 'a[href]:focus-visible'].every(value => css.includes(value)), '焦点可见样式覆盖表单与链接');

console.log('dialog accessibility smoke: passed');
