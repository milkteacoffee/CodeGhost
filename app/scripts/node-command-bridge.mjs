/**
 * headless 模式的 Node 侧 Tauri 命令桥。
 *
 * 为什么需要它：
 * Agent 的智能层（runAgent + 工具循环）在 TypeScript 里，而文件、进程等原语在 Rust 里。
 * headless 进程没有 WebView，`window.__TAURI_INTERNALS__.invoke` 不存在，
 * 因此这里用 Node 原生能力实现 Agent 真正用到的那批命令，语义与 Rust 侧保持一致。
 *
 * 设计原则（重要）：
 * 1. **不静默降级**。未实现的命令一律抛错并写明命令名，绝不返回 null / undefined
 *    假装成功——那会让 Agent 在「以为读到了文件」的情况下继续推理，产出假结果。
 * 2. **边界与 Rust 侧一致**。所有路径参数都相对 workspace 解析，越界直接拒绝。
 * 3. **只实现 Agent 主循环用得到的子集**。GUI 专属命令（窗口、账户、MCP OAuth、
 *    桌面宠物、诊断导出等）在这里明确标记为 GUI-only 并抛错。
 *
 * 返回约定：与 Rust 侧一致，统一为 `{ success: boolean; data?: T; error?: string }`；
 * 少数命令（read_file / write_file / list_dir 等）直接返回内容体。
 */

/** 需要工作区边界保护的文件系统写命令。 */
const WRITE_COMMANDS = new Set(['write_file', 'write_binary_file', 'delete_file', 'create_dir', 'remove_empty_dir', 'replace_text']);
const isFileAction = command => WRITE_COMMANDS.has(command) || command === 'guarded_task_edit';
/** 只读文件系统命令。 */
const READ_COMMANDS = new Set(['read_file', 'list_dir', 'search_content', 'search_files', 'glob_search', 'path_exists', 'list_directory_files']);

/** 明确属于 GUI 专属、headless 不支持的命令：给出可读原因，避免调用方困惑。 */
const GUI_ONLY = new Map([
  ['open_external_https_url', '打开外部浏览器'],
  ['notify_task_attention', '窗口任务提醒'],
  ['open_account_login', '账户登录窗口'],
  ['open_account_home', '账户主页'],
  ['get_account_status', '账户状态'],
  ['logout_account', '账户登出'],
  ['start_mcp_oauth_callback', 'MCP OAuth 浏览器回调'],
  ['get_mcp_oauth_credential', 'MCP OAuth 系统凭据'],
  ['set_mcp_oauth_credential', 'MCP OAuth 系统凭据'],
  ['delete_mcp_oauth_credential', 'MCP OAuth 系统凭据'],
  ['get_mcp_headers', 'MCP 请求头（系统凭据）'],
  ['set_mcp_headers', 'MCP 请求头（系统凭据）'],
  ['delete_mcp_headers', 'MCP 请求头（系统凭据）'],
  ['export_support_diagnostics', '诊断报告导出对话框'],
  ['export_session_markdown', '会话导出对话框'],
  ['export_session_portable', '会话导出对话框'],
  ['export_mcp_audit', 'MCP 审计导出对话框'],
  ['read_attachment', '附件读取（需要 GUI 授权）'],
]);

/** 每条命令所需的工作区参数名。 */
const WORKSPACE_KEY = 'workspacePath';
import { inspectCode } from './native-code-bridge.mjs';
import { startRefactor, startNativeOperation } from './native-refactor-bridge.mjs';
import { openVerificationSession } from './native-verification-session.mjs';
import { createHash, randomBytes } from 'node:crypto';

export class CommandBridgeError extends Error {
  constructor(message, stopFailure) {
    super(message);
    this.name = 'CommandBridgeError';
    if (stopFailure) this.stopFailure = { ...stopFailure };
  }
}

function bridgeFailure(error) {
  return { success: false, error: error instanceof Error ? error.message : String(error),
    ...(error instanceof CommandBridgeError && error.stopFailure ? { stop_failure: { ...error.stopFailure } } : {}) };
}

/**
 * 把路径规范化为绝对路径；相对路径基于工作区解析。
 * 调用方必须已 `await ensureRuntime()`，否则 pathApi 尚未就绪。
 */
function resolvePath(rawPath, workspace) {
  if (typeof rawPath !== 'string' || !rawPath.trim()) {
    throw new CommandBridgeError('路径不能为空');
  }
  // Rust 侧统一使用正斜杠；这里也做归一，便于跨平台比较与回显。
  const normalized = rawPath.replace(/\\/g, '/');
  const absolute = pathApi.isAbsolute(normalized) ? normalized : pathApi.join(workspace, normalized);
  return pathApi.resolve(absolute);
}

/**
 * 校验路径未越出工作区。
 * 这是 headless 的核心安全边界：Agent 不能借相对路径或 `..` 触达工作区之外。
 */
function assertInsideWorkspace(absolute, workspace, rawPath) {
  const relative = pathApi.relative(workspace, absolute);
  if (relative.startsWith('..') || pathApi.isAbsolute(relative)) {
    throw new CommandBridgeError(`路径越界：${rawPath} 不在工作目录内`);
  }
}

/** 把 Node 的 errno 翻译成与 Rust 侧接近的中文提示。 */
function describeIoError(error, target) {
  if (error && typeof error === 'object' && 'code' in error) {
    if (error.code === 'ENOENT') return `文件不存在：${target}`;
    if (error.code === 'EACCES' || error.code === 'EPERM') return `没有权限访问：${target}`;
    if (error.code === 'EISDIR') return `目标是目录：${target}`;
    if (error.code === 'ENOTDIR') return `路径中的某一段不是目录：${target}`;
    if (error.code === 'ENOTEMPTY') return `目录不为空：${target}`;
  }
  const message = error instanceof Error ? error.message : String(error);
  return `${target}：${message}`;
}

let fsApi;
let pathApi;
let childProcessApi;
let gitQueryBudgets;
let runtimeReady;

/** 延迟加载 Node 内置模块，避免顶层 import 干扰类型检查与打包。 */
async function ensureRuntime() {
  if (!runtimeReady) runtimeReady = (async () => {
    const [{ promises: fsp }, path, childProcess, { AsyncLocalStorage }] = await Promise.all([
      import('node:fs'), import('node:path'), import('node:child_process'), import('node:async_hooks'),
    ]);
    gitQueryBudgets = new AsyncLocalStorage();
    pathApi = path;
    childProcessApi = childProcess;
    // 只读 Git 调用才有预算；其它命令保持原有文件系统行为。
    fsApi = new Proxy(fsp, {
      get(target, name) {
        const method = target[name];
        if (typeof method !== 'function') return method;
        return (...args) => {
          const budget = gitQueryBudgets.getStore();
          if (!budget) return method.apply(target, args);
          budget.check();
          return budget.wait(method.apply(target, args));
        };
      },
    });
  })();
  await runtimeReady;
}

async function fileContentChanged(path, content) {
  let file;
  try {
    file = await fsApi.open(path, 'r');
    const metadata = await file.stat();
    if (!metadata.isFile()) return undefined;
    if (metadata.size !== content.length) return true;
    const buffer = Buffer.alloc(8192);
    let offset = 0;
    while (true) {
      const { bytesRead } = await file.read(buffer, 0, buffer.length, offset);
      if (!bytesRead) return offset !== content.length;
      if (!buffer.subarray(0, bytesRead).equals(content.subarray(offset, offset + bytesRead))) return true;
      offset += bytesRead;
    }
  } catch (error) {
    return !file && error.code === 'ENOENT' ? true : undefined;
  } finally {
    await file?.close().catch(() => {});
  }
}

/**
 * 创建命令分发器。
 * @param {{ workspace: string; allowWrite: boolean; gitQueryTimeoutMs?: number; gitQuerySignal?: AbortSignal }} config
 * 查询预算和取消信号只来自宿主配置，不能由模型 args 扩大期限。
 */
