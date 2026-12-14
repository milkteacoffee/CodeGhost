import assert from 'node:assert/strict';

const storage = new Map<string, string>();
(globalThis as any).localStorage = { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) };

const { clearVerificationMemory, findVerificationHints, getVerificationMemoryStats, recordVerificationFailure, recordVerificationSuccess } = await import('../api/verificationMemory');
const workspace = 'D:\\Private\\CustomerProject';
recordVerificationFailure(workspace, { command: 'npm test', failedTests: ['auth > refreshes token'], diagnosticPreview: ['src/auth.ts:4 token mismatch'], attempts: 1 });
assert.equal(getVerificationMemoryStats().entries, 1);
assert(!Array.from(storage.values()).some(value => value.includes('Private') || value.includes('CustomerProject')), '不得保存工作区明文路径');
recordVerificationSuccess(workspace, { command: 'npm test', attempts: 2 }, ['src/auth.ts']);
const hints = findVerificationHints(workspace, { command: 'npm test', failedTests: ['auth > refreshes token'] });
assert.equal(hints.length, 1);
assert.deepEqual(hints[0].resolutionFiles, ['src/auth.ts']);
assert.equal(hints[0].attempts, 2);
assert.equal(findVerificationHints('D:\\Other', { command: 'npm test' }).length, 0);
clearVerificationMemory();
assert.equal(getVerificationMemoryStats().entries, 0);
console.log('verification memory smoke: passed');
