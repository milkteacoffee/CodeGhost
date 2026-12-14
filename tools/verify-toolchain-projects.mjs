import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { resolve, join } from 'node:path';
const root = resolve(import.meta.dirname, '../../outputs/toolchain-projects-20260922');
await mkdir(root, { recursive: true });
const tools = JSON.parse(await readFile(resolve(root, '../toolchain-availability-20260922.json'), 'utf8')).tools;
const records = [];
if (process.env.CODEGHOST_DOTNET_EXE) tools.dotnet = { available: true, program: process.env.CODEGHOST_DOTNET_EXE };
if (process.env.CODEGHOST_GO_EXE) tools.go = { available: true, program: process.env.CODEGHOST_GO_EXE };
const env = { ...process.env, DOTNET_CLI_HOME: join(root, 'dotnet-home'), DOTNET_SKIP_FIRST_TIME_EXPERIENCE: '1', DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_GENERATE_ASPNET_CERTIFICATE: 'false', GOCACHE: join(root, 'go-cache'), GOPATH: join(root, 'go-path') };
const selected = process.env.CODEGHOST_VERIFY_LANGUAGE;
async function verify(language, sourceName, bad, good, command, args, prepare) {
  if (selected && selected !== language) return;
  const cwd = join(root, language); await mkdir(cwd, { recursive: true });
  if (prepare) await prepare(cwd);
  const attempts = [];
  for (const source of [bad, good]) {
    await writeFile(join(cwd, sourceName), source);
    const result = spawnSync(command, args, { cwd, env, encoding: 'utf8', timeout: 90000, maxBuffer: 4194304 });
    attempts.push({ exitCode: result.status, stdout: result.stdout, stderr: result.stderr, error: result.error?.message });
  }
  const expectedFailure = { python: /AssertionError/, java: /AssertionError: sum/, go: /--- FAIL: TestSum/, csharp: /Exception: sum/, cpp: /static_assert failed/ }[language];
  records.push({ language, passed: attempts[0].exitCode !== null && attempts[0].exitCode !== 0 && expectedFailure.test(attempts[0].stdout + attempts[0].stderr) && attempts[1].exitCode === 0, attempts });
}
await verify('python', 'test_sum.py', 'import unittest\nclass SumTest(unittest.TestCase):\n def test_sum(self): self.assertEqual(2-3,5)\n', 'import unittest\nclass SumTest(unittest.TestCase):\n def test_sum(self): self.assertEqual(2+3,5)\n', tools.python.program, ['-m', 'unittest', '-v']);
const java = process.env.JAVA || 'java';
await verify('java', 'Main.java', 'class Main { public static void main(String[] args) { if (2-3 != 5) throw new AssertionError("sum"); } }', 'class Main { public static void main(String[] args) { if (2+3 != 5) throw new AssertionError("sum"); } }', java, ['Main.java']);
if (tools.go.available) await verify('go', 'sum_test.go', 'package sum\nimport "testing"\nfunc TestSum(t *testing.T) { if 2-3 != 5 { t.Fatal("sum") } }', 'package sum\nimport "testing"\nfunc TestSum(t *testing.T) { if 2+3 != 5 { t.Fatal("sum") } }', tools.go.program, ['test', '-v', './...'], cwd => writeFile(join(cwd, 'go.mod'), 'module local/sum\ngo 1.20\n'));
if (tools.dotnet.available) await verify('csharp', 'Program.cs', 'if (2-3 != 5) throw new System.Exception("sum");', 'if (2+3 != 5) throw new System.Exception("sum");', tools.dotnet.program, ['run', '--project', 'Sum.csproj'], async cwd => {
  await writeFile(join(cwd, 'Sum.csproj'), '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>');
  await writeFile(join(cwd, 'NuGet.Config'), '<configuration><packageSources><clear /></packageSources></configuration>');
});
if (tools.cpp.installed) {
  await verify('cpp', 'main.cpp', 'static_assert(2-3 == 5, "sum");', 'static_assert(2+3 == 5, "sum");',
    process.env.CXX || 'cl.exe', ['/nologo', '/c', 'main.cpp', '/Fo:sum.obj']);
}
const expected = selected ? [selected] : ['python', 'java', 'go', 'csharp', 'cpp'];
const missing = expected.filter(language => !records.some(record => record.language === language));
const failed = records.filter(record => !record.passed).map(record => record.language);
const report = { passed: !missing.length && !failed.length, boundary: '主代理编写的真实本机工具链失败/成功自检，不是CodeGhost模型生成或六语言端到端验收。', records, missing, failed, remaining: [...missing.map(language => `${language}工具链缺失或未执行`), ...failed.map(language => `${language}真实测试失败`), 'Vue及C++链接运行见各自独立报告', '六语言CodeGhost真实模型驱动开发'] };
await writeFile(join(root, selected ? `report-${selected}.json` : 'report.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
process.exitCode = report.passed ? 0 : 1;