export function createCommandBridge(config) {
  const workspace = config.workspace.replace(/\\/g, '/').replace(/\/$/, '');
  const allowWrite = Boolean(config.allowWrite);
  /** 记录本次 headless 运行改动过的文件，供检查点/回滚提示使用。 */
  const touched = new Set();
  /** 本进程持有的工作区锁：leaseId → 锁文件路径。 */
  const heldLeases = new Map();

  const handlers = {
    // ---- 工作区与运行环境 ----
    async get_cwd() {
      return { success: true, data: workspace };
    },
    async get_workspace_info() {
      const name = workspace.split('/').filter(Boolean).pop() ?? workspace;
      let branch;
      let hasGit = false;
      try {
        await fsApi.access(pathApi.join(workspace, '.git'));
        hasGit = true;
        // 只读探测当前分支；失败时保持 undefined，不编造分支名。
        const result = await runProcess('git', ['rev-parse', '--abbrev-ref', 'HEAD'], workspace, 10_000);
        if (result.exitCode === 0 && result.stdout.trim()) branch = result.stdout.trim();
      } catch { hasGit = false; }
      return { success: true, data: { path: workspace, name, branch, has_git: hasGit } };
    },
    async get_runtime_environment() {
      return {
        success: true,
        data: {
          os: process.platform,
          architecture: process.arch,
          path_separator: pathApi.sep,
          command_arguments: process.platform === 'win32' ? '/' : '-',
          shell_assumed: true,
        },
      };
    },
    async get_system_resources() {
      const os = await ensureOs();
      const total = os.totalmem();
      return {
        success: true,
        data: {
          cpu_count: os.cpus().length,
          total_memory: total,
          free_memory: os.freemem(),
          platform: process.platform,
          architecture: process.arch,
        },
      };
    },

    // ---- 文件读取 ----
    async read_file(args) {
      const absolute = resolvePath(args.path, workspace);
      assertInsideWorkspace(absolute, workspace, args.path);
      try {
        const content = await fsApi.readFile(absolute, 'utf8');
        return { success: true, data: content };
      } catch (error) {
        return { success: false, error: describeIoError(error, args.path) };
      }
    },
    async list_dir(args) {
      const absolute = resolvePath(args.path || '.', workspace);
      assertInsideWorkspace(absolute, workspace, args.path || '.');
      try {
        const entries = await fsApi.readdir(absolute, { withFileTypes: true });
        const data = await Promise.all(entries.map(async entry => {
          const entryPath = pathApi.join(absolute, entry.name);
          let size = 0;
          let modified;
          try {
            const stat = await fsApi.stat(entryPath);
            size = stat.size;
            modified = Math.floor(stat.mtimeMs / 1000);
          } catch { /* 断链符号链接等：保留条目但缺元数据 */ }
          return {
            name: entry.name,
            path: entryPath.replace(/\\/g, '/'),
            is_dir: entry.isDirectory() || entry.isSymbolicLink() && await isDirectorySafe(entryPath),
            size,
            modified,
          };
        }));
        return { success: true, data };
      } catch (error) {
        return { success: false, error: describeIoError(error, args.path || '.') };
      }
    },
    async path_exists(args) {
      const absolute = resolvePath(args.path, workspace);
      assertInsideWorkspace(absolute, workspace, args.path);
      try {
        await fsApi.access(absolute);
        return { success: true, data: true };
      } catch {
        return { success: true, data: false };
      }
    },
    async list_directory_files(args) {
      const absolute = resolvePath(args.path || '.', workspace);
      assertInsideWorkspace(absolute, workspace, args.path || '.');
      const found = [];
      await walk(absolute, found, { limit: 2000 });
      return { success: true, data: found.map(item => item.replace(/\\/g, '/')) };
    },

    // ---- 文件写入 ----
    async write_file(args) {
      if (!allowWrite) return { success: false, error: '只读模式不允许写入文件；如需修改请使用 --allow-write' };
      const absolute = resolvePath(args.path, workspace);
      assertInsideWorkspace(absolute, workspace, args.path);
      try {
        const content = Buffer.from(args.content ?? '', 'utf8');
        const changed = await fileContentChanged(absolute, content);
        await fsApi.mkdir(pathApi.dirname(absolute), { recursive: true });
        await fsApi.writeFile(absolute, content);
        touched.add(absolute.replace(/\\/g, '/'));
        return { success: true, data: undefined, changed };
      } catch (error) {
        return { success: false, error: describeIoError(error, args.path) };
      }
    },
    async write_binary_file(args) {
      if (!allowWrite) return { success: false, error: '只读模式不允许写入二进制文件；请显式使用 --allow-write' };
      const absolute = resolvePath(args.path, workspace);
      assertInsideWorkspace(absolute, workspace, args.path);
      try {
        const report = await startNativeOperation(workspace, {
          path: args.path, content_base64: args.contentBase64, create_only: args.createOnly === true,
        }, 'binary-write').promise;
        touched.add(absolute.replace(/\\/g, '/'));
        return { success: true, data: report };
      } catch (error) {
        return { success: false, error: String(error) };
      }
    },
    async create_dir(args) {
      if (!allowWrite) return { success: false, error: '只读模式不允许创建目录；如需修改请使用 --allow-write' };
      const absolute = resolvePath(args.path, workspace);
      assertInsideWorkspace(absolute, workspace, args.path);
      try {
        await fsApi.mkdir(absolute, { recursive: true });
        return { success: true, data: undefined };
      } catch (error) {
        return { success: false, error: describeIoError(error, args.path) };
      }
    },
    async remove_empty_dir(args) {
      if (!allowWrite) return { success: false, error: '只读模式不允许移除目录' };
      const absolute = resolvePath(args.path, workspace);
      assertInsideWorkspace(absolute, workspace, args.path);
      if (!pathApi.relative(workspace, absolute)) throw new CommandBridgeError('不能移除工作区根目录');
      try {
        await fsApi.rmdir(absolute);
        return { success: true, data: undefined };
      } catch (error) {
        return { success: false, error: describeIoError(error, args.path) };
      }
    },
    async delete_file(args) {
      if (!allowWrite) return { success: false, error: '只读模式不允许删除文件；如需修改请使用 --allow-write' };
      const absolute = resolvePath(args.path, workspace);
      assertInsideWorkspace(absolute, workspace, args.path);
      try {
        await fsApi.rm(absolute, { force: false });
        touched.add(absolute.replace(/\\/g, '/'));
        return { success: true, data: undefined };
      } catch (error) {
        return { success: false, error: describeIoError(error, args.path) };
      }
    },
    async replace_text(args) {
      if (!allowWrite) return { success: false, error: '只读模式不允许修改文件；如需修改请使用 --allow-write' };
      const absolute = resolvePath(args.path, workspace);
      assertInsideWorkspace(absolute, workspace, args.path);
      try {
        const original = await fsApi.readFile(absolute, 'utf8');
        const oldText = args.old_text ?? args.oldText ?? '';
        const newText = args.new_text ?? args.newText ?? '';
        if (!oldText) return { success: false, error: '替换文本不能为空' };
        const occurrences = original.split(oldText).length - 1;
        if (occurrences === 0) return { success: false, error: `未找到待替换内容：${args.path}` };
        const updated = original.split(oldText).join(newText);
        await fsApi.writeFile(absolute, updated, 'utf8');
        touched.add(absolute.replace(/\\/g, '/'));
        return { success: true, data: occurrences, changed: original !== updated };
      } catch (error) {
        return { success: false, error: describeIoError(error, args.path) };
      }
    },

    // ---- 搜索 ----
    async search_content(args) {
      const base = resolvePath(args.path || '.', workspace);
      assertInsideWorkspace(base, workspace, args.path || '.');
      const pattern = args.pattern;
      if (typeof pattern !== 'string' || !pattern) return { success: false, error: '搜索模式不能为空' };
      let regex;
      try {
        regex = new RegExp(pattern, args.case_sensitive ? 'g' : 'gi');
      } catch {
        // 非法正则退化为字面量匹配，避免整轮搜索失败。
        regex = new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), args.case_sensitive ? 'g' : 'gi');
      }
      const maxResults = Number.isFinite(args.maxResults) ? Math.max(1, Math.min(500, args.maxResults)) : 200;
      const matches = [];
      const files = [];
      await walk(base, files, { limit: 5000, skipHidden: true, skipBinary: true });
      outer: for (const file of files) {
        let content;
        try {
          content = await fsApi.readFile(file, 'utf8');
        } catch { continue; }
        const lines = content.split(/\r?\n/);
        for (let index = 0; index < lines.length; index += 1) {
          regex.lastIndex = 0;
          if (regex.test(lines[index])) {
            matches.push({
              path: file.replace(/\\/g, '/'),
              line: index + 1,
              text: lines[index].slice(0, 300),
            });
            if (matches.length >= maxResults) break outer;
          }
        }
      }
      return { success: true, data: matches };
    },
    async search_files(args) {
      const base = resolvePath(args.path || '.', workspace);
      assertInsideWorkspace(base, workspace, args.path || '.');
      const query = String(args.query ?? '').toLowerCase();
      const found = [];
      await walk(base, found, { limit: 5000, skipHidden: true });
      const matched = found
        .filter(file => !query || file.replace(/\\/g, '/').toLowerCase().includes(query))
        .slice(0, 500)
        .map(file => file.replace(/\\/g, '/'));
      return { success: true, data: matched };
    },
    async glob_search(args) {
      const base = resolvePath(args.path || '.', workspace);
      assertInsideWorkspace(base, workspace, args.path || '.');
      const pattern = String(args.pattern ?? args.glob ?? '*');
      const files = [];
      await walk(base, files, { limit: 8000, skipHidden: true });
      const globRegex = globToRegex(pattern);
      const matched = files
        .map(file => file.replace(/\\/g, '/'))
        .filter(file => globRegex.test(pathApi.relative(workspace, file).replace(/\\/g, '/')))
        .slice(0, 500);
      return { success: true, data: matched };
    },

    // ---- 命令执行 ----
    async command_exists(args) {
      const cmd = String(args.cmd ?? '');
      if (!cmd) return { success: true, data: false };
      const checker = process.platform === 'win32' ? 'where' : 'which';
      try {
        const output = await runProcess(checker, [cmd], workspace, 10_000);
        return { success: true, data: output.exitCode === 0 };
      } catch {
        return { success: true, data: false };
      }
    },
    async exec_command(args) {
      if (!allowWrite) return { success: false, error: '只读模式不允许执行命令；如需执行请使用 --allow-write' };
      const cmd = String(args.cmd ?? '');
      if (!cmd) return { success: false, error: '命令不能为空' };
      const cmdArgs = Array.isArray(args.args) ? args.args.map(String) : [];
      const cwd = args.cwd ? resolvePath(args.cwd, workspace) : workspace;
      assertInsideWorkspace(cwd, workspace, args.cwd || '.');
      const timeout = Number.isFinite(args.timeout_ms) ? Math.min(600_000, Math.max(1000, args.timeout_ms)) : 120_000;
      try {
        const result = await runProcess(cmd, cmdArgs, cwd, timeout);
        return { success: true, data: { stdout: result.stdout, stderr: result.stderr, exit_code: result.exitCode } };
      } catch (error) {
        return { success: false, error: `执行失败：${error instanceof Error ? error.message : String(error)}` };
      }
    },
    async discover_project_checks() {
      const packagePath = pathApi.join(workspace, 'package.json');
      try {
        const raw = await fsApi.readFile(packagePath, 'utf8');
        const parsed = JSON.parse(raw);
        const scripts = parsed.scripts ?? {};
        const preferred = ['test', 'lint', 'typecheck', 'build'];
        const data = preferred
          .filter(name => typeof scripts[name] === 'string')
          .map(name => ({ name, label: `npm run ${name}`, cmd: 'npm', args: ['run', name], source: 'package.json' }));
        if (Object.keys(data).length) return { success: true, data };
      } catch { /* 无 package.json 或无法解析 */ }
      // 退化到语言通用的验证命令，并且只报告**探测到的**事实。
      const checks = [];
      if (await fileExists(pathApi.join(workspace, 'Cargo.toml'))) checks.push({ name: 'cargo test', label: 'cargo test', cmd: 'cargo', args: ['test'], source: 'Cargo.toml' });
      if (await fileExists(pathApi.join(workspace, 'go.mod'))) checks.push({ name: 'go test', label: 'go test', cmd: 'go', args: ['test', './...'], source: 'go.mod' });
      if (await fileExists(pathApi.join(workspace, 'pyproject.toml'))) checks.push({ name: 'pytest', label: 'pytest', cmd: 'python', args: ['-m', 'pytest'], source: 'pyproject.toml' });
      return { success: true, data: checks };
    },
    async discover_project_check_report() {
      const discovered = await handlers.discover_project_checks();
      if (!discovered.success) return discovered;
      const report = { checks: [], unavailable: [] };
      const capabilities = new Map();
      for (const check of discovered.data) {
        if (!capabilities.has(check.cmd)) {
          capabilities.set(check.cmd, (await handlers.command_exists({ cmd: check.cmd })).data === true);
        }
        let reason;
        let requirement = check.cmd;
        if (!capabilities.get(check.cmd)) reason = 'program_missing';
        else if (check.cmd === 'python' && check.args[0] === '-m') {
          requirement = `python -m ${check.args[1]}`;
          try {
            const probe = await runProcess(check.cmd, ['-I', '-S', '-c', "import sys,sysconfig,importlib.machinery; p=sysconfig.get_paths(); sys.exit(0 if importlib.machinery.PathFinder.find_spec(sys.argv[1], [p['purelib'],p['platlib']]) is not None else 1)", check.args[1]], workspace, 2_000);
            if (probe.exitCode !== 0) reason = 'python_module_missing';
          } catch { reason = 'python_module_missing'; }
        }
        if (reason) report.unavailable.push({ check, reason, requirement });
        else report.checks.push(check);
      }
      return { success: true, data: report };
    },

    // ---- Git（只读子集 + 基础写操作）----
    async git_status(args) {
      return gitOperationForWorkspace(workspace, args ?? {}, '状态');
    },
    async git_diff(args) {
      return gitOperationForWorkspace(workspace, args ?? {}, '差异');
    },
    async git_list_files(args) {
      return listFilesForWorkspace(workspace, args ?? {});
    },
    async git_list_branches(args) {
      return gitOperationForWorkspace(workspace, args ?? {}, '分支');
    },
    async git_list_commits(args) {
      // 与 Rust git_list_commits 新协议对齐：返回结构化提交对象与省略统计，
      // 不再回退到原始字符串，避免全链路 report 拿到裸 stdout。
      return listCommitsForWorkspace(workspace, args ?? {});
    },
    async git_stage_file(args) {
      if (!allowWrite) return { success: false, error: '只读模式不允许暂存文件' };
      return gitOperationForWorkspace(workspace, args ?? {}, '暂存');
    },
    async git_commit(args) {
      if (!allowWrite) return { success: false, error: '只读模式不允许提交' };
      return gitOperationForWorkspace(workspace, args ?? {}, '提交');
    },

    async list_project_skills() {
      return { success: true, data: await startNativeOperation(workspace, { command: 'list_project_skills', args: { workspacePath: workspace } }, 'task-safety', undefined, { allowWrite: false }).promise };
    },
    async read_project_skill(args) {
      return { success: true, data: await startNativeOperation(workspace, { command: 'read_project_skill', args: { workspacePath: workspace, name: args.name } }, 'task-safety', undefined, { allowWrite: false }).promise };
    },
    async read_skill_resource(args) {
      return { success: true, data: await startNativeOperation(workspace, { command: 'read_skill_resource', args: { workspacePath: workspace, name: args.name, resource: args.resource } }, 'task-safety', undefined, { allowWrite: false }).promise };
    },

    // ---- 检查点（headless 下用文件快照实现，供失败回滚）----
    async create_checkpoint(args) {
      if (!allowWrite) throw new CommandBridgeError('只读模式禁止创建检查点');
      return createFileCheckpoint(args, workspace);
    },
    async list_checkpoints() {
      return { success: true, data: await startNativeOperation(workspace, { operation: 'list' }, 'checkpoint').promise };
    },
    async restore_checkpoint(args) {
      if (!allowWrite) throw new CommandBridgeError('只读模式禁止恢复检查点');
      const report = await startNativeOperation(workspace, { operation: 'restore', run_id: args.runId, only: args.only }, 'checkpoint').promise;
      for (const path of [...report.restored, ...report.removed]) touched.add(resolvePath(path, workspace).replace(/\\/g, '/'));
      return { success: true, data: report };
    },

    // ---- 任务快照与受保护编辑 ----
    async capture_task_snapshot(args) {
      return startNativeOperation(workspace, { command: 'capture_task_snapshot', args },
        'task-safety', undefined, { allowWrite: false }).promise;
    },
    async capture_directory_snapshot(args) {
      return startNativeOperation(workspace, { command: 'capture_directory_snapshot', args },
        'task-safety', undefined, { allowWrite: false }).promise;
    },
    async verify_task_snapshot(args) {
      return startNativeOperation(workspace, { command: 'verify_task_snapshot', args },
        'task-safety', undefined, { allowWrite: false }).promise;
    },
    async guarded_task_edit(args) {
      if (!allowWrite) throw new Error('任务保护编辑需要显式--allow-write授权');
      const updated = await startNativeOperation(workspace, { command: 'guarded_task_edit', args },
        'task-safety', undefined, { allowWrite }).promise;
      touched.add(resolvePath(args.arguments.path, workspace).replace(/\\/g, '/'));
      return updated;
    },

    // ---- 凭据（headless 只从环境变量读取，不接触系统凭据管理器）----
    async get_api_key(args) {
      const providerId = String(args.providerId ?? '');
      if (!providerId) return { success: false, error: '缺少 providerId' };
      const key = readApiKeyFromEnv(providerId);
      if (!key) {
        return {
          success: false,
          error: `headless 模式不从系统凭据管理器读取密钥；请设置环境变量 ${envVarName(providerId)}（或 CODEGHOST_API_KEY）后重试`,
        };
      }
      return { success: true, data: key };
    },
    async list_configured_providers() {
      const configured = KNOWN_PROVIDERS.filter(id => Boolean(readApiKeyFromEnv(id)));
      return { success: true, data: configured };
    },

    async workspace_lock_acquire(args) {
      const target = args.path ? resolvePath(args.path, workspace) : workspace;
      try {
        const leaseId = await startRefactor(target, { operation: 'acquire_lease', read_only: Boolean(args.readOnly),
          parent_lease_id: args.parentLeaseId || null, session_key: args.sessionKey ?? null, owner_pid: process.pid }).promise;
        heldLeases.set(leaseId, target);
        return { success: true, data: leaseId };
      } catch (error) {
        return { success: false, error: `无法建立工作区锁：${describeIoError(error, target)}` };
      }
    },
    async workspace_lock_release(args) {
      const leaseId = args.leaseId;
      const target = heldLeases.get(leaseId);
      if (!target) return { success: true, data: undefined };
      await startRefactor(pathApi.dirname(target), { operation: 'release_lease', lease_id: leaseId, owner_pid: process.pid }).promise;
      heldLeases.delete(leaseId);
      return { success: true, data: undefined };
    },

    async refresh_workspace_index() {
      return inspectCode(workspace, { operation: 'refresh' });
    },
    async code_intelligence(args) {
      return inspectCode(workspace, args.request);
    },
    async knowledge_operation(args) {
      if (!['list', 'search', 'read', 'prepare'].includes(args.request?.operation)) throw new CommandBridgeError('当前CLI通道不支持逐次知识确认，禁止写入知识');
      if (typeof args.workspacePath !== 'string' || !args.workspacePath.trim()) throw new CommandBridgeError('知识操作需要显式授权工作区');
      const requested = await resolveRealWithinWorkspace(args.workspacePath, workspace);
      if (pathApi.relative(await fsApi.realpath(workspace), requested)) throw new CommandBridgeError('知识操作只能访问当前授权工作区');
      return inspectCode(workspace, { operation: 'knowledge', request: args.request });
    },
    async search_symbols(args) {
      return (await inspectCode(workspace, { operation: 'search_symbols', query: args.query, max_results: args.maxResults })).items;
    },
    async find_symbol_references(args) {
      return (await inspectCode(workspace, { operation: 'find_references', symbol: args.symbol, max_results: args.maxResults })).items;
    },
  };

  /** 本次运行改过的文件清单。 */
  function touchedFiles() {
    return [...touched];
  }

  return { invoke, touchedFiles, workspace, allowWrite, handlers };

  async function invoke(command, args = {}) {
    await ensureRuntime();
    if (GUI_ONLY.has(command)) {
      throw new CommandBridgeError(`命令 ${command} 需要图形界面（${GUI_ONLY.get(command)}），headless 模式不支持`);
    }
    const handler = handlers[command];
    if (!handler) {
      throw new CommandBridgeError(`headless 模式尚未实现命令：${command}`);
    }
    // 路径越界属于**任务级失败**，必须转成 success:false 交给 Agent，
    // 而不是抛出去中断工具循环——与 Rust 侧的统一包装语义保持一致。
    try {
      if (WRITE_COMMANDS.has(command)) {
        await assertGenericKnowledgeWrite(args.path, workspace);
      }
      if (GIT_READ_COMMANDS.has(command)) {
        return await withGitQueryBudget(config, () => handler(args ?? {}));
      }
      return await handler(args ?? {});
    } catch (error) {
      if (error instanceof CommandBridgeError) {
        return bridgeFailure(error);
      }
      throw error;
    }
  }

  /** 递归遍历目录，跳过体积可疑的二进制与依赖目录。 */
  async function walk(dir, out, options = {}) {
    const { limit = 5000, skipHidden = true, skipBinary = true } = options;
    if (out.length >= limit) return;
    let entries;
    try {
      entries = await fsApi.readdir(dir, { withFileTypes: true });
    } catch { return; }
    for (const entry of entries) {
      if (out.length >= limit) return;
      const name = entry.name;
      if (skipHidden && name.startsWith('.') && name !== '.github') continue;
      if (skipBinary && SKIP_DIRS.has(name)) continue;
      const full = pathApi.join(dir, name);
      if (entry.isDirectory()) {
        await walk(full, out, options);
      } else if (entry.isFile()) {
        if (skipBinary && SKIP_EXTENSIONS.has(pathApi.extname(name).toLowerCase())) continue;
        out.push(full);
      }
    }
  }
}

