// 候选程序真机验收：多文件回滚 + 过期差异块保护。
// 通过 CDP 调用**真实 Tauri 命令**，不走前端模拟，也不连接用户正在使用的实例。
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const root = fileURLToPath(new URL('../../', import.meta.url));
// 证据必须落在仓库内：脚本位于 app/scripts/，上两级才是仓库根。
const outputRoot = fileURLToPath(new URL('../../outputs/', import.meta.url));
const exe = process.env.CODEGHOST_ACCEPTANCE_EXE || `${root}/app/src-tauri/target/release/codeghost.exe`;
const workspace = `${root}/.dgb-local/rollback-git-${Date.now()}`;
const port = Number(process.env.CODEGHOST_ROLLBACK_PORT || 9364);
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const results = [];

/**
 * `detail` 是通过时的证据，`failure` 是失败时的原因。
 * 两者必须分开：否则一条通过的断言也会打印失败提示，日后排查会被日志误导。
 */
function check(name, ok, detail, failure) {
  const passed = !!ok;
  results.push({ name, ok: passed, detail, failure: passed ? undefined : failure });
  console.log(passed ? 'PASS' : 'FAIL', name, passed ? (detail ?? '') : (failure || detail || ''));
}
function git(args) {
  const result = spawnSync('git', args, { cwd: workspace, encoding: 'utf8', windowsHide: true });
  if (result.status !== 0) throw Error(`git ${args.join(' ')} 失败：${result.stderr || result.stdout}`);
  return result.stdout;
}

// 拒绝在用户实例运行时接管：一旦连错进程，回滚验证会作用在用户工作区上。
const running = spawnSync('powershell.exe', ['-NoProfile', '-Command', '@(Get-Process CodeGhost -ErrorAction SilentlyContinue).Count'], { encoding: 'utf8', windowsHide: true });
assert.equal(running.status, 0);
assert.equal(running.stdout.trim(), '0', 'Do not attach to or stop a user instance');

mkdirSync(workspace, { recursive: true });
writeFileSync(`${workspace}/a.txt`, 'A0');
writeFileSync(`${workspace}/b.txt`, 'B0');
git(['init']);
git(['config', 'core.autocrlf', 'false']);
git(['config', 'user.email', 'acceptance@codeghost.local']);
git(['config', 'user.name', 'CodeGhost Acceptance']);
const lines = Array.from({ length: 30 }, (_, index) => `line ${index + 1}\n`).join('');
writeFileSync(`${workspace}/hunks.txt`, lines);
git(['add', 'a.txt', 'b.txt', 'hunks.txt']);
git(['commit', '-m', 'initial']);

let app, socket, sequence = 0;
const pending = new Map();
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(Error(`${method} timed out`)); }, 20000);
    pending.set(id, { resolve: value => { clearTimeout(timer); resolve(value); }, reject: error => { clearTimeout(timer); reject(error); } });
    socket.send(JSON.stringify({ id, method, params }));
  });
}
async function invoke(command, args) {
  const value = await send('Runtime.evaluate', {
    expression: `window.__TAURI_INTERNALS__.invoke(${JSON.stringify(command)},${JSON.stringify(args)})`,
    awaitPromise: true, returnByValue: true,
  });
  if (value.exceptionDetails) throw Error(value.exceptionDetails.exception?.description || JSON.stringify(value.exceptionDetails));
  return value.result.value;
}
/** Git 命令统一返回 { success, data, error }：失败不当作异常，交由断言判断。 */
const gitInvoke = (command, args) => invoke(command, args);

