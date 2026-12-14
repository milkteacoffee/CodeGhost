import assert from 'node:assert/strict';
import { rebaseDraftOnLatest } from '../api/memoryListCas';

const disk = new Map<string, string>();
const browser = new Map<string, string>();
let injectBeforeNextCas: ((key: string) => void) | undefined;
let failCas = false;
const invoke = async (command: string, args?: Record<string, unknown>): Promise<unknown> => {
  const key = String(args?.key ?? '');
  if (command === 'persistent_kv_list') return [...disk].map(([key, value]) => ({ key, value }));
  if (command === 'persistent_kv_get') return disk.get(key) ?? null;
  if (command === 'persistent_kv_set') { disk.set(key, String(args?.value)); return; }
  if (command === 'persistent_kv_remove') { disk.delete(key); return; }
  if (command === 'persistent_kv_migrate_secrets') return 0;
  if (command === 'persistent_kv_compare_exchange' || command === 'persistent_kv_compare_exchange_guarded') {
    if (failCas) throw new Error('injected disk failure');
    injectBeforeNextCas?.(key);
    const currentValue = disk.get(key) ?? null;
    const guards = args?.guards as Array<{ key: string; expected: string | null }> | undefined;
    if (guards?.some(guard => (disk.get(guard.key) ?? null) !== guard.expected)) { return { swapped: false, currentValue }; }
    if (currentValue !== args?.expected) return { swapped: false, currentValue };
    const value = args?.value as string | null;
    if (value === null) disk.delete(key); else disk.set(key, value);
    return { swapped: true, currentValue: value };
  }
  return undefined;
};
Object.assign(globalThis, {
  localStorage: {
    getItem: (key: string) => browser.get(key) ?? null,
    setItem: (key: string, value: string) => browser.set(key, value),
    removeItem: (key: string) => browser.delete(key),
  },
  window: { __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke } },
});

const project = await import('../api/projectMemory');
const user = await import('../api/userMemory');
const userKey = 'codeghost.user-memory.v1';
const workspace = 'D:/CAS/Workspace';

const concurrentUserResults = await Promise.all([
  user.saveUserMemory({ ...user.newUserMemory(), id: 'parallel-a', title: 'A', content: 'first' }, null),
  user.saveUserMemory({ ...user.newUserMemory(), id: 'parallel-b', title: 'B', content: 'second' }, null),
]);
assert(concurrentUserResults.every(result => result.ok), 'different concurrent additions both commit');
assert.deepEqual((await user.readUserMemories()).map(item => item.id).sort(), ['parallel-a', 'parallel-b']);

const userBase = (await user.readUserMemories())[0];
const remoteUser = await user.saveUserMemory({ ...userBase, title: 'Remote title' }, userBase);
assert(remoteUser.ok);
const independentUserMerge = await user.saveUserMemory({ ...userBase, content: 'Local content' }, userBase);
assert(independentUserMerge.ok && independentUserMerge.merged, 'independent fields merge using the saved base');
if (independentUserMerge.ok) {
  const saved = independentUserMerge.memories.find(item => item.id === userBase.id)!;
  assert.equal(saved.title, 'Remote title');
  assert.equal(saved.content, 'Local content');
}

const sameFieldBase = (await user.readUserMemories()).find(item => item.id === userBase.id)!;
const sameFieldRemote = await user.saveUserMemory({ ...sameFieldBase, content: 'remote body' }, sameFieldBase);
assert(sameFieldRemote.ok);
const sameFieldConflict = await user.saveUserMemory({ ...sameFieldBase, content: 'local body' }, sameFieldBase);
assert.equal(sameFieldConflict.ok, false);
if (!sameFieldConflict.ok) {
  assert.equal(sameFieldConflict.reason, 'conflict');
  assert.equal(sameFieldConflict.draft?.content, 'local body');
  assert.equal(sameFieldConflict.latest?.content, 'remote body');
}

