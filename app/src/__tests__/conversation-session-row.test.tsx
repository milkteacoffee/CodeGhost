import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { ConversationSessionRow } from '../components/ConversationSessionRow';
import type { Session } from '../data/types';

const base: Session = { id: 'row', title: '合成会话', model: 'fixture', time: '', status: 'done',
  badge: ['done', '完成'], meta: '合成', chips: [], messages: [], files: [] };

test('会话行保持选中、状态、归档语义且点击委托原管理逻辑', () => {
  for (const archivedAt of [undefined, '2026-11-12']) {
    const calls: unknown[] = [];
    const tree = ConversationSessionRow({ session: { ...base, archivedAt }, active: true, managing: false, selected: false,
      onSelect: id => calls.push(id), onCheck: () => undefined, onManage: (ids, operation) => calls.push([ids, operation]) });
    const html = renderToStaticMarkup(tree);
    assert.match(html, /aria-pressed="true"/);
    assert.match(html, new RegExp(`aria-label="${archivedAt ? '恢复' : '归档'}会话：合成会话"`));
    tree.props.children[1].props.children.props.onClick();
    for (const action of tree.props.children[2].props.children) action.props.children.props.onClick();
    assert.deepEqual(calls, ['row', [['row'], archivedAt ? 'restore' : 'archive'], [['row'], 'delete']]);
  }
});

test('批量选择与警告、运行、失败等指示保留，运行中禁用危险操作', () => {
  for (const status of ['run', 'done', 'pending', 'err'] as const) {
    const checked: unknown[] = [];
    const props = { session: { ...base, status, badge: ['warning', '警告'] as [string, string] }, active: false, managing: true, selected: true,
      onSelect: () => undefined, onCheck: (id: string, value: boolean) => checked.push([id, value]), onManage: () => undefined };
    const tree = ConversationSessionRow(props);
    const html = renderToStaticMarkup(tree);
    assert.match(html, /var\(--warning\)/); assert.match(html, /checked=""/);
    assert.equal(html.includes('disabled=""'), status === 'run');
    for (const value of [false, true]) tree.props.children[0].props.onChange({ target: { checked: value } });
    assert.deepEqual(checked, [['row', false], ['row', true]]);
    const actions = renderToStaticMarkup(ConversationSessionRow({ ...props, managing: false, session: { ...base, status } }));
    assert.equal((actions.match(/ disabled=""/g) || []).length, status === 'run' ? 2 : 0);
  }
});
