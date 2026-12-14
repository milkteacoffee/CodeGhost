import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToReadableStream, renderToStaticMarkup } from 'react-dom/server';
import type { Session } from '../data/types';
import type { AppState } from '../store/store';
import { resolveWorkspacePath } from '../api/workspacePreferences';

const KEY = 'codeghost.sessions';
const PREFS = 'codeghost.prefs.v1';
const REGISTRY = 'codeghost.process-registry.v1';
const LEGACY_ACTIVE = 'codeghost.active-sessions.v1';
const scenario = process.argv[2] ?? 'browser';
const local = new Map<string, string>();
const disk = new Map<string, string>();
const localReads: string[] = [];
const writes: string[] = [];
const nativeWrites: string[] = [];
Object.assign(globalThis, {
  localStorage: {
    getItem: (key: string) => { localReads.push(key); return local.get(key) ?? null; },
    setItem: (key: string, value: string) => { writes.push(key); local.set(key, value); },
    removeItem: (key: string) => { writes.push(key); local.delete(key); },
  },
  fetch: async () => { throw new Error('Startup regression must not use the network'); },
});
const session = (id: string, patch: Partial<Session> = {}): Session => ({
  id, title: id, model: 'fixture', time: '', status: 'done', badge: ['done', '完成'], meta: '',
  messages: [{ t: 'user', text: `saved message for ${id}` }], files: [], chips: [],
  workspacePath: `D:/fixture/${id}`, ...patch,
});
const prefs = JSON.stringify({ defaultWorkspacePath: 'D:/fixture/default', recentWorkspacePaths: ['D:/fixture/recent'], thinking: false });
let releaseSessions!: () => void;
let releaseHydration!: () => void;
const sessionsReady = new Promise<void>(resolve => { releaseSessions = resolve; });
const hydrationReady = new Promise<void>(resolve => { releaseHydration = resolve; });
if (scenario !== 'browser') {
  local.set(KEY, JSON.stringify({ work: [session('stale-webview')] }));
  disk.set(PREFS, prefs);
  disk.set(REGISTRY, JSON.stringify([{ id: 'process-fixture', pid: 101, command: 'fixture command', cwd: '.', workspacePath: 'D:/fixture/native-chat', pty: false, sessionId: 'prior-launch', startedAt: 1, status: 'running' }]));
  if (scenario === 'native' || scenario === 'native-error') {
    disk.set(KEY, JSON.stringify({ work: [session('native-chat'), session('native-archive', { archivedAt: '2026-10-01' })] }));
  }
  if (scenario === 'native-removed') disk.set('codeghost.kv-migrated.sessions', 'removed');
  Object.assign(globalThis, { window: {
    innerWidth: 1280,
    addEventListener: () => undefined,
    __TAURI_INTERNALS__: { invoke: async (cmd: string, args?: Record<string, unknown>) => {
      const key = String(args?.key ?? '');
      if (cmd === 'persistent_kv_list') {
        const entries = [...disk].map(([key, value]) => ({ key, value }));
        await hydrationReady;
        return entries;
      }
      if (cmd === 'persistent_kv_migrate_secrets') return 0; // Fixture only; no OS credential access.
      assert.ok([KEY, PREFS, REGISTRY, LEGACY_ACTIVE].includes(key) || key.startsWith('codeghost.kv-migrated.'), `unexpected storage key: ${key}`);
      if (cmd === 'persistent_kv_get') {
        if (key === KEY) {
          await sessionsReady;
          if (scenario === 'native-error') throw new Error('fixture session read failed');
        }
        return disk.get(key) ?? null;
      }
      if (cmd === 'persistent_kv_set') { nativeWrites.push(key); disk.set(key, String(args?.value)); return; }
      if (cmd === 'persistent_kv_remove') { nativeWrites.push(key); disk.delete(key); return; }
      throw new Error(`unexpected native command: ${cmd}`);
    } },
  } });
}

const { AppProvider, initialState, reducer, useAppState } = await import('../store/store');
const { INTERRUPTED_RUN_NOTICE } = await import('../api/sessionRecovery');
let captured: AppState | undefined;
function Snapshot() {
  captured = useAppState();
  return createElement('span', null, captured.sessionId || 'fresh conversation');
}
function boot(): AppState {
  captured = undefined;
  renderToStaticMarkup(createElement(AppProvider, null, createElement(Snapshot)));
  assert.ok(captured);
  return captured;
}
function assertFresh(state: AppState) {
  assert.equal(state.mode, 'work');
  assert.equal(state.sessionId, '', 'startup must not select a saved task');
  assert.equal(state.draftKind, 'default');
  assert.equal(state.sideTab, 'sessions');
  assert.equal(state.workspacePath, '', 'startup must not inherit an old task workspace');
  assert.equal(state.sending, false);
  assert.equal(state.streamText, '');
}