const staleDelete = await user.deleteUserMemory(sameFieldBase);
assert.equal(staleDelete.ok, false, 'stale delete cannot remove a newer record');
if (!staleDelete.ok) assert.equal(staleDelete.reason, 'conflict');
const staleClearSnapshot = await user.readUserMemories();
const duplicateUserClear = await user.clearUserMemories([staleClearSnapshot[0], staleClearSnapshot[0]]);
assert.equal(duplicateUserClear.ok, false, 'duplicate confirmations cannot stand in for the full user-memory snapshot');
if (!duplicateUserClear.ok) assert.equal(duplicateUserClear.reason, 'conflict');
assert.equal((await user.readUserMemories()).length, staleClearSnapshot.length, 'rejected duplicate confirmation preserves every user memory');
const clearRace = await user.saveUserMemory({ ...user.newUserMemory(), id: 'clear-race', title: 'Concurrent add', content: 'keep' }, null);
assert(clearRace.ok);
const clearResult = await user.clearUserMemories(staleClearSnapshot);
assert.equal(clearResult.ok, false, 'clear refuses to erase records added after confirmation');
if (!clearResult.ok) assert.equal(clearResult.reason, 'conflict');
assert((await user.readUserMemories()).some(item => item.id === 'clear-race'));
const currentUserSnapshot = await user.readUserMemories();
const clearAllUsers = await user.clearUserMemories(currentUserSnapshot);
assert.equal(clearAllUsers.ok, true, 'an exact current user-memory snapshot can be cleared');
assert.equal((await user.readUserMemories()).length, 0);

const projectCreated = await project.saveProjectMemory(workspace, { ...project.newProjectMemory(), id: 'project-a', title: 'Initial', content: 'base' }, null);
assert(projectCreated.ok);
const projectBase = projectCreated.memories[0];
const remoteProject = await project.saveProjectMemory(workspace, { ...projectBase, title: 'Remote' }, projectBase);
assert(remoteProject.ok);
const localProject = await project.saveProjectMemory(workspace, { ...projectBase, content: 'Local body' }, projectBase);
assert(localProject.ok && localProject.merged, 'project fields independently changed are merged');
if (localProject.ok) {
  const merged = localProject.memories.find(item => item.id === projectBase.id)!;
  assert.equal(merged.title, 'Remote');
  assert.equal(merged.content, 'Local body');
}
const projectLatest = (await project.readProjectMemories(workspace)).find(item => item.id === projectBase.id)!;
const titleChanged = await project.saveProjectMemory(workspace, { ...projectLatest, title: 'Latest title', content: 'remote-only content' }, projectLatest);
assert(titleChanged.ok);
const localDraft = { ...projectLatest, title: 'Local title' };
const conflictingProject = await project.saveProjectMemory(workspace, localDraft, projectLatest);
assert.equal(conflictingProject.ok, false);
if (!conflictingProject.ok) {
  assert.deepEqual(conflictingProject.fields, ['title']);
  const rebased = rebaseDraftOnLatest(localDraft, projectLatest, conflictingProject.latest!, ['title', 'content', 'enabled'] as const);
  assert.equal(rebased.title, 'Local title');
  assert.equal(rebased.content, 'remote-only content', 'keep-draft resolution does not overwrite remote-only fields');
  const resolved = await project.saveProjectMemory(workspace, rebased, conflictingProject.latest!);
  assert(resolved.ok);
  if (resolved.ok) assert.equal(resolved.memories.find(item => item.id === projectBase.id)?.content, 'remote-only content');
}

const retainedProject = await project.saveProjectMemory(workspace, { ...project.newProjectMemory(), id: 'project-keep', title: 'Keep', content: 'retained' }, null);
assert(retainedProject.ok);
const projectClearSnapshot = await project.readProjectMemories(workspace);
const duplicateProjectClear = await project.clearProjectMemories(workspace, [projectClearSnapshot[0], projectClearSnapshot[0]]);
assert.equal(duplicateProjectClear.ok, false, 'duplicate confirmations cannot stand in for the full project-memory snapshot');
if (!duplicateProjectClear.ok) assert.equal(duplicateProjectClear.reason, 'conflict');
assert.equal((await project.readProjectMemories(workspace)).length, projectClearSnapshot.length, 'rejected duplicate confirmation preserves every project memory');
const concurrentProjectAdd = await project.saveProjectMemory(workspace, { ...project.newProjectMemory(), id: 'project-clear-race', title: 'Keep me', content: 'new' }, null);
assert(concurrentProjectAdd.ok);
const projectClear = await project.clearProjectMemories(workspace, projectClearSnapshot);
assert.equal(projectClear.ok, false, 'project clear rejects a stale confirmed list');
if (!projectClear.ok) assert.equal(projectClear.reason, 'conflict');
assert((await project.readProjectMemories(workspace)).some(item => item.id === 'project-clear-race'));
const deletedElsewhere = await project.deleteProjectMemory(workspace, concurrentProjectAdd.memories.find(item => item.id === 'project-clear-race')!);
assert(deletedElsewhere.ok);
const staleProjectDelete = await project.deleteProjectMemory(workspace, concurrentProjectAdd.memories.find(item => item.id === 'project-clear-race')!);
assert.equal(staleProjectDelete.ok, false);
if (!staleProjectDelete.ok) assert(staleProjectDelete.memories.some(item => item.id === projectBase.id), 'stale delete returns the still-current list');
const currentProjectSnapshot = await project.readProjectMemories(workspace);
const clearAllProjects = await project.clearProjectMemories(workspace, currentProjectSnapshot);
assert.equal(clearAllProjects.ok, true, 'an exact current project-memory snapshot can be cleared');
assert.equal((await project.readProjectMemories(workspace)).length, 0);

