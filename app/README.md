# CodeGhost 桌面端开发

桌面端以“让需求落地，让你更省心”为目标。调整交互时要兼顾费用、时间和操作成本，保留可验证的结果。首页切换模式应保留草稿，选择示例不得自动执行，摘要定位不得触发文件读取或重新执行任务。

从仓库根目录开始。使用 Node.js 24、npm、Rust stable MSVC、Visual Studio C++ 生成工具、Windows SDK 和 WebView2 Evergreen。首次安装需要访问 npm 和 crates.io 或可用的依赖缓存。

```powershell
cd app
npm ci --ignore-scripts
npm run version:generate
npm run icons:dev
npm run build
cargo check --locked --manifest-path src-tauri/Cargo.toml --features native-cli-runtime
npm run tauri:dev -- --features native-cli-runtime
```

`tauri:dev` 会生成开发图标并启动 Vite 和本机程序。单独运行 `npm run dev` 仅提供前端，浏览器没有桌面 IPC。仓库根目录的 Cargo.toml 仅用于独立 CSV 工具。开发版可能与已装客户端共享本机数据目录，请在独立测试账户中验证。

```powershell
npm run lint
npm run test:frontend-budget
node --import tsx --import ./src/__tests__/ssr-css-loader.ts --test src/__tests__/review-layout.test.ts src/__tests__/diff-lines.test.ts
```

原生打包、跨平台验收、真实供应商测试和部分历史测试依赖独立配置、特定系统工具、授权或内部历史资料。不要直接运行未知发布脚本或在真实账户上运行破坏性测试。开发运行无需生产发布环境。

## 外部操作恢复与命令审批

桌面与原生 CLI 的本地 stdio MCP 工具调用使用一次性凭据。主任务在审批前准备调用，宿主核对当前连接、工具名和实际参数摘要，发送前消费凭据。凭据只存于宿主内存，最多保留 64 项，有效期 10 分钟。连接被替换或断开时旧凭据失效。Code Mode 内层调用、状态查询和 CLI 直接调用在发送前单独领取凭据。凭据校验不能替代用户审批，远端 HTTP 和 SSE 仍使用各自的连接与授权流程。

恢复会话时，宿主默认最多查询 4 项，查询预算共 15 秒。同一待核对快照只允许一个查询取得写回权。核对期间有更新的查询、操作已结束、身份不符或写回前取消时，旧查询不能确认结果。已经提交给持久化存储的原子写入无法撤回。恢复查询不会重复推送、发布或执行旧命令。

Git 核对要求当前任务允许推送工具和只读查询命令。MCP 与 Shell 核对要求当前连接与可信配置一致。状态工具须返回一条文本 JSON，包含匹配的 `operation_id`、`arguments_digest` 和值为 `completed` 的 `state`。同时提供 `structuredContent` 时，这三项也须匹配。

原生命令凭据在准备和核销时比对可识别的项目入口。常见示例有 `node task.cjs`、`python -u job.py`、`pwsh -File job.ps1` 和 `bash job.sh`。npm、pnpm、yarn 核对从工作目录向上找到的最近一份项目内 package.json。宿主比对文件身份和完整 SHA-256，审批摘要只显示前 12 位。支持的入口文件限 16 MiB 以内，拒绝链接、重解析点和多硬链接。

这项检查只覆盖已识别的入口。命令字符串、未知参数组合、运行时导入、工作区路由、子进程和核对后到解释器读取前的并发写入均不能由它保证。执行隔离仍取决于实际宿主和沙箱。

## Windows 命令行中断与审批复验

开发版需要启用 `native-cli-runtime`。在 app 目录执行以下命令，验收程序只使用本机合成 HTTP 服务和独立临时工作区。控制台测试会向隔离的测试进程发送 Ctrl+C 和 Ctrl+Break，请保留控制器的进程身份检查。

```powershell
cargo build --locked --manifest-path src-tauri/Cargo.toml --features native-cli-runtime --bin codeghost
if ($LASTEXITCODE) { throw '原生构建失败' }
$exe = (Resolve-Path src-tauri/target/debug/codeghost.exe).Path
$sha = (Get-FileHash -Algorithm SHA256 -LiteralPath $exe).Hash.ToLowerInvariant()
$dir = New-Item -ItemType Directory -Force -Path ../.dgb-local
$report = Join-Path $dir.FullName ("cli-" + [guid]::NewGuid())
node ../tools/verify-native-cli-suite.mjs --binary $exe --sha256 $sha --identifier com.codeghost.dev --report $report --git (Get-Command git.exe).Source
if ($LASTEXITCODE) { throw '命令行验收失败' }
cargo test --locked --manifest-path src-tauri/Cargo.toml --lib --features native-cli-runtime graceful_ -- --test-threads=1
```

中断后允许撤销当前授权、保存历史和释放锁。新授权、项目写入与命令启动仍应被拒绝。交互会话中断后应能在同一会话继续，连续中断应以退出码 5 结束。逐项确认只接受 y 或 n，输入 a 需要重新确认。普通批量写入可用 a 批准，文件内容和验证结果分别核对。

本机验证不覆盖真实供应商费用、外部服务状态、容器隔离或跨机恢复。请勿提交测试报告或会话内容。

## Windows development

From the repository root, run the first command block with Node.js 24, stable Rust MSVC, C++ build tools, Windows SDK and WebView2 Evergreen. The last command starts the desktop app. The second block runs offline checks after dependency installation. Use an isolated test profile. Never commit provider keys.
