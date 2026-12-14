import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createWriteStream, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { spawn, spawnSync } from 'node:child_process';
import { resolve, join } from 'node:path';
const root = resolve(import.meta.dirname, '../.dgb-local/toolchains');
await mkdir(root, { recursive: true });
const report = { at: new Date().toISOString(), root, tools: {}, boundary: '隔离SDK准备与版本探针，不代表六语言Agent开发验收通过' };
async function sdk(name, metadata, algorithm, executable, args) {
  try {
    const item = await metadata();
    const zip = join(root, name + '.zip');
    const existingHash = existsSync(zip) ? createHash(algorithm).update(await readFile(zip)).digest('hex') : undefined;
    if (existingHash?.toLowerCase() !== item.hash.toLowerCase()) {
      if (item.size) {
        // 每段单独限时；保存已验证长度的段，网络中断后无需重新下载完整SDK。
        const chunks = [];
        for (let offset = 0; offset < item.size; offset += 4 * 1024 * 1024) {
          const end = Math.min(item.size - 1, offset + 4 * 1024 * 1024 - 1);
          const part = `${zip}.${item.hash.slice(0, 16)}.${offset}.part`;
          let bytes = existsSync(part) ? await readFile(part) : undefined;
          if (bytes?.length !== end - offset + 1) {
            const response = await fetch(item.url, { headers: { Range: `bytes=${offset}-${end}` }, signal: AbortSignal.timeout(90000) });
            if (response.status !== 206 || response.headers.get('content-range') !== `bytes ${offset}-${end}/${item.size}`) throw new Error('下载分段响应范围不一致');
            bytes = Buffer.from(await response.arrayBuffer());
            if (bytes.length !== end - offset + 1) throw new Error('SDK下载分段不完整');
            await writeFile(part, bytes);
          }
          chunks.push(bytes);
          console.log(`${name}: ${end + 1}/${item.size}`);
        }
        await writeFile(zip, Buffer.concat(chunks));
      } else {
        const response = await fetch(item.url, { signal: AbortSignal.timeout(300000) });
        if (!response.ok) throw new Error(`download HTTP ${response.status}`);
        await pipeline(Readable.fromWeb(response.body), createWriteStream(zip));
      }
    }
    const hash = createHash(algorithm).update(await readFile(zip)).digest('hex');
    if (hash.toLowerCase() !== item.hash.toLowerCase()) throw new Error('官方SDK校验值不一致');
    report.tools[name] = { available: false, url: item.url, hash, archiveVerified: true, extractionComplete: false };
    const dir = join(root, name);
    await mkdir(dir, { recursive: true });
    const py = (process.env.PYTHON || 'python');
    // 恢复半次解压时按大小和CRC验证已有条目，只补缺失/损坏文件。
    // 版本探针在完整条目校验之后执行，不能以go.exe先出现认定安装完成。
    const extractCode = `import pathlib,sys,zipfile,zlib
archive=zipfile.ZipFile(sys.argv[1])
root=pathlib.Path(sys.argv[2]).resolve()
repaired=0
for item in archive.infolist():
    target=(root/item.filename).resolve()
    if not target.is_relative_to(root): raise RuntimeError('archive entry escapes extraction root')
    if item.is_dir():
        target.mkdir(parents=True,exist_ok=True)
        continue
    valid=target.is_file() and target.stat().st_size==item.file_size
    if valid: valid=(zlib.crc32(target.read_bytes()) & 0xffffffff)==item.CRC
    if not valid:
        archive.extract(item,root)
        repaired+=1
    if target.stat().st_size!=item.file_size or (zlib.crc32(target.read_bytes()) & 0xffffffff)!=item.CRC:
        raise RuntimeError('extracted entry checksum mismatch')
print('Complete archive verification; repaired entries:',repaired)
`;
    await new Promise((done, fail) => {
      const child = spawn(py, ['-c', extractCode, zip, dir], { stdio: ['ignore', 'inherit', 'pipe'], windowsHide: true });
      let stderr = '', expired = false;
      child.stderr.on('data', bytes => { stderr = (stderr + bytes).slice(-8000); });
      const timer = setTimeout(() => { expired = true; child.kill(); }, 1800000);
      child.once('error', error => { clearTimeout(timer); fail(error); });
      child.once('close', code => {
        clearTimeout(timer);
        if (code === 0 && !expired) done();
        else fail(new Error(expired ? 'SDK完整解压校验超时，已有条目可恢复' : stderr || `SDK解压退出${code}`));
      });
    });
    const program = join(dir, executable);
    const probe = spawnSync(program, args, { encoding: 'utf8', timeout: 30000, env: { ...process.env, DOTNET_CLI_HOME: join(root, 'dotnet-home'), DOTNET_SKIP_FIRST_TIME_EXPERIENCE: '1', DOTNET_CLI_TELEMETRY_OPTOUT: '1' } });
    report.tools[name] = { program, url: item.url, hash, archiveVerified: true, extractionComplete: true, available: probe.status === 0, version: (probe.stdout + probe.stderr).trim(), exitCode: probe.status };
  } catch (error) { report.tools[name] = { ...report.tools[name], available: false, error: String(error) }; }
}
if (!process.env.CODEGHOST_TOOLCHAIN_ONLY || process.env.CODEGHOST_TOOLCHAIN_ONLY === 'go') await sdk('go', async () => {
  const releases = await (await fetch('https://go.dev/dl/?mode=json')).json();
  const file = releases[0].files.find(f => f.os === 'windows' && f.arch === 'amd64' && f.kind === 'archive');
  return { url: 'https://dl.google.com/go/' + file.filename, hash: file.sha256, size: file.size };
}, 'sha256', 'go/bin/go.exe', ['version']);
if (!process.env.CODEGHOST_TOOLCHAIN_ONLY || process.env.CODEGHOST_TOOLCHAIN_ONLY === 'dotnet') await sdk('dotnet', async () => {
  const releases = await (await fetch('https://builds.dotnet.microsoft.com/dotnet/release-metadata/8.0/releases.json')).json();
  const file = releases.releases[0].sdk.files.find(f => f.rid === 'win-x64' && f.name.endsWith('.zip'));
  return { url: file.url, hash: file.hash };
}, 'sha512', 'dotnet.exe', ['--version']);
for (const [name, program, args] of [
  ['java', (process.env.JAVAC || 'javac'), ['-version']],
  ['python', (process.env.PYTHON || 'python'), ['--version']],
  ['node', process.execPath, ['--version']],
]) {
  const result = spawnSync(program, args, { encoding: 'utf8', timeout: 10000 });
  report.tools[name] = { program, available: result.status === 0, version: (result.stdout + result.stderr).trim() };
}
const vcvars = process.env.VCVARS64 || 'vcvars64.bat';
report.tools.cpp = { vcvars, installed: existsSync(vcvars), available: false, note: '安装已定位，编译和环境初始化待实跑' };
const output = resolve(import.meta.dirname, '../../outputs/toolchain-availability-20260922.json');
if (process.env.CODEGHOST_TOOLCHAIN_ONLY && existsSync(output)) {
  const previous = JSON.parse(await readFile(output, 'utf8'));
  report.tools = { ...previous.tools, ...report.tools };
}
await writeFile(output, JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
const requested = process.env.CODEGHOST_TOOLCHAIN_ONLY ? [process.env.CODEGHOST_TOOLCHAIN_ONLY] : ['go', 'dotnet'];
process.exitCode = requested.every(name => report.tools[name]?.available === true) ? 0 : 1;