/** 依赖与构建产物目录：体积大且与代码搜索无关。 */
const SKIP_DIRS = new Set(['node_modules', 'target', 'dist', 'build', '.git', 'out', 'coverage', 'vendor', '__pycache__', '.next', '.venv']);
const SKIP_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.ico', '.pdf', '.zip', '.gz', '.exe', '.dll', '.so', '.dylib', '.rlib', '.rmeta', '.bin', '.woff', '.woff2', '.ttf', '.mp4', '.webp', '.lock']);

let osApi;
async function ensureOs() {
  if (!osApi) osApi = await import('node:os');
  return osApi;
}

/** 已知供应商 ID：用于环境变量命名与配置探测。 */
const KNOWN_PROVIDERS = [
  'openai', 'anthropic', 'deepseek', 'moonshot', 'zhipu', 'dashscope', 'bailian',
  'siliconflow', 'openrouter', 'gemini', 'xai', 'custom',
];

/** 供应商 ID → 环境变量名，例如 deepseek → CODEGHOST_DEEPSEEK_API_KEY。 */
function envVarName(providerId) {
  const normalized = providerId.replace(/[^a-z0-9]+/gi, '_').toUpperCase();
  return `CODEGHOST_${normalized}_API_KEY`;
}

/**
 * 从环境变量读取指定供应商的密钥。
 * 优先供应商专属变量，其次通用 CODEGHOST_API_KEY；
 * 都对不上时返回空串，由调用方给出明确提示——绝不返回假密钥。
 */