try {
  let occupied = false;
  try { await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(500) }); occupied = true; } catch {}
  assert.equal(occupied, false, 'Native acceptance port must be unused');
  app = spawn(exe, [], { cwd: root, stdio: 'ignore', windowsHide: true,
    env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}` } });
  let target;
  for (let index = 0; index < 80; index++) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      target = targets.find(item => item.type === 'page' && !item.url.includes('companion=desktop'));
      if (target) break;
    } catch {}
    await pause(500);
  }
  assert.ok(target, 'Native WebView started');
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  socket.addEventListener('message', event => {
    const result = JSON.parse(event.data), request = pending.get(result.id);
    if (request) { pending.delete(result.id); result.error ? request.reject(Error(JSON.stringify(result.error))) : request.resolve(result.result); }
  });
  let ready = false;
  for (let index = 0; index < 80; index++) {
    const response = await send('Runtime.evaluate', { expression: 'Boolean(window.__TAURI_INTERNALS__ && document.querySelector("#chatInput"))', returnByValue: true });
    if (response.result?.value) { ready = true; break; }
    await pause(250);
  }
  assert.ok(ready, 'Wait for native bridge and workbench before invoking tools');
  const authorized = await invoke('authorize_workspace', { path: workspace });
  const space = authorized.path;

  // ── 一、同一 runId 多文件回滚：首次写前基线必须保留 ──
  const runId = 'accept-rollback';
  const first = await invoke('create_checkpoint', { workspacePath: space, runId, label: '首次修改前', paths: ['a.txt'] });
  check('首次检查点只记录一个文件', first.fileCount === 1, JSON.stringify(first));
  writeFileSync(`${workspace}/a.txt`, 'A1');
  const appended = await invoke('create_checkpoint', { workspacePath: space, runId, label: '首次修改前', paths: ['a.txt', 'b.txt', 'new.txt'] });
  check('同 runId 追加累计为三个文件', appended.fileCount === 3, JSON.stringify(appended.paths));
  writeFileSync(`${workspace}/b.txt`, 'B1');
  writeFileSync(`${workspace}/new.txt`, 'created by agent');
  const report = await invoke('restore_checkpoint', { workspacePath: space, runId });
  check('回滚还原首次修改前内容', readFileSync(`${workspace}/a.txt`, 'utf8') === 'A0', `a.txt=${readFileSync(`${workspace}/a.txt`, 'utf8')}`);
  check('回滚覆盖后续追加的文件', readFileSync(`${workspace}/b.txt`, 'utf8') === 'B0', `b.txt=${readFileSync(`${workspace}/b.txt`, 'utf8')}`);
  check('原不存在的新增文件被删除', !existsSync(`${workspace}/new.txt`), JSON.stringify(report));

  // ── 二、过期差异块：内容变了即使行号相同也拒绝 ──
  const before = lines.replace('line 2\n', 'line two\n').replace('line 29\n', 'line twenty-nine\n');
  writeFileSync(`${workspace}/hunks.txt`, before);
  const hunks = (await gitInvoke('git_diff_hunks', { repoPath: space, filePath: 'hunks.txt', workspacePath: space })).data;
  check('读到两个待审差异块', Array.isArray(hunks) && hunks.length === 2, `count=${hunks?.length}`);
  const stale = hunks[0].fingerprint;
  check('差异块带指纹与补丁', Boolean(stale && hunks[0].patch), `fingerprint=${String(stale).slice(0, 12)}`);
  // 外部改了同一块：@@ 头不变，但内容已经不是用户点接受时看到的那一份。
  const changed = before.replace('line two', 'line TWO');
  writeFileSync(`${workspace}/hunks.txt`, changed);
  const rejected = await gitInvoke('git_accept_hunk', { repoPath: space, filePath: 'hunks.txt', hunkIndex: 0, hunkFingerprint: stale, workspacePath: space });
  check('过期指纹被拒绝', rejected.success === false && String(rejected.error).includes('已被外部修改'), rejected.error || 'unexpectedly accepted');
  check('拒绝后文件内容未被改动', readFileSync(`${workspace}/hunks.txt`, 'utf8') === changed, 'hunks.txt 保持 line TWO', 'content changed despite rejection');
  check('拒绝后没有产生暂存内容', git(['diff', '--cached']).trim() === '', '暂存区为空', 'staged diff was written');
  // 刷新后拿到新指纹：同一个块应当可以正常接受。
  const fresh = (await gitInvoke('git_diff_hunks', { repoPath: space, filePath: 'hunks.txt', workspacePath: space })).data;
  const accepted = await gitInvoke('git_accept_hunk', { repoPath: space, filePath: 'hunks.txt', hunkIndex: 0, hunkFingerprint: fresh[0].fingerprint, workspacePath: space });
  check('刷新后新指纹可接受', accepted.success === true, accepted.error || '');
  const staged = git(['diff', '--cached']);
  check('接受的块进入暂存区', staged.includes('line TWO'), staged.slice(0, 120));
  const remaining = (await gitInvoke('git_diff_hunks', { repoPath: space, filePath: 'hunks.txt', workspacePath: space })).data;
  check('只剩第二个块待审', remaining.length === 1, `count=${remaining.length}`);
  const rejectedHunk = await gitInvoke('git_reject_hunk', { repoPath: space, filePath: 'hunks.txt', hunkIndex: 0, hunkFingerprint: remaining[0].fingerprint, workspacePath: space });
  check('剩余块可被拒绝', rejectedHunk.success === true, rejectedHunk.error || '');
  const after = readFileSync(`${workspace}/hunks.txt`, 'utf8');
  check('拒绝后工作区恢复该块', after.includes('line 29') && !after.includes('line twenty-nine'), '工作区已恢复 line 29', 'worktree not restored');
  check('已接受内容不受拒绝影响', git(['diff', '--cached']).includes('line TWO'), '暂存区仍保留已接受块', 'staged content lost');

  console.log('PASS 候选程序真机验收：多文件回滚保留首次基线、新增文件回滚删除、过期差异块被拒绝且可刷新后重试。');
} catch (error) {
  results.push({ name: '候选程序真机验收异常', ok: false, detail: String(error) });
  console.error(error);
  process.exitCode = 1;
} finally {
  if (socket?.readyState === WebSocket.OPEN) { await invoke('plugin:window|close', { label: 'main' }).catch(() => {}); socket.close(); }
  for (const request of pending.values()) request.reject(Error('Acceptance finished'));
  for (let index = 0; app && app.exitCode === null && index < 20; index++) await pause(200);
  if (app && app.exitCode === null) app.kill();
  mkdirSync(outputRoot, { recursive: true });
  writeFileSync(`${outputRoot}/CodeGhost-rollback-git-native-acceptance.json`, JSON.stringify({
    testedAt: new Date().toISOString(), exe, workspace,
    sha256: existsSync(exe) ? createHash('sha256').update(readFileSync(exe)).digest('hex') : null,
    results,
    boundary: '仅验证打包程序的真实 IPC 行为；不含真实供应商请求、磁盘故障原子性与整文件批量操作。',
  }, null, 2));
  console.log('Evidence:', `${outputRoot}/CodeGhost-rollback-git-native-acceptance.json`);
}
