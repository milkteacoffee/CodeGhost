# CodeGhost

本地优先的桌面开发 Agent。打开自己的项目，选择模型，用自然语言描述任务，再从对话查看执行过程、审批操作、检查文件差异和验证结果。

[Windows 预览版](https://modelghost.cn/codeghost.html#download) · [从源码运行](app/README.md) · [反馈使用体验](https://github.com/milkteacoffee/CodeGhost/issues/new/choose) · [English](#english) · [Apache-2.0](LICENSE)

## 让需求落地，让你更省心

目标是用尽可能少的费用、时间和操作，把需求变成可验证的结果。首页可切换普通对话和项目对话，选择示例只会填入草稿。项目对话需要先选定已有目录。

打开右侧工作面板，切到“对话摘要”，可以从文件、附件、执行与验证记录跳回原消息。摘要只整理已加载的消息，不会再次运行命令。

[开发路线图与验证示例](doc/active/README.md)

## 先试一个真实任务

在可恢复的测试项目中选择模型，先让 Agent 只读查找入口和运行命令。再尝试一个小改动，如给已有表单增加必填校验。核对目标路径与费用，确认后查看差异和测试结果，最后再提出第二次修改。

模型请求可能传输所选项目内容并产生费用。请先检查模型端点、授权范围和预算。工具可以执行本机操作，使用隔离的示例项目，保留独立备份。不要把真实密钥写进代码或工单。

后台进程启动、写入和终端尺寸调整使用十分钟内有效的单次凭据。宿主重新核对操作、参数、项目目录和运行权限。切换项目后不能控制其他项目的输入，紧急停止仍可用。Windows 受限命令的整个进程树最多占用 512 MiB 提交内存、128 个进程和约两个逻辑核。完整本机访问不受这些沙箱额度保护。

Windows 项目沙箱为租约创建独立 AppContainer，启动前核对身份和零网络能力。项目和临时目录按租约授权。Windows 已对应用包开放的文件仍可读，项目外自行安装的工具可能无法启动。桌面与原生 CLI 的网页读取默认拒绝出站。需要网页时，在启动宿主前设置 `CODEGHOST_WEB_ORIGINS=https://docs.example.org,https://api.example.org:8443`。仅接受精确 HTTPS 来源，每次跳转都要重新匹配。此设置不会给 Shell 开放网络，也不替代供应商和 MCP 的独立配置。

对话使用已保存的模型密钥时，宿主根据供应商配置和请求正文签发 30 秒内有效的单次票据。在原生 HTTP 传输内注入认证头，禁用系统代理和重定向，对公网请求检查 DNS。仅显式配置本机认证的回环 IP 支持明文 HTTP。模型设置、独立探测和其他类型的密钥仍有单独的凭据接口。

桌面和 CLI 的文件写入、二进制写入、文本替换、删除、创建目录、删除空目录和计划内编辑使用两分钟单次票据。宿主重新核对项目、目标、现存文件或最近父目录身份、操作参数和运行授权。票据用于防止请求替换和重放，用户审批仍由任务权限规则决定。

## 使用已有订阅

打开「设置 → 模型 → 原生订阅 / CLI」，按订阅提供的接入方式选择入口。

| 入口 | 使用条件 | 可用范围 |
| --- | --- | --- |
| [Cockpit Tools](https://github.com/jlcodes99/cockpit-tools) | 已启用 API 服务，且网关密钥已获对应模型授权 | 主对话，默认使用 Responses |
| TRAE、ZCode、其他订阅网关 | 已获兼容接口地址和 API Key，默认使用 Chat Completions | 主对话，按实际服务切换协议 |
| [ZCode CLI](https://github.com/zai-org/ZCode/tree/main/apps/zcode-cli/docs/usage)、[GitHub Copilot CLI](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference) | 在官方 CLI 完成安装和登录，当前套餐支持 CLI | 独立项目任务，ZCode 使用当前模型和 Build 模式 |

网关连接填写服务显示的 Base URL 和网关 API Key，选择或手动添加模型。保存后在主对话选择该连接和模型。远程网关要求 HTTPS，本机回环地址支持 HTTP。网关会收到请求内容和密钥，务必核对地址。不要填写账号密码、Cookie 或客户端登录令牌。账号管理列表中的产品未必开放 API，购买客户端订阅也不保证包含第三方调用额度。

在 Cockpit Tools 的 API 服务中配置订阅成员与模型映射，再将服务地址和该服务签发的密钥填入 CodeGhost。可以粘贴本机服务根地址、`/v1` 或完整调用地址。目录按当前密钥读取，保留路由别名。桌面端可用「启用全部对话模型」批量添加，保留现有默认模型。变更订阅后可刷新列表。实际扣费、积分和可用账号由网关及上游决定。

独立任务由官方 CLI 管理登录、工具权限和额度。CodeGhost 的逐项审批和用量预算不覆盖外部进程。Windows 若无法自动找到 ZCode，可指定官方发行包中 `bin/zcode.mjs` 的绝对路径，需要 Node.js。

「回复长度跟随模型」默认开启。协议允许时，主对话省略自动估算的输出上限。明确的请求和模型上限、模型目录声明的上限、费用预约和 Anthropic 必填参数继续生效。关闭开关可恢复平台估算值。长回复可能增加用量和费用。

## 源码地图

| 路径 | 内容 |
| --- | --- |
| [app/src/api](app/src/api) | Agent 循环、上下文、模型调用、调度与费用控制 |
| [app/src/components](app/src/components) | React 对话、工作区、预览、审批及设置 |
| [app/src-tauri](app/src-tauri) | Rust 桌面宿主、原生工具、终端、存储和权限 |
| [app/portable-launcher](app/portable-launcher) | Windows 便携启动器 |
| [app/skills](app/skills) | 内置技能和第三方声明 |
| [plugins/jetbrains](plugins/jetbrains) | 暂停维护的插件源码 |
| [tools](tools) | 评测与开发工具 |
| [review](review) · [src](src) | 可独立使用的差异排版及 CSV 模块 |

首个完整桌面公开快照对应 v0.0.6.0。源码版使用独立版本元数据，开发脚本使用本机工具路径。工作区快照、历史发布物、个人配置、签名与生产运维环境不随源码分发。主分支可能包含尚未打包的改动。

## 参与

欢迎提交最小复现、改进方案或合成测试。尤其想了解你第一次遇到阻碍的位置、结果是否可以直接使用，以及第二次修改是否保留了原来的行为。请先阅读 [贡献指南](CONTRIBUTING.md) 和 [安全说明](SECURITY.md)。

## 独立工具

CSV 是 CodeGhost 首个独立开源组件，包含 Rust 库和命令行工具。它在本地检查 CSV 列数、规范引号和换行，保留前导零、空字段及引号内的换行。无需模型、账号或第三方 Rust 依赖。



## 双栏差异与批注

用 Node.js 24 直接运行，无需 npm 安装或 Rust 环境。

```sh
node --test review/reviewLayout.test.ts
node review/example.ts
```

`splitReview` 接收已解析的差异行。每个连续替换块先删除后新增，左右栏按位置配对，缺失侧为空。上下文复用同一索引，文件头和分段标记独占一行。返回值指向输入数组的零基索引，不推断两行语义是否一致。

`reviewFeedback` 接收相对路径、暂存状态、差异行与按原始索引标记的批注，返回中文 Markdown。暂存状态用 true 表示已暂存、false 表示未暂存、undefined 表示任务变更。输入变动后需重建索引。仅使用可信路径和批注，展示外部内容时请禁用原始 HTML 并进行转义。

## 试用 CSV

安装稳定版 Rust 与 Cargo 后，在仓库根目录执行

```sh
cargo test --locked --offline
cargo run --locked --offline -- examples/orders.csv
```

将示例路径换成自己的文件。第二个参数可选 comma、semicolon 或 tab，默认 comma。程序将 UTF-8 BOM 和 CRLF 格式的结果写入标准输出。保存时请使用支持原始字节重定向的终端和新的目标文件，避免覆盖输入。

命令行输入上限 12 MiB，输出上限 4 MiB。首行为标题，最多 20,000 条数据、64 列，每个字段最多 8,192 个 UTF-8 字节。拒绝空白记录、无效引号和不一致的列数。字段内容按原值保留，表格软件可能执行公式，请谨慎打开不可信输入。

## 每月复用列规则

用文本编辑器保存两条 CSV 记录。第一条写完整输入表头，第二条按输出顺序写要保留的列。示例 [columns.csv](examples/columns.csv) 按商品、编号的顺序导出两列，省略数量。规则上限 64 KiB，三个文件使用相同分隔符。列名按原文精确匹配，空白或重复名称会被拒绝。

先用事先准备的预期文件检查两个批次，再输出下一批结果。

```sh
cargo run --locked --offline -- examples/orders.csv --columns examples/columns.csv --expect examples/expected.csv
cargo run --locked --offline -- examples/next.csv --columns examples/columns.csv --expect examples/next-expected.csv
cargo run --locked --offline -- examples/next.csv --columns examples/columns.csv
```

`--expect` 逐记录核对字段、顺序和记录总数，忽略文件头 BOM、等价引号和记录分隔符差异，保留字段内换行。此模式不向标准输出写数据，成功退出码为 0。请独立准备预期，避免用本次输出验证自己。缺列、新列或换序都会停止执行，请先检查新表头，另存规则并重验。原始输入和规则不会被修改。

## English

CodeGhost is a local-first coding agent built with React, Tauri and Rust. The full desktop source includes the agent loop, model routing, cost controls, native tools and review UI. See [build instructions](app/README.md) for Windows development. Model services can receive project data and incur charges. Back up your work and review tool permissions. Original source is licensed under Apache-2.0. See [NOTICE](NOTICE) for third-party terms.

[Review layout](review/reviewLayout.ts) pairs parsed deletion and addition runs by position and exports line comments as Markdown in Chinese. Run the two Node.js 24 commands above without dependencies. Use trusted input and sanitize Markdown before rendering. No filesystem or model access is required.

CodeGhost CSV is a standalone Rust library and command-line tool for UTF-8 delimited files. Run the commands above with stable Rust. The CLI checks row widths and writes normalized CSV to stdout, preserving field values. It does not neutralize spreadsheet formulas.

```rust
use codeghost_csv::{parse, encode, Delimiter};
let rows = parse(b"id,item\n001,Milk\n", Delimiter::Comma).unwrap();
assert_eq!(rows[1][0], "001");
let bytes = encode(&rows, Delimiter::Comma).unwrap();
```

The library allows ragged rows. The CLI additionally requires each record to match the header width. Input limits for the CLI are 12 MiB, 20,000 data records plus a header, 64 fields per row and 8,192 bytes per field. Encoded output is limited to 4 MiB.

Use `--columns examples/columns.csv` for a repeatable projection. The rule contains exactly two CSV records, the exact input header and an ordered subset of its names. Use the same delimiter throughout. Header changes, blank or duplicate names and rules over 64 KiB fail. Add `--expect examples/expected.csv` to compare parsed records against an independently prepared reference. Verification emits no CSV and exits with a nonzero status on mismatch. See the two batches above.

Contributions are welcome. Include a synthetic example and a regression test. Keep confidential data out of issues and pull requests. Apache-2.0 applies to the code here. The license grants no rights to present a fork as an official CodeGhost release.
