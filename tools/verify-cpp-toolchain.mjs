import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
const output = resolve(import.meta.dirname, '../../outputs/cpp-toolchain-20260923');
mkdirSync(output, { recursive: true });
const vcvars = process.env.VCVARS64 || 'vcvars64.bat';
const init = spawnSync(process.env.ComSpec || 'C:/Windows/System32/cmd.exe', ['/d', '/s', '/c', `""${vcvars.replaceAll('/', '\\')}" >nul && set"`], { encoding: 'utf8', windowsVerbatimArguments: true, timeout: 30000 });
const env = {};
for (const line of (init.stdout || '').split(/\r?\n/)) {
  const i = line.indexOf('=');
  if (i > 0) env[line.slice(0, i)] = line.slice(i + 1);
}
const record = r => ({ exitCode: r.status, stdout: r.stdout, stderr: r.stderr, error: r.error?.message });
const attempts = [];
if (init.status === 0 && env.INCLUDE && env.LIB) {
  for (const operator of ['-', '+']) {
    writeFileSync(join(output, 'main.cpp'), `#include <cstdio>\nint main() { int total = 2 ${operator} 3; if (total != 5) { std::fprintf(stderr, "sum assertion failed: %d\\n", total); return 1; } std::puts("sum=5"); return 0; }\n`);
    const build = spawnSync(process.env.CXX || 'cl.exe', ['/nologo', '/EHsc', 'main.cpp', '/Fe:sum.exe'], { cwd: output, env, encoding: 'utf8', timeout: 60000 });
    const run = build.status === 0 ? spawnSync(join(output, 'sum.exe'), [], { cwd: output, env, encoding: 'utf8', timeout: 10000 }) : undefined;
    attempts.push({ build: record(build), run: run && record(run) });
  }
}
const report = { passed: attempts.length === 2 && attempts.every(a => a.build.exitCode === 0) && attempts[0].run?.exitCode === 1 && /sum assertion failed/.test(attempts[0].run?.stderr) && attempts[1].run?.exitCode === 0 && /sum=5/.test(attempts[1].run?.stdout), initialization: { exitCode: init.status, error: init.error?.message, stderr: init.stderr, hasInclude: !!env.INCLUDE, hasLib: !!env.LIB }, attempts, boundary: '真实MSVC编译、链接与程序运行断言；主代理编写fixture，不是CodeGhost模型驱动项目验收。' };
writeFileSync(join(output, 'report.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
process.exitCode = report.passed ? 0 : 1;
