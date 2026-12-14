import assert from 'node:assert/strict';
import type { Session } from '../data/types';
import { resolveWorkspacePath } from '../api/workspacePreferences';
const storage = new Map<string, string>();
let failWrites = false;
Object.assign(globalThis, { localStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => { if (failWrites) throw new Error('quota'); storage.set(key, value); } } });
const { initialState, reducer } = await import('../store/store');
const session = (id: string, patch: Partial<Session> = {}): Session => ({ id, title: id, model: 'fixture', time: '', status: 'done', badge: ['done', '完成'], meta: '', messages: [{ t: 'text', text: id }], files: [], chips: [], workspacePath: `D:/fixture/${id}`, ...patch });
const original = { ...initialState, sessionId: 'one', sessions: { work: [session('one'), session('two'), session('running', { status: 'run' })] } };
assert.equal(reducer(original, { type: 'MANAGE_SESSIONS', payload: { ids: ['one', 'running'], operation: 'delete' } }), original, '包含运行会话时整批拒绝');
assert.equal(reducer(original, { type: 'ARCHIVE_SESSION', payload: { id: 'running', archived: true } }), original, '旧归档入口也保护运行状态');
const archived = reducer(original, { type: 'MANAGE_SESSIONS', payload: { ids: ['one', 'two'], operation: 'archive' } });
assert(archived.sessions.work[0].archivedAt && archived.sessions.work[1].archivedAt);
assert.equal(archived.sessionId, '', '归档当前会话后展示Hero，不擅自打开另一条历史或运行会话');
assert.equal(original.sessions.work[0].archivedAt, undefined, '不修改原历史对象');
const restored = reducer({ ...archived, sessionId: 'one', sideTab: 'history' }, { type: 'MANAGE_SESSIONS', payload: { ids: ['one'], operation: 'restore' } });
assert.equal(restored.sideTab, 'sessions');
assert.equal(restored.sessions.work[0].workspacePath, 'D:/fixture/one');
assert.equal(restored.sessions.work[0].messages[0].text, 'one');
const deleted = reducer(restored, { type: 'MANAGE_SESSIONS', payload: { ids: ['one', 'two', 'missing'], operation: 'delete' } });
assert.deepEqual(deleted.sessions.work.map(item => item.id), ['running']);
assert.deepEqual(JSON.parse(storage.get('codeghost.sessions')!).work.map((item: Session) => item.id), ['running']);
failWrites = true;
const failed = reducer(restored, { type: 'MANAGE_SESSIONS', payload: { ids: ['one'], operation: 'delete' } });
assert.equal(failed.sessions, restored.sessions, '存储失败不丢失内存会话');
assert.match(failed.toast!, /保存会话变更失败/);
failWrites = false;
const draft = reducer(original, { type: 'START_NEW_SESSION', payload: { kind: 'project' } });
assert.equal(draft.sessionId, '');
assert.equal(draft.workspacePath, '');
assert.equal(draft.draftKind, 'project');
assert.equal(draft.draftEntryKind, 'project');
const ordinaryDraft = reducer(draft, { type: 'START_NEW_SESSION', payload: { kind: 'default' } });
assert.equal(ordinaryDraft.draftEntryKind, 'default');
assert.equal(ordinaryDraft.draftWorkspacePath, '');
assert.equal(ordinaryDraft.sessions, original.sessions, '分类新建不丢失历史');
assert.equal(initialState.draftEntryKind, undefined, '首次启动保留双类型选择');
assert.equal(reducer(draft, { type: 'START_NEW_SESSION', payload: { kind: 'default' } }).draftRevision, 2);
assert.deepEqual(resolveWorkspacePath({ hasSession: false, draftKind: 'project', defaultWorkspacePath: 'D:/default' }), { path: '', source: 'none' }, '项目必须显式选目录');
assert.deepEqual(resolveWorkspacePath({ hasSession: false, draftKind: 'default', draftWorkspacePath: 'D:/stale-project', defaultWorkspacePath: 'D:/default' }), { path: 'D:/default', source: 'default' }, '直接新建不能沿用项目草稿路径');
assert.deepEqual(resolveWorkspacePath({ hasSession: true, draftKind: 'default', defaultWorkspacePath: 'D:/default' }), { path: '', source: 'none' }, '已有会话丢失工作区不退回默认目录');
const credential = 'persistenceFixture0123456789';
const responseToken = 'xqU9mL4vB2cN7pR5tK8wY3zA';
const sensitive = session('sensitive', { messages: [{ t: 'text', text: `Authorization: Basic ${credential}`, thinking: `api_key=${credential}` }],
  lastVerification: { status: 'failed', cmd: 'tool', args: ['--token', credential], command: `tool --token=${credential}` } });