const legacyEntry = { id: 'legacy-user', title: 'Legacy', content: 'old', kind: 'preference', enabled: true, createdAt: '2026-01-01', updatedAt: '2026-01-01' };
disk.set(userKey, JSON.stringify([legacyEntry]));
const legacyRead = (await user.readUserMemories())[0];
assert.equal(legacyRead.rev, 0, 'records written before revisions are revision zero');
const migrated = await user.saveUserMemory({ ...legacyRead, content: 'updated' }, legacyRead);
assert(migrated.ok);
assert.equal(JSON.parse(disk.get(userKey)!)[0].rev, 1, 'the first successful edit writes revision one');

const competingEntries = Array.from({ length: user.MAX_USER_MEMORIES - 1 }, (_, index) => ({
  ...user.newUserMemory(), id: `cap-${index}`, title: `Cap ${index}`, content: 'x', rev: 1,
}));
disk.set(userKey, JSON.stringify(competingEntries));
injectBeforeNextCas = key => {
  assert.equal(key, userKey);
  disk.set(key, JSON.stringify([...competingEntries, { ...user.newUserMemory(), id: 'race-cap', title: 'Race', content: 'x', rev: 1 }]));
};
const capacityRace = await user.saveUserMemory({ ...user.newUserMemory(), id: 'over-cap', title: 'Over', content: 'x' }, null);
assert.equal(capacityRace.ok, false);
if (!capacityRace.ok) assert.equal(capacityRace.reason, 'capacity', 'capacity is checked against the latest CAS snapshot');
assert.equal(JSON.parse(disk.get(userKey)!).length, user.MAX_USER_MEMORIES);

const retryRows: unknown[] = [];
disk.set(userKey, '[]');
let turn = 0;
injectBeforeNextCas = key => {
  assert.equal(key, userKey);
  retryRows.push({ ...user.newUserMemory(), id: `retry-${turn}`, title: `Retry ${turn}`, content: 'x', rev: 1 });
  turn += 1;
  disk.set(key, JSON.stringify(retryRows));
};
const exhausted = await user.saveUserMemory({ ...user.newUserMemory(), id: 'retry-write', title: 'Retry writer', content: 'x' }, null);
assert.equal(exhausted.ok, false);
if (!exhausted.ok) assert.equal(exhausted.reason, 'retry-exhausted', 'bounded compare-exchange retries report a conflict');
injectBeforeNextCas = undefined;

const corrupt = '{ broken list';
disk.set(userKey, corrupt);
const corruptResult = await user.saveUserMemory({ ...user.newUserMemory(), title: 'Do not overwrite', content: 'x' }, null);
assert.equal(corruptResult.ok, false);
if (!corruptResult.ok) assert.equal(corruptResult.reason, 'invalid');
assert.equal(disk.get(userKey), corrupt, 'malformed JSON bytes survive rejected mutations');

failCas = true;
disk.set(userKey, '[]');
const failedStorage = await user.saveUserMemory({ ...user.newUserMemory(), title: 'Disk failure', content: 'x' }, null);
assert.equal(failedStorage.ok, false);
if (!failedStorage.ok) assert.equal(failedStorage.reason, 'storage-error');
assert.equal(disk.get(userKey), '[]', 'failed native writes leave the snapshot unchanged');
failCas = false;

console.log('memory-concurrency.test: concurrent additions, field merges, conflicts, capacity, retries, legacy data and storage errors passed');
