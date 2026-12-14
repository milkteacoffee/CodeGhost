import { spawn } from 'node:child_process';
import { isAbsolute } from 'node:path';

export function inspectCode(workspace, request, executable = process.env.CODEGHOST_NATIVE_EXE) {
  if (!executable || !isAbsolute(executable)) throw new Error('原生索引不可用：请从CodeGhost run启动，或由宿主提供绝对路径CODEGHOST_NATIVE_EXE；不会退回伪造索引');
  const payload = JSON.stringify(request);
  if (Buffer.byteLength(payload) > 16384) throw new Error('原生索引请求超过16KiB');
  return new Promise((resolve, reject) => {
    const child = spawn(executable, ['inspect', '--workspace', workspace], {
      cwd: workspace, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    });
    const chunks = [];
    let outputBytes = 0;
    let diagnostic = '';
    let settled = false;
    const finish = (error, data) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error); else resolve(data);
    };
    const timer = setTimeout(() => { child.kill(); finish(new Error('原生索引超过60秒，未返回结果')); }, 60000);
    child.on('error', error => finish(error));
    child.stdin.on('error', error => finish(error));
    child.stdout.on('data', chunk => {
      outputBytes += chunk.length;
      if (outputBytes > 4 * 1024 * 1024) { child.kill(); finish(new Error('原生索引输出超过4MiB，拒绝静默截断')); }
      else chunks.push(chunk);
    });
    child.stderr.on('data', chunk => { diagnostic = (diagnostic + chunk.toString()).slice(0, 2000); });
    child.on('close', code => {
      if (settled) return;
      try {
        const response = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (code !== 0 || !response.success) finish(new Error(response.error || `原生索引失败（${code}）：${diagnostic}`));
        else finish(null, response.data);
      } catch { finish(new Error(`原生索引返回无效JSON（${code}）：${diagnostic}`)); }
    });
    child.stdin.end(payload);
  });
}
