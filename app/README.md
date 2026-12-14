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
