import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { ExternalOperationJournal } from '../api/externalOperations';
import { inspectRemoteRef, prepareBoundPush, runBoundPush } from '../api/gitPushReceipt';
import { fileJournalStore, fixtureEnvironment, installGitReceiptBridge } from './fixtures/git-receipt-fixture';

test('Git 只读核对拒绝部分输出、未知结果及查询期间的取消', async () => {
  const proof = { repository: 'a'.repeat(64), repoPath: 'D:/fixture', remote: 'origin', remoteDigest: 'b'.repeat(64),
    ref: 'refs/heads/main', commit: 'c'.repeat(40) };
  for (const field of ['truncated', 'output_truncated', 'outcome_unknown', 'cancelled', 'abort']) {
    let reads = 0;
    const stop = new AbortController();
    const invoke = async (command: string) => {
      if (command === 'prepare_command') return { ticket: 'b'.repeat(64), directory: '.', environment: 'fixture' };
      if (command !== 'exec_command') return;
      reads++;
      if (field === 'abort') stop.abort();
      return { success: true, exit_code: 0, stdout: proof.repoPath, stderr: '', [field]: true };
    };
    (globalThis as any).window = { __TAURI_INTERNALS__: { invoke } };
    await assert.rejects(inspectRemoteRef(proof, { workspace: proof.repoPath, signal: stop.signal }),
      field === 'abort' ? { name: 'AbortError' } : /查询未完成/);
    assert.equal(reads, 1);
  }
});

test('真实 Git 副作用在丢失回执后由新进程只读核验，绝不重放推送', async () => {
  const root = mkdtempSync(join(tmpdir(), 'codeghost-push-receipt-'));
  const repo = join(root, 'repo'), remote = join(root, 'remote.git'), journalPath = join(root, 'journal.json');
  mkdirSync(repo);
  const git = (cwd: string, args: string[]) => execFileSync('git', args, { cwd, env: fixtureEnvironment(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  try {
    git(root, ['init', '--bare', remote]);
    git(repo, ['init', '-b', 'main']);
    writeFileSync(join(repo, 'fixture.txt'), 'first');
    git(repo, ['add', '.']); git(repo, ['commit', '-m', 'fixture']);
    git(repo, ['remote', 'add', 'origin', remote]); git(repo, ['push', '-u', 'origin', 'main']);
    writeFileSync(join(repo, 'fixture.txt'), 'second');
    git(repo, ['commit', '-am', 'second fixture']);
    const commands: string[][] = [];
    installGitReceiptBridge(args => commands.push(args.args));
    const context = { workspace: root };
    const plan = await prepareBoundPush(repo, context);
    const call = { name: 'git_push', arguments: { repo_path: repo } };
    const journal = new ExternalOperationJournal('restart-session', root, fileJournalStore(journalPath));
    await journal.begin(call, plan.evidence);
    assert.equal((await runBoundPush(plan, context)).success, true);
    assert.equal(git(remote, ['rev-parse', 'refs/heads/main']), plan.evidence.commit);
    assert.equal((await journal.pending()).length, 1, '模拟远端完成而进程尚未写回执');
    const journalModule = pathToFileURL(resolve('src/api/externalOperations.ts')).href;
    const gitModule = pathToFileURL(resolve('src/api/gitPushReceipt.ts')).href;
    const fixtureModule = pathToFileURL(resolve('src/__tests__/fixtures/git-receipt-fixture.ts')).href;
    const worker = [
      'import assert from "node:assert/strict";',
      'import {ExternalOperationJournal} from ' + JSON.stringify(journalModule) + ';',
      'import {inspectRemoteRef} from ' + JSON.stringify(gitModule) + ';',
      'import {fileJournalStore,installGitReceiptBridge} from ' + JSON.stringify(fixtureModule) + ';',
      'installGitReceiptBridge(args => assert(!args.args.includes("push"), "恢复禁止推送"));',
      'const journal = new ExternalOperationJournal("restart-session",' + JSON.stringify(root) + ',fileJournalStore(' + JSON.stringify(journalPath) + '));',
      'await journal.reconcile(e => inspectRemoteRef(e,{workspace:' + JSON.stringify(root) + '}));',
      'assert.equal((await journal.pending()).length,0);',
    ].join('\n');
    execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', worker], { cwd: process.cwd(), env: fixtureEnvironment(), timeout: 20000 });
    assert.equal((await journal.pending()).length, 0, '全新 Node 进程从磁盘日志恢复并完成只读核验');
    assert.equal(commands.filter(args => args.includes('push')).length, 1);
    const stale = await prepareBoundPush(repo, context);
    writeFileSync(join(repo,'fixture.txt'),'third');
    git(repo,['commit','-am','third fixture']);
    const refused = await runBoundPush(stale,context);
    assert.equal(refused.success,false);assert.equal(refused.changed,false);
    assert.equal(refused.commandNotStarted,true);
    assert.equal(refused.outcomeUnknown,undefined);
    assert.equal(git(remote,['rev-parse','refs/heads/main']),plan.evidence.commit);
    assert.equal((await runBoundPush(stale,context)).success,false);
    assert.equal(commands.filter(args=>args.includes('push')).length,1);
    const bytes = readFileSync(journalPath, 'utf8');
    assert(!bytes.includes('"url"'), '日志没有存储原始远端地址');

    const wrong = { ...plan.evidence, commit: 'f'.repeat(40) };
    assert.equal(await inspectRemoteRef(wrong, context), false, '远端提交不同不能误报完成');
    assert.equal(await inspectRemoteRef({ ...plan.evidence, ref: 'refs/heads/missing' }, context), false, '远端不存在不能推断从未执行');
    git(repo, ['remote', 'set-url', '--push', 'origin', join(root, 'changed.git')]);
    const before = commands.filter(args => args.includes('ls-remote')).length;
    assert.equal(await inspectRemoteRef(plan.evidence, context), false, '配置漂移时不核验新目标');
    assert.equal(commands.filter(args => args.includes('ls-remote')).length, before);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