if (scenario === 'browser') {
  for (let launch = 0; launch < 3; launch++) {
    const fresh = boot();
    assertFresh(fresh);
    assert.equal(fresh.sidebarCollapsed, true, 'clean startup does not show an empty history sidebar');
    assert.equal(fresh.reviewCollapsed, true);
    assert.equal(fresh.model, '', 'clean startup does not pretend a default model is configured');
  }
  for (const sidebarCollapsed of [true, false]) {
    local.set(PREFS, JSON.stringify({ sidebarCollapsed }));
    assert.equal(boot().sidebarCollapsed, sidebarCollapsed, 'explicit layout preferences remain unchanged');
  }
  local.delete(PREFS);
  assert.equal(local.has(KEY), false, 'repeated empty launches must not create saved sessions');
  assert.equal(writes.filter(key => key === KEY).length, 0);

  const archived = session('archived', { archivedAt: '2026-10-20', updatedAt: '2026-10-22T10:00:00Z' });
  local.set(PREFS, prefs);
  local.set(LEGACY_ACTIVE, JSON.stringify({ work: 'latest-task' }));
  local.set(KEY, JSON.stringify({ work: [
    session('old-chat'), archived,
    session('duplicate', { updatedAt: '2026-10-01T00:00:00Z' }),
    session('latest-task', { status: 'run', updatedAt: '2026-10-22T12:00:00Z', messages: [{ t: 'tools', live: true, rows: [] }] }),
  ], code: [session('legacy-code'), session('duplicate', { title: 'newer legacy copy', updatedAt: '2026-10-21T00:00:00Z' })] }));
  const restored = boot();
  assertFresh(restored);
  assert.deepEqual(restored.sessions.work.map(item => item.id), ['old-chat', 'archived', 'duplicate', 'latest-task', 'legacy-code']);
  assert.equal(restored.sessions.work.find(item => item.id === 'duplicate')?.title, 'newer legacy copy');
  assert.equal(restored.sessions.work.find(item => item.id === 'archived')?.archivedAt, archived.archivedAt);
  assert.equal(restored.sessions.work.find(item => item.id === 'old-chat')?.messages[0].text, 'saved message for old-chat');
  assert.equal(restored.sessions.work.find(item => item.id === 'latest-task')?.status, 'err');
  assert.equal(restored.defaultWorkspacePath, 'D:/fixture/default');
  assert.deepEqual(restored.recentWorkspacePaths, ['D:/fixture/recent']);
  assert.equal(restored.thinking, false);
  assert.deepEqual(resolveWorkspacePath({ hasSession: false, draftKind: restored.draftKind, draftWorkspacePath: restored.workspacePath, defaultWorkspacePath: restored.defaultWorkspacePath }), { path: 'D:/fixture/default', source: 'default' });
  assert.equal(local.get(PREFS), prefs, 'startup must not rewrite preferences');
  assert.equal(local.has(LEGACY_ACTIVE), true, 'read-only restoration must not retire legacy selection before mounting');
  reducer(restored, { type: 'UPDATE_SESSION', payload: { id: 'old-chat', patch: {} } });
  const originalMessageIds = restored.sessions.work.map(item => item.messages[0]?.id);
  for (let launch = 0; launch < 3; launch++) {
    const state = boot();
    assertFresh(state);
    assert.equal(state.sessions.work.length, 5, 'startup drafts must not accumulate in history');
    assert.deepEqual(state.sessions.work.map(item => item.messages[0]?.id), originalMessageIds, 'existing message identities survive repeated launches');
    assert.equal(state.sessions.work.find(item => item.id === 'latest-task')?.messages.filter(message => message.text === INTERRUPTED_RUN_NOTICE).length, 1);
  }
  const selected = reducer(restored, { type: 'SET', payload: { sessionId: 'old-chat' } });
  assert.equal(selected.sessions.work.find(item => item.id === selected.sessionId)?.messages[0].text, 'saved message for old-chat', 'saved chats remain selectable');
  const created = reducer(restored, { type: 'CREATE_SESSION', payload: session('first-new-task') });
  assert.equal(created.sessionId, 'first-new-task');
  assert.equal(created.sessions.work.length, 6, 'first real task adds exactly one session and retains history');

  local.set(KEY, JSON.stringify({ work: [archived] }));
  const archiveOnly = boot();
  assertFresh(archiveOnly);
  assert.equal(archiveOnly.sessions.work[0].archivedAt, archived.archivedAt);
  local.set(KEY, '{invalid fixture history');
  captured = undefined;
  const protectedHtml = renderToStaticMarkup(createElement(AppProvider, null, createElement(Snapshot)));
  assert.equal(captured, undefined, 'unreadable history must block session-writing children');
  assert.match(protectedHtml, /重试读取/);
  assert.equal(local.get(KEY), '{invalid fixture history', 'unreadable history must not be overwritten during startup');
  assert.deepEqual(initialState.sessions.work, [], 'startup must not mutate shared initial state');

  for (const mode of ['native', 'native-legacy', 'native-removed', 'native-error']) {
    const result = spawnSync(process.execPath, [
      fileURLToPath(new URL('../../node_modules/tsx/dist/cli.mjs', import.meta.url)),
      '--tsconfig', fileURLToPath(new URL('../../tsconfig.app.json', import.meta.url)),
      fileURLToPath(import.meta.url), mode,
    ], { cwd: fileURLToPath(new URL('../../', import.meta.url)), encoding: 'utf8', timeout: 15000 });
    assert.equal(result.status, 0, `${mode}: ${result.error?.message ?? ''}\n${result.stdout}\n${result.stderr}`);
  }
  console.log('startup conversation: browser restoration, history/migration, workspace defaults, repeat launches, first task, and 4 isolated native scenarios passed');
} else {
  const { flushPersistentKv, hydratePersistentKv } = await import('../api/persistentKv');
  const originalDisk = disk.get(KEY);
  let hydrationFinished = false;
  const hydration = scenario === 'native' ? hydratePersistentKv().then(() => { hydrationFinished = true; }) : undefined;
  const errors: unknown[] = [];
  const stream = await renderToReadableStream(createElement(AppProvider, null, createElement(Snapshot)), { onError: error => { errors.push(error); } });
  const reader = stream.getReader();
  assert.equal(captured, undefined, 'session-writing children cannot mount before native history is read');
  assert.equal(disk.get(KEY), originalDisk, 'loading must leave saved native sessions untouched');
  assert.equal(nativeWrites.length, 0, 'loading must not persist an empty or stale session list');
  assert.equal(localReads.includes(KEY), false, 'do not read/migrate the stale WebView session copy before the native read');
  releaseSessions();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([stream.allReady, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('native session startup did not finish independently of full hydration')), 3000); })]);
  } finally { clearTimeout(timer); }
  await flushPersistentKv();
  if (scenario === 'native-error') {
    assert.deepEqual(errors, [], 'expected storage failures render a recoverable guard rather than an uncaught error');
    assert.equal(captured, undefined, 'failed history reads must not enable saves from an empty state');
    assert.equal(disk.get(KEY), originalDisk);
    assert.equal(nativeWrites.length, 0);
  } else {
    assert.deepEqual(errors, []);
    assert.ok(captured);
    assertFresh(captured);
    assert.equal(captured.defaultWorkspacePath, 'D:/fixture/default');
    if (scenario === 'native') {
      assert.deepEqual(captured.sessions.work.map(item => item.id), ['native-chat', 'native-archive'], 'authoritative native history wins over stale WebView history');
      assert.match(captured.sessions.work[0].messages.at(-1)?.text ?? '', /上次应用运行遗留/, 'native process recovery notices stay in the relevant historical chat');
      assert.equal(hydrationFinished, false, 'session startup must not wait for full hydration or credential migration');
      releaseHydration();
      await hydration;
    } else if (scenario === 'native-legacy') {
      assert.deepEqual(captured.sessions.work.map(item => item.id), ['stale-webview'], 'legacy WebView history still migrates when native storage has no record or marker');
    } else {
      assert.deepEqual(captured.sessions.work, []);
      assert.equal(disk.has(KEY), false, 'migration tombstones must not resurrect old WebView history');
      assert.equal(nativeWrites.includes(KEY), false, 'an empty startup draft must not become a native session record');
    }
    if (scenario === 'native') {
      assert.deepEqual(JSON.parse(disk.get(KEY)!).work.map((item: Session) => item.id), captured.sessions.work.map(item => item.id));
    }
    assert.equal(nativeWrites.length, 0, 'server restoration remains read-only; persistence starts after actual client mounting');
    assert.equal(disk.get(PREFS), prefs);
  }
  while (!(await reader.read()).done) { /* Drain the synthetic server render. */ }
}