function readApiKeyFromEnv(providerId) {
  const specific = process.env[envVarName(providerId)];
  if (specific && specific.trim()) return specific.trim();
  const generic = process.env.CODEGHOST_API_KEY;
  if (generic && generic.trim()) return generic.trim();
  return '';
}

async function isDirectorySafe(target) {
  try {
    return (await fsApi.stat(target)).isDirectory();
  } catch { return false; }
}

async function fileExists(target) {
  try { await fsApi.access(target); return true; } catch { return false; }
}


/** 简易 glob → RegExp：支持 `*`、`**`、`?`，足够覆盖 Agent 的常见用法。 */
function globToRegex(pattern) {
  let source = '';
  const normalized = pattern.replace(/\\/g, '/');
  for (let index = 0; index < normalized.length; index += 1) {
    const char = normalized[index];
    if (char === '*') {
      if (normalized[index + 1] === '*') {
        source += '.*';
        index += 1;
        if (normalized[index + 1] === '/') index += 1;
      } else {
        source += '[^/]*';
      }
    } else if (char === '?') {
      source += '[^/]';
    } else if ('.+^${}()|[]\\'.includes(char)) {
      source += `\\${char}`;
    } else {
      source += char;
    }
  }
  return new RegExp(`(^|/)${source}$`);
}

/** 执行外部命令并收集输出；超时后强制结束。 */
function runProcess(cmd, args, cwd, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = childProcessApi.spawn(cmd, args, {
      cwd,
      shell: false,
      windowsHide: true,
      env: { ...process.env },
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill('SIGKILL'); } catch { /* 已退出 */ }
      reject(new Error(`命令超时（${timeoutMs} ms）`));
    }, timeoutMs);
    child.stdout?.on('data', chunk => { stdout += chunk.toString(); if (stdout.length > 1_000_000) stdout = stdout.slice(0, 1_000_000); });
    child.stderr?.on('data', chunk => { stderr += chunk.toString(); if (stderr.length > 1_000_000) stderr = stderr.slice(0, 1_000_000); });
    child.on('error', error => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', code => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ stdout, stderr, exitCode: code ?? 0 });
    });
  });
}

// ══════════════════════════════════════════════════
// 七个 Git 入口：结构化协议、固定授权根、隔离环境与有界执行。
// ══════════════════════════════════════════════════

/** 提交历史的资源上限，与 Rust bounded_history_output / validate_git_history_metadata 对齐。 */
const GIT_READ_COMMANDS = new Set(['git_status', 'git_diff', 'git_list_files', 'git_list_branches', 'git_list_commits']);
const GIT_QUERY_TIMEOUT_MS = 30_000;

/** 整次只读查询预算；monotonic 时钟与 AsyncLocalStorage 避免并发互相消耗预算。 */
class GitQueryBudget {
  constructor(timeoutMs, signal) {
    this.deadline = performance.now() + timeoutMs;
    this.timeoutMs = timeoutMs;
    this.error = null;
    this.listeners = new Set();
    this.processes = new Set();
    this.stopFailures = [];
    this.stopped = new Promise((_, reject) => { this.reject = reject; });
    this.stopped.catch(() => {});
    this.timer = setTimeout(() => this.expire(), timeoutMs);
    this.signal = signal;
    this.abort = () => this.stop(new CommandBridgeError('Git 只读查询已由宿主取消，未返回部分结果'));
    signal?.addEventListener('abort', this.abort, { once: true });
    if (signal?.aborted) this.abort();
  }
  stop(error) {
    if (this.error) return;
    this.error = error;
    this.reject(error);
    for (const listener of [...this.listeners]) listener(error);
  }
  expire() {
    this.stop(new CommandBridgeError(`Git 只读查询超过整次 ${this.timeoutMs} 毫秒期限，未返回部分结果`));
  }
  check() {
    if (!this.error && performance.now() >= this.deadline) this.expire();
    if (this.error) throw this.error;
  }
  async wait(promise) {
    const result = await Promise.race([promise, this.stopped]);
    this.check();
    return result;
  }
  onStop(listener) {
    this.listeners.add(listener);
    if (this.error) listener(this.error);
    return () => this.listeners.delete(listener);
  }
  trackProcess() {
    let complete;
    const pending = new Promise(resolve => { complete = resolve; });
    this.processes.add(pending);
    return error => {
      if (error) this.stopFailures.push(error);
      this.processes.delete(pending);
      complete();
    };
  }
  async drain() {
    // 停止后预算检查禁止新的 spawn；现存进程各自有固定2秒收尾期限。
    await Promise.all([...this.processes]);
    if (this.stopFailures.length) throw this.stopFailures[0];
  }
  close() {
    clearTimeout(this.timer);
    this.signal?.removeEventListener('abort', this.abort);
  }
}

async function withGitQueryBudget(config, operation) {
  const requested = config.gitQueryTimeoutMs ?? GIT_QUERY_TIMEOUT_MS;
  if (!Number.isInteger(requested) || requested < 1 || requested > GIT_QUERY_TIMEOUT_MS) {
    throw new CommandBridgeError('宿主 Git 查询期限必须是 1 到 30000 毫秒的整数');
  }
  const signal = config.gitQuerySignal;
  if (signal !== undefined && (signal === null || typeof signal.aborted !== 'boolean'
    || typeof signal.addEventListener !== 'function' || typeof signal.removeEventListener !== 'function')) {
    throw new CommandBridgeError('宿主 Git 查询取消信号必须是 AbortSignal');
  }
  const budget = new GitQueryBudget(requested, signal);
  try {
    return await gitQueryBudgets.run(budget, async () => {
      budget.check();
      const result = await budget.wait(operation());
      budget.check();
      return result;
    });
  } catch (error) {
    // budget.wait 的取消竞速可以先于 operation 错误结束；仍须等待底层停止确认。
    await budget.drain();
    throw error;
  } finally {
    budget.close();
  }
}

const HISTORY_STDOUT_BYTES = 4 * 1024 * 1024;
const HISTORY_STDERR_BYTES = 64 * 1024;
const HISTORY_TIMEOUT_MS = 10_000;
const GIT_STOP_TIMEOUT_MS = 2_000;
const HISTORY_METADATA_ENTRIES = 100_000;
const HISTORY_LIMIT_DEFAULT = 200;
const HISTORY_LIMIT_MIN = 1;
const HISTORY_LIMIT_MAX = 2_000;
const FILE_LIMIT_DEFAULT = 2_000;
const FILE_LIMIT_MAX = 20_000;

/**
 * 隔离的 Git 环境：清除一切继承的 GIT_*（GIT_DIR/GIT_WORK_TREE/GIT_OBJECT_DIRECTORY 等），
 * 再固定可选锁与惰性抓取，避免 CLI 从 hook/CI 继承提权目标。
 */
function gitIsolatedEnvironment() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.toUpperCase().startsWith('GIT_')) delete env[key];
  }
  env.GIT_OPTIONAL_LOCKS = '0';
  env.GIT_NO_LAZY_FETCH = '1';
  return env;
}

/** 解析真实路径（realpath），并确认仍落在授权工作区内；否则拒绝。 */
async function resolveRealWithinWorkspace(rawPath, root) {
  const normalized = String(rawPath).replace(/\\/g, '/');
  const candidate = pathApi.isAbsolute(normalized) ? normalized : pathApi.join(root, normalized);
  const realRoot = await fsApi.realpath(root);
  const real = await fsApi.realpath(candidate);
  const relative = pathApi.relative(realRoot, real);
  if (relative === '..' || relative.startsWith(`..${pathApi.sep}`) || pathApi.isAbsolute(relative)) {
    throw new CommandBridgeError(`路径越界：${rawPath} 不在工作目录内`);
  }
  return real;
}

/** symlink_metadata：不存在返回 null，其他错误照常抛出。 */
async function lstatOrNull(target) {
  try {
    return await fsApi.lstat(target);
  } catch (error) {
    if (error && error.code === 'ENOENT') return null;
    throw error;
  }
}

async function assertGenericKnowledgeWrite(rawPath, workspace) {
  const target = resolvePath(rawPath, workspace);
  const realRoot = await fsApi.realpath(workspace);
  const blocked = absolute => /^\.codeghost\/knowledge(?:\/|$)/i.test(pathApi.relative(realRoot, absolute).replace(/\\/g, '/'));
  if (blocked(target)) throw new CommandBridgeError('项目知识必须在知识库逐次确认，普通文件工具禁止修改');
  let ancestor = target;
  while (!(await lstatOrNull(ancestor))) {
    const parent = pathApi.dirname(ancestor);
    if (parent === ancestor) return;
    ancestor = parent;
  }
  const resolved = await resolveRealWithinWorkspace(ancestor, workspace);
  if (blocked(resolved)) throw new CommandBridgeError('拒绝通过路径别名修改项目知识，请在知识库确认');
}

