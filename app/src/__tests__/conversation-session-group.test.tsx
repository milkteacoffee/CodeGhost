import './ssr-css-loader';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ConversationSessionGroup } from '../components/ConversationSessionGroup';

const storage = new Map<string, string>();
let denied = false;
Object.assign(globalThis, { localStorage: {
  getItem: (key: string) => { if (denied) throw new Error('合成存储拒绝'); return storage.get(key) ?? null; },
} });
const render = (kind: 'ordinary' | 'project' | 'archived', count = 2, query = '') => renderToStaticMarkup(createElement(ConversationSessionGroup,
  { kind, count, query, onCreate: () => undefined }, createElement('span', null, '合成会话')));

test('普通和项目使用不同语义图标，默认展开，按钮关联内容且不新增解释文字', () => {
  storage.clear();
  for (const [kind, label, icon] of [['ordinary', '普通对话', 'lucide-message-square'], ['project', '项目对话', 'lucide-folder']] as const) {
    const html = render(kind);
    assert.match(html, new RegExp(`aria-label="收起${label}"`));
    assert.match(html, /aria-expanded="true"/);
    assert.match(html, new RegExp(icon));
    assert.match(html, /stroke-width="1.5"/);
    const contentId = html.match(/aria-controls="([^"]+)"/)![1];
    assert.ok(html.includes(`id="${contentId}"`));
    assert.ok(!html.includes('hidden=""'));
    assert.equal((html.match(/<button /g) || []).length, 2);
    const createButton = html.match(/<button[^>]*class="icon-btn conversation-group-create"[^>]*>([^]*?)<\/button>/)![0];
    assert.ok(createButton.includes('lucide-plus'));
    assert.ok(!createButton.includes('aria-expanded'));
    const toggleButton = html.match(/<button[^>]*class="conversation-group-heading"[^>]*>([^]*?)<\/button>/)![0];
    assert.ok(toggleButton.includes('lucide-chevron-down'));
    assert.ok(toggleButton.includes('conversation-group-label'));
    assert.ok(toggleButton.includes(label));
    assert.ok(toggleButton.includes('conversation-group-count'));
    assert.match(html, new RegExp(`aria-label="${kind === 'ordinary' ? '新建对话' : '新建项目对话'}"`));
    assert.doesNotMatch(html, /<button[^>]*>[^]*?<button[^>]*>[^]*?<\/button>[^]*?<\/button>/);
  }
});

test('两组分别恢复本地折叠偏好，零数量和大数量不影响标题操作', () => {
  storage.clear();
  storage.set('codeghost.sidebar-group.ordinary.collapsed.v1', 'true');
  assert.match(render('ordinary', 0), /aria-expanded="false"/);
  assert.match(render('ordinary', 0), /hidden=""/);
  assert.match(render('ordinary', 0), /conversation-group-count">0</);
  assert.match(render('project', 200), /aria-expanded="true"/);
  assert.match(render('project', 200), /conversation-group-count">200</);
  storage.set('codeghost.sidebar-group.project.collapsed.v1', 'true');
  assert.match(render('project'), /aria-expanded="false"/);
});

test('搜索临时展开被折叠组而不覆盖保存值，损坏偏好和读取异常不阻塞界面', () => {
  storage.clear();
  const key = 'codeghost.sidebar-group.project.collapsed.v1';
  storage.set(key, 'true');
  assert.match(render('project', 1, '查找'), /aria-expanded="true"/);
  assert.equal(storage.get(key), 'true');
  for (const invalid of ['invalid', 'null', '{}', 'false']) {
    storage.set(key, invalid);
    assert.match(render('project'), /aria-expanded="true"/);
  }
  denied = true;
  try { assert.match(render('project'), /aria-expanded="true"/); } finally { denied = false; }
});

test('数量常驻标题内，新建是独立按钮，辅助动作尊重减少动态效果且键盘可达', () => {
  const html = render('ordinary', 200);
  assert.ok(html.includes('group/session-header'));
  assert.ok(html.includes('group-focus-within/session-header:opacity-100'));
  assert.equal((html.match(/motion-reduce:transition-none/g) ?? []).length, 1);
  assert.doesNotMatch(html, /conversation-group-add/);
  assert.doesNotMatch(html, /tabindex="-1"/);
});

test('归档分组默认折叠，搜索不擅自展开，统一入口下分组不再重复新建', () => {
  storage.clear();
  for (const query of ['', '查找']) {
    const html = renderToStaticMarkup(createElement(ConversationSessionGroup, { kind: 'archived', count: 3, query }, '合成归档'));
    assert.match(html, /aria-label="展开已归档历史对话"/);
    assert.match(html, /aria-expanded="false"/);
    assert.match(html, /hidden=""/);
    assert.match(html, /lucide-archive/);
    assert.equal((html.match(/<button /g) || []).length, 1);
    assert.doesNotMatch(html, /conversation-group-create/);
  }
  const html = renderToStaticMarkup(createElement(ConversationSessionGroup, {
    kind: 'archived', count: 3, query: '', expanded: true, onExpandedChange: () => {},
  }, '合成归档'));
  assert.match(html, /aria-expanded="true"/);
  assert.doesNotMatch(html, /hidden=""/);
});
