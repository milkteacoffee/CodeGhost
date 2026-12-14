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

## Windows development

From the repository root, run the first command block with Node.js 24, stable Rust MSVC, C++ build tools, Windows SDK and WebView2 Evergreen. The last command starts the desktop app. The second block runs offline checks after dependency installation. Use an isolated test profile. Never commit provider keys.