function decodeUtf8Fatal(bytes) {
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

function decodeUtf8Lossy(bytes) {
  return new TextDecoder('utf-8').decode(bytes);
}

function stripTrailingNewlines(text) {
  return text.replace(/[\r\n]+$/, '');
}

/**
 * 有界执行 Git：取消/10秒期限/输出溢出后发出kill，最多再等2秒确认
 * 直接进程exit、stdout/stderr自然EOF与close；不把kill成功当作停止证明。
 * 不使用shell；不宣称后代进程树停止或写操作已回滚。
 */
function runGitBounded(args, cwd, operationLabel = '历史') {
  const budget = gitQueryBudgets.getStore();
  budget?.check();
  return new Promise((resolve, reject) => {
    const child = childProcessApi.spawn('git', args, {
      cwd, shell: false, windowsHide: true, env: gitIsolatedEnvironment(),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const completeProcess = budget?.trackProcess() ?? (() => {});
    const stdoutChunks = [];
    const stderrChunks = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let settled = false;
    let stopError;
    let stopTimer;
    let removeStop = () => {};
    let exited = false;
    let closed = false;
    let stdoutEof = false;
    let stderrEof = false;
    let streamError = false;
    let exitCode = -1;
    let killFailure = '';
    const finish = (error, value, unconfirmed = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(stopTimer);
      removeStop();
      completeProcess(unconfirmed ? error : undefined);
      if (error) reject(error); else resolve(value);
    };
    const confirm = () => {
      if (settled || !exited || !closed || !stdoutEof || !stderrEof || streamError) return;
      if (stopError) { finish(stopError); return; }
      try { budget?.check(); } catch (error) { finish(error); return; }
      finish(undefined, { code: exitCode, stdout: Buffer.concat(stdoutChunks), stderr: Buffer.concat(stderrChunks) });
    };
    const requestStop = error => {
      if (settled || stopError) return;
      stopError = error;
      clearTimeout(timer);
      // 超限后丢弃正文但保持双路排空，避免输出或继承管道阻塞。
      stdoutChunks.length = 0;
      stderrChunks.length = 0;
      stopTimer = setTimeout(() => {
        const message = `${stopError.message}；Git 停止未确认：${GIT_STOP_TIMEOUT_MS} 毫秒内未同时收到直接进程退出、双管道 EOF 和 close`
          + `（exit=${exited}, stdoutEOF=${stdoutEof}, stderrEOF=${stderrEof}, close=${closed}, streamError=${streamError}`
          + `${killFailure ? `, kill=${killFailure}` : ''}）`;
        const failed = new CommandBridgeError(message, {
          kind: 'git_stop_unconfirmed', operation: operationLabel, cleanup_timeout_ms: GIT_STOP_TIMEOUT_MS,
          process_exited: exited, stdout_eof: stdoutEof, stderr_eof: stderrEof,
          close_received: closed, stream_error: streamError, kill_error: killFailure.slice(0, 2000),
        });
        // destroy只用于释放本机句柄，不能冒充来自子进程的自然EOF。
        finish(failed, undefined, true);
        child.stdout?.destroy();
        child.stderr?.destroy();
        child.unref();
      }, GIT_STOP_TIMEOUT_MS);
      if (!exited) {
        try {
          if (!child.kill('SIGKILL')) killFailure = '返回false';
        } catch (failure) { killFailure = failure instanceof Error ? failure.message : String(failure); }
      }
      confirm();
    };
    const timer = setTimeout(() => requestStop(new CommandBridgeError(
      `Git ${operationLabel}查询超过 10 秒，已请求终止`)), HISTORY_TIMEOUT_MS);
    child.stdout?.on('data', chunk => {
      if (settled || stopError) return;
      stdoutBytes += chunk.length;
      if (stdoutBytes > HISTORY_STDOUT_BYTES) {
        requestStop(new CommandBridgeError(`Git ${operationLabel}输出超过字节上限，未返回部分${operationLabel}`));
        return;
      }
      stdoutChunks.push(chunk);
    });
    child.stderr?.on('data', chunk => {
      if (settled || stopError) return;
      stderrBytes += chunk.length;
      if (stderrBytes > HISTORY_STDERR_BYTES) {
        requestStop(new CommandBridgeError(`Git ${operationLabel}输出超过字节上限，未返回部分${operationLabel}`));
        return;
      }
      stderrChunks.push(chunk);
    });
    for (const [stream, markEof] of [
      [child.stdout, () => { stdoutEof = true; }],
      [child.stderr, () => { stderrEof = true; }],
    ]) {
      stream?.on('end', () => { markEof(); confirm(); });
      stream?.on('error', error => {
        streamError = true;
        requestStop(new CommandBridgeError(`Git ${operationLabel}管道读取失败：${error.message}`));
      });
    }
    child.on('exit', code => { exited = true; exitCode = code ?? -1; confirm(); });
    child.on('error', error => {
      if (!child.pid) {
        finish(new CommandBridgeError(`无法启动 Git ${operationLabel}：${error.message}`));
      } else requestStop(new CommandBridgeError(`Git ${operationLabel}进程错误：${error.message}`));
    });
    child.on('close', code => {
      closed = true;
      if (code !== null) exitCode = code;
      confirm();
      // 被故障流替换/提前close时不能当自然EOF成功；有界收尾并报告缺口。
      if (!settled && !stopError) requestStop(new CommandBridgeError(`Git ${operationLabel}输出流未完整结束`));
    });
    removeStop = budget?.onStop(requestStop) ?? removeStop;
  });
}

/** 文件清单与历史共用：git dir / common dir 及现有 index 的真实路径必须位于授权根内。 */
async function validateGitMetadata(root, repo, operationLabel = '历史') {
  for (const flag of ['--absolute-git-dir', '--git-common-dir']) {
    const probe = await runGitBounded(['-c', 'core.fsmonitor=false', 'rev-parse', flag], repo, operationLabel);
    if (probe.code !== 0) {
      throw new CommandBridgeError(decodeUtf8Lossy(probe.stderr).trim() || '无法检查 Git 元数据');
    }
    const text = stripTrailingNewlines(decodeUtf8Fatal(probe.stdout));
    const metadata = pathApi.isAbsolute(text) ? text : pathApi.join(repo, text);
    const resolved = await resolveRealWithinWorkspace(metadata, root);
    const index = pathApi.join(resolved, 'index');
    if (await lstatOrNull(index)) await resolveRealWithinWorkspace(index, root);
    // Git 读取 split index 会刷新 sharedindex 时间戳，还可能跟随其链接。
    // 在任何索引读取前失败闭锁；即使是遗留 sharedindex 也暂不支持。
    if ((await fsApi.readdir(resolved)).some(name => /^sharedindex\./i.test(name))) {
      throw new CommandBridgeError('只读查询暂不支持 split index 或遗留 sharedindex 元数据');
    }
  }
  const top = await runGitBounded(['-c', 'core.fsmonitor=false', 'rev-parse', '--show-toplevel'], repo, operationLabel);
  if (top.code !== 0) throw new CommandBridgeError(decodeUtf8Lossy(top.stderr).trim() || '无法检查 Git 工作树');
  const worktree = await resolveRealWithinWorkspace(stripTrailingNewlines(decodeUtf8Fatal(top.stdout)), root);
  if (pathApi.relative(repo, worktree) !== '') {
    throw new CommandBridgeError('Git 实际工作树与选定仓库目录不一致，拒绝重定向扫描');
  }
}

/**
 * 历史额外检查 objects/refs 及其递归链接与非空 objects/info/alternates，
 * 最多检查 100000 项，失败闭锁；文件清单不执行这些检查。
 */
async function validateGitHistoryMetadata(root, repo) {
  await validateGitMetadata(root, repo);
  const pending = [];
  for (const name of ['HEAD', 'objects', 'refs', 'packed-refs', 'shallow', 'info/grafts']) {
    const probe = await runGitBounded(['-c', 'core.fsmonitor=false', 'rev-parse', '--git-path', name], repo);
    if (probe.code !== 0) {
      throw new CommandBridgeError(decodeUtf8Lossy(probe.stderr).trim() || '无法检查 Git 历史路径');
    }
    const text = stripTrailingNewlines(decodeUtf8Fatal(probe.stdout));
    const target = pathApi.isAbsolute(text) ? text : pathApi.join(repo, text);
    if (await lstatOrNull(target)) pending.push(target);
  }
  let entries = 0;
  while (pending.length) {
    const current = pending.pop();
    entries += 1;
    if (entries > HISTORY_METADATA_ENTRIES) {
      throw new CommandBridgeError('Git 历史元数据超过 100000 项检查上限，未返回部分历史');
    }
    const authorized = await resolveRealWithinWorkspace(current, root);
    if (pathApi.basename(current) === 'alternates') {
      // 失败闭锁：不为另一个对象库递归授权。
      const stat = await fsApi.stat(authorized);
      if (stat.size > 0) throw new CommandBridgeError('提交历史查询不支持 Git alternates 对象库');
    }
    const followed = await fsApi.stat(current);
    if (followed.isDirectory()) {
      // 即使链接指向工作区内部，也拒绝链接元数据目录，避免环。
      const link = await fsApi.lstat(current);
      if (link.isSymbolicLink()) throw new CommandBridgeError('提交历史查询不支持链接元数据目录');
      for (const child of await fsApi.readdir(current)) {
        pending.push(pathApi.join(current, child));
        if (pending.length + entries > HISTORY_METADATA_ENTRIES) {
          throw new CommandBridgeError('Git 历史元数据超过 100000 项检查上限，未返回部分历史');
        }
      }
    }
  }
}

/** 解析 NUL 分隔的 6 字段提交记录（不做 trim），校验散列格式。 */
function parseCommitRecords(bytes) {
  if (bytes.length === 0) return [];
  if (bytes[bytes.length - 1] !== 0) throw new Error('Git 提交历史缺少记录终止符');
  const text = decodeUtf8Fatal(bytes.subarray(0, bytes.length - 1));
  const fields = text.split('\0');
  if (fields.length % 6 !== 0) throw new Error('Git 提交历史记录格式不完整');
  const commits = [];
  for (let index = 0; index < fields.length; index += 6) {
    const hash = fields[index];
    if (!(hash.length === 40 || hash.length === 64) || !/^[0-9a-fA-F]+$/.test(hash)) {
      throw new Error('Git 提交散列格式无效');
    }
    commits.push({
      hash,
      shortHash: fields[index + 1],
      author: fields[index + 2],
      date: fields[index + 3],
      refs: fields[index + 4],
      subject: fields[index + 5],
    });
  }
  return commits;
}

/**
 * 读取提交历史：先探测 HEAD 有效性，仅「符号引用指向真实不存在的 ref」才认空仓库；
 * 再用 limit+1 前瞻读取，返回原始提交列表（可能多 1 条，由调用方截断）。
 */
async function readCommitHistory(repo, cap) {
  const probe = await runGitBounded(
    ['-c', 'core.fsmonitor=false', '--no-replace-objects', 'rev-parse', '--verify', '--quiet', 'HEAD^{commit}'],
    repo,
  );
  if (probe.code !== 0 && probe.code !== 1) {
    throw new Error(decodeUtf8Lossy(probe.stderr).trim() || 'Git HEAD 无效，无法读取提交历史');
  }
  const hasHead = probe.code === 0;
  if (!hasHead) {
    // 只有符号 HEAD 指向确实不存在的分支才是空仓库；损坏仓库必须报告失败。
    const symbolic = await runGitBounded(['-c', 'core.fsmonitor=false', 'symbolic-ref', '--quiet', 'HEAD'], repo);
    if (symbolic.code !== 0) throw new Error('Git HEAD 无效，无法读取提交历史');
    let reference;
    try {
      reference = stripTrailingNewlines(decodeUtf8Fatal(symbolic.stdout));
    } catch {
      throw new Error('Git HEAD 不是有效 UTF-8');
    }
    const present = await runGitBounded(['-c', 'core.fsmonitor=false', 'show-ref', '--verify', '--quiet', reference], repo);
    if (present.code !== 1) throw new Error('Git HEAD 指向存在但不可读取的提交');
    const referencePath = await runGitBounded(['-c', 'core.fsmonitor=false', 'rev-parse', '--git-path', reference], repo);
    if (referencePath.code !== 0) throw new Error('无法检查 Git HEAD 目标引用');
    const text = stripTrailingNewlines(decodeUtf8Fatal(referencePath.stdout));
    const path = pathApi.isAbsolute(text) ? text : pathApi.join(repo, text);
    if (await lstatOrNull(path)) throw new Error('Git HEAD 目标引用存在但已损坏');
  }
  const logArgs = [
    '-c', 'core.fsmonitor=false',
    '--no-pager', '--no-replace-objects', 'log',
    '--all', '--date-order', '--no-show-signature', '--no-color',
    '--decorate=short', '--encoding=UTF-8', '-z',
    '--format=%H%x00%h%x00%an%x00%aI%x00%D%x00%s',
    `--max-count=${cap + 1}`,
  ];
  if (hasHead) logArgs.push('HEAD');
  logArgs.push('--');
  const output = await runGitBounded(logArgs, repo);
  if (output.code !== 0) throw new Error(decodeUtf8Lossy(output.stderr).trim() || 'Git 提交历史读取失败');
  return parseCommitRecords(output.stdout);
}

/** 共用固定授权根与仓库解析；workspacePath 不改变 repoPath 的解析根，也不扩权。 */
async function resolveGitRepository(workspace, args) {
  const root = await resolveRealWithinWorkspace(workspace, workspace);
  let requestedWorkspace = root;
  if (args.workspacePath !== undefined && args.workspacePath !== null) {
    if (typeof args.workspacePath !== 'string' || !args.workspacePath.trim()) {
      throw new CommandBridgeError('workspacePath 必须是非空字符串');
    }
    try {
      requestedWorkspace = await resolveRealWithinWorkspace(String(args.workspacePath), root);
    } catch {
      throw new CommandBridgeError('任务工作区尚未由用户授权');
    }
    const relative = pathApi.relative(root, requestedWorkspace);
    if (relative === '..' || relative.startsWith(`..${pathApi.sep}`) || pathApi.isAbsolute(relative)) {
      throw new CommandBridgeError('任务工作区尚未由用户授权');
    }
  }
  // repoPath 默认当前工作区，真实路径必须落在授权根内。
  const rawRepo = args.repoPath ?? args.repo_path;
  if (rawRepo !== undefined && (typeof rawRepo !== 'string' || !rawRepo.trim())) {
    throw new CommandBridgeError('repoPath 必须是非空字符串');
  }
  const repoInput = rawRepo === undefined ? '.' : rawRepo;
  let repo;
  try {
    repo = await resolveRealWithinWorkspace(repoInput, root);
  } catch (error) {
    if (error instanceof CommandBridgeError) throw error;
    throw new CommandBridgeError(`路径不存在或无法访问：${repoInput}`);
  }
  const repoStat = await fsApi.stat(repo).catch(() => null);
  if (!repoStat || !repoStat.isDirectory() || !(await lstatOrNull(pathApi.join(repo, '.git')))) {
    throw new CommandBridgeError('Not a git repository in the active workspace');
  }
  return { root, repo, requestedWorkspace };
}

/** 文件可以已经删除；校验最近存在的父目录，并拒绝悬空链接或链接逃逸。 */
async function resolveGitDestination(target, root) {
  assertInsideWorkspace(target, root, target);
  let parent = target;
  const tail = [];
  while (!(await lstatOrNull(parent))) {
    const next = pathApi.dirname(parent);
    if (next === parent) throw new CommandBridgeError('无法解析 Git 目标父目录');
    tail.unshift(pathApi.basename(parent));
    parent = next;
  }
  const resolved = await resolveRealWithinWorkspace(parent, root);
  return pathApi.join(resolved, ...tail);
}

async function resolveGitFile(root, repo, rawPath) {
  const input = resolvePath(rawPath, root);
  assertInsideWorkspace(input, repo, rawPath);
  const file = await resolveGitDestination(input, root);
  assertInsideWorkspace(file, repo, rawPath);
  const relative = pathApi.relative(repo, file).replace(/\\/g, '/');
  if (!relative || relative === '.git' || relative.startsWith('.git/')) {
    throw new CommandBridgeError('不能对仓库根目录或 Git 元数据执行文件操作');
  }
  const stat = await fsApi.stat(file).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (stat?.isDirectory()) throw new CommandBridgeError('Git 单文件操作不支持目录目标');
  return relative;
}

/** 所有执行均清除继承 GIT_*；literal-pathspecs 防止单文件参数扩大为路径表达式。 */
async function scopedGit(repo, args, label, allowedCodes = [0]) {
  const output = await runGitBounded([
    '-c', 'core.fsmonitor=false', '--no-pager', '--no-replace-objects', '--literal-pathspecs', ...args,
  ], repo, label);
  if (!allowedCodes.includes(output.code)) {
    const error = [decodeUtf8Lossy(output.stderr).trim(), decodeUtf8Lossy(output.stdout).trim()]
      .filter(Boolean).join('\n');
    throw new CommandBridgeError(error || `Git ${label}失败（退出码 ${output.code}）`);
  }
  return output;
}

function parseGitStatus(bytes) {
  if (!bytes.length) return [];
  if (bytes[bytes.length - 1] !== 0) throw new CommandBridgeError('Git 状态缺少 NUL 终止符');
  const records = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes).split('\0');
  records.pop();
  const files = [];
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    if (record.length < 4 || record[2] !== ' ') throw new CommandBridgeError('Git 状态记录不完整');
    const x = record[0];
    const y = record[1];
    const renamed = /[RC]/.test(x + y);
    if (renamed && !records[++index]) throw new CommandBridgeError('Git 重命名状态缺少原路径');
    files.push({
      path: record.slice(3),
      status: x === '?' && y === '?' ? 'untracked' : renamed ? 'renamed'
        : (x + y).includes('D') ? 'deleted' : (x + y).includes('A') ? 'added' : 'modified',
      staged: x !== ' ' && x !== '?',
      unstaged: y !== ' ' || (x === '?' && y === '?'),
    });
  }
  return files;
}

async function readGitStatus(repo) {
  const output = await scopedGit(repo, ['status', '--porcelain=v1', '-z', '--untracked-files=all'], '状态');
  return parseGitStatus(output.stdout);
}

async function readGitBranch(repo) {
  const symbolic = await scopedGit(repo, ['symbolic-ref', '--quiet', '--short', 'HEAD'], '分支', [0, 1]);
  if (symbolic.code === 0) return stripTrailingNewlines(decodeUtf8Fatal(symbolic.stdout));
  const detached = await scopedGit(repo, ['rev-parse', '--verify', '--short', 'HEAD'], '分支');
  return `分离 HEAD · ${stripTrailingNewlines(decodeUtf8Fatal(detached.stdout))}`;
}

async function readGitBranches(repo) {
  const output = await scopedGit(repo, ['for-each-ref',
    '--format=%(refname)\t%(HEAD)\t%(upstream:short)\t%(symref)\tEND', 'refs/heads/', 'refs/remotes/'], '分支');
  const remotes = await scopedGit(repo, ['remote'], '分支');
  const remoteNames = decodeUtf8Fatal(remotes.stdout).split(/\r?\n/).filter(Boolean)
    .sort((a, b) => b.length - a.length);
  const branches = [];
  for (const line of decodeUtf8Fatal(output.stdout).split(/\r?\n/).filter(Boolean)) {
    const fields = line.split('\t');
    if (fields.length !== 5 || fields[4] !== 'END') throw new CommandBridgeError('Git 分支记录不完整');
    if (fields[3]) continue;
    const remote = fields[0].startsWith('refs/remotes/');
    const prefix = remote ? 'refs/remotes/' : 'refs/heads/';
    if (!fields[0].startsWith(prefix)) throw new CommandBridgeError('Git 分支引用无效');
    const name = fields[0].slice(prefix.length);
    const remoteName = remoteNames.find(item => name.startsWith(`${item}/`));
    const localName = remote ? name.slice(remoteName ? remoteName.length + 1 : name.indexOf('/') + 1) : name;
    branches.push({ name, current: fields[1] === '*', remote, upstream: fields[2], localName });
  }
  const compareName = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));
  return branches.sort((a, b) => Number(a.remote) - Number(b.remote)
    || Number(b.current) - Number(a.current) || compareName(a.name, b.name));
}

