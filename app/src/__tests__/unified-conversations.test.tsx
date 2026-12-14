import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { WorkspaceNavigation } from '../components/WorkspaceNavigation';
import type { Session } from '../data/types';

Object.assign(globalThis, { React });
const disk = new Map<string, string>();
let failWrites = false;
Object.assign(globalThis, { localStorage: {
  getItem: (key: string) => disk.get(key) ?? null,
  setItem: (key: string, value: string) => { if (failWrites) throw Error('synthetic disk failure'); disk.set(key, value); },
} });
const { initialState, reducer } = await import('../store/store');
const session = (id: string, patch: Partial<Session> = {}): Session => ({
  id, title: id, model: 'fixture', time: '', status: 'done', badge: ['done', '完成'], meta: '',
  workspacePath: `D:/fixture/${id}`, messages: [{ t: 'text', text: `合成正文 ${id}` }], chips: [], files: [], ...patch,
});
const base = () => ({ ...initialState, sessionId: 'current', workspacePath: 'D:/fixture/current', draftWorkspacePath: 'D:/stale',
  sessions: { work: [session('current'), session('other'), session('archived', { archivedAt: '2026-11-25' }), session('running', { status: 'run' })] } });

test('一级导航只保留自动化与技能入口，会话和历史不再重复为菜单', () => {
  const html = renderToStaticMarkup(<WorkspaceNavigation value="sessions" onChange={() => {}} />);
  assert.match(html, /aria-label="自动化"/); assert.doesNotMatch(html, /Agent 技能/);
  assert.doesNotMatch(html, /aria-label="会话"|aria-label="历史"|查看已归档的会话/);
});

test('从自动化或折叠侧栏新建始终回到未选中Hero并展开列表，不改变已有记录', () => {
  for (const sessions of [{ work: [] }, base().sessions]) {
    const before = { ...base(), sessions, sideTab: 'tasks' as const, sidebarCollapsed: true };
    const after = reducer(before, { type: 'START_NEW_SESSION', payload: { kind: 'default' } });
    assert.equal(after.sessionId, ''); assert.equal(after.sideTab, 'sessions'); assert.equal(after.sidebarCollapsed, false);
    assert.equal(after.draftKind, 'default'); assert.equal(after.workspacePath, ''); assert.equal(after.sessions, sessions);
  }
});

test('兼容旧历史导航请求，不选择旧记录、不改变当前草稿或对话', () => {
  for (const sessionId of ['', 'current']) {
    const before = { ...base(), sessionId };
    const after = reducer(before, { type: 'SET', payload: { sideTab: 'history' } });
    assert.equal(after.sideTab, 'sessions'); assert.equal(after.sessionId, sessionId);
    assert.equal(after.sessions, before.sessions); assert.equal(after.draftRevision, before.draftRevision);
    assert.equal(after.draftWorkspacePath, before.draftWorkspacePath);
  }
});

test('导入归档只加入列表，不抢占当前会话或Hero草稿；正常新建消息仍可选中', () => {
  for (const sessionId of ['', 'current']) {
    const before = { ...base(), sessionId };
    const imported = session('imported', { archivedAt: '2026-11-26' });
    const after = reducer(before, { type: 'CREATE_SESSION', payload: imported, select: false });
    assert.equal(after.sessionId, sessionId); assert.equal(after.draftRevision, before.draftRevision);
    assert.equal(after.workspacePath, before.workspacePath); assert.equal(after.sessions.work.at(-1)?.id, 'imported');
    assert.equal(reducer(before, { type: 'CREATE_SESSION', payload: imported }).sessionId, 'imported');
  }
});

test('归档或删除当前记录返回干净Hero，不擅自选择其他历史或运行任务', () => {
  for (const operation of ['archive', 'delete'] as const) {
    const before = base();
    const after = reducer(before, { type: 'MANAGE_SESSIONS', payload: { ids: ['current'], operation } });
    assert.equal(after.sessionId, ''); assert.equal(after.workspacePath, ''); assert.equal(after.draftWorkspacePath, '');
    assert.equal(after.sideTab, 'sessions'); assert.equal(after.draftKind, 'default');
    assert.equal(after.draftRevision, before.draftRevision + 1);
    assert.deepEqual(after.sessions.work.filter(s => s.id !== 'current'), before.sessions.work.filter(s => s.id !== 'current'));
  }
});

test('管理非当前记录保留当前会话和草稿，恢复当前归档仍显示同一条正文', () => {
  const before = base();
  const after = reducer(before, { type: 'MANAGE_SESSIONS', payload: { ids: ['other'], operation: 'archive' } });
  assert.equal(after.sessionId, before.sessionId); assert.equal(after.workspacePath, before.workspacePath);
  assert.equal(after.draftRevision, before.draftRevision); assert.equal(after.draftWorkspacePath, before.draftWorkspacePath);
  const restored = reducer({ ...before, sessionId: 'archived' }, { type: 'MANAGE_SESSIONS', payload: { ids: ['archived'], operation: 'restore' } });
  assert.equal(restored.sessionId, 'archived'); assert.equal(restored.sessions.work[2].archivedAt, undefined);
  assert.deepEqual(restored.sessions.work[2].messages, before.sessions.work[2].messages);
});

test('旧归档动作复用安全管理：运行中整批拒绝，保存失败不丢失会话', () => {
  const before = base();
  assert.equal(reducer(before, { type: 'MANAGE_SESSIONS', payload: { ids: ['other', 'running'], operation: 'delete' } }), before);
  assert.equal(reducer(before, { type: 'ARCHIVE_SESSION', payload: { id: 'running', archived: true } }), before);
  assert.equal(reducer(before, { type: 'ARCHIVE_SESSION', payload: { id: 'current', archived: true } }).sessionId, '');
  failWrites = true;
  try {
    const after = reducer(before, { type: 'ARCHIVE_SESSION', payload: { id: 'current', archived: true } });
    assert.equal(after.sessions, before.sessions); assert.equal(after.sessionId, before.sessionId);
    assert.match(after.toast!, /保存会话变更失败/);
  } finally { failWrites = false; }
});
