import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, realpath, lstat, mkdir, mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const filename = process.env.CODEGHOST_NATIVE_EXE;
const expected = process.env.CODEGHOST_NATIVE_EXPECTED_SHA;
assert(filename && path.isAbsolute(filename), '须显式指定本轮候选原生宿主，不回退旧EXE');
assert.match(expected ?? '', /^[a-f0-9]{64}$/);
const host = await realpath(filename);
assert.equal(path.resolve(filename).toLowerCase(), host.toLowerCase());
assert.equal((await lstat(filename)).isSymbolicLink(), false);
const relative = path.relative(path.join(root, '.dgb-local/frontend-candidates'), host).replaceAll('\\', '/');
assert.match(relative, /^build-[^/]+\/complete-package\/(?:[^/]+\/)*CodeGhost\.exe$/i);
assert.equal(createHash('sha256').update(await readFile(host)).digest('hex'), expected);
const evidence = path.join(root, '.dgb-local/shell-recovery-20261212/native-workspaces');
await mkdir(evidence, { recursive: true });
const workspace = await mkdtemp(path.join(evidence, 'env-'));
const operationId = randomUUID(), argumentsDigest = createHash('sha256').update('synthetic-shell-call').digest('hex');
const environment = { CODEGHOST_OPERATION_ID: operationId, CODEGHOST_ARGUMENTS_DIGEST: argumentsDigest };
const source = "console.log(JSON.stringify({id:process.env.CODEGHOST_OPERATION_ID,digest:process.env.CODEGHOST_ARGUMENTS_DIGEST,parent:process.env.CODEGHOST_PARENT_FIXTURE,key:process.env.CODEGHOST_API_KEY}));process.exitCode=Number(process.argv[1])";
async function command(code) {
  const request = { operation: 'run_command', cmd: process.execPath, args: ['-e', source, String(code)], cwd: '.', timeout_secs: 5, env: environment, track_workspace_changes: false };
  return new Promise((resolve, reject) => {
    const child = spawn(host, ['refactor', '--workspace', workspace, '--allow-write'], {
      cwd: workspace, windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}), TEMP: workspace, TMP: workspace,
        CODEGHOST_PARENT_FIXTURE: 'synthetic-must-not-inherit', CODEGHOST_API_KEY: 'synthetic-not-a-real-key' },
    });
    let output = '', error = '', overflow = false;
    const timer = setTimeout(() => { child.kill(); reject(new Error('本轮原生Shell验证超过20秒')); }, 20000);
    child.stdout.on('data', chunk => { output += chunk; if (output.length > 1048576) { overflow = true; child.kill(); } });
    child.stderr.on('data', chunk => { if (error.length < 4000) error += chunk; });
    child.on('error', failure => { clearTimeout(timer); reject(failure); });
    child.stdin.on('error', failure => { if (failure.code !== 'EPIPE') { clearTimeout(timer); reject(failure); } });
    child.on('close', status => {
      clearTimeout(timer); child.stdin.destroy();
      try { assert.equal(overflow, false); assert.equal(status, 0, error || output); const envelope = JSON.parse(output);
        assert.equal(envelope.success, true, envelope.error); resolve(envelope.data);
      } catch (failure) { reject(failure); }
    });
    child.stdin.write(JSON.stringify(request) + '\n');
  });
}
test('当前散列匹配宿主传递两项恢复环境且不继承父级凭据变量', async () => {
  const result = await command(0);
  assert.equal(result.success, true); assert.equal(result.exit_code, 0);
  assert.deepEqual(JSON.parse(result.stdout), { id: operationId, digest: argumentsDigest });
});
test('恢复环境正确仍保留真实非零退出码，不伪造本地验证通过', async () => {
  const result = await command(7);
  assert.equal(result.success, false); assert.equal(result.exit_code, 7);
  assert.deepEqual(JSON.parse(result.stdout), { id: operationId, digest: argumentsDigest });
});