/** add/commit 可写对象、索引、引用与 reflog；缺失的目标也必须校验父路径。 */
async function validateGitWriteMetadata(root, repo) {
  const destinations = ['HEAD', 'index', 'COMMIT_EDITMSG', 'objects', 'refs', 'logs', 'logs/HEAD'];
  const head = await scopedGit(repo, ['symbolic-ref', '--quiet', 'HEAD'], '写入边界', [0, 1]);
  if (head.code === 0) {
    const reference = stripTrailingNewlines(decodeUtf8Fatal(head.stdout));
    if (!reference.startsWith('refs/')) throw new CommandBridgeError('Git HEAD 引用无效');
    destinations.push(reference, `logs/${reference}`);
  }
  for (const destination of destinations) {
    const output = await scopedGit(repo, ['rev-parse', '--git-path', destination], '写入边界');
    const text = stripTrailingNewlines(decodeUtf8Fatal(output.stdout));
    const target = pathApi.isAbsolute(text) ? text : pathApi.join(repo, text);
    await resolveGitDestination(target, root);
    if (destination === 'objects') {
      for (let prefix = 0; prefix < 256; prefix += 1) {
        await resolveGitDestination(pathApi.join(target, prefix.toString(16).padStart(2, '0')), root);
      }
    }
  }
}

