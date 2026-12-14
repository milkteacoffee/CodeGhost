import { spawn } from 'node:child_process';
import { isAbsolute } from 'node:path';

export function startRefactor(workspace, request, executable = process.env.CODEGHOST_NATIVE_EXE) {
  return startNativeOperation(workspace, request, 'refactor', executable);
}

export function startNativeOperation(workspace, request, operation, executable = process.env.CODEGHOST_NATIVE_EXE, policy = {}) {
  if (!['refactor', 'binary-write', 'checkpoint', 'task-safety'].includes(operation)) throw new Error('未支持的原生操作入口');
  if (!executable || !isAbsolute(executable)) throw new Error('重构需要宿主提供绝对路径CODEGHOST_NATIVE_EXE，不允许模拟原生事务');
  const payload = JSON.stringify(request);
  if (Buffer.byteLength(payload) > 48 * 1024 * 1024) throw new Error('原生重构请求超过48MiB');
  const allowWrite = operation !== 'task-safety' || policy.allowWrite === true;
  const entry = operation === 'task-safety' ? ['refactor', '--task-safety'] : [operation];
  const child = spawn(executable, [...entry, '--workspace', workspace, ...(allowWrite ? ['--allow-write'] : [])], {
    cwd: workspace, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
  });
  let settled = false;
  const cancel = () => { if (!settled && !child.stdin.destroyed) child.stdin.write('cancel\n'); };
  const promise = new Promise((resolve, reject) => {
    const chunks = [];
    let bytes = 0;
    let diagnostic = '';
    let failure;
    const timer = setTimeout(() => {
      failure = new Error('原生重构超过120秒，已停止；请检查批次/Worktree恢复记录，不假定已回退');
      child.kill();
    }, request.operation === 'run_command' ? (Math.min(600, Math.max(1, Number(request.timeout_secs) || 120)) + 10) * 1000 : 120000);
    const finish = (error, data) => {
      if (settled) return;
      settled = true; clearTimeout(timer); child.stdin.destroy();
      if (error) reject(error); else resolve(data);
    };
    child.on('error', error => finish(error));
    child.stdin.on('error', error => { if (error.code !== 'EPIPE') { failure = error; child.kill(); } });
    child.stdout.on('data', chunk => {
      bytes += chunk.length;
      if (bytes > 32 * 1024 * 1024) { failure = new Error('重构输出超过32MiB，未截断；请检查恢复记录'); child.kill(); }
      else chunks.push(chunk);
    });
    child.stderr.on('data', chunk => { diagnostic = (diagnostic + chunk.toString()).slice(0, 2000); });
    child.on('close', code => {
      if (failure) { finish(failure); return; }
      try {
        const response = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (code !== 0 || !response.success) finish(new Error(response.error || `原生重构失败(${code})：${diagnostic}`));
        else finish(undefined, response.data);
      } catch { finish(new Error(`原生重构返回无效JSON(${code})：${diagnostic}`)); }
    });
    child.stdin.write(`${payload}\n`);
  });
  return { promise, cancel };
}
