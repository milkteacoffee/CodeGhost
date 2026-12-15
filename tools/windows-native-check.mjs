import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const suites = [
  'web_fetch::', 'model_broker::', 'file_intent::', 'process_intent::',
  'command_intent::', 'child_environment::', 'container_policy::',
  'git_tools::push_intent::', 'mcp::tests::', 'review_security_tests::',
  'verification::verification_ecosystems_tests::',
];
const stage = process.argv[2];
if (!['build', 'test'].includes(stage)) throw new Error('需要指定 build 或 test');
const args = ['test', '--locked', '--manifest-path', 'app/src-tauri/Cargo.toml', '--lib',
  '--color', 'never', '--message-format=short'];
if (stage === 'build') args.push('--no-run');
else args.push('--', '--test-threads=2', ...suites);
const cwd = fileURLToPath(new URL('../', import.meta.url));
const env = { ...process.env };
if (stage === 'test') {
  // 推送正例使用本地裸仓，路径即远端 URL。使用独立的短路径和 Git 配置，保留仓内的重写拒绝测试。
  const parent = join(cwd, '.dgb-local');
  mkdirSync(parent, { recursive: true });
  const temp = mkdtempSync(join(parent, 'native-'));
  if (/\s/.test(temp)) throw new Error('本地推送正例需要路径不含空白的检出目录');
  writeFileSync(join(temp, '.gitconfig'), '[push]\n\tdefault = simple\n', { flag: 'wx' });
  Object.assign(env, { TEMP: temp, TMP: temp, HOME: temp, XDG_CONFIG_HOME: temp });
}
const result = spawnSync('cargo', args, {
  cwd, env, windowsHide: true,
  encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
});
if (result.error) throw result.error;
const lines = (result.stderr + '\n' + result.stdout).split(/\r?\n/);
const passed = new Set();
const failures = new Set();
for (const line of lines) {
  const row = /^test ([a-zA-Z0-9_:]+) \.\.\. (ok|FAILED)$/.exec(line);
  if (row?.[2] === 'ok') passed.add(row[1]);
  if (row?.[2] === 'FAILED') failures.add(row[1]);
  // 公开检查项只报告用例、编译诊断位置及错误编号，不转发断言数据、路径参数或请求内容。
  const panic = /panicked at (src[\\/][\w./\\-]+\.rs:\d+:\d+)/.exec(line);
  const compiler = /\b((?:src[\\/])?[\w.-]+\.rs:\d+:\d+): error(?:\[(E\d+)\])?/.exec(line);
  const crate = /(?:failed to run custom build command for|could not compile) .([\w-]+)/.exec(line);
  const os = /\bos error (\d+)\b/.exec(line);
  const linker = /\b(LNK\d{4}|C\d{4})\b/.exec(line);
  if (panic) failures.add(panic[1]);
  if (compiler) failures.add(compiler[1] + ' ' + (compiler[2] ?? 'Rust'));
  if (linker && line.includes('error')) failures.add(linker[1]);
  if (crate) failures.add('crate ' + crate[1]);
  if (os && result.status !== 0) failures.add('OS ' + os[1]);
  if (result.status !== 0 && line.includes('Err')) {
    for (const reason of ['地址重写', '无法读取准确推送目标', '单分支 upstream', '无内嵌凭据',
      'Git 实际工作树', '工作区外', '拒绝通过链接', '无法核对写入路径', '无法访问', 'split index']) {
      if (line.includes(reason)) failures.add('Git ' + reason);
    }
  }
}
if (result.status === 0 && stage === 'test') {
  for (const suite of suites) {
    if (![...passed].some(name => name.startsWith(suite))) failures.add('没有执行成功用例 ' + suite);
  }
}
if (result.status !== 0 || failures.size) {
  for (const item of failures) console.error('::error title=Windows Rust::' + item);
  if (!failures.size) console.error('::error title=Windows Rust::' + stage + ' cargo ' + result.status);
  process.stderr.write(result.stderr);
  process.stderr.write(result.stdout);
  process.exitCode = 1;
} else {
  console.log(stage === 'build' ? '原生测试编译通过' : '原生专项通过 ' + passed.size + ' 项');
  for (const line of lines) if (line.startsWith('test result:')) console.log(line);
}