async function readGitDiff(root, repo, args) {
  if (args.staged !== undefined && typeof args.staged !== 'boolean') {
    throw new CommandBridgeError('staged 必须是布尔值');
  }
  const rawFile = args.filePath ?? args.file_path;
  const relative = rawFile === undefined || rawFile === null ? null : await resolveGitFile(root, repo, rawFile);
  const pathArgs = relative === null ? [] : [relative];
  const diffArgs = ['diff', '--no-ext-diff', '--no-textconv', '--no-color'];
  const parts = [];
  let totalBytes = 0;
  const append = async (command, allowedCodes = [0]) => {
    const output = await scopedGit(repo, command, '差异', allowedCodes);
    totalBytes += output.stdout.length + (parts.length ? 1 : 0);
    if (totalBytes > HISTORY_STDOUT_BYTES) throw new CommandBridgeError('Git 差异输出超过字节上限，未返回部分差异');
    if (output.stdout.length) parts.push(decodeUtf8Lossy(output.stdout));
  };
  if (args.staged) {
    await append([...diffArgs, '--cached', '--', ...pathArgs]);
    return parts.join('\n');
  }
  const files = await readGitStatus(repo);
  // HEAD 缺失时只有真实 unborn 才可读；损坏对象不得降级为空仓库。
  const head = await scopedGit(repo, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], '差异', [0, 1]);
  if (head.code !== 0) await readCommitHistory(repo, 1);
  const untracked = files.filter(file => file.status === 'untracked' && (relative === null || file.path === relative));
  if (relative === null || !untracked.length) {
    if (head.code === 0) await append([...diffArgs, 'HEAD', '--', ...pathArgs]);
    else {
      await append([...diffArgs, '--cached', '--', ...pathArgs]);
      await append([...diffArgs, '--', ...pathArgs]);
    }
  }
  for (const file of untracked) {
    const validated = await resolveGitFile(root, repo, pathApi.join(repo, file.path));
    await append([...diffArgs, '--no-index', '--', '/dev/null', validated], [0, 1]);
  }
  return parts.join('\n');
}

async function gitOperationForWorkspace(workspace, args, operation) {
  await ensureRuntime();
  try {
    if (operation === '提交' && (typeof args.message !== 'string' || !args.message.trim() || args.message.includes('\0'))) {
      throw new CommandBridgeError('提交说明必须是非空且不含 NUL 的字符串');
    }
    const { root, repo } = await resolveGitRepository(workspace, args);
    // 状态与 diff 也可读取对象和引用；沿用历史的真实路径/alternates/条目上限护栏。
    await validateGitHistoryMetadata(root, repo);
    let data;
    if (operation === '状态') {
      const branch = await readGitBranch(repo);
      const files = await readGitStatus(repo);
      data = { branch, files, is_clean: files.length === 0 };
    } else if (operation === '分支') data = await readGitBranches(repo);
    else if (operation === '差异') data = await readGitDiff(root, repo, args);
    else {
      await validateGitWriteMetadata(root, repo);
      if (operation === '暂存') {
        const relative = await resolveGitFile(root, repo, args.filePath ?? args.file_path);
        await scopedGit(repo, ['add', '--', relative], '暂存');
        data = `已接受 ${relative}`;
      } else {
        const output = await scopedGit(repo, ['commit', '-m', args.message], '提交');
        data = decodeUtf8Lossy(output.stdout);
      }
    }
    return { success: true, data };
  } catch (error) {
    return bridgeFailure(error);
  }
}

/** git_list_files：严格解码完整 NUL 清单，去重、排除内部目录后截断并披露统计。 */
async function listFilesForWorkspace(workspace, args) {
  await ensureRuntime();
  const cap = args.limit === undefined || args.limit === null ? FILE_LIMIT_DEFAULT : args.limit;
  if (typeof cap !== 'number' || !Number.isInteger(cap) || cap < 1 || cap > FILE_LIMIT_MAX) {
    throw new CommandBridgeError('limit 必须是 1 到 20000 的整数');
  }
  try {
    const { root, repo, requestedWorkspace } = await resolveGitRepository(workspace, args);
    if (!(await fsApi.stat(requestedWorkspace)).isDirectory()) {
      throw new CommandBridgeError('workspacePath 必须指向有效目录');
    }
    await validateGitMetadata(root, repo, '文件清单');
    const output = await runGitBounded(
      ['-c', 'core.fsmonitor=false', 'ls-files', '-z', '--cached', '--others', '--exclude-standard'],
      repo,
      '文件清单',
    );
    if (output.code !== 0) {
      throw new CommandBridgeError(decodeUtf8Lossy(output.stderr).trim() || '无法列出 Git 文件');
    }
    if (output.stdout.length > 0 && output.stdout[output.stdout.length - 1] !== 0) {
      throw new CommandBridgeError('Git 文件清单缺少记录终止符，无法返回完整清单');
    }
    let text;
    try {
      // 保留文件名开头的 BOM 字符，与 Rust 的严格 UTF-8 解码一致。
      text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(output.stdout);
    } catch {
      throw new CommandBridgeError('Git 文件名不是有效 UTF-8，无法返回完整清单');
    }
    const data = [];
    const seen = new Set();
    let totalCount = 0;
    let excludedCount = 0;
    for (const file of text.split('\0')) {
      if (!file || seen.has(file)) continue;
      seen.add(file);
      if (file === '.codeghost' || file.startsWith('.codeghost/')) {
        excludedCount += 1;
        continue;
      }
      totalCount += 1;
      if (data.length < cap) data.push(file);
    }
    const omittedCount = totalCount - data.length;
    return {
      success: true,
      data,
      file_list_summary: {
        limit: cap,
        total_count: totalCount,
        returned_count: data.length,
        omitted_count: omittedCount,
        excluded_count: excludedCount,
        truncated: omittedCount > 0,
      },
    };
  } catch (error) {
    if (error instanceof CommandBridgeError) throw error;
    throw new CommandBridgeError(`无法列出 Git 文件：${error instanceof Error ? error.message : String(error)}`);
  }
}

/** git_list_commits 完整实现：边界校验 → 元数据校验 → 有界读取 → 结构化报告。 */
async function listCommitsForWorkspace(workspace, args) {
  await ensureRuntime();
  const cap = args.limit === undefined || args.limit === null ? HISTORY_LIMIT_DEFAULT : args.limit;
  if (typeof cap !== 'number' || !Number.isInteger(cap) || cap < HISTORY_LIMIT_MIN || cap > HISTORY_LIMIT_MAX) {
    throw new CommandBridgeError('limit 必须是 1 到 2000 的整数');
  }
  const { root, repo } = await resolveGitRepository(workspace, args);
  await validateGitHistoryMetadata(root, repo);
  let commits;
  try {
    commits = await readCommitHistory(repo, cap);
  } catch (error) {
    throw new CommandBridgeError(`读取提交历史失败: ${error instanceof Error ? error.message : String(error)}`,
      error instanceof CommandBridgeError ? error.stopFailure : undefined);
  }
  const hasMore = commits.length > cap;
  const data = hasMore ? commits.slice(0, cap) : commits;
  return {
    success: true,
    data,
    commit_list_summary: {
      limit: cap,
      returned_count: data.length,
      has_more: hasMore,
      omitted_count_lower_bound: hasMore ? 1 : 0,
      truncated: hasMore,
    },
  };
}

/**
 * headless 检查点：把目标文件的当前内容存到临时目录。
 * 与 GUI 的 Rust 检查点相比能力有限，因此**如实**在返回值里说明，
 * 不做「看起来能回滚」的假象。
 */
async function createFileCheckpoint(args, workspace) {
  const data = await startNativeOperation(workspace, { operation: 'create', run_id: args.runId,
    label: args.label || 'headless 任务开始前', paths: args.paths }, 'checkpoint').promise;
  return { success: true, data };
}

// The compatibility bridge starts a fresh native process for each guarded edit.
// Keep the one-use binding in the owning Node runtime, never in that subprocess.
async function fileBinding(operation, parameters, workspace) {
  if (!isFileAction(operation) || !parameters || typeof parameters !== 'object' ||
      'fileTicket' in parameters || '__codeghostOperationId' in parameters) throw new Error('文件操作参数无效');
  if (parameters.executionMode === 'plan' || parameters.executionMode?.readOnly) throw new Error('当前操作只读');
  const raw = operation === 'guarded_task_edit' ? parameters.arguments?.path : parameters.path;
  const target = resolvePath(raw, workspace);
  assertInsideWorkspace(target, workspace, raw);
  if (!pathApi.relative(workspace, target)) throw new Error('不能修改工作区根目录');
  const root = await fsApi.realpath(workspace);
  const rootStat = await fsApi.stat(root, { bigint: true });
  let anchor = target;
  for (;;) {
    const item = await lstatOrNull(anchor);
    if (item) {
      if (item.isSymbolicLink()) throw new Error('文件操作不能指向链接');
      break;
    }
    const parent = pathApi.dirname(anchor);
    if (parent === anchor) throw new Error('无法确认文件父目录');
    anchor = parent;
  }
  const real = await resolveRealWithinWorkspace(anchor, workspace);
  const stat = await fsApi.stat(real, { bigint: true });
  if (stat.isFile() && stat.nlink > 1n) throw new Error('无法确认多链接文件的写入范围');
  const stamp = stat.isFile() ? [String(stat.size), String(stat.mtimeNs), String(stat.ctimeNs)] : null;
  return createHash('sha256').update(JSON.stringify([operation, parameters, root,
    String(rootStat.dev), String(rootStat.ino), target, real, String(stat.dev), String(stat.ino), stamp])).digest('hex');
}

