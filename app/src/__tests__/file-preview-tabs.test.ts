import assert from 'node:assert/strict';
import { closePreviewTab, closePreviewTabs, openPreviewTab } from '../api/filePreviewTabs';

const tabs = ['src/App.tsx', 'src/store.tsx', 'src/api/session.ts', 'README.md'];
assert.deepEqual(openPreviewTab(tabs, 'src/App.tsx'), tabs, '重复打开不创建重复标签');
assert.deepEqual(openPreviewTab(tabs, 'new.ts'), [...tabs, 'new.ts']);

assert.deepEqual(closePreviewTab(tabs, 'src/store.tsx', 'src/store.tsx'), {
  paths: ['src/App.tsx', 'src/api/session.ts', 'README.md'], active: 'src/api/session.ts',
}, '关闭当前页优先选右邻');
assert.deepEqual(closePreviewTab(tabs, 'README.md', 'src/App.tsx'), { paths: tabs.slice(1), active: 'README.md' }, '关闭非当前页保留当前页');

assert.deepEqual(closePreviewTabs(tabs, 'src/App.tsx', 'src/api/session.ts', 'others'), {
  paths: ['src/api/session.ts'], active: 'src/api/session.ts', closed: ['src/App.tsx', 'src/store.tsx', 'README.md'],
}, '关闭其他标签保留菜单目标');
assert.deepEqual(closePreviewTabs(tabs, 'README.md', 'src/store.tsx', 'left'), {
  paths: ['src/store.tsx', 'src/api/session.ts', 'README.md'], active: 'README.md', closed: ['src/App.tsx'],
}, '关闭左侧标签保留未关闭的活动页');
assert.deepEqual(closePreviewTabs(tabs, 'README.md', 'src/store.tsx', 'right'), {
  paths: ['src/App.tsx', 'src/store.tsx'], active: 'src/store.tsx', closed: ['src/api/session.ts', 'README.md'],
}, '活动页被关闭时切到菜单目标');
assert.deepEqual(closePreviewTabs(tabs, 'src/App.tsx', 'src/store.tsx', 'all'), {
  paths: [], active: '', closed: tabs,
}, '关闭全部清空活动页');
assert.deepEqual(closePreviewTabs(tabs, 'src/App.tsx', 'missing.ts', 'all'), {
  paths: tabs, active: 'src/App.tsx', closed: [],
}, '过期菜单目标不改变标签');

console.log('PASS preview tab lifecycle: open, close, group close, active fallback, stale target');
