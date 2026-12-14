import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFileSync, writeFileSync, openSync, fsyncSync, closeSync, renameSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';

const run = promisify(execFile);
export function fixtureEnvironment() {
  return { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
    GIT_AUTHOR_NAME: 'CodeGhost Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid', GIT_COMMITTER_NAME: 'CodeGhost Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid' };
}

/** 只替代桌面传输，命令本身使用隔离 fixture 仓库的真实 Git。 */
export function installGitReceiptBridge(observe: (args: any) => void = () => undefined) {
  const plans = new Map<string, { repo: string; branch: string; metadata: string; commit: string; remote: string; ref: string; url: string }>();
  const read = async (repo: string, args: string[]) => (await run('git', args, { cwd: repo, env: fixtureEnvironment() })).stdout.trim();
  const snapshot = async (repo: string) => {
    const branch = await read(repo,['symbolic-ref','--quiet','HEAD']);
    const target = (await read(repo,['for-each-ref','--format=%(upstream:remotename)%00%(upstream:remoteref)%00%(push:remotename)%00%(upstream)%00%(push)','--',branch])).split('\0');
    assertFixture(target.length===5 && !!target[0] && target[0]===target[2] && target[3]===target[4]);
    return {repo:await read(repo,['rev-parse','--show-toplevel']),branch,metadata:await read(repo,['rev-parse','--absolute-git-dir']),
      commit:await read(repo,['rev-parse','--verify','HEAD^{commit}']),remote:target[0],ref:target[1],
      url:await read(repo,['remote','get-url','--push','--all','--',target[0]])};
  };
  const invoke = async (command: string, args: any = {}): Promise<any> => {
    if (command === 'prepare_command') return { ticket: 'c'.repeat(64), directory: '.', environment: '测试宿主' };
    if (command === 'discard_command') return;
    if (command === 'cancel_command') return;
    if (command === 'prepare_git_push') {
      const plan=await snapshot(args.repoPath);const ticket=randomBytes(32).toString('hex');plans.set(ticket,plan);
      return {ticket,repoPath:plan.repo,metadataPath:plan.metadata,commit:plan.commit,remote:plan.remote,reference:plan.ref,destination:plan.url,
        remoteDigest:createHash('sha256').update(plan.url).digest('hex')};
    }
    if (command === 'discard_git_push') { plans.delete(args.ticket);return; }
    if (command === 'execute_prepared_git_push') {
      const plan=plans.get(args.ticket);plans.delete(args.ticket);
      if (!plan || JSON.stringify(await snapshot(plan.repo))!==JSON.stringify(plan)) return {
        notStarted:true,output:{success:false,exit_code:null,stdout:'',stderr:'提交或远端已变化，请重新确认'}};
      const output=await invoke('exec_command',{cmd:'git',args:['-c','push.followTags=false','push','--porcelain','--recurse-submodules=no',
        '--',plan.url,plan.commit+':'+plan.ref],cwd:plan.repo,timeoutSecs:120});
      return {notStarted:false,output};
    }
    if (command !== 'exec_command' || args.cmd !== 'git') throw new Error('Unexpected fixture bridge: ' + command);
    observe(args);
    try {
      const result = await run('git', args.args, { cwd: args.cwd, env: { ...fixtureEnvironment(), ...args.env }, timeout: args.timeoutSecs * 1000 });
      return { success: true, exit_code: 0, stdout: result.stdout, stderr: result.stderr };
    } catch (error) {
      const failure = error as { code?: number; stdout?: string; stderr?: string };
      return { success: false, exit_code: failure.code ?? null, stdout: failure.stdout ?? '', stderr: failure.stderr ?? '' };
    }
  };
  (globalThis as any).window = { __TAURI__: { core: { invoke } }, __TAURI_INTERNALS__: { invoke } };
}

function assertFixture(ok: boolean): asserts ok {
  if (!ok) throw new Error('Git fixture requires a single upstream/push target');
}

export function fileJournalStore(path: string) {
  return {
    async read() { try { return readFileSync(path, 'utf8'); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; } },
    async exchange(_key: string, before: string | null, after: string) {
      if (await this.read() !== before) return { swapped: false };
      writeFileSync(path + '.next', after);
      const file = openSync(path + '.next', 'r+');
      try { fsyncSync(file); } finally { closeSync(file); }
      renameSync(path + '.next', path);
      return { swapped: true };
    },
  };
}