/** 供 launcher 使用：把 Node 侧能力暴露成 __TAURI_INTERNALS__ 需要的形态。 */
export function installNodeRuntime(workspace, allowWrite, gitQueryOptions = {}) {
  const bridge = createCommandBridge({ ...gitQueryOptions, workspace, allowWrite });
  const roots = new Map();
  const operations = new Map();
  const pendingCancellation = new Set();
  const intents = new Map();
  const fileIntents = new Map();
  let closed = false;
  const commandState = async (request, root) => {
    const seconds = request.timeoutSecs ?? 120;
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > 600) throw new Error('命令超时须为 1 到 600 秒的整数');
    if (!allowWrite || request.executionMode === 'plan' || request.executionMode?.readOnly) {
      throw new Error('命令需要显式--allow-write；headless命令不启用GUI操作系统沙箱');
    }
    const project = await fsApi.realpath(root);
    const directory = await fsApi.realpath(resolvePath(request.cwd || '.', project));
    assertInsideWorkspace(directory, project, request.cwd || '.');
    const cwdInfo = await fsApi.stat(directory, {bigint:true});
    const rootInfo = await fsApi.stat(project, {bigint:true});
    if (!cwdInfo.isDirectory()) throw new Error('工作目录无效');
    const identity = [cwdInfo.dev,cwdInfo.ino,rootInfo.dev,rootInfo.ino].map(String);
    const { cmd, args, cwd, timeoutSecs, env, workspacePath, executionMode, trackWorkspaceChanges, operationId } = request;
    const digest = createHash('sha256').update(JSON.stringify([project, directory, identity, cmd, args, cwd, timeoutSecs, env,
      workspacePath, executionMode, trackWorkspaceChanges, operationId])).digest('hex');
    return { directory, digest, boundary: { kind: 'node', root: project, timeoutSecs: seconds } };
  };
  const leases = new Map();
  const key = path => {
    const normalized = path.replace(/\\/g, '/');
    const ordinary = normalized.replace(/^\/\/\?\/unc\//i, '//').replace(/^\/\/\?\//, '');
    return pathApi.resolve(ordinary).toLowerCase();
  };
  const invoke = async (command, args = {}) => {
    if (isFileAction(command) || ['prepare_file_action', 'prepare_command', 'exec_command'].includes(command)) args = structuredClone(args);
    await ensureRuntime();
    if (closed) throw new Error('Node 运行环境已关闭');
    if (!roots.size) {
      const root = key(await fsApi.realpath(workspace));
      if (closed) throw new Error('Node 运行环境已关闭');
      if (!roots.has(root)) roots.set(root, { bridge });
    }
    if (command === 'discard_file_action') { fileIntents.delete(args.ticket); return; }
    const fileIntent = isFileAction(command) && fileIntents.get(args.fileTicket);
    if (fileIntent) fileIntents.delete(args.fileTicket);
    const requested = (command === 'prepare_file_action' && args.parameters?.workspacePath) ||
      args.workspacePath || (command === 'prepare_command' && args.request?.workspacePath) || args.request?.workspace_path
      || (command === 'workspace_lock_acquire' ? args.path : undefined) || workspace;
    const target = roots.get(key(requested));
    if (!target) throw new Error('headless拒绝未登记的子工作区；只能授权原生begin_isolation返回的目录');
    if (command === 'prepare_file_action') {
      if (!allowWrite) throw new Error('只读运行未授权文件写入，需要 --allow-write');
      const digest = await fileBinding(args.operation, args.parameters, target.bridge.workspace);
      if (closed || roots.get(key(requested)) !== target) throw new Error('工作区授权已结束');
      const now = performance.now();
      for (const [id, entry] of fileIntents) if (entry.deadline <= now) fileIntents.delete(id);
      if (fileIntents.size >= 64) throw new Error('待确认文件操作过多');
      const ticket = randomBytes(32).toString('hex');
      fileIntents.set(ticket, { target, digest, deadline: now + 120000 });
      return ticket;
    }
    if (isFileAction(command)) {
      if (!allowWrite) throw new Error('只读运行未授权文件写入，需要 --allow-write');
      const id = args.__codeghostOperationId;
      delete args.fileTicket;
      delete args.__codeghostOperationId;
      const parameters = args;
      if (!fileIntent || fileIntent.target !== target) throw new Error('文件凭据失效');
      const digest = await fileBinding(command, parameters, target.bridge.workspace);
      if (closed || fileIntent.deadline <= performance.now() || fileIntent.digest !== digest ||
          roots.get(key(requested)) !== target) throw new Error('文件目标、参数或权限已变化');
      if (id !== undefined && (typeof id !== 'string' || !/^[a-z0-9-]{1,96}$/i.test(id) ||
          pendingCancellation.delete(id))) throw new Error('文件操作已取消或标识无效');
      return target.bridge.invoke(command, parameters);
    }
    const verificationHost = () => {
      if (!target.verification || target.verification.closed) {
        target.verification = openVerificationSession(requested, allowWrite);
      }
      return target.verification;
    };
    if (command === 'workspace_code_version') return verificationHost().run('version').promise;
    if (command === 'cancel_refactor' || command === 'cancel_command') {
      const id = args.operationId || args.commandId;
      if (typeof id !== 'string' || !/^[a-z0-9-]{1,96}$/i.test(id)) throw new Error('取消标识无效');
      const operation = operations.get(id);
      if (operation && command === 'cancel_refactor' && operation.root !== key(requested)) throw new Error('取消工作区不匹配');
      if (operation) operation.cancel();
      else if (pendingCancellation.size < 1024) pendingCancellation.add(id);
      else throw new Error('待取消操作超出上限');
      return true;
    }
    if (command === 'discard_command') { intents.delete(args.ticket); return; }
    if (command === 'prepare_command') {
      const { directory, digest, boundary } = await commandState(args.request, requested);
      for (const [id, entry] of intents) if (entry.deadline <= performance.now()) intents.delete(id);
      if (intents.size >= 64) throw new Error('待确认命令过多');
      const ticket = randomBytes(32).toString('hex');
      intents.set(ticket, { target, digest, deadline: performance.now() + 600000 });
      return { ticket, directory, boundary, environment: '本机 · Node 兼容模式 · 无沙箱隔离' };
    }
    if (command === 'exec_command') {
      if (!allowWrite) throw new Error('命令需要显式--allow-write；headless命令不启用GUI操作系统沙箱');
      const intent = intents.get(args.commandTicket);
      intents.delete(args.commandTicket);
      const current = intent && await commandState(args, requested).catch(() => undefined);
      if (!current || intent.target !== target || intent.deadline <= performance.now() || current.digest !== intent.digest) {
        return { not_started: true, error: '命令凭据失效或参数已变化，已阻止启动' };
      }
      const id = args.commandId || crypto.randomUUID();
      if (operations.has(id)) throw new Error('命令标识已在运行');
      const request = { operation: 'run_command', cmd: args.cmd, args: args.args || [],
        cwd: current.directory, timeout_secs: args.timeoutSecs, env: args.env, track_workspace_changes: args.trackWorkspaceChanges };
      if (args.trackWorkspaceChanges && verificationHost().busy) return { not_started: true, error: '项目正在核对，命令未启动' };
      const operation = args.trackWorkspaceChanges ? verificationHost().run(request) : startRefactor(requested, request);
      operations.set(id, { ...operation, root: key(requested) });
      if (pendingCancellation.delete(id)) operation.cancel();
      try { return await operation.promise; }
      finally { operations.delete(id); }
    }
    if (command === 'refactor_operation') {
      if (!allowWrite) throw new Error('重构需要显式--allow-write授权');
      if (operations.has(args.operationId)) throw new Error('重复重构操作标识');
      const operation = startRefactor(requested, args.request);
      operations.set(args.operationId, { ...operation, root: key(requested) });
      if (pendingCancellation.delete(args.operationId)) operation.cancel();
      try {
        const result = await operation.promise;
        if (args.request.operation === 'begin_isolation') {
          roots.set(key(await fsApi.realpath(result.path)), {
            bridge: createCommandBridge({ ...gitQueryOptions, workspace: result.path, allowWrite }), id: result.id, parent: key(requested),
          });
        }
        if (result.cleaned || result.status === 'cleaned') {
          for (const [path, entry] of roots) if (entry.id === result.id && entry.parent === key(requested)) {
            entry.verification?.close();
            roots.delete(path);
          }
        }
        return result;
      } finally { operations.delete(args.operationId); }
    }
    const owner = command === 'workspace_lock_release' ? leases.get(args.leaseId) || target.bridge : target.bridge;
    const result = await owner.invoke(command, args);
    if (command === 'workspace_lock_acquire' && result.success) leases.set(result.data, owner);
    if (command === 'workspace_lock_release') leases.delete(args.leaseId);
    if (['workspace_lock_acquire', 'workspace_lock_release', 'create_checkpoint', 'list_checkpoints', 'restore_checkpoint', 'discover_project_checks', 'discover_project_check_report', 'command_exists', 'list_project_skills', 'read_project_skill', 'read_skill_resource'].includes(command)) {
      if (!result.success) throw new Error(result.error || `${command}失败`);
      return result.data;
    }
    return result;
  };
  return { bridge, invoke, close: () => {
    closed = true;
    fileIntents.clear();
    intents.clear();
    for (const target of roots.values()) target.verification?.close();
  } };
}

export const SUPPORTED_COMMANDS = [
  'list_project_skills', 'read_project_skill', 'read_skill_resource',
  'get_cwd', 'get_workspace_info', 'get_runtime_environment', 'get_system_resources',
  'read_file', 'list_dir', 'path_exists', 'list_directory_files',
  'prepare_file_action', 'discard_file_action', 'write_file', 'write_binary_file', 'create_dir', 'remove_empty_dir', 'delete_file', 'replace_text',
  'search_content', 'search_files', 'glob_search',
  'code_intelligence', 'search_symbols', 'find_symbol_references',
  'command_exists', 'exec_command', 'discover_project_checks', 'discover_project_check_report',
  'git_status', 'git_diff', 'git_list_files', 'git_list_branches', 'git_list_commits', 'git_stage_file', 'git_commit',
  'create_checkpoint', 'list_checkpoints', 'restore_checkpoint', 'capture_task_snapshot', 'capture_directory_snapshot', 'verify_task_snapshot', 'guarded_task_edit', 'refresh_workspace_index',
  'refactor_operation', 'cancel_refactor',
];