const response = session('response', { messages: [] });
const responseText = `Here is the value:\n${responseToken}\nDo not share it.`;
const responseThinking = `Model note:\n${responseToken}\nThinking continues.`;
const responseMessage = { t: 'text' as const, text: responseText, thinking: responseThinking };
const afterResponse = reducer({ ...initialState, sessions: { work: [response] }, sessionId: response.id }, {
  type: 'APPEND_SESSION_MESSAGE', payload: { mode: 'work', id: response.id, message: responseMessage },
});
const liveResponse = afterResponse.sessions.work[0].messages[0];
assert.ok(!liveResponse.text!.includes(responseToken), 'live assistant response redacts standalone unknown tokens');
assert.ok(!liveResponse.thinking!.includes(responseToken), 'live assistant thinking redacts standalone unknown tokens');
assert.ok(liveResponse.text!.includes('Here is the value:'), 'live response keeps safe prefix');
assert.ok(liveResponse.text!.includes('Do not share it.'), 'live response keeps safe suffix');
assert.equal(responseMessage.text, responseText, 'assistant input text is not mutated');
assert.equal(responseMessage.thinking, responseThinking, 'assistant input thinking is not mutated');
assert.ok(!storage.get('codeghost.sessions')!.includes(responseToken), 'persisted assistant response redacts standalone unknown tokens');
const savedResponse = JSON.parse(storage.get('codeghost.sessions')!).work[0] as Session;
assert.ok(savedResponse.messages[0].text.includes('Here is the value:'), 'safe response text remains intact');
assert.ok(savedResponse.messages[0].text.includes('Do not share it.'), 'text after the token remains intact');
const streamStorage = storage.get('codeghost.sessions');
const streamToken = 'streamFixtureA1b2C3d4E5f6';
const streamStart = `Streaming:\n${streamToken.slice(0, 12)}`;
const streamPartial = reducer(afterResponse, {
  type: 'SET_SESSION_STREAM', payload: { mode: 'work', id: response.id, streamText: streamStart },
});
assert.equal(streamPartial.sessions.work[0].streamText, 'Streaming:\n', 'plausible unterminated token fragment is withheld from live state');
const longerStreamPartial = reducer(streamPartial, {
  type: 'SET_SESSION_STREAM', payload: { mode: 'work', id: response.id, streamText: `Streaming:\n${streamToken.slice(0, 18)}` },
});
assert.equal(longerStreamPartial.sessions.work[0].streamText, 'Streaming:\n', 'new cumulative prefix replaces the old snapshot without exposing the fragment');
const ordinaryDelimiter = reducer(longerStreamPartial, {
  type: 'SET_SESSION_STREAM', payload: { mode: 'work', id: response.id, streamText: 'Streaming:\nordinary!' },
});
assert.equal(ordinaryDelimiter.sessions.work[0].streamText, 'Streaming:\nordinary!', 'a delimited ordinary suffix is shown again');
const streamCompleteText = `Streaming:\n${streamToken}`;
const streamComplete = reducer(streamPartial, {
  type: 'SET_SESSION_STREAM', payload: { mode: 'work', id: response.id, streamText: streamCompleteText },
});
assert.ok(!streamComplete.sessions.work[0].streamText!.includes(streamToken), 'complete streamed unknown token is redacted from live state');
assert.ok(streamComplete.sessions.work[0].streamText!.includes('Streaming:'), 'streaming safe prefix remains intact');
const thinkingPartial = reducer(streamComplete, {
  type: 'SET_SESSION_STREAM_THINKING', payload: { mode: 'work', id: response.id, streamThinking: `Thinking:\n${streamToken.slice(0, 14)}` },
});
assert.equal(thinkingPartial.sessions.work[0].streamThinking, 'Thinking:\n', 'unterminated thinking token fragment is withheld too');
const thinkingComplete = reducer(thinkingPartial, {
  type: 'SET_SESSION_STREAM_THINKING', payload: { mode: 'work', id: response.id, streamThinking: `Thinking:\n${streamToken}\nDone.` },
});
assert.ok(!thinkingComplete.sessions.work[0].streamThinking!.includes(streamToken), 'streamed thinking unknown token is redacted from live state');
assert.equal(storage.get('codeghost.sessions'), streamStorage, 'stream updates do not persist high-frequency text');
const userToken = 'userFixtureA1b2C3d4E5f6';
const withUserToken = reducer(streamComplete, {
  type: 'APPEND_SESSION_MESSAGE', payload: { mode: 'work', id: response.id, message: { t: 'user', text: `用户原文:\n${userToken}` } },
});
assert.ok(withUserToken.sessions.work[0].messages.at(-1)?.text?.includes(userToken), 'user input remains unchanged by assistant redaction');
const created = reducer({ ...initialState, sessions: { work: [] } }, { type: 'CREATE_SESSION', payload: sensitive });
assert.ok(!storage.get('codeghost.sessions')!.includes(credential), 'saved session must not contain recognizable credentials');
assert.equal(created.sessions.work[0].lastVerification?.args?.[1], credential, 'live verification argv identity remains intact');
assert.equal(created.sessions.work[0].messages[0].text, sensitive.messages[0].text, 'save does not mutate live messages');
const { sanitizeSessionStorage } = await import('../api/sessionPersistence');
const { createVerificationState, pendingVerificationCommands } = await import('../api/verificationState');
const savedSensitive = JSON.parse(storage.get('codeghost.sessions')!).work[0] as Session;
assert.equal(savedSensitive.lastVerification?.cmd, undefined, 'redacted verification has no executable identity');
assert.equal(savedSensitive.lastVerification?.status, 'failed', 'redaction cannot forgive historical failure');
assert.deepEqual(sanitizeSessionStorage({ work: [savedSensitive] }), { work: [savedSensitive] }, 'repeated saves are idempotent');
const restoredLedger = createVerificationState('.', savedSensitive.lastVerification);
assert.equal(restoredLedger.observe({ name: 'exec_command', arguments: { cmd: 'other', args: [] } }, { status: 'passed' }, 0).verification.status, 'failed', 'unrelated success cannot clear redacted debt');
assert.match(pendingVerificationCommands({ status: 'failed', checks: [savedSensitive.lastVerification!] }), /重新确认/);
assert.ok(!pendingVerificationCommands({ status: 'failed', checks: [savedSensitive.lastVerification!] }).includes('"verification":true'), 'display-only history never offers replay JSON');
const continued = { ...sensitive, continuationState: { version: 1 as const, sessionId: sensitive.id, taskId: 'test', workspace: '.', edits: [], commands: [], verification: sensitive.lastVerification } };
const persistedContinuation = sanitizeSessionStorage({ work: [continued] }).work[0];
assert.equal(persistedContinuation.continuationState.verification?.cmd, undefined, 'continuation verification identity removed too');
assert.equal(continued.continuationState.verification?.args?.[1], credential);
const displayOnly = sanitizeSessionStorage({ work: [session('display-only', {
  lastVerification: { status: 'failed', cmd: 'npm', args: ['test'], command: `npm test # token=${credential}` },
})] }).work[0].lastVerification!;
assert.equal(displayOnly.cmd, 'npm', 'redacting display text must preserve safe executable identity');
assert.deepEqual(displayOnly.args, ['test']);
assert.ok(!displayOnly.command!.includes(credential));
const { verificationDigest, verificationIdentity } = await import('../api/verificationIdentity');
const { createHash } = await import('node:crypto');
for (const text of ['', 'abc', '中文\n'.repeat(80), 'x'.repeat(10000)]) {
  assert.equal(verificationDigest(text), createHash('sha256').update(text).digest('hex'), 'host-independent digest matches SHA-256');
}
const exactLedger = createVerificationState(sensitive.workspacePath!, savedSensitive.lastVerification);
assert.equal(exactLedger.observe({ name: 'exec_command', arguments: { cmd: 'tool', args: ['--token', credential + 'changed'] } }, { status: 'passed' }, 0).verification.status, 'failed', 'different credential cannot resolve historical failure');
assert.equal(exactLedger.observe({ name: 'exec_command', arguments: { cmd: 'tool', args: ['--token', credential] } }, { status: 'passed' }, 0).verification.status, 'passed', 'exact real rerun resolves redacted historical identity');
for (const [cwd, workspace] of [['packages//a', ' D:/Demo/ '], ['./packages/a/.', 'D:/Demo'], ['D:/Demo/packages/a', 'D:/other']]) {
  assert.equal(verificationIdentity('tool', ['--token', credential], cwd, workspace),
    verificationIdentity('tool', ['--token', credential], 'packages/a', 'D:/Demo'), 'equivalent directory spellings keep the same fingerprint');
}
const pendingRecord = sanitizeSessionStorage({ work: [session('pending', {
  lastVerification: { status: 'not-run', cmd: 'tool', args: ['--token', credential] },
})] }).work[0].lastVerification!;
assert.equal(pendingRecord.command, undefined);
const pendingLedger = createVerificationState('D:/fixture/pending', pendingRecord);
assert.equal(pendingLedger.snapshot(0)?.checks?.length, 1, 'digest-only pending verification survives restart');
assert.equal(pendingLedger.observe({ name: 'exec_command', arguments: { cmd: 'tool', args: ['--token', credential] } }, { status: 'passed' }, 0).verification.status, 'passed');
const { createCommandFailureGuard } = await import('../api/progressGuard');
const credentialCall = { name: 'exec_command', arguments: { cmd: 'tool', args: ['--token', credential], cwd: 'D:/fixture' } };
const legacyKey = JSON.stringify(['tool', ['--token', credential], 'D:/fixture']);
const legacySession = session('legacy-command', { continuationState: {
  version: 1, sessionId: 'legacy-command', taskId: 'legacy-command', workspace: 'D:/fixture', edits: [],
  commands: [[legacyKey, { cmd: 'tool', blocked: false, exitCode: 1 }]],
} });
const savedLegacy = sanitizeSessionStorage({ work: [legacySession] });
assert.ok(!JSON.stringify(savedLegacy).includes(credential), 'legacy encoded command identity must not leak argv credentials');
assert.equal(legacySession.continuationState!.commands[0][0], legacyKey, 'legacy source object is not mutated');
assert.deepEqual(sanitizeSessionStorage(savedLegacy), savedLegacy, 'command identity migration is idempotent');
const legacyGuard = createCommandFailureGuard(savedLegacy.work[0].continuationState!.commands);
const passedCommand = { success: true, result: { success: true, exit_code: 0 } };
legacyGuard.observe({ ...credentialCall, arguments: { ...credentialCall.arguments, args: ['--token', credential + 'changed'] } }, passedCommand);
assert.equal(legacyGuard.incomplete(), true, 'different credential cannot resolve migrated command failure');
legacyGuard.observe({ ...credentialCall, arguments: { ...credentialCall.arguments, cwd: 'D:/other' } }, passedCommand);
assert.equal(legacyGuard.incomplete(), true, 'different cwd cannot resolve migrated command failure');
legacyGuard.observe(credentialCall, { success: true, result: { success: true, exit_code: 1 } });
assert.equal(legacyGuard.incomplete(), true, 'nonzero command result cannot resolve failure');
legacyGuard.observe(credentialCall, passedCommand);
assert.equal(legacyGuard.incomplete(), false, 'exact real success resolves migrated command failure');
const freshGuard = createCommandFailureGuard();
freshGuard.observe(credentialCall, { success: false, error: 'fixture failure', result: { success: false, exit_code: 1 } });
assert.ok(!JSON.stringify(freshGuard.snapshot()).includes(credential), 'new command snapshots contain no raw argv identity');
const restartedGuard = createCommandFailureGuard(JSON.parse(JSON.stringify(freshGuard.snapshot())));
restartedGuard.observe(credentialCall, passedCommand);
assert.equal(restartedGuard.incomplete(), false, 'new fingerprint identity survives restart');
const legacyRuntime = createCommandFailureGuard(legacySession.continuationState!.commands);
legacyRuntime.observe(credentialCall, passedCommand);
assert.equal(legacyRuntime.incomplete(), false, 'runtime restore accepts pre-migration raw command identities');
const orderedSource = { ...original, sessions: { work: [session('one', { workspacePath: 'D:/fixture/shared' }), session('two', { workspacePath: 'D:/fixture/shared' })] } };
const moved = reducer(orderedSource, { type: 'MOVE_SESSION', payload: { id: 'two', targetId: 'one' } });
assert.equal(moved.sessions.work[1].listOrder, 0);
assert.equal(orderedSource.sessions.work[1].listOrder, undefined);
assert.match(reducer(orderedSource, { type: 'MOVE_SESSION', payload: { id: 'one', targetId: 'missing' } }).toast!, /移动未完成/);
const preference = reducer(orderedSource, { type: 'SYNC_MODEL_PREFERENCE', payload: { providerId: 'fixture-provider', model: 'fixture-new' } });
assert.equal(preference.model, 'fixture-new');
assert.equal(reducer(orderedSource, { type: 'SYNC_MODEL_PREFERENCE', payload: {} }), orderedSource);
const remote = reducer(orderedSource, { type: 'REBASE_SAVED_HISTORY', payload: { previous: JSON.stringify(orderedSource.sessions), merged: '{"work":[]}' } });
assert.equal(remote.sessionId, '');
console.log('会话管理：持久化、运行保护、恢复、存储失败、凭据脱敏、内存身份、目录等价、指纹复验与续做命令身份迁移全部通过');
