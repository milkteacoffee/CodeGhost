import { spawn } from 'node:child_process';
import { dirname, isAbsolute } from 'node:path';

// A receipt is only comparable inside its originating Rust process. Never stitch
// together fingerprints from separate invocations or retry a command after EOF.
export function openVerificationSession(workspace, allowWrite, executable = process.env.CODEGHOST_NATIVE_EXE) {
  if (!executable || !isAbsolute(executable)) throw new Error('版本核对需要 CODEGHOST_NATIVE_EXE');
  const child = spawn(executable, ['refactor', '--verification-session', '--workspace', workspace,
    ...(allowWrite ? ['--allow-write'] : [])], {
    // 只读会话显式传递授权根，工具探测不从项目目录搜索程序。
    shell: false, cwd: allowWrite ? workspace : dirname(executable), windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
  });
  let active, idle;
  let sequence = 0;
  let closed = false;
  function finish(error, data) {
    const current = active;
    if (!current) return;
    clearTimeout(current.timer);
    active = undefined;
    if (!closed) {
      idle = setTimeout(close, 600000);
      idle.unref();
      child.unref(); child.stdin.unref(); child.stdout.unref();
    }
    if (error) current.reject(error); else current.resolve(data);
  }
  function close(error = new Error('版本核对宿主已关闭，命令结果需要重新核对')) {
    if (closed) return;
    closed = true;
    clearTimeout(idle);
    finish(error);
    child.stdin.destroy();
    const kill = setTimeout(() => { if (child.exitCode == null) child.kill(); }, 3000);
    kill.unref();
    child.once('close', () => clearTimeout(kill));
  }
  child.on('error', close);
  child.stdin.on('error', close);
  child.stdout.on('error', close);
  child.on('close', () => close());
  child.stdout.on('data', chunk => {
    if (!active || (active.bytes += chunk.length) > 32 * 1024 * 1024) {
      close(new Error('验证回执超出限制或没有对应请求')); return;
    }
    active.chunks.push(chunk);
    if (!chunk.includes(10)) return;
    try {
      const response = JSON.parse(Buffer.concat(active.chunks).toString('utf8'));
      if (response.id !== active.id || typeof response.success !== 'boolean') throw new Error('验证回执不匹配');
      finish(response.success ? null : new Error(response.error || '原生验证失败'), response.data);
    } catch (error) { close(error); }
  });
  function run(request) {
    if (closed || active) throw new Error('验证宿主忙碌或已关闭，未启动新操作');
    const id = ++sequence;
    const payload = JSON.stringify({ id, request }) + '\n';
    if (Buffer.byteLength(payload) > 48 * 1024 * 1024) throw new Error('验证请求超过48MiB');
    const cancel = () => {
      if (active?.id === id && !closed) child.stdin.write(JSON.stringify({ id, request: 'cancel' }) + '\n');
    };
    clearTimeout(idle);
    child.ref(); child.stdin.ref(); child.stdout.ref();
    const promise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        cancel();
        close(new Error('原生验证超时，结果待核对，不自动重试'));
      }, (Math.min(600, Math.max(1, Number(request.timeout_secs) || 120)) + 10) * 1000);
      active = { id, timer, resolve, reject, chunks: [], bytes: 0 };
      child.stdin.write(payload);
    });
    return { promise, cancel };
  }
  return { run, close, get closed() { return closed; }, get busy() { return Boolean(active); } };
}
