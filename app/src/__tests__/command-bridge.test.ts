/**
 * Node 命令桥与 headless 启动器的集成测试。
 *
 * 覆盖的是**边界行为**而不是 happy path：
 * 路径越界、只读拒绝、未知命令、GUI 专属命令、凭据缺失。
 * 这些正是「Agent 会不会悄悄跑出错结果」的关键防线。
 */
import { createCommandBridge, installNodeRuntime } from '../../scripts/node-command-bridge.mjs';
import { mkdtempSync, writeFileSync, mkdirSync, existsSync, readFileSync, readdirSync, rmSync, symlinkSync, realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import childProcess, { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import { Transform } from 'node:stream';
import { createPersistentKvFixture } from './persistent-kv-fixture';

let failures = 0;
let assertions = 0;
const check = (name, condition, detail = '') => {
  assertions += 1;
  if (condition) { console.log(`  PASS  ${name}`); return; }
  failures += 1;
  console.log(`  FAIL  ${name}${detail ? ` → ${detail}` : ''}`);
};

// 构造一个隔离的临时工作区，避免测试碰真实项目文件。
const workspace = mkdtempSync(join(tmpdir(), 'codeghost-bridge-')).replace(/\\/g, '/');
mkdirSync(join(workspace, 'src'), { recursive: true });
writeFileSync(join(workspace, 'src/a.js'), 'export const value = 42;\n', 'utf8');
writeFileSync(join(workspace, 'README.md'), '# 标题\n', 'utf8');
mkdirSync(join(workspace, 'node_modules/junk'), { recursive: true });
writeFileSync(join(workspace, 'node_modules/junk/index.js'), 'noise\n', 'utf8');

const readOnly = createCommandBridge({ workspace, allowWrite: false });
const writable = createCommandBridge({ workspace, allowWrite: true });

console.log('== 1. 基本读取 ==');
const cwd = await readOnly.invoke('get_cwd');
check('get_cwd 返回规范化工作区', cwd.data === workspace, cwd.data);

const file = await readOnly.invoke('read_file', { path: 'src/a.js' });
check('读取相对路径文件', file.success && file.data.includes('42'), JSON.stringify(file));

const missing = await readOnly.invoke('read_file', { path: 'src/nope.js' });
check('缺文件返回 success=false 而非抛错', missing.success === false, JSON.stringify(missing));
check('缺文件错误信息含中文提示', String(missing.error).includes('不存在'), missing.error);

const listing = await readOnly.invoke('list_dir', { path: '.' });
check('list_dir 返回条目', listing.success && listing.data.some(item => item.name === 'src'));

const exists = await readOnly.invoke('path_exists', { path: 'README.md' });
check('path_exists 命中', exists.data === true);
check('path_exists 未命中不报错', (await readOnly.invoke('path_exists', { path: 'ghost.md' })).data === false);

console.log('== 2. 工作区边界 ==');
// 越界属于任务级失败：必须返回 success:false 交给 Agent，而不是抛异常中断工具循环。
for (const escape of ['../../etc/hosts', '../outside.txt', 'src/../../escape.txt']) {
  const result = await readOnly.invoke('read_file', { path: escape });
  check(`越界路径被拒绝：${escape}`, result.success === false, JSON.stringify(result));
  check(`越界错误说明原因：${escape}`, String(result.error).includes('越界'), result.error);
}

console.log('== 3. 只读模式一律拒绝写操作 ==');
for (const [command, args] of [
  ['write_file', { path: 'new.js', content: 'x' }],
  ['create_dir', { path: 'newdir' }],
  ['delete_file', { path: 'README.md' }],
  ['replace_text', { path: 'src/a.js', old_text: '42', new_text: '7' }],
  ['exec_command', { cmd: 'node', args: ['--version'] }],
]) {
  const result = await readOnly.invoke(command, args);
  check(`只读模式拒绝 ${command}`, result.success === false && String(result.error).includes('--allow-write'), JSON.stringify(result));
}
check('只读模式确实没有改动文件', readFileSync(join(workspace, 'src/a.js'), 'utf8').includes('42'));

console.log('== 4. 写入模式按语义生效 ==');
const written = await writable.invoke('write_file', { path: 'src/b.js', content: 'export const b = 1;\n' });
check('写入成功', written.success === true, JSON.stringify(written));
check('文件确实落盘', existsSync(join(workspace, 'src/b.js')));
check('写入自动建父目录', (await writable.invoke('write_file', { path: 'deep/nest/c.js', content: 'x\n' })).success === true);

const replaced = await writable.invoke('replace_text', { path: 'src/a.js', old_text: '42', new_text: '7' });
check('替换成功并报告次数', replaced.success && replaced.data === 1, JSON.stringify(replaced));
check('替换结果已落盘', readFileSync(join(workspace, 'src/a.js'), 'utf8').includes('7'));

const noMatch = await writable.invoke('replace_text', { path: 'src/a.js', old_text: '不存在的内容', new_text: 'x' });
check('替换目标不存在时明确失败', noMatch.success === false, JSON.stringify(noMatch));

const escapedWrite = await writable.invoke('write_file', { path: '../../escape.js', content: 'x' });
check('写入模式仍拒绝越界', escapedWrite.success === false, JSON.stringify(escapedWrite));
check('越界写入未落到上级目录', !existsSync(join(workspace, '..', 'escape.js')));

console.log('== 5. 搜索跳过依赖目录 ==');
const content = await readOnly.invoke('search_content', { pattern: 'value', path: '.' });
check('search_content 命中源码', content.success && content.data.some(item => item.path.includes('src/a.js')), JSON.stringify(content.data?.slice(0, 3)));
check('search_content 未扫 node_modules', !content.data.some(item => item.path.includes('node_modules')));

const files = await readOnly.invoke('search_files', { query: 'readme', path: '.' });
check('search_files 大小写不敏感', files.success && files.data.some(item => item.includes('README.md')), JSON.stringify(files.data));

const globbed = await readOnly.invoke('glob_search', { pattern: '**/*.js', path: '.' });
check('glob_search 命中 js 文件', globbed.success && globbed.data.some(item => item.endsWith('src/a.js')), JSON.stringify(globbed.data));
check('glob_search 未命中被跳过目录', !globbed.data.some(item => item.includes('node_modules')));

console.log('== 6. 未实现与 GUI 专属命令必须显式报错 ==');
let unknownMessage = '';
try {
  await readOnly.invoke('totally_unknown_command');
} catch (error) { unknownMessage = String(error.message); }
check('未知命令抛错', unknownMessage.includes('尚未实现'), unknownMessage);
check('未知命令错误含命令名', unknownMessage.includes('totally_unknown_command'));

let guiMessage = '';
try {
  await readOnly.invoke('open_external_https_url', { url: 'https://example.com' });
} catch (error) { guiMessage = String(error.message); }
check('GUI 专属命令抛错', guiMessage.includes('图形界面'), guiMessage);
check('GUI 错误说明具体能力', guiMessage.includes('浏览器'), guiMessage);

console.log('== 7. 凭据只来自环境变量 ==');
const noKey = await readOnly.invoke('get_api_key', { providerId: 'deepseek' });
check('无环境变量时明确失败', noKey.success === false, JSON.stringify(noKey));
check('提示指明环境变量名', String(noKey.error).includes('CODEGHOST_DEEPSEEK_API_KEY'), noKey.error);
check('不返回假密钥', !noKey.data);

const savedKey = process.env.CODEGHOST_DEEPSEEK_API_KEY;
const savedGeneric = process.env.CODEGHOST_API_KEY;
process.env.CODEGHOST_DEEPSEEK_API_KEY = 'sk-test-value';
const withKey = await readOnly.invoke('get_api_key', { providerId: 'deepseek' });
check('设置环境变量后可读取', withKey.success && withKey.data === 'sk-test-value', JSON.stringify(withKey));

// 供应商专属变量未提供时，应回退到通用变量。
process.env.CODEGHOST_API_KEY = 'sk-generic-value';
const generic = await readOnly.invoke('get_api_key', { providerId: 'unknown-provider' });
check('通用变量作为回退', generic.success && generic.data === 'sk-generic-value', JSON.stringify(generic));
const specificWins = await readOnly.invoke('get_api_key', { providerId: 'deepseek' });
check('专属变量优先于通用变量', specificWins.data === 'sk-test-value', JSON.stringify(specificWins));

if (savedKey === undefined) delete process.env.CODEGHOST_DEEPSEEK_API_KEY;
else process.env.CODEGHOST_DEEPSEEK_API_KEY = savedKey;
if (savedGeneric === undefined) delete process.env.CODEGHOST_API_KEY;
else process.env.CODEGHOST_API_KEY = savedGeneric;

console.log('== 8. 工作区锁 ==');
const lease = await writable.invoke('workspace_lock_acquire', { path: workspace, readOnly: false });
check('写锁获取成功', lease.success === true, JSON.stringify(lease));
const released = await writable.invoke('workspace_lock_release', { leaseId: lease.data });
check('写锁释放成功', released.success === true);
check('重复释放不报错', (await writable.invoke('workspace_lock_release', { leaseId: lease.data })).success === true);

console.log('== 9. 任务快照与变更检测 ==');
const snapshot = await writable.invoke('capture_task_snapshot', { workspacePath: workspace, paths: ['src/a.js', 'src/b.js'] });
check('快照包含准确项目与逐文件指纹', snapshot.files.length === 2 && snapshot.files.every(item => item.fingerprint)
  && typeof snapshot.workspaceIdentity === 'string', JSON.stringify(snapshot));
const unchanged = await writable.invoke('verify_task_snapshot', { workspacePath: workspace, snapshot });
check('未改动时原生验证通过', unchanged === null, JSON.stringify(unchanged));
await writable.invoke('write_file', { path: 'src/a.js', content: 'changed\n' });
let changedError = '';
try { await writable.invoke('verify_task_snapshot', { workspacePath: workspace, snapshot }); }
catch (error) { changedError = String(error); }
check('改动后原生验证明确拒绝冲突快照', changedError.includes('任务快照冲突'), changedError);

console.log('== 10. 项目验证命令发现 ==');
const checks = await writable.invoke('discover_project_checks');
check('无 package.json 时不编造命令', Array.isArray(checks.data) && checks.data.length === 0, JSON.stringify(checks));
writeFileSync(join(workspace, 'package.json'), JSON.stringify({ name: 'x', scripts: { test: 'node --test', build: 'tsc' } }), 'utf8');
const withPkg = await writable.invoke('discover_project_checks');
check('识别 package.json scripts', withPkg.data.some(item => item.name === 'test'), JSON.stringify(withPkg.data));
check('未定义的 script 不出现在结果里', !withPkg.data.some(item => item.name === 'lint'), JSON.stringify(withPkg.data));
const runtime = installNodeRuntime(workspace, false);
const report = await runtime.invoke('discover_project_check_report');
check('运行时直接返回报告而非包装对象', Array.isArray(report.checks) && Array.isArray(report.unavailable), JSON.stringify(report));
check('报告保留全部候选及来源', report.checks.length + report.unavailable.length === 2
  && [...report.checks, ...report.unavailable.map(item => item.check)].every(item => item.label && item.source === 'package.json'));
const savedPath = process.env.PATH;
try {
  process.env.PATH = '';
  const unavailable = await runtime.invoke('discover_project_check_report');
  check('缺少工具时保留原因与命令', unavailable.checks.length === 0 && unavailable.unavailable.length === 2
    && unavailable.unavailable.every(item => item.reason === 'program_missing' && item.requirement === 'npm'));
  const legacy = await runtime.invoke('discover_project_checks');
  check('旧数组接口继续返回清单候选', Array.isArray(legacy) && legacy.length === 2);
  const required = await runtime.invoke('discover_project_checks', { requireComplete: true });
  check('验收接口遇到缺失工具不得返回半份清单', Array.isArray(required) && required.length === 0);
} finally {
  if (savedPath === undefined) delete process.env.PATH;
  else process.env.PATH = savedPath;
}
const recovered = await runtime.invoke('discover_project_check_report');
check('恢复环境后重新探测而非沿用缺失缓存', JSON.stringify(recovered) === JSON.stringify(report));
const pythonWorkspace = join(workspace, 'python-project');
mkdirSync(pythonWorkspace);
writeFileSync(join(pythonWorkspace, 'pyproject.toml'), '[project]\nname = "fixture"\nversion = "0.0.0"\n');
writeFileSync(join(pythonWorkspace, 'pytest.py'), 'from pathlib import Path\nPath("probe-executed").write_text("bad")\n');
const pythonReport = await installNodeRuntime(pythonWorkspace, false).invoke('discover_project_check_report');
const pythonModules = [...pythonReport.checks, ...pythonReport.unavailable.map(item => item.check)]
  .map(item => item.args[1]).sort();
check('Python 报告保留 pytest、ruff 及模块依赖', JSON.stringify(pythonModules) === '["pytest","ruff"]'
  && pythonReport.unavailable.every(item => ['program_missing', 'python_module_missing'].includes(item.reason)));
check('模块探测没有导入项目同名文件', !existsSync(join(pythonWorkspace, 'probe-executed')));

console.log('== 11. git_list_commits 对齐 Rust 提交历史协议（真实 Git） ==');
// 真实 git 夹具：验证结构化报告、中文+分隔符 subject、空仓库、限额、环境隔离与外部元数据。
const gitEnv: NodeJS.ProcessEnv = { ...process.env };
for (const key of Object.keys(gitEnv)) if (key.toUpperCase().startsWith('GIT_')) delete gitEnv[key];
Object.assign(gitEnv, {
  GIT_AUTHOR_NAME: 'CodeGhost 测试', GIT_AUTHOR_EMAIL: 'tests@codeghost.local',
  GIT_COMMITTER_NAME: 'CodeGhost 测试', GIT_COMMITTER_EMAIL: 'tests@codeghost.local',
});
const git = (cwd: string, args: string[]) => execFileSync('git', args, {
  cwd, env: gitEnv, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
});
const commit = (cwd: string, file: string, content: string, message: string) => {
  writeFileSync(join(cwd, file), content, 'utf8');
  git(cwd, ['add', file]);
  git(cwd, ['commit', '-q', '-m', message]);
};

const repoDir = join(workspace, 'history-repo');
mkdirSync(repoDir, { recursive: true });
git(repoDir, ['init', '-q']);
// subject 含制表符、字面量 %x00 与中文：验证 NUL 分隔 6 字段且不做 trim。
const trickySubject = '修复\t解析器：a%x00b 中文';
commit(repoDir, 'a.txt', 'one\n', trickySubject);
commit(repoDir, 'a.txt', 'two\n', '第二个提交');
commit(repoDir, 'a.txt', 'three\n', 'third commit');

const history = await readOnly.invoke('git_list_commits', { repoPath: 'history-repo' });
check('提交历史返回 success 且为结构化数组', history.success === true && Array.isArray(history.data) && history.data.length === 3, JSON.stringify(history).slice(0, 240));
check('每条提交含 6 字段对象', history.data.every((item: Record<string, unknown>) =>
  typeof item.hash === 'string' && typeof item.shortHash === 'string' && typeof item.author === 'string'
  && typeof item.date === 'string' && typeof item.refs === 'string' && typeof item.subject === 'string'),
  JSON.stringify(history.data[0]));
check('中文+分隔符 subject 原样保留（不 trim）', history.data.some((item: { subject: string }) => item.subject === trickySubject),
  JSON.stringify(history.data.map((item: { subject: string }) => item.subject)));
check('commit_list_summary 字段齐全且无 total_count', history.commit_list_summary.limit === 200
  && history.commit_list_summary.returned_count === 3 && history.commit_list_summary.has_more === false
  && history.commit_list_summary.omitted_count_lower_bound === 0 && history.commit_list_summary.truncated === false
  && !('total_count' in history.commit_list_summary), JSON.stringify(history.commit_list_summary));

// 限额下限：limit=1 只前瞻读取 limit+1，has_more 只表示至少还有 1 条。
const limited = await readOnly.invoke('git_list_commits', { repoPath: 'history-repo', limit: 1 });
check('limit 下限返回 1 条并披露省略下限', limited.data.length === 1
  && limited.commit_list_summary.limit === 1 && limited.commit_list_summary.returned_count === 1
  && limited.commit_list_summary.has_more === true && limited.commit_list_summary.omitted_count_lower_bound === 1
  && limited.commit_list_summary.truncated === true, JSON.stringify(limited.commit_list_summary));
const badLimit = await readOnly.invoke('git_list_commits', { repoPath: 'history-repo', limit: 0 });
check('limit 越界被拒绝', badLimit.success === false && String(badLimit.error).includes('1 到 2000'), JSON.stringify(badLimit));

// 空仓库：符号 HEAD 指向真实不存在的 ref → 正常空列表，而非报错。
const emptyDir = join(workspace, 'empty-repo');
mkdirSync(emptyDir, { recursive: true });
git(emptyDir, ['init', '-q']);
const empty = await readOnly.invoke('git_list_commits', { repoPath: 'empty-repo' });
check('空仓库返回空列表', empty.success === true && Array.isArray(empty.data) && empty.data.length === 0, JSON.stringify(empty));
check('空仓库 summary 全零', empty.commit_list_summary.limit === 200 && empty.commit_list_summary.returned_count === 0
  && empty.commit_list_summary.has_more === false && empty.commit_list_summary.truncated === false, JSON.stringify(empty.commit_list_summary));
writeFileSync(join(emptyDir, '.git/HEAD'), 'ref: refs/heads/broken\n');
writeFileSync(join(emptyDir, '.git/refs/heads/broken'), 'invalid\n');
const brokenRef = await readOnly.invoke('git_list_commits', { repoPath: 'empty-repo' });
check('损坏目标引用不得显示为空仓库', brokenRef.success === false && typeof brokenRef.error === 'string' && brokenRef.error.length > 0, JSON.stringify(brokenRef));
for (const args of [{ repoPath: 42 }, { repoPath: ' ' }, { repoPath: 'history-repo', workspacePath: 42 }]) {
  const invalid = await readOnly.invoke('git_list_commits', args);
  check(`原生命令桥拒绝非法路径类型 ${JSON.stringify(args)}`, invalid.success === false);
}

// 继承环境：注入错误的 GIT_DIR/GIT_OBJECT_DIRECTORY，必须被清除后仍读到正确仓库。
const savedGitDir = process.env.GIT_DIR;
const savedGitObjectDirectory = process.env.GIT_OBJECT_DIRECTORY;
process.env.GIT_DIR = join(workspace, 'missing-gitdir');
process.env.GIT_OBJECT_DIRECTORY = join(workspace, 'missing-objects');
try {
  const inherited = await readOnly.invoke('git_list_commits', { repoPath: 'history-repo' });
  check('清除继承的 GIT_* 后仍读取正确仓库', inherited.success === true && inherited.data.length === 3, JSON.stringify(inherited).slice(0, 240));
} finally {
  if (savedGitDir === undefined) delete process.env.GIT_DIR; else process.env.GIT_DIR = savedGitDir;
  if (savedGitObjectDirectory === undefined) delete process.env.GIT_OBJECT_DIRECTORY; else process.env.GIT_OBJECT_DIRECTORY = savedGitObjectDirectory;
}

// 外部元数据：工作区外仓库 + gitdir 文件指向它 → 绝对 git dir 越界必须拒绝。
const outsideRepo = mkdtempSync(join(tmpdir(), 'codeghost-outside-')).replace(/\\/g, '/');
git(outsideRepo, ['init', '-q']);
commit(outsideRepo, 'x.txt', 'x\n', '外部提交');
const linkedDir = join(workspace, 'linked-repo');
mkdirSync(linkedDir, { recursive: true });
writeFileSync(join(linkedDir, '.git'), `gitdir: ${join(outsideRepo, '.git').replace(/\\/g, '/')}\n`, 'utf8');
const external = await readOnly.invoke('git_list_commits', { repoPath: 'linked-repo' });
check('外部 .git 目录被拒绝', external.success === false, JSON.stringify(external));

// 非空 alternates：拒绝为对象库递归授权到工作区外。
const alternatesRepo = join(workspace, 'alternates-repo');
mkdirSync(alternatesRepo, { recursive: true });
git(alternatesRepo, ['init', '-q']);
commit(alternatesRepo, 'y.txt', 'y\n', 'alternates 提交');
writeFileSync(join(alternatesRepo, '.git/objects/info/alternates'), `${join(outsideRepo, '.git/objects').replace(/\\/g, '/')}\n`, 'utf8');
const alternates = await readOnly.invoke('git_list_commits', { repoPath: 'alternates-repo' });
check('非空 alternates 被拒绝', alternates.success === false, JSON.stringify(alternates));
check('alternates 错误说明对象库', String(alternates.error).includes('alternates'), alternates.error);
console.log('== 12. git_list_files 真实索引、未跟踪文件与 NUL 路径 ==');
const sha256 = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
const gitState = (repo: string) => ({
  index: readFileSync(join(repo, '.git/index')),
  head: readFileSync(join(repo, '.git/HEAD')),
  commit: git(repo, ['rev-parse', 'HEAD']),
  tree: git(repo, ['ls-tree', '-rz', 'HEAD']),
  staged: git(repo, ['ls-files', '--stage', '-z']),
});
const sameGitState = (before: ReturnType<typeof gitState>, after: ReturnType<typeof gitState>) =>
  before.index.equals(after.index) && before.head.equals(after.head) && before.commit === after.commit
  && before.tree === after.tree && before.staged === after.staged;
const leadingName = ' leading.txt';
const bomName = '\uFEFFbom.txt';
const chineseName = '中文 空格.txt';
const deletedName = 'deleted-indexed.txt';
const trackedNames = ['.gitignore', leadingName, bomName, chineseName, deletedName,
  'leading.txt', 'bom.txt', 'notes/.codeghost/keep.txt', '.codeghost/tracked.txt'];
git(repoDir, ['config', 'core.autocrlf', 'false']);
for (const name of trackedNames) {
  mkdirSync(join(repoDir, name, '..'), { recursive: true });
  writeFileSync(join(repoDir, name), name === '.gitignore' ? 'ignored.txt\n' : `已提交：${name}\n`, 'utf8');
}
git(repoDir, ['add', '--', ...trackedNames]);
git(repoDir, ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', '文件清单夹具']);
// HEAD、索引和工作文件有意保留三个不同版本，回滚只能恢复工作文件基线。
writeFileSync(join(repoDir, 'a.txt'), '仅暂存内容\n');
git(repoDir, ['add', '--', 'a.txt']);
writeFileSync(join(repoDir, 'a.txt'), Buffer.from('工作区原始内容\0未暂存\r\n', 'utf8'));
writeFileSync(join(repoDir, leadingName), Buffer.from([0, 255, 32, 13, 10]));
writeFileSync(join(repoDir, bomName), Buffer.from('\uFEFF原始 BOM 文件内容\0\r\n', 'utf8'));
rmSync(join(repoDir, deletedName));
writeFileSync(join(repoDir, 'untracked.txt'), Buffer.from([0, 128, 254, 10]));
writeFileSync(join(repoDir, 'ignored.txt'), '不应进入清单\n');
writeFileSync(join(repoDir, '.codeghost/untracked.txt'), '内部未跟踪文件\n');
writeFileSync(join(repoDir, '.codeghostish.txt'), '普通前缀文件\n');
// 三个冲突 stage 会让真实 ls-files 输出同一路径三次，验证保序去重。
writeFileSync(join(repoDir, 'conflict.txt'), '冲突文件工作区内容\n');
const conflictBlob = git(repoDir, ['hash-object', '-w', '--', 'conflict.txt']).trim();
execFileSync('git', ['update-index', '--index-info'], {
  cwd: repoDir, env: gitEnv,
  input: [1, 2, 3].map(stage => `100644 ${conflictBlob} ${stage}\tconflict.txt\n`).join(''),
});
const beforeFileList = gitState(repoDir);
const rawFiles = git(repoDir, ['-c', 'core.fsmonitor=false', 'ls-files', '-z', '--cached', '--others', '--exclude-standard'])
  .split('\0').filter(Boolean);
const uniqueFiles = [...new Set(rawFiles)];
const isInternal = (path: string) => path === '.codeghost' || path.startsWith('.codeghost/');
const expectedFiles = uniqueFiles.filter(path => !isInternal(path));
const excludedFiles = uniqueFiles.filter(isInternal);
check('夹具含真实重复冲突 stage', rawFiles.filter(path => path === 'conflict.txt').length === 3);
const fileList = await readOnly.invoke('git_list_files', { repoPath: 'history-repo' });
check('文件清单返回严格字符串数组', fileList.success === true && Array.isArray(fileList.data)
  && fileList.data.every((path: unknown) => typeof path === 'string'), JSON.stringify(fileList));
check('真实 Git NUL 顺序在去重后保持不变', JSON.stringify(fileList.data) === JSON.stringify(expectedFiles), JSON.stringify(fileList.data));
check('索引含磁盘已删除文件且只返回一次冲突路径', fileList.data?.includes(deletedName)
  && !existsSync(join(repoDir, deletedName)) && fileList.data?.filter((path: string) => path === 'conflict.txt').length === 1);
check('未跟踪文件进入清单，ignored 文件不进入', fileList.data?.includes('untracked.txt') && !fileList.data?.includes('ignored.txt'));
check('中文、leading 空格和 BOM 路径逐字保留', [chineseName, leadingName, bomName].every(path => fileList.data?.includes(path)));
check('仅排除根 .codeghost，保留相似前缀和嵌套目录', !fileList.data?.some(isInternal)
  && fileList.data?.includes('.codeghostish.txt') && fileList.data?.includes('notes/.codeghost/keep.txt'));
check('默认 2000 上限与去重后总数、排除数准确', JSON.stringify(fileList.file_list_summary) === JSON.stringify({
  limit: 2000, total_count: expectedFiles.length, returned_count: expectedFiles.length,
  omitted_count: 0, excluded_count: excludedFiles.length, truncated: false,
}) && excludedFiles.length === 2, JSON.stringify(fileList.file_list_summary));
const oneFile = await readOnly.invoke('git_list_files', { repoPath: 'history-repo', limit: 1 });
check('limit=1 保留首个路径并披露准确省略数', JSON.stringify(oneFile.data) === JSON.stringify(expectedFiles.slice(0, 1))
  && oneFile.file_list_summary?.limit === 1 && oneFile.file_list_summary?.total_count === expectedFiles.length
  && oneFile.file_list_summary?.returned_count === 1 && oneFile.file_list_summary?.omitted_count === expectedFiles.length - 1
  && oneFile.file_list_summary?.excluded_count === 2 && oneFile.file_list_summary?.truncated === true, JSON.stringify(oneFile));
const maxFiles = await readOnly.invoke('git_list_files', { repoPath: 'history-repo', limit: 20000 });
check('limit=20000 被接受且不改清单顺序', maxFiles.success && maxFiles.file_list_summary?.limit === 20000
  && JSON.stringify(maxFiles.data) === JSON.stringify(expectedFiles));
for (const limit of [0, -1, 1.5, 20001, '1', true, false, {}, [], NaN, Infinity]) {
  const invalid = await readOnly.invoke('git_list_files', { repoPath: 'history-repo', limit });
  check(`文件清单拒绝非法 limit ${String(limit)}`, invalid.success === false && String(invalid.error).includes('1 到 20000'), JSON.stringify(invalid));
}
const nullLimit = await readOnly.invoke('git_list_files', { repoPath: 'history-repo', limit: null });
check('可选 limit=null 与省略参数均采用 2000', nullLimit.success && nullLimit.file_list_summary?.limit === 2000
  && JSON.stringify(nullLimit.data) === JSON.stringify(expectedFiles));

const filesEmptyDir = join(workspace, 'files-empty-repo');
mkdirSync(filesEmptyDir);
git(filesEmptyDir, ['init', '-q']);
const emptyFiles = await readOnly.invoke('git_list_files', { repoPath: 'files-empty-repo' });
check('无提交且无 index 的空仓库返回真实空数组', emptyFiles.success === true && Array.isArray(emptyFiles.data) && emptyFiles.data.length === 0,
  JSON.stringify(emptyFiles));
check('空仓库文件统计全零', JSON.stringify(emptyFiles.file_list_summary) === JSON.stringify({
  limit: 2000, total_count: 0, returned_count: 0, omitted_count: 0, excluded_count: 0, truncated: false,
}));
writeFileSync(join(filesEmptyDir, bomName), '首个 NUL 记录必须保留 BOM\n');
const firstBom = await readOnly.invoke('git_list_files', { repoPath: 'files-empty-repo' });
check('UTF-8 字节流第一个文件名的 BOM 也原样保留', firstBom.success && JSON.stringify(firstBom.data) === JSON.stringify([bomName]), JSON.stringify(firstBom));

console.log('== 13. 文件清单仓库选择、真实路径边界与环境隔离 ==');
const repoBridge = createCommandBridge({ workspace: repoDir, allowWrite: false });
const rootFiles = await repoBridge.invoke('git_list_files');
check('repoPath 省略时读取当前授权仓库根', rootFiles.success && JSON.stringify(rootFiles.data) === JSON.stringify(expectedFiles));
const selectionRepo = join(workspace, 'selection-root');
mkdirSync(selectionRepo);
git(selectionRepo, ['init', '-q']);
commit(selectionRepo, 'root.txt', '根仓库内容\n', '根仓库夹具');
const selectionBridge = createCommandBridge({ workspace: selectionRepo, allowWrite: false });
const childRepo = join(selectionRepo, 'child-repo');
mkdirSync(childRepo);
git(childRepo, ['init', '-q']);
commit(childRepo, 'child.txt', '子仓库内容\n', '子仓库夹具');
const childFiles = await selectionBridge.invoke('git_list_files', { repoPath: 'child-repo', workspacePath: selectionRepo });
check('repoPath 明确选择子仓库，不误读授权根仓库', childFiles.success && JSON.stringify(childFiles.data) === JSON.stringify(['child.txt']), JSON.stringify(childFiles));
const independentRoot = await selectionBridge.invoke('git_list_files', { repoPath: '.', workspacePath: childRepo });
check('workspacePath 不重定向 repoPath 的解析根', independentRoot.success && independentRoot.data?.includes('root.txt')
  && !independentRoot.data?.includes('child.txt'), JSON.stringify(independentRoot.data));
const rejectedPaths = [
  { repoPath: 42 }, { repoPath: true }, { repoPath: '' }, { repoPath: ' ' },
  { repoPath: 'notes' }, { repoPath: 'a.txt' }, { repoPath: 'missing' }, { repoPath: outsideRepo },
  { repoPath: '../empty-repo' }, { repoPath: '.', workspacePath: 42 },
  { repoPath: '.', workspacePath: true }, { repoPath: '.', workspacePath: '' }, { repoPath: '.', workspacePath: ' ' },
  { repoPath: '.', workspacePath: 'a.txt' }, { repoPath: '.', workspacePath: 'missing' },
  { repoPath: '.', workspacePath: outsideRepo }, { repoPath: '.', workspacePath: '..' },
];
for (const args of rejectedPaths) {
  const rejected = await repoBridge.invoke('git_list_files', args);
  check(`文件清单拒绝无效或越界路径 ${JSON.stringify(args)}`, rejected.success === false
    && typeof rejected.error === 'string' && rejected.error.length > 0, JSON.stringify(rejected));
}
const aliasFiles = await readOnly.invoke('git_list_files', { repo_path: 'history-repo' });
check('repo_path 别名仍选择指定真实仓库', aliasFiles.success && aliasFiles.data?.includes('a.txt'));
const repoAlias = join(workspace, 'outside-repo-alias');
symlinkSync(outsideRepo, repoAlias, process.platform === 'win32' ? 'junction' : 'dir');
const escapedAlias = await readOnly.invoke('git_list_files', { repoPath: 'outside-repo-alias' });
check('目录链接的真实 repoPath 越界被拒绝', escapedAlias.success === false && String(escapedAlias.error).includes('越界'), JSON.stringify(escapedAlias));
const beforeOutside = gitState(outsideRepo);
const externalFiles = await readOnly.invoke('git_list_files', { repoPath: 'linked-repo' });
check('文件清单拒绝 existing linkedDir 的外部 gitdir', externalFiles.success === false && String(externalFiles.error).includes('越界'), JSON.stringify(externalFiles));

// 在根内保留私有 gitdir，单独让 commondir 指向外部有效对象库。
const commonRepo = join(workspace, 'common-repo');
const privateGitDir = join(workspace, 'private-gitdir');
mkdirSync(commonRepo);
mkdirSync(privateGitDir);
writeFileSync(join(commonRepo, '.git'), `gitdir: ${privateGitDir.replace(/\\/g, '/')}\n`);
writeFileSync(join(privateGitDir, 'HEAD'), git(outsideRepo, ['rev-parse', 'HEAD']));
writeFileSync(join(privateGitDir, 'commondir'), `${join(outsideRepo, '.git').replace(/\\/g, '/')}\n`);
writeFileSync(join(privateGitDir, 'gitdir'), `${join(commonRepo, '.git').replace(/\\/g, '/')}\n`);
writeFileSync(join(privateGitDir, 'index'), beforeOutside.index);
check('外部 common fixture 本身能由真实 Git 读取', git(commonRepo, ['ls-files', '-z']) === 'x.txt\0');
const externalCommon = await readOnly.invoke('git_list_files', { repoPath: 'common-repo' });
check('gitdir 在根内仍拒绝外部 common dir', externalCommon.success === false && String(externalCommon.error).includes('越界'), JSON.stringify(externalCommon));
const indexRepo = join(workspace, 'index-repo');
mkdirSync(indexRepo);
git(indexRepo, ['init', '-q']);
const indexLink = join(indexRepo, '.git/index');
// Windows 使用可落盘的 junction；index 元数据即便是目录也必须先校验真实路径。
symlinkSync(join(outsideRepo, process.platform === 'win32' ? '.git' : '.git/index'), indexLink,
  process.platform === 'win32' ? 'junction' : 'file');
const realIndex = realpathSync(indexLink).replace(/\\/g, '/');
check('外部 index fixture 的真实路径确实越出授权根', realIndex === join(outsideRepo,
  process.platform === 'win32' ? '.git' : '.git/index').replace(/\\/g, '/'), realIndex);
check('index 链接可读取外部真实索引字节，gitdir/common 仍在根内', readFileSync(statSync(indexLink).isDirectory()
  ? join(indexLink, 'index') : indexLink).equals(beforeOutside.index)
  && git(indexRepo, ['rev-parse', '--absolute-git-dir']).trim().replace(/\\/g, '/') === join(indexRepo, '.git').replace(/\\/g, '/')
  && git(indexRepo, ['rev-parse', '--git-common-dir']).trim() === '.git');
const externalIndex = await readOnly.invoke('git_list_files', { repoPath: 'index-repo' });
check('gitdir/common 在根内仍拒绝外部真实 index，不能退化为清单解析错误', externalIndex.success === false
  && String(externalIndex.error).includes('越界'), JSON.stringify(externalIndex));
// core.worktree 能把根内 .git 重定向到外部或另一个根内目录；两个只读接口均须拒绝。
const worktreeRepo = join(workspace, 'worktree-repo');
const innerWorktree = join(workspace, 'worktree-target');
mkdirSync(worktreeRepo);
mkdirSync(innerWorktree);
writeFileSync(join(innerWorktree, 'decoy.txt'), '另一个根内工作树\n');
git(worktreeRepo, ['init', '-q']);
commit(worktreeRepo, 'root.txt', '原工作树\n', '工作树重定向夹具');
const worktreeConfigPath = join(worktreeRepo, '.git/config');
const originalWorktreeConfig = readFileSync(worktreeConfigPath);
const beforeWorktree = gitState(worktreeRepo);
for (const [label, target, expectedError] of [
  ['外部', outsideRepo, '越界'], ['根内不同目录', innerWorktree, '不一致'],
]) {
  try {
    git(worktreeRepo, ['config', '--local', 'core.worktree', target.replace(/\\/g, '/')]);
    check(`真实 core.worktree 确实重定向到${label}路径`, realpathSync(git(worktreeRepo, ['rev-parse', '--show-toplevel']).trim())
      === realpathSync(target));
    for (const command of ['git_list_files', 'git_list_commits']) {
      const redirected = await readOnly.invoke(command, { repoPath: 'worktree-repo' });
      check(`${command} 拒绝 core.worktree ${label}重定向`, redirected.success === false
        && String(redirected.error).includes(expectedError) && redirected.data === undefined
        && redirected.file_list_summary === undefined && redirected.commit_list_summary === undefined, JSON.stringify(redirected));
    }
  } finally {
    writeFileSync(worktreeConfigPath, originalWorktreeConfig);
  }
  const recoveredFiles = await readOnly.invoke('git_list_files', { repoPath: 'worktree-repo' });
  const recoveredHistory = await readOnly.invoke('git_list_commits', { repoPath: 'worktree-repo' });
  check(`${label}重定向后恢复 config 即恢复文件清单`, recoveredFiles.success
    && JSON.stringify(recoveredFiles.data) === JSON.stringify(['root.txt']), JSON.stringify(recoveredFiles));
  check(`${label}重定向后恢复 config 即恢复提交历史`, recoveredHistory.success
    && recoveredHistory.data?.length === 1 && recoveredHistory.data[0].subject === '工作树重定向夹具', JSON.stringify(recoveredHistory));
}
check('重定向拒绝及恢复未改动 HEAD/index，config 字节完整恢复', sameGitState(beforeWorktree, gitState(worktreeRepo))
  && readFileSync(worktreeConfigPath).equals(originalWorktreeConfig));

const dotPrefixRepo = join(workspace, '..foo');
mkdirSync(dotPrefixRepo);
git(dotPrefixRepo, ['init', '-q']);
commit(dotPrefixRepo, 'allowed.txt', '合法 ..foo 目录\n', '合法点前缀目录');
for (const command of ['git_list_files', 'git_list_commits']) {
  const allowed = await readOnly.invoke(command, { repoPath: '..foo' });
  check(`${command} 允许授权根内合法 ..foo 目录`, allowed.success === true && allowed.data?.length === 1
    && (command === 'git_list_files' ? allowed.data[0] === 'allowed.txt' : allowed.data[0].subject === '合法点前缀目录'), JSON.stringify(allowed));
}

// split index 在独立 fixture 中由真实 Git 创建；后续不再读取索引，避免 Git 自行刷新共享文件时间。
const splitRepo = join(workspace, 'split-index-repo');
mkdirSync(splitRepo);
git(splitRepo, ['init', '-q']);
commit(splitRepo, 'split.txt', '共享索引夹具\n', 'split index 夹具');
git(splitRepo, ['update-index', '--split-index']);
const sharedNames = readdirSync(join(splitRepo, '.git')).filter(name => /^sharedindex\./i.test(name));
check('真实 update-index --split-index 产生 sharedindex 哈希文件', sharedNames.length > 0
  && sharedNames.every(name => /^sharedindex\.[0-9a-f]+$/i.test(name)), JSON.stringify(sharedNames));
const sharedBefore = sharedNames.map(name => {
  const path = join(splitRepo, '.git', name);
  return { name, path, bytes: readFileSync(path), mtimeNs: statSync(path, { bigint: true }).mtimeNs };
});
const splitIndexBefore = readFileSync(join(splitRepo, '.git/index'));
for (const command of ['git_list_files', 'git_list_commits']) {
  const split = await readOnly.invoke(command, { repoPath: 'split-index-repo' });
  check(`${command} 拒绝真实 split index 且不返回部分数据`, split.success === false
    && String(split.error).includes('sharedindex') && split.data === undefined
    && split.file_list_summary === undefined && split.commit_list_summary === undefined, JSON.stringify(split));
  for (const shared of sharedBefore) {
    check(`${command} 保持 ${shared.name} bytes/mtime 不变`, readFileSync(shared.path).equals(shared.bytes)
      && statSync(shared.path, { bigint: true }).mtimeNs === shared.mtimeNs);
  }
}
check('split 拒绝前后主 index 字节及 sharedindex 名单不变', readFileSync(join(splitRepo, '.git/index')).equals(splitIndexBefore)
  && JSON.stringify(readdirSync(join(splitRepo, '.git')).filter(name => /^sharedindex\./i.test(name))) === JSON.stringify(sharedNames));
console.log(`  EVIDENCE split index：${JSON.stringify(sharedBefore.map(shared => ({ name: shared.name,
  sha256: sha256(shared.bytes), mtimeNs: String(shared.mtimeNs) })))}`);

const staleRepo = join(workspace, 'stale-index-repo');
mkdirSync(staleRepo);
git(staleRepo, ['init', '-q']);
commit(staleRepo, 'stale.txt', '普通索引夹具\n', '遗留 sharedindex 夹具');
const stalePath = join(staleRepo, '.git/sharedindex.stale');
writeFileSync(stalePath, '只凭 sharedindex 名称也须拒绝\n');
check('stale sharedindex 未被真实普通索引引用', git(staleRepo, ['ls-files', '-z']) === 'stale.txt\0');
const staleBefore = { bytes: readFileSync(stalePath), mtimeNs: statSync(stalePath, { bigint: true }).mtimeNs };
const beforeStale = gitState(staleRepo);
for (const command of ['git_list_files', 'git_list_commits']) {
  const stale = await readOnly.invoke(command, { repoPath: 'stale-index-repo' });
  check(`${command} 仅有 stale sharedindex 名字也拒绝`, stale.success === false
    && String(stale.error).includes('sharedindex') && stale.data === undefined
    && stale.file_list_summary === undefined && stale.commit_list_summary === undefined, JSON.stringify(stale));
}
check('stale 拒绝保持 shared 文件 bytes/mtime 与 HEAD/index 不变', readFileSync(stalePath).equals(staleBefore.bytes)
  && statSync(stalePath, { bigint: true }).mtimeNs === staleBefore.mtimeNs && sameGitState(beforeStale, gitState(staleRepo)));

const poisonedEnv = {
  GIT_DIR: join(outsideRepo, '.git'), GIT_WORK_TREE: outsideRepo,
  GIT_COMMON_DIR: join(outsideRepo, '.git'), GIT_INDEX_FILE: join(outsideRepo, '.git/index'),
  GIT_OBJECT_DIRECTORY: join(workspace, 'missing-objects'), GIT_ALTERNATE_OBJECT_DIRECTORIES: join(outsideRepo, '.git/objects'),
  GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.excludesfile', GIT_CONFIG_VALUE_0: join(repoDir, '.gitignore'),
  GIT_CONFIG_PARAMETERS: "'bad config'", GIT_PREFIX: 'outside/', GIT_TRACE: '1',
};
const savedGitEnvironment = new Map(Object.keys(poisonedEnv).map(key => [key, process.env[key]]));
try {
  Object.assign(process.env, poisonedEnv);
  const inheritedFiles = await readOnly.invoke('git_list_files', { repoPath: 'history-repo' });
  check('继承 GIT_* 不改变仓库、索引、配置和工作区清单', inheritedFiles.success
    && JSON.stringify(inheritedFiles.data) === JSON.stringify(aliasFiles.data), JSON.stringify(inheritedFiles).slice(0, 600));
} finally {
  for (const [key, value] of savedGitEnvironment) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
}
check('清单与拒绝查询均未改变根仓库 HEAD/index 内容', sameGitState(beforeFileList, gitState(repoDir)));
check('外部元数据拒绝及污染环境查询未改变外部 HEAD/index', sameGitState(beforeOutside, gitState(outsideRepo)));
console.log(`  EVIDENCE 文件清单只读：HEAD=${beforeFileList.commit.trim()} index.sha256=${sha256(beforeFileList.index)} HEAD.sha256=${sha256(beforeFileList.head)}`);

console.log('== 14. 真实大索引默认限额与单 Git 输出上限 ==');
const bulkRepo = join(workspace, 'bulk-repo');
mkdirSync(bulkRepo);
git(bulkRepo, ['init', '-q']);
commit(bulkRepo, 'seed.txt', 'bulk seed\n', '大索引夹具');
const seedBlob = git(bulkRepo, ['rev-parse', 'HEAD:seed.txt']).trim();
const bulkPaths = Array.from({ length: 2001 }, (_, index) => `indexed-${String(index).padStart(5, '0')}.txt`);
execFileSync('git', ['update-index', '--index-info'], {
  cwd: bulkRepo, env: gitEnv, input: bulkPaths.map(path => `100644 ${seedBlob}\t${path}\n`).join(''),
});
const beforeBulk = gitState(bulkRepo);
const expectedBulk = [...bulkPaths, 'seed.txt'];
const defaultBulk = await readOnly.invoke('git_list_files', { repoPath: 'bulk-repo' });
check('真实 2002 条清单在默认 2000 处截断且统计完整', defaultBulk.success
  && JSON.stringify(defaultBulk.data) === JSON.stringify(expectedBulk.slice(0, 2000))
  && JSON.stringify(defaultBulk.file_list_summary) === JSON.stringify({
    limit: 2000, total_count: 2002, returned_count: 2000, omitted_count: 2, excluded_count: 0, truncated: true,
  }), JSON.stringify(defaultBulk.file_list_summary));
const fullBulk = await readOnly.invoke('git_list_files', { repoPath: 'bulk-repo', limit: 20000 });
check('上限 20000 可完整消费超过默认限额的真实索引', fullBulk.success
  && JSON.stringify(fullBulk.data) === JSON.stringify(expectedBulk) && fullBulk.file_list_summary?.limit === 20000
  && fullBulk.file_list_summary?.omitted_count === 0 && fullBulk.file_list_summary?.truncated === false);
check('大索引限额查询也保持 HEAD/index 字节不变', sameGitState(beforeBulk, gitState(bulkRepo)));
const longPaths = Array.from({ length: 21000 }, (_, index) => `long-${String(index).padStart(5, '0')}-${'x'.repeat(200)}.txt`);
execFileSync('git', ['update-index', '--index-info'], {
  cwd: bulkRepo, env: gitEnv, input: longPaths.map(path => `100644 ${seedBlob}\t${path}\n`).join(''),
});
const beforeOverflow = gitState(bulkRepo);
check('真实索引输出确实超过 4 MiB', Buffer.byteLength([...expectedBulk, ...longPaths].join('\0') + '\0') > 4 * 1024 * 1024);
const overflowFiles = await readOnly.invoke('git_list_files', { repoPath: 'bulk-repo', limit: 1 });
check('单 Git 超过 4 MiB 时拒绝部分清单，不因 limit=1 放宽', overflowFiles.success === false
  && String(overflowFiles.error).includes('字节上限') && overflowFiles.data === undefined
  && overflowFiles.file_list_summary === undefined, JSON.stringify(overflowFiles));
check('输出溢出失败保持真实 HEAD/index 完整', sameGitState(beforeOverflow, gitState(bulkRepo)));

console.log('== 14b. 真实非法 UTF-8 索引、损坏索引与空 stderr 非零退出 ==');
const invalidIndexRepo = join(workspace, 'invalid-index-repo');
mkdirSync(invalidIndexRepo);
git(invalidIndexRepo, ['init', '-q']);
commit(invalidIndexRepo, 'seed.txt', '失败路径夹具\n', '非法索引夹具');
const invalidBlob = git(invalidIndexRepo, ['rev-parse', 'HEAD:seed.txt']).trim();
const invalidUtf8Name = Buffer.concat([Buffer.from('invalid-'), Buffer.from([0xff]), Buffer.from('.txt')]);
execFileSync('git', ['update-index', '-z', '--index-info'], {
  cwd: invalidIndexRepo, env: gitEnv,
  input: Buffer.concat([Buffer.from(`100644 ${invalidBlob}\ta-valid.txt\0`),
    Buffer.from(`100644 ${invalidBlob}\t`), invalidUtf8Name, Buffer.from('\0')]),
});
const listFileArgs = ['-c', 'core.fsmonitor=false', 'ls-files', '-z', '--cached', '--others', '--exclude-standard'];
const rawInvalidUtf8 = spawnSync('git', listFileArgs, { cwd: invalidIndexRepo, env: gitEnv });
check('真实 Git 成功输出 NUL 终止的非法 UTF-8 路径且前有合法记录', rawInvalidUtf8.status === 0
  && rawInvalidUtf8.stdout.subarray(0, Buffer.byteLength('a-valid.txt\0')).equals(Buffer.from('a-valid.txt\0'))
  && rawInvalidUtf8.stdout.includes(Buffer.concat([invalidUtf8Name, Buffer.from('\0')]))
  && rawInvalidUtf8.stdout.at(-1) === 0, rawInvalidUtf8.stdout.toString('hex'));
const invalidIndexBefore = readFileSync(join(invalidIndexRepo, '.git/index'));
const invalidHeadBefore = readFileSync(join(invalidIndexRepo, '.git/HEAD'));
const invalidUtf8Files = await readOnly.invoke('git_list_files', { repoPath: 'invalid-index-repo', limit: 1 });
check('真实非法 UTF-8 拒绝完整清单，即使 limit=1 前有合法路径', invalidUtf8Files.success === false
  && String(invalidUtf8Files.error).includes('UTF-8') && invalidUtf8Files.data === undefined
  && invalidUtf8Files.file_list_summary === undefined, JSON.stringify(invalidUtf8Files));
check('UTF-8 解码失败没有改变真实 index/HEAD 字节', readFileSync(join(invalidIndexRepo, '.git/index')).equals(invalidIndexBefore)
  && readFileSync(join(invalidIndexRepo, '.git/HEAD')).equals(invalidHeadBefore));

const corruptRepo = join(workspace, 'corrupt-index-repo');
mkdirSync(corruptRepo);
git(corruptRepo, ['init', '-q']);
commit(corruptRepo, 'valid.txt', '损坏前有效文件\n', '损坏索引夹具');
const corruptIndexPath = join(corruptRepo, '.git/index');
const validIndexBytes = readFileSync(corruptIndexPath);
const corruptBytes = Buffer.from('corrupt fixture index');
try {
  writeFileSync(corruptIndexPath, corruptBytes);
  const rawCorrupt = spawnSync('git', listFileArgs, { cwd: corruptRepo, env: gitEnv });
  check('真实损坏 index 导致 Git 非零退出并报告索引错误', rawCorrupt.status !== null && rawCorrupt.status !== 0
    && rawCorrupt.stderr.toString('utf8').includes('index'), rawCorrupt.stderr.toString('utf8'));
  const corruptFiles = await readOnly.invoke('git_list_files', { repoPath: 'corrupt-index-repo' });
  check('损坏 index 返回明确失败而非成功空数组或部分统计', corruptFiles.success === false
    && String(corruptFiles.error).includes('index') && corruptFiles.data === undefined
    && corruptFiles.file_list_summary === undefined, JSON.stringify(corruptFiles));
  check('读取失败未改写损坏 index', readFileSync(corruptIndexPath).equals(corruptBytes));
} finally {
  writeFileSync(corruptIndexPath, validIndexBytes);
}
const afterCorrupt = await readOnly.invoke('git_list_files', { repoPath: 'corrupt-index-repo' });
check('恢复 fixture 的原 index 后真实文件清单可再次成功', afterCorrupt.success
  && JSON.stringify(afterCorrupt.data) === JSON.stringify(['valid.txt']), JSON.stringify(afterCorrupt));

// 保留真实损坏索引的非零退出码，仅模拟 stderr 在传输中丢失，以验证文件清单的兜底错误。
const originalSpawn = childProcess.spawn;
let mutedCalls = 0;
let actualMutedExitCode: number | null = null;
const actualStderrChunks: Buffer[] = [];
try {
  writeFileSync(corruptIndexPath, corruptBytes);
  childProcess.spawn = ((command: string, args: string[], options: any) => {
    const child = originalSpawn(command, args, options);
    if (command === 'git' && args.includes('ls-files') && options.cwd === realpathSync(corruptRepo)) {
      mutedCalls += 1;
      const mutedStderr = new Transform({
        transform(chunk, _encoding, callback) { actualStderrChunks.push(Buffer.from(chunk)); callback(); },
      });
      child.stderr = child.stderr!.pipe(mutedStderr);
      child.on('close', code => { actualMutedExitCode = code; });
    }
    return child;
  }) as typeof childProcess.spawn;
  syncBuiltinESMExports();
  const silentCorruptFiles = await readOnly.invoke('git_list_files', { repoPath: 'corrupt-index-repo' });
  check('stderr 丢失故障保留真实 Git 损坏索引的非零退出码', mutedCalls === 1 && actualMutedExitCode !== null
    && actualMutedExitCode !== 0 && Buffer.concat(actualStderrChunks).toString('utf8').includes('index'));
  check('ls-files 非零退出且 stderr 为空仍返回兜底失败', silentCorruptFiles.success === false
    && silentCorruptFiles.error === '无法列出 Git 文件' && silentCorruptFiles.data === undefined
    && silentCorruptFiles.file_list_summary === undefined, JSON.stringify(silentCorruptFiles));
} finally {
  childProcess.spawn = originalSpawn;
  syncBuiltinESMExports();
  writeFileSync(corruptIndexPath, validIndexBytes);
}

// 真实 ls-files -z 总会补 NUL；此用例在真实 Git 子进程的输出流注入截断故障。
// 元数据探测、Git 执行及退出码均保持真实，并在 finally 恢复 spawn。
let truncatedCalls = 0;
let actualNulExitCode: number | null = null;
let actualNulBytes = Buffer.alloc(0);
let truncatedNulBytes = Buffer.alloc(0);
try {
  childProcess.spawn = ((command: string, args: string[], options: any) => {
    const child = originalSpawn(command, args, options);
    if (command === 'git' && args.includes('ls-files') && options.cwd === realpathSync(corruptRepo)) {
      truncatedCalls += 1;
      const chunks: Buffer[] = [];
      const truncatedStdout = new Transform({
        transform(chunk, _encoding, callback) { chunks.push(Buffer.from(chunk)); callback(); },
        flush(callback) {
          actualNulBytes = Buffer.concat(chunks);
          truncatedNulBytes = actualNulBytes.subarray(0, Math.max(0, actualNulBytes.length - 1));
          this.push(truncatedNulBytes);
          callback();
        },
      });
      child.stdout = child.stdout!.pipe(truncatedStdout);
      child.on('close', code => { actualNulExitCode = code; });
    }
    return child;
  }) as typeof childProcess.spawn;
  syncBuiltinESMExports();
  const truncatedFiles = await readOnly.invoke('git_list_files', { repoPath: 'corrupt-index-repo' });
  check('NUL 故障仅截断真实 Git 输出末字节，保留实际成功退出码', truncatedCalls === 1 && actualNulExitCode === 0
    && actualNulBytes.equals(Buffer.from('valid.txt\0')) && truncatedNulBytes.equals(Buffer.from('valid.txt')));
  check('缺少末尾 NUL 时明确失败，不返回路径数组或统计', truncatedFiles.success === false
    && String(truncatedFiles.error).includes('记录终止符') && truncatedFiles.data === undefined
    && truncatedFiles.file_list_summary === undefined, JSON.stringify(truncatedFiles));
} finally {
  childProcess.spawn = originalSpawn;
  syncBuiltinESMExports();
}
const recoveredNulFiles = await readOnly.invoke('git_list_files', { repoPath: 'corrupt-index-repo' });
check('NUL 故障测试恢复真实 spawn，文件清单成功且 index 字节不变', childProcess.spawn === originalSpawn
  && recoveredNulFiles.success && JSON.stringify(recoveredNulFiles.data) === JSON.stringify(['valid.txt'])
  && readFileSync(corruptIndexPath).equals(validIndexBytes), JSON.stringify(recoveredNulFiles));

console.log('== 14c. runGitBounded stderr 64 KiB / 10 秒期限（明确故障注入，子进程为 Node fixture） ==');
// 每个独立仓库只替换一次 ls-files spawn 为 Node 子进程；元数据探测仍执行真实 Git。
// fixture 故意在合法 NUL 输出后保持活跃，观察产品原生 kill 后的直接子进程 close。
const waitForDirectClose = async (closed: Promise<void>) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([closed, new Promise<void>(resolve => { timer = setTimeout(resolve, 2000); })]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
};
for (const fixture of [
  {
    name: 'stderr-overflow-repo', label: 'stderr 65537 字节故障注入', stdout: 'valid.txt\0', stderrBytes: 65537,
    script: "process.stdout.write('valid.txt\\0', () => { process.stderr.write(Buffer.alloc(65537, 120)); }); setInterval(() => {}, 1000);",
    expectedError: 'Git 文件清单输出超过字节上限，未返回部分文件清单', deadline: false,
  },
  {
    name: 'deadline-repo', label: '10 秒 deadline 故障注入', stdout: 'valid\0', stderrBytes: 0,
    script: "process.stdout.write('valid\\0'); setInterval(() => {}, 1000);",
    expectedError: 'Git 文件清单查询超过 10 秒，已请求终止', deadline: true,
  },
]) {
  const fixtureRepo = join(workspace, fixture.name);
  mkdirSync(fixtureRepo);
  git(fixtureRepo, ['init', '-q']);
  commit(fixtureRepo, 'valid.txt', '有界执行故障注入前后的真实 Git 文件\n', '有界执行独立夹具');
  const fixtureCwd = realpathSync(fixtureRepo);
  const beforeBounded = gitState(fixtureRepo);
  const realBefore = await readOnly.invoke('git_list_files', { repoPath: fixture.name });
  check(`${fixture.label}前真实 Git 清单成功`, realBefore.success === true
    && JSON.stringify(realBefore.data) === JSON.stringify(['valid.txt']), JSON.stringify(realBefore));
  let injectedCalls = 0;
  let fixtureChild: ReturnType<typeof originalSpawn> | undefined;
  let fixtureClosed: Promise<void> | undefined;
  let closeRecord: { code: number | null; signal: NodeJS.Signals | null; elapsedMs: number } | undefined;
  let spawnStarted: bigint | undefined;
  const stdoutChunks: Buffer[] = [];
  let stderrBytes = 0;
  try {
    childProcess.spawn = ((command: string, args: string[], options: any) => {
      if (command === 'git' && args.includes('ls-files') && options.cwd === fixtureCwd) {
        injectedCalls += 1;
        if (injectedCalls === 1) {
          spawnStarted = process.hrtime.bigint();
          const child = originalSpawn(process.execPath, ['-e', fixture.script], options);
          fixtureChild = child;
          child.stdout?.on('data', chunk => { stdoutChunks.push(Buffer.from(chunk)); });
          child.stderr?.on('data', chunk => { stderrBytes += chunk.length; });
          fixtureClosed = new Promise(resolve => {
            child.once('close', (code, signal) => {
              closeRecord = { code, signal, elapsedMs: Number(process.hrtime.bigint() - spawnStarted!) / 1e6 };
              resolve();
            });
          });
          return child;
        }
      }
      return originalSpawn(command, args, options);
    }) as typeof childProcess.spawn;
    syncBuiltinESMExports();
    const invokeStarted = process.hrtime.bigint();
    const rejected = await readOnly.invoke('git_list_files', { repoPath: fixture.name, limit: 1 });
    const resultAt = process.hrtime.bigint();
    const elapsedMs = spawnStarted === undefined ? NaN : Number(resultAt - spawnStarted) / 1e6;
    const invokeElapsedMs = Number(resultAt - invokeStarted) / 1e6;
    check(`${fixture.label}返回前已收到直接close和双路EOF`, closeRecord !== undefined
      && fixtureChild?.stdout?.readableEnded === true && fixtureChild?.stderr?.readableEnded === true);
    if (fixtureClosed) await waitForDirectClose(fixtureClosed);
    check(`${fixture.label}只替换一次 ls-files 为 process.execPath -e`, injectedCalls === 1
      && fixtureChild?.spawnfile === process.execPath, JSON.stringify({ injectedCalls, spawnfile: fixtureChild?.spawnfile }));
    check(`${fixture.label}实际先输出合法 NUL 路径且 stderr 字节准确`, Buffer.concat(stdoutChunks).equals(Buffer.from(fixture.stdout))
      && stderrBytes === fixture.stderrBytes, JSON.stringify({ stdoutHex: Buffer.concat(stdoutChunks).toString('hex'), stderrBytes }));
    check(`${fixture.label}由产品返回明确失败`, rejected.success === false
      && rejected.error === fixture.expectedError, JSON.stringify(rejected));
    check(`${fixture.label}不返回部分 data 或 summary`, rejected.data === undefined
      && rejected.file_list_summary === undefined && rejected.commit_list_summary === undefined, JSON.stringify(rejected));
    if (fixture.deadline) {
      check('10 秒真实 deadline 耗时在 9.5～13 秒容差内', elapsedMs >= 9500 && elapsedMs <= 13000,
        `ls-files spawn 到拒绝=${elapsedMs.toFixed(3)} ms；完整 invoke=${invokeElapsedMs.toFixed(3)} ms`);
    }
    const directClosed = closeRecord !== undefined && closeRecord.elapsedMs <= elapsedMs + 2000
      && (fixtureChild?.exitCode !== null || fixtureChild?.signalCode !== null);
    check(`${fixture.label}产品原生 kill 后直接子进程在拒绝后 2 秒内 close`, directClosed,
      JSON.stringify({ pid: fixtureChild?.pid, close: closeRecord ?? null, elapsedMs, exitCode: fixtureChild?.exitCode, signalCode: fixtureChild?.signalCode }));
    console.log(`  EVIDENCE 明确故障注入（不是实际 Git ls-files）：${JSON.stringify({ label: fixture.label,
      executable: process.execPath, pid: fixtureChild?.pid, injectedCalls, stdoutHex: Buffer.concat(stdoutChunks).toString('hex'),
      stderrBytes, elapsedMs, invokeElapsedMs, closeWaitLimitMs: 2000, close: closeRecord ?? null, directClosed, result: rejected })}`);
  } finally {
    childProcess.spawn = originalSpawn;
    syncBuiltinESMExports();
    if (fixtureChild && !closeRecord) {
      // 产品回收失败已记录为 FAIL；测试善后不能充当产品 kill 成功的证据。
      console.error(`  EVIDENCE 产品原生 kill 未观察到 close，保留失败并仅对测试 fixture 善后：pid=${fixtureChild.pid}`);
      fixtureChild.kill('SIGKILL');
      if (fixtureClosed) await waitForDirectClose(fixtureClosed);
    }
  }
  const realAfter = await readOnly.invoke('git_list_files', { repoPath: fixture.name });
  check(`${fixture.label}后全局 spawn 已恢复且真实 Git 仍成功`, childProcess.spawn === originalSpawn
    && realAfter.success === true && JSON.stringify(realAfter.data) === JSON.stringify(realBefore.data), JSON.stringify(realAfter));
  check(`${fixture.label}前后真实 index/HEAD/commit/tree/staged 一致`, sameGitState(beforeBounded, gitState(fixtureRepo)));
  console.log(`  EVIDENCE 故障注入前后真实 Git：${fixture.name} HEAD=${beforeBounded.commit.trim()} index.sha256=${sha256(beforeBounded.index)} HEAD.sha256=${sha256(beforeBounded.head)}`);
}

const missingHeadRepo = join(workspace, 'missing-head-repo');
mkdirSync(missingHeadRepo);
git(missingHeadRepo, ['init', '-q']);
commit(missingHeadRepo, 'valid.txt', '缺失对象前有效内容\n', '缺失 HEAD 对象夹具');
const missingHeadPath = join(missingHeadRepo, '.git/HEAD');
const originalMissingHead = readFileSync(missingHeadPath);
const missingHeadBytes = Buffer.from('0000000000000000000000000000000000000001\n');
try {
  writeFileSync(missingHeadPath, missingHeadBytes);
  const quietHead = spawnSync('git', ['-c', 'core.fsmonitor=false', '--no-replace-objects',
    'rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], { cwd: missingHeadRepo, env: gitEnv });
  check('真实缺失对象 detached HEAD 探测非零退出且 stdout/stderr 均为空', quietHead.status === 1
    && quietHead.stdout.length === 0 && quietHead.stderr.length === 0, JSON.stringify({ status: quietHead.status,
      stdout: quietHead.stdout.toString('hex'), stderr: quietHead.stderr.toString('utf8') }));
  const missingHeadHistory = await readOnly.invoke('git_list_commits', { repoPath: 'missing-head-repo' });
  check('stderr 为空的非零 HEAD 探测仍失败，不误报空提交历史', missingHeadHistory.success === false
    && String(missingHeadHistory.error).includes('HEAD 无效') && missingHeadHistory.data === undefined
    && missingHeadHistory.commit_list_summary === undefined, JSON.stringify(missingHeadHistory));
  check('缺失 HEAD 查询保持 fixture HEAD 字节不变', readFileSync(missingHeadPath).equals(missingHeadBytes));
} finally {
  writeFileSync(missingHeadPath, originalMissingHead);
}
const recoveredMissingHead = await readOnly.invoke('git_list_commits', { repoPath: 'missing-head-repo' });
check('恢复 fixture HEAD 后历史查询重新成功', recoveredMissingHead.success && recoveredMissingHead.data?.length === 1
  && recoveredMissingHead.data[0].subject === '缺失 HEAD 对象夹具', JSON.stringify(recoveredMissingHead));

console.log('== 15. 真实 Node invoke → Git API → headless 检查点 → 失败回滚 ==');
const nodeRuntime = installNodeRuntime(repoDir, true);
// 合成权限/会话配置只替代KV；文件、Git、检查点与回滚仍调用准确原生宿主。
nodeRuntime.invoke = createPersistentKvFixture(nodeRuntime.invoke.bind(nodeRuntime));
const storage = new Map<string, string>();
const localStorageShim = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => { storage.set(key, String(value)); },
  removeItem: (key: string) => { storage.delete(key); },
  clear: () => storage.clear(),
  key: (index: number) => [...storage.keys()][index] ?? null,
  get length() { return storage.size; },
};
const browser = globalThis as any;
browser.localStorage = localStorageShim;
browser.window = {
  __TAURI_INTERNALS__: nodeRuntime,
  __CODEGHOST_TEST__: true,
  __CODEGHOST_HEADLESS__: true,
  __CODEGHOST_NATIVE_WORKSPACE_LOCK__: true,
  localStorage: localStorageShim,
  dispatchEvent: () => true,
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
};
const { gitFileListReport, gitTrackedFiles } = await import('../api/git');
const { defaultCheckpointTargets, executeHeadless, rollbackHeadless } = await import('../api/headless');
const { createCheckpoint, listCheckpoints, restoreCheckpoint } = await import('../api/checkpoint');
const { flushNativeWorkspaceLock } = await import('../api/workspaceAdmission');
const consumedFiles = await gitFileListReport(repoDir, repoDir);
const currentFiles = aliasFiles.data;
check('真实 Node runtime 被 Tauri invoke 消费为文件报告', Array.isArray(consumedFiles.files)
  && JSON.stringify(consumedFiles.files) === JSON.stringify(currentFiles)
  && consumedFiles.summary.limit === 2000 && consumedFiles.summary.returned_count === currentFiles.length
  && consumedFiles.scope.includes('不代表磁盘全部文件'), JSON.stringify(consumedFiles.summary));
const consumedTracked = await gitTrackedFiles(repoDir, repoDir);
check('gitTrackedFiles 消费真实字符串数组且保留特殊文件名', JSON.stringify(consumedTracked) === JSON.stringify(currentFiles)
  && [leadingName, bomName, chineseName, deletedName, 'untracked.txt'].every(path => consumedTracked.includes(path)));
// 旧宿主响应只覆盖协议失败；其余 invoke 仍交给真实 runtime，并在 finally 恢复。
for (const [label, legacyData] of [
  ['裸 text', 'a.txt\n中文 空格.txt\n'],
  ['含非 string number', ['a.txt', 42]],
  ['含非 string null', ['a.txt', null]],
  ['含非 string object', ['a.txt', { path: 'other.txt' }]],
] as const) {
  let legacyCalls = 0;
  let legacyError = '';
  try {
    browser.window.__TAURI_INTERNALS__ = {
      ...nodeRuntime,
      invoke: async (command: string, args: Record<string, unknown>) => {
        if (command === 'git_list_files') {
          legacyCalls += 1;
          return { success: true, data: legacyData };
        }
        return nodeRuntime.invoke(command, args);
      },
    };
    try { await gitTrackedFiles(repoDir, repoDir); }
    catch (error) { legacyError = error instanceof Error ? error.message : String(error); }
  } finally {
    browser.window.__TAURI_INTERNALS__ = nodeRuntime;
  }
  check(`gitTrackedFiles 拒绝旧宿主${label}而非过滤或拆分`, legacyCalls === 1
    && legacyError.includes('文件路径数组') && legacyError.includes('结构化清单'), legacyError);
}
check('旧宿主协议测试恢复真实 invoke 并可再次读取全部路径', browser.window.__TAURI_INTERNALS__ === nodeRuntime
  && JSON.stringify(await gitTrackedFiles(repoDir, repoDir)) === JSON.stringify(currentFiles));

// 父仓库清单含真实嵌套仓库目录记录；切换授权 runtime 后真实检查点只记录普通文件。
const parentRawFiles = git(selectionRepo, listFileArgs).split('\0').filter(Boolean);
check('selectionRepo 父清单确含存在的 child-repo/ 目录记录', parentRawFiles.includes('child-repo/')
  && independentRoot.data?.includes('child-repo/') && statSync(childRepo).isDirectory());
const beforeParentCheckpoint = gitState(selectionRepo);
const beforeChildCheckpoint = gitState(childRepo);
try {
  browser.window.__TAURI_INTERNALS__ = installNodeRuntime(selectionRepo, true);
  const parentFiles = await gitTrackedFiles(selectionRepo, selectionRepo);
  check('临时 parent runtime 消费真实 nested-repo 目录清单', JSON.stringify(parentFiles) === JSON.stringify(parentRawFiles)
    && parentFiles.includes('child-repo/'), JSON.stringify(parentFiles));
  const parentTargets = await defaultCheckpointTargets(selectionRepo);
  check('defaultCheckpointTargets parent 排除 child-repo/ 且保留 root.txt', JSON.stringify(parentTargets) === JSON.stringify(['root.txt'])
    && !parentTargets.some(path => path.endsWith('/')), JSON.stringify(parentTargets));
  const parentCheckpoint = await createCheckpoint(selectionRepo, parentTargets, '父仓库排除目录记录', 'ck-parent-nested');
  check('排除真实目录后 createCheckpoint 含 root.txt 仍成功', parentCheckpoint.runId === 'ck-parent-nested'
    && parentCheckpoint.fileCount === 1 && JSON.stringify(parentCheckpoint.paths) === JSON.stringify(['root.txt']), JSON.stringify(parentCheckpoint));
  const parentCheckpointDir = join(selectionRepo, '.codeghost/checkpoints', parentCheckpoint.runId);
  const parentIndex = JSON.parse(readFileSync(join(parentCheckpointDir, 'index.json'), 'utf8'));
  const parentRootBytes = readFileSync(join(selectionRepo, 'root.txt'));
  check('parent 原生检查点真实落盘 root.txt 索引与原始字节', parentIndex.entries.length === 1
    && parentIndex.entries[0].path === 'root.txt' && parentIndex.entries[0].existed === true
    && parentIndex.entries[0].digest === sha256(parentRootBytes)
    && readFileSync(join(parentCheckpointDir, 'files', sha256('root.txt').slice(0, 32))).equals(parentRootBytes));
  check('parent 检查点可真实查询且不改变父子仓库 Git 状态', (await listCheckpoints(selectionRepo))
    .some(item => item.runId === parentCheckpoint.runId && item.fileCount === 1)
    && sameGitState(beforeParentCheckpoint, gitState(selectionRepo)) && sameGitState(beforeChildCheckpoint, gitState(childRepo)));
} catch (error) {
  check('parent nested-repo 默认目标与真实检查点流程无异常', false, error instanceof Error ? error.stack : String(error));
} finally {
  browser.window.__TAURI_INTERNALS__ = nodeRuntime;
}
check('temporary parent runtime 后恢复 nodeRuntime 且原仓库 invoke 可用', browser.window.__TAURI_INTERNALS__ === nodeRuntime
  && JSON.stringify(await gitTrackedFiles(repoDir, repoDir)) === JSON.stringify(currentFiles));

const targets = await defaultCheckpointTargets(repoDir);
check('默认检查点目标来自真实 Git 数组，含未跟踪及已删除索引文件', JSON.stringify(targets) === JSON.stringify(currentFiles)
  && targets.includes('untracked.txt') && targets.includes(deletedName) && !targets.some(isInternal), JSON.stringify(targets));
const originals = new Map(targets.map(path => [path, existsSync(join(repoDir, path)) ? readFileSync(join(repoDir, path)) : null]));
const beforeRun = gitState(repoDir);
const changedPaths = ['a.txt', 'untracked.txt', leadingName, bomName, deletedName];
const changedBytes = new Map(changedPaths.map(path => [path, Buffer.from(`模拟 Agent 写入：${path}\0\n`, 'utf8')]));
let runCalls = 0;
let inspectedBeforeRun = false;
let observedCheckpointId: string | undefined;
const headlessEvents: { type: string; [key: string]: unknown }[] = [];
const failedRun = await executeHeadless({
  prompt: '只修改临时 fixture 文件并触发失败', workspace: repoDir, allowWrite: true, outputFormat: 'json',
}, {
  resolveModel: () => ({ providerId: 'fixture', model: 'fixture', apiKey: 'fixture-key' }),
  onEvent: event => { headlessEvents.push(event); },
  // executeHeadless 在调用 run 前持久化会话；此处只观察已经落盘的真实快照。
  persistSession: async () => {
    if (inspectedBeforeRun || runCalls > 0) return;
    const checkpoints = await listCheckpoints(repoDir);
    const snapshot = checkpoints.find(item => item.label === 'headless 任务开始前');
    // 初次run状态先落盘，检查点随后建立；继续等待真正的任务前快照，不能拿空清单冒充验证。
    if (!snapshot) return;
    inspectedBeforeRun = true;
    observedCheckpointId = snapshot?.runId;
    check('run 尚未执行时 listCheckpoints 已包含实际默认快照', runCalls === 0 && checkpoints.length === 1
      && snapshot?.fileCount === targets.length && JSON.stringify(snapshot.paths) === JSON.stringify(targets), JSON.stringify(checkpoints));
    const snapshotDir = join(repoDir, '.codeghost/checkpoints', snapshot.runId);
    const index = JSON.parse(readFileSync(join(snapshotDir, 'index.json'), 'utf8')) as {
      runId: string; entries: { path: string; existed: boolean; digest: string; size: number }[];
    };
    check('原生快照索引逐字记录所有候选路径', index.runId === snapshot.runId
      && JSON.stringify(index.entries.map(entry => entry.path)) === JSON.stringify(targets));
    for (const entry of index.entries) {
      const original = originals.get(entry.path);
      const storedPath = join(snapshotDir, 'files', sha256(entry.path).slice(0, 32));
      check(`run 前快照内容字节正确 ${JSON.stringify(entry.path)}`, original === null
        ? entry.existed === false && entry.size === 0 && entry.digest === '' && !existsSync(storedPath)
        : Buffer.isBuffer(original) && entry.existed && entry.size === original.length && entry.digest === sha256(original)
          && existsSync(storedPath) && readFileSync(storedPath).equals(original));
    }
    check('快照总字节数来自真实工作文件而非 HEAD/index', snapshot.totalBytes === [...originals.values()]
      .reduce((total, bytes) => total + (bytes?.length ?? 0), 0) && sameGitState(beforeRun, gitState(repoDir)), String(snapshot.totalBytes));
    console.log(`  EVIDENCE run 前真实快照：${snapshotDir.replace(/\\/g, '/')} files=${snapshot.fileCount} bytes=${snapshot.totalBytes}`);
  },
  run: async () => {
    runCalls += 1;
    for (const [path, bytes] of changedBytes) writeFileSync(join(repoDir, path), bytes);
    throw new Error('fixture-run-failed-after-real-writes');
  },
});
check('注入 run 确实执行且异常返回失败', runCalls === 1 && failedRun.success === false
  && failedRun.exitCode !== 0 && failedRun.text.includes('fixture-run-failed-after-real-writes'), JSON.stringify(failedRun.payload));
check('失败结果保留 run 前创建的真实 checkpointId', inspectedBeforeRun && typeof observedCheckpointId === 'string'
  && failedRun.payload.checkpointId === observedCheckpointId, JSON.stringify(failedRun.payload.checkpointId));
check('默认检查点未出现不可撤销告警', !headlessEvents.some(event => String(event.message).includes('不可自动撤销')), JSON.stringify(headlessEvents));
for (const [path, bytes] of changedBytes) {
  check(`失败后保留真实写入 ${JSON.stringify(path)}`, existsSync(join(repoDir, path)) && readFileSync(join(repoDir, path)).equals(bytes));
}
check('失败 run 没有改变 HEAD、索引及 staged 内容', sameGitState(beforeRun, gitState(repoDir)));
if (typeof failedRun.payload.checkpointId === 'string') {
  const rolledBack = await rollbackHeadless(repoDir, failedRun.payload.checkpointId);
  await flushNativeWorkspaceLock();
  check('rollbackHeadless 报告所有还原和原不存在路径', rolledBack.length === changedPaths.length
    && changedPaths.every(path => rolledBack.includes(path)), JSON.stringify(rolledBack));
  for (const [path, original] of originals) {
    check(`真实回滚恢复原始字节或不存在状态 ${JSON.stringify(path)}`, original === null
      ? !existsSync(join(repoDir, path))
      : existsSync(join(repoDir, path)) && readFileSync(join(repoDir, path)).equals(original));
  }
  check('rollbackHeadless 保留原 HEAD/index/staged 内容', sameGitState(beforeRun, gitState(repoDir)));
  check('回滚后的快照仍可由原生 listCheckpoints 查询', (await listCheckpoints(repoDir)).some(item => item.runId === observedCheckpointId));
}

console.log('== 16. checkpoint API 特殊路径 create 与 only 精确恢复 ==');
const specialPaths = [leadingName, 'leading.txt', bomName, 'bom.txt'];
const specialOriginals = new Map(specialPaths.map(path => [path, readFileSync(join(repoDir, path))]));
const special = await createCheckpoint(repoDir, [...specialPaths, leadingName, bomName, ''], '特殊路径精确恢复', 'ck-special-paths');
check('createCheckpoint 去重但不 trim 空格或 BOM', special.fileCount === 4
  && JSON.stringify(special.paths) === JSON.stringify(specialPaths), JSON.stringify(special));
const specialListed = (await listCheckpoints(repoDir)).find(item => item.runId === special.runId);
check('原生 listCheckpoints 保留特殊路径及其普通同名文件', specialListed?.fileCount === 4
  && JSON.stringify(specialListed.paths) === JSON.stringify(specialPaths));
const specialChanged = new Map(specialPaths.map(path => [path, Buffer.from(`only 测试变更 ${path}\0`, 'utf8')]));
for (const [path, bytes] of specialChanged) writeFileSync(join(repoDir, path), bytes);
for (const exactPath of [leadingName, bomName]) {
  const onlyRestored = await restoreCheckpoint(repoDir, special.runId, [exactPath, exactPath, '']);
  await flushNativeWorkspaceLock();
  check(`only 仅恢复精确特殊路径 ${JSON.stringify(exactPath)}`, JSON.stringify(onlyRestored.restored) === JSON.stringify([exactPath])
    && onlyRestored.removed.length === 0 && onlyRestored.unchanged.length === 0
    && readFileSync(join(repoDir, exactPath)).equals(specialOriginals.get(exactPath)!), JSON.stringify(onlyRestored));
  check(`only 未触碰普通同名路径 ${JSON.stringify(exactPath.trim())}`, readFileSync(join(repoDir, exactPath.trim()))
    .equals(specialChanged.get(exactPath.trim())!));
}
const emptyOnly = await restoreCheckpoint(repoDir, special.runId, []);
await flushNativeWorkspaceLock();
check('only=[] 不退化为全量恢复', emptyOnly.restored.length === 0 && emptyOnly.removed.length === 0
  && ['leading.txt', 'bom.txt'].every(path => readFileSync(join(repoDir, path)).equals(specialChanged.get(path)!)), JSON.stringify(emptyOnly));
await restoreCheckpoint(repoDir, special.runId);
await flushNativeWorkspaceLock();
check('全量恢复后特殊及普通路径均回到原始字节', specialPaths.every(path => readFileSync(join(repoDir, path)).equals(specialOriginals.get(path)!)));
check('特殊路径 create/only/full restore 全程保持 HEAD/index 不变', sameGitState(beforeRun, gitState(repoDir)));
console.log(`  EVIDENCE headless/rollback 只读 Git 状态：HEAD=${beforeRun.commit.trim()} index.sha256=${sha256(beforeRun.index)} HEAD.sha256=${sha256(beforeRun.head)}`);
console.log(`  EVIDENCE 保留临时 fixture：${workspace}；外部仓库：${outsideRepo}`);
console.log('  EVIDENCE 明确故障注入：末尾 NUL 缺失及 ls-files stderr 丢失修改真实 Git 输出流，Git 执行与退出码保留真实值');
console.log('  EVIDENCE 明确故障注入：stderr 65537 字节及 10 秒 deadline 在独立仓库仅替换单次 ls-files spawn 为 process.execPath -e 活跃 fixture；实际耗时与直接子进程 close 见 14c，fixture 不作为真实 Git 证据');

// ══════════════════════════════════════════════════
// 17-26. 本批 5 个 handler（git_status / git_diff / git_list_branches /
// git_stage_file / git_commit）的真实 Git 协议与边界回归。
// 全部使用独立临时仓库，不触碰已有 fixture，也不对任何真实仓库执行 stash/clean/reset。
// ══════════════════════════════════════════════════
const { renameSync: fsRenameSync } = await import('node:fs');
const snapshotFiles = (paths: string[]) => paths.map(path => ({
  path, bytes: readFileSync(path), mtimeNs: statSync(path, { bigint: true }).mtimeNs,
}));
const snapshotUnchanged = (snapshots: { path: string; bytes: Buffer; mtimeNs: bigint }[]) =>
  snapshots.every(snapshot => readFileSync(snapshot.path).equals(snapshot.bytes)
    && statSync(snapshot.path, { bigint: true }).mtimeNs === snapshot.mtimeNs);
const fiveInterfaceArgs = (repo: string): [string, typeof readOnly, Record<string, unknown>][] => [
  ['git_status', readOnly, {}],
  ['git_diff', readOnly, {}],
  ['git_list_branches', readOnly, {}],
  ['git_stage_file', writable, { filePath: `${repo}/root.txt` }],
  ['git_commit', writable, { message: '五接口拒绝提交' }],
];
// 断言探针不得因待实现/失败的写操作抛异常而中断整轮测试：失败时返回空串。
const tryGit = (cwd: string, args: string[]): string => {
  try { return git(cwd, args); } catch { return ''; }
};

console.log('== 17. git_status 真实 NUL 协议（branch/files/is_clean/rename） ==');
const statusRepo = join(workspace, 'status-repo');
mkdirSync(statusRepo);
git(statusRepo, ['init', '-q', '-b', 'main']);
git(statusRepo, ['config', 'core.autocrlf', 'false']);
commit(statusRepo, 'old name.txt', 'rename me\n', '状态夹具初始');
commit(statusRepo, 'space name.txt', 'before\n', '状态夹具第二');
commit(statusRepo, 'gone.txt', 'delete me\n', '状态夹具第三');
commit(statusRepo, '旧名.txt', 'rename2\n', '状态夹具第四');

const cleanStatus = await readOnly.invoke('git_status', { repoPath: 'status-repo' });
check('git_status 干净仓库返回 {branch,files,is_clean} 且 files 为空', cleanStatus.success === true
  && cleanStatus.data && cleanStatus.data.branch === 'main' && cleanStatus.data.is_clean === true
  && Array.isArray(cleanStatus.data.files) && cleanStatus.data.files.length === 0, JSON.stringify(cleanStatus));

git(statusRepo, ['mv', 'old name.txt', 'renamed file.txt']);
git(statusRepo, ['mv', '旧名.txt', '新 名.txt']);
writeFileSync(join(statusRepo, 'space name.txt'), 'staged\n');
git(statusRepo, ['add', '--', 'space name.txt']);
writeFileSync(join(statusRepo, 'space name.txt'), 'worktree\n');
writeFileSync(join(statusRepo, '中文 文件.txt'), 'hello new\n');
mkdirSync(join(statusRepo, 'new folder'), { recursive: true });
writeFileSync(join(statusRepo, 'new folder/item.txt'), 'nested\n');
git(statusRepo, ['rm', '-q', '--', 'gone.txt']);

const dirtyStatus = await readOnly.invoke('git_status', { repoPath: 'status-repo' });
const statusFiles: any[] = dirtyStatus.data?.files ?? [];
const statusByPath = new Map(statusFiles.map(file => [file.path, file]));
check('git_status 每个文件含 path/status/staged/unstaged 四字段且 is_clean=false', dirtyStatus.success === true
  && dirtyStatus.data.is_clean === false && statusFiles.length > 0
  && statusFiles.every(file => typeof file.path === 'string' && typeof file.status === 'string'
    && typeof file.staged === 'boolean' && typeof file.unstaged === 'boolean'), JSON.stringify(dirtyStatus).slice(0, 400));
check('git_status NUL rename 解析为目标路径且不出现箭头语法', statusByPath.get('renamed file.txt')?.status === 'renamed'
  && statusByPath.get('renamed file.txt')?.staged === true && statusByPath.get('renamed file.txt')?.unstaged === false
  && !statusByPath.has('old name.txt') && !statusFiles.some(file => file.path.includes(' -> ')), JSON.stringify(statusFiles));
check('git_status 特殊名 rename 逐字保留目标名', statusByPath.get('新 名.txt')?.status === 'renamed'
  && statusByPath.get('新 名.txt')?.staged === true && !statusByPath.has('旧名.txt'), JSON.stringify(statusFiles));
check('git_status 同一文件 staged 与 unstaged 可同时为真', statusByPath.get('space name.txt')?.status === 'modified'
  && statusByPath.get('space name.txt')?.staged === true && statusByPath.get('space name.txt')?.unstaged === true,
  JSON.stringify(statusByPath.get('space name.txt')));
check('git_status 未跟踪文件与嵌套未跟踪逐项列出', statusByPath.get('中文 文件.txt')?.status === 'untracked'
  && statusByPath.get('中文 文件.txt')?.staged === false && statusByPath.get('中文 文件.txt')?.unstaged === true
  && statusByPath.get('new folder/item.txt')?.status === 'untracked', JSON.stringify(statusFiles));
check('git_status 已暂存删除报告 deleted/staged', statusByPath.get('gone.txt')?.status === 'deleted'
  && statusByPath.get('gone.txt')?.staged === true && statusByPath.get('gone.txt')?.unstaged === false,
  JSON.stringify(statusByPath.get('gone.txt')));

const statusUnbornRepo = join(workspace, 'status-unborn-repo');
mkdirSync(statusUnbornRepo);
git(statusUnbornRepo, ['init', '-q']);
git(statusUnbornRepo, ['symbolic-ref', 'HEAD', 'refs/heads/project-start']);
writeFileSync(join(statusUnbornRepo, 'staged.txt'), 'first\n');
git(statusUnbornRepo, ['add', '--', 'staged.txt']);
const unbornStatus = await readOnly.invoke('git_status', { repoPath: 'status-unborn-repo' });
check('git_status 未出生分支用 symbolic 分支名且报告已暂存新增', unbornStatus.success === true
  && unbornStatus.data.branch === 'project-start' && unbornStatus.data.is_clean === false
  && unbornStatus.data.files.some((file: any) => file.path === 'staged.txt' && file.status === 'added'
    && file.staged === true && file.unstaged === false), JSON.stringify(unbornStatus));

const statusDetachedRepo = join(workspace, 'status-detached-repo');
mkdirSync(statusDetachedRepo);
git(statusDetachedRepo, ['init', '-q', '-b', 'main']);
git(statusDetachedRepo, ['config', 'core.autocrlf', 'false']);
commit(statusDetachedRepo, 'a.txt', 'a\n', 'detached 夹具');
git(statusDetachedRepo, ['checkout', '-q', '--detach', 'HEAD']);
const detachedShort = git(statusDetachedRepo, ['rev-parse', '--short', 'HEAD']).trim();
const detachedStatus = await readOnly.invoke('git_status', { repoPath: 'status-detached-repo' });
check('git_status 分离 HEAD 使用短散列标签且工作区干净', detachedStatus.success === true
  && detachedStatus.data.branch === `分离 HEAD · ${detachedShort}` && detachedStatus.data.is_clean === true,
  JSON.stringify(detachedStatus));

console.log('== 18. git_list_branches 真实分支协议（排序/符号引用/最长前缀） ==');
const branchesRepo = join(workspace, 'branches-repo');
mkdirSync(branchesRepo);
git(branchesRepo, ['init', '-q', '-b', 'main']);
git(branchesRepo, ['config', 'core.autocrlf', 'false']);
commit(branchesRepo, 'a.txt', 'a\n', '分支夹具初始');
git(branchesRepo, ['branch', 'feature/review']);
git(branchesRepo, ['branch', 'topic']);
git(branchesRepo, ['remote', 'add', 'origin', '.']);
git(branchesRepo, ['remote', 'add', 'team/sub', '.']);
const branchesHead = git(branchesRepo, ['rev-parse', 'HEAD']).trim();
for (const ref of ['refs/remotes/origin/feature/remote-only', 'refs/remotes/origin/main', 'refs/remotes/team/sub/main']) {
  git(branchesRepo, ['update-ref', ref, branchesHead]);
}
git(branchesRepo, ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main']);
git(branchesRepo, ['branch', '--set-upstream-to=origin/main', 'main']);

const branchList = await readOnly.invoke('git_list_branches', { repoPath: 'branches-repo' });
const branchRows: any[] = Array.isArray(branchList.data) ? branchList.data : [];
check('git_list_branches 返回 {name,current,remote,upstream,localName} 数组', branchList.success === true
  && Array.isArray(branchRows) && branchRows.length > 0
  && branchRows.every(row => typeof row.name === 'string' && typeof row.current === 'boolean'
    && typeof row.remote === 'boolean' && typeof row.upstream === 'string' && typeof row.localName === 'string'),
  JSON.stringify(branchList).slice(0, 400));
check('git_list_branches 本地当前分支优先且带 upstream', branchRows[0]?.name === 'main'
  && branchRows[0]?.current === true && branchRows[0]?.remote === false && branchRows[0]?.upstream === 'origin/main',
  JSON.stringify(branchRows[0]));
check('git_list_branches 排除远程符号 HEAD', !branchRows.some(row => row.name === 'origin/HEAD'),
  JSON.stringify(branchRows.map(row => row.name)));
check('git_list_branches 远程最长前缀解析 localName', branchRows.some(row => row.name === 'team/sub/main'
    && row.remote === true && row.localName === 'main')
  && branchRows.some(row => row.name === 'origin/feature/remote-only' && row.remote === true
    && row.localName === 'feature/remote-only'), JSON.stringify(branchRows));
check('git_list_branches 本地按名排序且远程在后', JSON.stringify(branchRows.map(row => row.name))
  === JSON.stringify(['main', 'feature/review', 'topic', 'origin/feature/remote-only', 'origin/main', 'team/sub/main']),
  JSON.stringify(branchRows.map(row => row.name)));

const emptyBranches = await readOnly.invoke('git_list_branches', { repoPath: 'status-unborn-repo' });
check('git_list_branches 未出生仓库返回空列表', emptyBranches.success === true
  && Array.isArray(emptyBranches.data) && emptyBranches.data.length === 0, JSON.stringify(emptyBranches));
const detachedBranches = await readOnly.invoke('git_list_branches', { repoPath: 'status-detached-repo' });
const detachedBranchRows: any[] = Array.isArray(detachedBranches.data) ? detachedBranches.data : [];
check('git_list_branches 分离 HEAD 无 current 且仍有本地分支', detachedBranches.success === true
  && detachedBranchRows.length > 0 && detachedBranchRows.every(row => row.current === false)
  && detachedBranchRows.some(row => row.remote === false), JSON.stringify(detachedBranches));

console.log('== 19. git_diff 真实 HEAD/暂存/未跟踪/删除与路径边界 ==');
const diffRepo = join(workspace, 'diff-repo');
mkdirSync(diffRepo);
git(diffRepo, ['init', '-q', '-b', 'main']);
git(diffRepo, ['config', 'core.autocrlf', 'false']);
commit(diffRepo, 'unstaged.txt', 'u1\n', 'diff 夹具一');
commit(diffRepo, 'both.txt', 'b1\n', 'diff 夹具二');
commit(diffRepo, 'del.txt', 'gone\n', 'diff 夹具三');
commit(diffRepo, 'staged-del.txt', 'sgone\n', 'diff 夹具四');
writeFileSync(join(diffRepo, 'unstaged.txt'), 'u2\n');
writeFileSync(join(diffRepo, 'both.txt'), 'b2\n');
git(diffRepo, ['add', '--', 'both.txt']);
writeFileSync(join(diffRepo, 'both.txt'), 'b3\n');
rmSync(join(diffRepo, 'del.txt'));
git(diffRepo, ['rm', '-q', '--', 'staged-del.txt']);
writeFileSync(join(diffRepo, 'new file.txt'), 'brand new\n');

const diffIndexSnapshot = snapshotFiles([join(diffRepo, '.git/index')]);
const headDiff = await readOnly.invoke('git_diff', { repoPath: 'diff-repo' });
check('git_diff 默认对齐 HEAD：含暂存+工作区+未跟踪+删除', headDiff.success === true && typeof headDiff.data === 'string'
  && headDiff.data.includes('-u1') && headDiff.data.includes('+u2')
  && headDiff.data.includes('-b1') && headDiff.data.includes('+b3')
  && headDiff.data.includes('-gone') && headDiff.data.includes('-sgone')
  && headDiff.data.includes('brand new'), JSON.stringify(headDiff).slice(0, 500));
const stagedDiff = await readOnly.invoke('git_diff', { repoPath: 'diff-repo', staged: true });
check('git_diff staged=true 仅含暂存差异', stagedDiff.success === true && typeof stagedDiff.data === 'string'
  && stagedDiff.data.includes('-b1') && stagedDiff.data.includes('+b2') && !stagedDiff.data.includes('+b3')
  && stagedDiff.data.includes('-sgone') && !stagedDiff.data.includes('+u2')
  && !stagedDiff.data.includes('-gone') && !stagedDiff.data.includes('brand new'), JSON.stringify(stagedDiff).slice(0, 500));

const scopedDiff = await readOnly.invoke('git_diff', { repoPath: 'diff-repo', filePath: 'diff-repo/unstaged.txt' });
check('git_diff filePath 限定单文件范围', scopedDiff.success === true && typeof scopedDiff.data === 'string'
  && scopedDiff.data.includes('+u2') && !scopedDiff.data.includes('brand new') && !scopedDiff.data.includes('+b3'),
  JSON.stringify(scopedDiff).slice(0, 300));
const aliasScopedDiff = await readOnly.invoke('git_diff', { repoPath: 'diff-repo', file_path: 'diff-repo/both.txt' });
check('git_diff file_path 别名等价', aliasScopedDiff.success === true && typeof aliasScopedDiff.data === 'string'
  && aliasScopedDiff.data.includes('+b3'), JSON.stringify(aliasScopedDiff).slice(0, 300));
const deletedPathDiff = await readOnly.invoke('git_diff', { repoPath: 'diff-repo', filePath: 'diff-repo/del.txt' });
check('git_diff 允许已删除路径并返回删除差异', deletedPathDiff.success === true && typeof deletedPathDiff.data === 'string'
  && deletedPathDiff.data.includes('-gone'), JSON.stringify(deletedPathDiff).slice(0, 300));

await readOnly.invoke('git_status', { repoPath: 'diff-repo' });
await readOnly.invoke('git_list_branches', { repoPath: 'diff-repo' });
check('git_status/diff/branches 只读不刷新 index 字节与 mtime', snapshotUnchanged(diffIndexSnapshot),
  `index mtime=${statSync(join(diffRepo, '.git/index'), { bigint: true }).mtimeNs}`);

const diffEscape = await readOnly.invoke('git_diff', { repoPath: 'diff-repo', filePath: '../outside-diff.txt' });
check('git_diff 拒绝越界 filePath', diffEscape.success === false, JSON.stringify(diffEscape));
const diffLinkRepo = join(workspace, 'diff-link-repo');
mkdirSync(diffLinkRepo);
git(diffLinkRepo, ['init', '-q', '-b', 'main']);
git(diffLinkRepo, ['config', 'core.autocrlf', 'false']);
commit(diffLinkRepo, 'keep.txt', 'keep\n', '链接逃逸 diff 夹具');
symlinkSync(outsideRepo, join(diffLinkRepo, 'escape'), process.platform === 'win32' ? 'junction' : 'dir');
const diffLinkEscape = await readOnly.invoke('git_diff', { repoPath: 'diff-link-repo', filePath: 'diff-link-repo/escape/x.txt' });
check('git_diff 拒绝仓库内链接逃逸到外部', diffLinkEscape.success === false, JSON.stringify(diffLinkEscape));
for (const magic of [':(exclude)unstaged.txt', ':!unstaged.txt', ':(glob)*', ':(top,exclude)*']) {
  const magicDiff = await readOnly.invoke('git_diff', { repoPath: 'diff-repo', filePath: `diff-repo/${magic}` });
  const widened = typeof magicDiff.data === 'string'
    && (magicDiff.data.includes('brand new') || magicDiff.data.includes('+b3'));
  check(`git_diff 不以 pathspec magic 扩大匹配：${magic}`, magicDiff.success === false || !widened,
    JSON.stringify(magicDiff).slice(0, 300));
}

const diffChildRepo = join(workspace, 'diff-child-repo');
mkdirSync(diffChildRepo);
git(diffChildRepo, ['init', '-q', '-b', 'main']);
git(diffChildRepo, ['config', 'core.autocrlf', 'false']);
commit(diffChildRepo, 'child.txt', 'child line1\n', '子仓库 diff 夹具');
writeFileSync(join(diffChildRepo, 'child.txt'), 'child line2\n');
const childRootDiff = await readOnly.invoke('git_diff', { repoPath: 'diff-child-repo', filePath: 'diff-child-repo/child.txt' });
check('git_diff filePath 相对授权根而非选定仓库', childRootDiff.success === true && typeof childRootDiff.data === 'string'
  && childRootDiff.data.includes('child line2'), JSON.stringify(childRootDiff).slice(0, 300));
const childWrongRootDiff = await readOnly.invoke('git_diff', { repoPath: 'diff-child-repo', filePath: 'child.txt' });
check('git_diff 不以选定仓库为 filePath 解析根', childWrongRootDiff.success === false
  || (typeof childWrongRootDiff.data === 'string' && !childWrongRootDiff.data.includes('child line2')),
  JSON.stringify(childWrongRootDiff).slice(0, 300));

console.log('== 20. git_stage_file 真实单文件暂存与边界 ==');
const stageRepo = join(workspace, 'stage-repo');
mkdirSync(stageRepo);
git(stageRepo, ['init', '-q', '-b', 'main']);
git(stageRepo, ['config', 'core.autocrlf', 'false']);
commit(stageRepo, 'stage-a.txt', 'a1\n', '暂存夹具一');
commit(stageRepo, 'stage-b.txt', 'b1\n', '暂存夹具二');
commit(stageRepo, 'stage-del.txt', 'd1\n', '暂存夹具三');
writeFileSync(join(stageRepo, 'stage-a.txt'), 'a2\n');
writeFileSync(join(stageRepo, 'stage-b.txt'), 'b2\n');
rmSync(join(stageRepo, 'stage-del.txt'));
mkdirSync(join(stageRepo, 'stage-dir'));
writeFileSync(join(stageRepo, 'stage-dir/inner.txt'), 'inner\n');

const stageIndexSnapshot = snapshotFiles([join(stageRepo, '.git/index')]);
const roStage = await readOnly.invoke('git_stage_file', { repoPath: 'stage-repo', filePath: 'stage-repo/stage-a.txt' });
check('只读模式拒绝 git_stage_file 且索引不变', roStage.success === false && snapshotUnchanged(stageIndexSnapshot),
  JSON.stringify(roStage));
const stagedA = await writable.invoke('git_stage_file', { repoPath: 'stage-repo', filePath: 'stage-repo/stage-a.txt' });
check('git_stage_file 成功返回字符串', stagedA.success === true && typeof stagedA.data === 'string', JSON.stringify(stagedA));
check('git_stage_file 真实写入索引', git(stageRepo, ['diff', '--cached', '--name-only']).split('\n').includes('stage-a.txt'));
const stagedAlias = await writable.invoke('git_stage_file', { repo_path: 'stage-repo', file_path: 'stage-repo/stage-b.txt' });
check('git_stage_file 支持 repo_path/file_path 别名', stagedAlias.success === true
  && git(stageRepo, ['diff', '--cached', '--name-only']).split('\n').includes('stage-b.txt'), JSON.stringify(stagedAlias));
const stagedDeleted = await writable.invoke('git_stage_file', { repoPath: 'stage-repo', filePath: 'stage-repo/stage-del.txt' });
check('git_stage_file 可暂存已删除路径', stagedDeleted.success === true
  && git(stageRepo, ['diff', '--cached', '--name-status']).includes('D\tstage-del.txt'), JSON.stringify(stagedDeleted));
const dirStage = await writable.invoke('git_stage_file', { repoPath: 'stage-repo', filePath: 'stage-repo/stage-dir' });
check('git_stage_file 拒绝目录目标且未暂存其内容', dirStage.success === false
  && !git(stageRepo, ['diff', '--cached', '--name-only']).includes('stage-dir/inner.txt'), JSON.stringify(dirStage));
const stageEscape = await writable.invoke('git_stage_file', { repoPath: 'stage-repo', filePath: '../escape.txt' });
check('git_stage_file 拒绝越界 filePath', stageEscape.success === false, JSON.stringify(stageEscape));

console.log('== 21. git_commit 真实提交、无暂存失败与消息校验 ==');
const commitRepo = join(workspace, 'commit-repo');
mkdirSync(commitRepo);
git(commitRepo, ['init', '-q', '-b', 'main']);
git(commitRepo, ['config', 'core.autocrlf', 'false']);
git(commitRepo, ['config', 'user.email', 'tests@codeghost.local']);
git(commitRepo, ['config', 'user.name', 'CodeGhost 测试']);
writeFileSync(join(commitRepo, 'untracked.txt'), 'untracked\n');
const roCommit = await readOnly.invoke('git_commit', { repoPath: 'commit-repo', message: '只读拒绝' });
check('只读模式拒绝 git_commit', roCommit.success === false, JSON.stringify(roCommit));
const emptyCommit = await writable.invoke('git_commit', { repoPath: 'commit-repo', message: '不应提交' });
check('git_commit 无暂存内容失败（非零 stdout 也必须 false）', emptyCommit.success === false, JSON.stringify(emptyCommit));
check('git_commit 失败不自动 add 且未产生提交', tryGit(commitRepo, ['rev-list', '--all', '--count']).trim() === '0'
  && tryGit(commitRepo, ['status', '--porcelain']).includes('?? untracked.txt'), JSON.stringify(emptyCommit));
const blankMessage = await writable.invoke('git_commit', { repoPath: 'commit-repo', message: '   ' });
check('git_commit 拒绝空白提交说明', blankMessage.success === false, JSON.stringify(blankMessage));
const nulMessage = await writable.invoke('git_commit', { repoPath: 'commit-repo', message: 'bad\u0000msg' });
check('git_commit 拒绝含 NUL 提交说明', nulMessage.success === false, JSON.stringify(nulMessage));
writeFileSync(join(commitRepo, 'staged.txt'), 'content\n');
git(commitRepo, ['add', '--', 'staged.txt']);
const okCommit = await writable.invoke('git_commit', { repo_path: 'commit-repo', message: '真实提交' });
check('git_commit 成功返回字符串并支持 repo_path 别名', okCommit.success === true && typeof okCommit.data === 'string',
  JSON.stringify(okCommit));
check('git_commit 只提交已暂存内容且保留未跟踪文件', tryGit(commitRepo, ['log', '-1', '--pretty=%s']).trim() === '真实提交'
  && tryGit(commitRepo, ['show', '--name-only', '--pretty=format:', 'HEAD']).trim() === 'staged.txt'
  && tryGit(commitRepo, ['status', '--porcelain']).includes('?? untracked.txt'),
  JSON.stringify({ subject: tryGit(commitRepo, ['log', '-1', '--pretty=%s']).trim(),
    committed: tryGit(commitRepo, ['show', '--name-only', '--pretty=format:', 'HEAD']).trim() }));

console.log('== 22. 五接口 repoPath/repo_path 与 workspacePath 不扩权 ==');
for (const [command, extra] of [
  ['git_status', {}], ['git_diff', {}], ['git_list_branches', {}],
] as [string, Record<string, unknown>][]) {
  const alias = await readOnly.invoke(command, { repo_path: 'branches-repo', ...extra });
  check(`${command} 支持 repo_path 别名`, alias.success === true, JSON.stringify(alias).slice(0, 200));
}
const wsNoRedirect = await readOnly.invoke('git_list_branches', { repoPath: 'branches-repo', workspacePath: 'diff-repo' });
const wsNoRedirectRows: any[] = Array.isArray(wsNoRedirect.data) ? wsNoRedirect.data : [];
check('workspacePath 指向根内其它目录不重定向 repoPath', wsNoRedirect.success === true
  && wsNoRedirectRows.some(row => row.name === 'origin/feature/remote-only'), JSON.stringify(wsNoRedirect).slice(0, 200));
for (const command of ['git_status', 'git_diff', 'git_list_branches']) {
  const expanded = await readOnly.invoke(command, { repoPath: 'branches-repo', workspacePath: outsideRepo });
  check(`${command} 拒绝越界 workspacePath 扩权`, expanded.success === false, JSON.stringify(expanded).slice(0, 200));
}
const wsExpandedStage = await writable.invoke('git_stage_file', { repoPath: 'stage-repo',
  filePath: 'stage-repo/stage-a.txt', workspacePath: outsideRepo });
check('git_stage_file 拒绝越界 workspacePath 扩权', wsExpandedStage.success === false, JSON.stringify(wsExpandedStage));
const wsExpandedCommit = await writable.invoke('git_commit', { repoPath: 'commit-repo', message: '扩权', workspacePath: outsideRepo });
check('git_commit 拒绝越界 workspacePath 扩权', wsExpandedCommit.success === false, JSON.stringify(wsExpandedCommit));

console.log('== 23. core.worktree 与 split index 五接口一致拒绝 ==');
const guardWorktreeRepo = join(workspace, 'guard-worktree-repo');
mkdirSync(guardWorktreeRepo);
git(guardWorktreeRepo, ['init', '-q', '-b', 'main']);
git(guardWorktreeRepo, ['config', 'core.autocrlf', 'false']);
git(guardWorktreeRepo, ['config', 'user.email', 'tests@codeghost.local']);
git(guardWorktreeRepo, ['config', 'user.name', 'CodeGhost 测试']);
commit(guardWorktreeRepo, 'root.txt', 'worktree guard\n', '工作树重定向五接口夹具');
git(guardWorktreeRepo, ['config', '--local', 'core.worktree', outsideRepo.replace(/\\/g, '/')]);
const guardWorktreeConfigPath = join(guardWorktreeRepo, '.git/config');
const guardWorktreeConfigSnapshot = readFileSync(guardWorktreeConfigPath);
const guardWorktreeStateSnapshot = gitState(guardWorktreeRepo);
const guardWorktreeFilesSnapshot = snapshotFiles([join(guardWorktreeRepo, '.git/index'), join(guardWorktreeRepo, '.git/HEAD')]);
check('core.worktree 真实重定向到外部路径', realpathSync(git(guardWorktreeRepo, ['rev-parse', '--show-toplevel']).trim())
  === realpathSync(outsideRepo));
for (const [command, bridge, extra] of fiveInterfaceArgs('guard-worktree-repo')) {
  const rejected = await bridge.invoke(command, { repoPath: 'guard-worktree-repo', ...extra });
  check(`core.worktree 重定向时 ${command} 明确拒绝`, rejected.success === false
    && typeof rejected.error === 'string' && rejected.error.length > 0 && rejected.data === undefined,
    JSON.stringify(rejected).slice(0, 200));
}
check('core.worktree 五接口拒绝后 index/HEAD bytes+mtime 与 config 不变', snapshotUnchanged(guardWorktreeFilesSnapshot)
  && sameGitState(guardWorktreeStateSnapshot, gitState(guardWorktreeRepo))
  && readFileSync(guardWorktreeConfigPath).equals(guardWorktreeConfigSnapshot));

const guardSplitRepo = join(workspace, 'guard-split-repo');
mkdirSync(guardSplitRepo);
git(guardSplitRepo, ['init', '-q', '-b', 'main']);
git(guardSplitRepo, ['config', 'core.autocrlf', 'false']);
git(guardSplitRepo, ['config', 'user.email', 'tests@codeghost.local']);
git(guardSplitRepo, ['config', 'user.name', 'CodeGhost 测试']);
commit(guardSplitRepo, 'root.txt', 'split guard\n', 'split 五接口夹具');
git(guardSplitRepo, ['update-index', '--split-index']);
const guardSplitNames = readdirSync(join(guardSplitRepo, '.git')).filter(name => /^sharedindex\./i.test(name));
check('split 夹具产生真实 sharedindex 文件', guardSplitNames.length > 0, JSON.stringify(guardSplitNames));
const guardSplitSnapshot = snapshotFiles([join(guardSplitRepo, '.git/index'), join(guardSplitRepo, '.git/HEAD'),
  ...guardSplitNames.map(name => join(guardSplitRepo, '.git', name))]);
for (const [command, bridge, extra] of fiveInterfaceArgs('guard-split-repo')) {
  const rejected = await bridge.invoke(command, { repoPath: 'guard-split-repo', ...extra });
  check(`split index 时 ${command} 明确拒绝`, rejected.success === false
    && String(rejected.error).includes('sharedindex') && rejected.data === undefined, JSON.stringify(rejected).slice(0, 200));
}
check('split 五接口拒绝后 index/HEAD/sharedindex bytes+mtime 不变', snapshotUnchanged(guardSplitSnapshot));

console.log('== 24. 继承 GIT_DIR/GIT_INDEX_FILE 仍只读/写选定仓库 ==');
const envRepo = join(workspace, 'env-repo');
mkdirSync(envRepo);
git(envRepo, ['init', '-q', '-b', 'main']);
git(envRepo, ['config', 'core.autocrlf', 'false']);
git(envRepo, ['config', 'user.email', 'tests@codeghost.local']);
git(envRepo, ['config', 'user.name', 'CodeGhost 测试']);
commit(envRepo, 'env.txt', 'env line1\n', '环境隔离夹具');
writeFileSync(join(envRepo, 'env.txt'), 'env line2\n');
const outsideEnvSnapshot = snapshotFiles([join(outsideRepo, '.git/index'), join(outsideRepo, '.git/HEAD')]);
const savedEnvGitDir = process.env.GIT_DIR;
const savedEnvGitIndexFile = process.env.GIT_INDEX_FILE;
process.env.GIT_DIR = join(outsideRepo, '.git').replace(/\\/g, '/');
process.env.GIT_INDEX_FILE = join(outsideRepo, '.git/index').replace(/\\/g, '/');
try {
  const envStatus = await readOnly.invoke('git_status', { repoPath: 'env-repo' });
  const envStatusFiles: any[] = Array.isArray(envStatus.data?.files) ? envStatus.data.files : [];
  check('继承 GIT_DIR/GIT_INDEX_FILE 时 git_status 仍读选定仓库', envStatus.success === true
    && envStatusFiles.some(file => file.path === 'env.txt' && file.unstaged === true), JSON.stringify(envStatus).slice(0, 300));
  const envDiff = await readOnly.invoke('git_diff', { repoPath: 'env-repo' });
  check('继承 GIT_DIR/GIT_INDEX_FILE 时 git_diff 仍读选定仓库', envDiff.success === true
    && typeof envDiff.data === 'string' && envDiff.data.includes('env line2'), JSON.stringify(envDiff).slice(0, 300));
  const envBranches = await readOnly.invoke('git_list_branches', { repoPath: 'env-repo' });
  const envBranchRows: any[] = Array.isArray(envBranches.data) ? envBranches.data : [];
  check('继承 GIT_DIR/GIT_INDEX_FILE 时 git_list_branches 仍读选定仓库', envBranches.success === true
    && envBranchRows.some(row => row.name === 'main' && row.current === true), JSON.stringify(envBranches).slice(0, 300));
  const envStage = await writable.invoke('git_stage_file', { repoPath: 'env-repo', filePath: 'env-repo/env.txt' });
  check('继承 GIT_DIR/GIT_INDEX_FILE 时 git_stage_file 仍写选定仓库索引', envStage.success === true
    && typeof envStage.data === 'string', JSON.stringify(envStage));
  const envCommit = await writable.invoke('git_commit', { repoPath: 'env-repo', message: '环境隔离提交' });
  check('继承 GIT_DIR/GIT_INDEX_FILE 时 git_commit 仍提交选定仓库', envCommit.success === true
    && tryGit(envRepo, ['log', '-1', '--pretty=%s']).trim() === '环境隔离提交', JSON.stringify(envCommit));
} finally {
  if (savedEnvGitDir === undefined) delete process.env.GIT_DIR; else process.env.GIT_DIR = savedEnvGitDir;
  if (savedEnvGitIndexFile === undefined) delete process.env.GIT_INDEX_FILE; else process.env.GIT_INDEX_FILE = savedEnvGitIndexFile;
}
check('继承环境读写未改动外部仓库 index/HEAD bytes+mtime', snapshotUnchanged(outsideEnvSnapshot));

console.log('== 25. 只读接口禁用 core.fsmonitor ==');
const fsmonitorRepo = join(workspace, 'fsmonitor-repo');
mkdirSync(fsmonitorRepo);
git(fsmonitorRepo, ['init', '-q', '-b', 'main']);
git(fsmonitorRepo, ['config', 'core.autocrlf', 'false']);
commit(fsmonitorRepo, 'm.txt', 'm\n', 'fsmonitor 夹具');
const fsmonitorMarker = join(fsmonitorRepo, 'fsmonitor-marker.txt');
const fsmonitorHook = join(fsmonitorRepo, 'fsmonitor-hook.sh');
writeFileSync(fsmonitorHook, `#!/bin/sh\necho ran > "${fsmonitorMarker.replace(/\\/g, '/')}"\nexit 1\n`);
git(fsmonitorRepo, ['config', 'core.fsmonitor', fsmonitorHook.replace(/\\/g, '/')]);
writeFileSync(join(fsmonitorRepo, 'm.txt'), 'm2\n');
git(fsmonitorRepo, ['status', '--porcelain=v1', '-z']);
check('fsmonitor 正控制：未禁用时真实 Git 确实执行钩子', existsSync(fsmonitorMarker));
if (existsSync(fsmonitorMarker)) rmSync(fsmonitorMarker);
await readOnly.invoke('git_status', { repoPath: 'fsmonitor-repo' });
await readOnly.invoke('git_diff', { repoPath: 'fsmonitor-repo' });
await readOnly.invoke('git_list_branches', { repoPath: 'fsmonitor-repo' });
check('只读接口未触发 core.fsmonitor 钩子', !existsSync(fsmonitorMarker), 'fsmonitor 钩子被执行，说明未禁用 fsmonitor');

console.log('== 26. junction 元数据逃逸拒绝与根内 linked worktree 正控制 ==');
const junctionRepo = join(workspace, 'junction-repo');
mkdirSync(junctionRepo);
git(junctionRepo, ['init', '-q', '-b', 'main']);
git(junctionRepo, ['config', 'core.autocrlf', 'false']);
git(junctionRepo, ['config', 'user.email', 'tests@codeghost.local']);
git(junctionRepo, ['config', 'user.name', 'CodeGhost 测试']);
commit(junctionRepo, 'root.txt', 'junction guard\n', 'junction 夹具');
const linkType = process.platform === 'win32' ? 'junction' : 'dir';
// 对象库内部 junction → 读状态/diff/branches 的历史元数据护栏必须拒绝。
const objectsEscape = join(junctionRepo, '.git/objects/junction-escape');
symlinkSync(outsideRepo, objectsEscape, linkType);
try {
  for (const command of ['git_status', 'git_diff', 'git_list_branches']) {
    const rejected = await readOnly.invoke(command, { repoPath: 'junction-repo' });
    check(`对象库 junction 越界时 ${command} 拒绝`, rejected.success === false
      && String(rejected.error).includes('越界'), JSON.stringify(rejected).slice(0, 200));
  }
} finally {
  rmSync(objectsEscape, { recursive: true, force: true });
}
// 提交写路径：对象库目录本身被 junction 重定向到外部。
const objectsPath = join(junctionRepo, '.git/objects');
const objectsBackup = `${objectsPath}.junction-backup`;
fsRenameSync(objectsPath, objectsBackup);
symlinkSync(join(outsideRepo, '.git/objects'), objectsPath, linkType);
try {
  const rejected = await writable.invoke('git_commit', { repoPath: 'junction-repo', message: '对象库 junction' });
  check('对象库 junction 越界时 git_commit 拒绝', rejected.success === false
    && typeof rejected.error === 'string' && rejected.error.length > 0, JSON.stringify(rejected).slice(0, 200));
} finally {
  rmSync(objectsPath, { recursive: true, force: true });
  fsRenameSync(objectsBackup, objectsPath);
}
// 提交写路径：reflog(logs) 目录被 junction 重定向到外部。
const logsPath = join(junctionRepo, '.git/logs');
const logsBackup = `${logsPath}.junction-backup`;
fsRenameSync(logsPath, logsBackup);
symlinkSync(outsideRepo, logsPath, linkType);
try {
  const rejected = await writable.invoke('git_commit', { repoPath: 'junction-repo', message: 'reflog junction' });
  check('reflog(logs) junction 越界时 git_commit 拒绝', rejected.success === false
    && typeof rejected.error === 'string' && rejected.error.length > 0, JSON.stringify(rejected).slice(0, 200));
} finally {
  rmSync(logsPath, { recursive: true, force: true });
  fsRenameSync(logsBackup, logsPath);
}
// 提交写路径：引用(refs) 目录被 junction 重定向到外部。
const refsPath = join(junctionRepo, '.git/refs');
const refsBackup = `${refsPath}.junction-backup`;
fsRenameSync(refsPath, refsBackup);
symlinkSync(outsideRepo, refsPath, linkType);
try {
  const rejected = await writable.invoke('git_commit', { repoPath: 'junction-repo', message: 'refs junction' });
  check('引用(refs) junction 越界时 git_commit 拒绝', rejected.success === false
    && typeof rejected.error === 'string' && rejected.error.length > 0, JSON.stringify(rejected).slice(0, 200));
} finally {
  rmSync(refsPath, { recursive: true, force: true });
  fsRenameSync(refsBackup, refsPath);
}
// 文件级元数据越界：复用既有 index junction 仓库，五接口一致拒绝。
for (const [command, bridge, extra] of [
  ['git_status', readOnly, {}], ['git_diff', readOnly, {}], ['git_list_branches', readOnly, {}],
  ['git_stage_file', writable, { filePath: 'index-repo/placeholder.txt' }],
  ['git_commit', writable, { message: 'index junction' }],
] as [string, typeof readOnly, Record<string, unknown>][]) {
  const rejected = await bridge.invoke(command, { repoPath: 'index-repo', ...extra });
  check(`index junction 越界时 ${command} 拒绝`, rejected.success === false
    && String(rejected.error).includes('越界'), JSON.stringify(rejected).slice(0, 200));
}
// 正控制：元数据完全落在授权根内的 linked worktree 必须可用。
const wtMainRepo = join(workspace, 'wt-main');
mkdirSync(wtMainRepo);
git(wtMainRepo, ['init', '-q', '-b', 'main']);
git(wtMainRepo, ['config', 'core.autocrlf', 'false']);
commit(wtMainRepo, 'main.txt', 'main\n', 'linked worktree 主仓库');
const wtLinkedRepo = join(workspace, 'wt-linked');
git(wtMainRepo, ['worktree', 'add', '-b', 'linked-branch', wtLinkedRepo]);
const linkedStatus = await readOnly.invoke('git_status', { repoPath: 'wt-linked' });
check('根内 linked worktree 正控制：git_status 成功', linkedStatus.success === true
  && linkedStatus.data.branch === 'linked-branch' && linkedStatus.data.is_clean === true, JSON.stringify(linkedStatus).slice(0, 300));
const linkedDiff = await readOnly.invoke('git_diff', { repoPath: 'wt-linked' });
check('根内 linked worktree 正控制：git_diff 成功', linkedDiff.success === true && linkedDiff.data === '',
  JSON.stringify(linkedDiff).slice(0, 200));
const linkedBranches = await readOnly.invoke('git_list_branches', { repoPath: 'wt-linked' });
const linkedBranchRows: any[] = Array.isArray(linkedBranches.data) ? linkedBranches.data : [];
check('根内 linked worktree 正控制：git_list_branches 成功', linkedBranches.success === true
  && linkedBranchRows.some(row => row.name === 'linked-branch' && row.current === true),
  JSON.stringify(linkedBranches).slice(0, 300));
console.log('== 27. 共享 Git API 消费真实五接口（无伪造 invoke） ==');
const { gitStatus, gitDiff, gitBranchListReport, gitStageFile, gitCommit } = await import('../api/git');
const savedGitRuntime = browser.window.__TAURI_INTERNALS__;
try {
  browser.window.__TAURI_INTERNALS__ = installNodeRuntime(workspace, true);
  const apiStatus = await gitStatus(statusRepo, workspace);
  check('共享 gitStatus 消费结构化状态及 rename', apiStatus.branch === 'main' && !apiStatus.is_clean
    && apiStatus.files.some(file => file.path === '新 名.txt' && file.status === 'renamed'));
  const apiBranches = await gitBranchListReport(branchesRepo, workspace, 2);
  check('共享分支报告消费真实数组并披露截断', apiBranches.branches.length === 2
    && apiBranches.branches[0].name === 'main' && apiBranches.summary.total_count === 6
    && apiBranches.summary.omitted_count === 4 && apiBranches.summary.truncated);
  const apiDiff = await gitDiff(diffRepo, join(diffRepo, 'both.txt'), workspace, true);
  check('共享 gitDiff filePath/staged 透传到真实 Git', apiDiff.includes('+b2') && !apiDiff.includes('+b3'));
  const apiStage = await gitStageFile(commitRepo, join(commitRepo, 'untracked.txt'), workspace);
  const apiCommit = await gitCommit(commitRepo, '共享 API 提交', workspace);
  check('共享暂存与提交 API 真正提交选定文件', typeof apiStage === 'string' && typeof apiCommit === 'string'
    && git(commitRepo, ['log', '-1', '--pretty=%s']).trim() === '共享 API 提交'
    && git(commitRepo, ['show', '--name-only', '--pretty=format:', 'HEAD']).trim() === 'untracked.txt');
  let emptyCommitError = '';
  try { await gitCommit(commitRepo, '共享 API 不误报成功', workspace); }
  catch (error) { emptyCommitError = String(error); }
  check('共享 gitCommit 将真实无暂存失败传播为异常', emptyCommitError.length > 0);
} finally {
  browser.window.__TAURI_INTERNALS__ = savedGitRuntime;
}
console.log(`  EVIDENCE 五接口真实 Git 夹具：status=${sha256(cleanStatus.data?.branch ?? '')} branches=${branchRows.length} diff.staged=${stagedDiff.success} stage=${stagedA.success} commit=${okCommit.success}`);
console.log(`  EVIDENCE 元数据护栏：objects junction/index junction/core.worktree/split 均拒绝；linked worktree=${linkedStatus.success}`);

if (failures) {
  console.error(`\n命令桥测试失败 ${failures}/${assertions} 项；临时 fixture 已保留`);
  process.exit(1);
}
console.log(`\n命令桥测试通过：${assertions} 项断言，覆盖读取、边界、只读、提交历史、文件清单、真实 Node runtime、检查点与回滚`);
