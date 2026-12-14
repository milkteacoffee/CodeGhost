# CodeGhost · CSV & Diff

[English](#english) · [Apache-2.0](LICENSE)

CSV 是 CodeGhost 首个独立开源组件，包含 Rust 库和命令行工具。它在本地检查 CSV 列数、规范引号和换行，保留前导零、空字段及引号内的换行。无需模型、账号或第三方 Rust 依赖。

本仓库另提供独立的 [Diff 排版与批注模块](review/reviewLayout.ts)。桌面 Agent、模型调度和成本优化仍由私有项目维护。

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

[Review layout](review/reviewLayout.ts) pairs parsed deletion and addition runs by position and exports line comments as Markdown in Chinese. Run the two Node.js 24 commands above without dependencies. Use trusted input and sanitize Markdown before rendering. No filesystem or model access is required.

CodeGhost CSV is a standalone Rust library and command-line tool for UTF-8 delimited files. The desktop agent is developed separately. Run the commands above with stable Rust. The CLI checks row widths and writes normalized CSV to stdout, preserving field values. It does not neutralize spreadsheet formulas.

```rust
use codeghost_csv::{parse, encode, Delimiter};
let rows = parse(b"id,item\n001,Milk\n", Delimiter::Comma).unwrap();
assert_eq!(rows[1][0], "001");
let bytes = encode(&rows, Delimiter::Comma).unwrap();
```

The library allows ragged rows. The CLI additionally requires each record to match the header width. Input limits for the CLI are 12 MiB, 20,000 data records plus a header, 64 fields per row and 8,192 bytes per field. Encoded output is limited to 4 MiB.

Use `--columns examples/columns.csv` for a repeatable projection. The rule contains exactly two CSV records, the exact input header and an ordered subset of its names. Use the same delimiter throughout. Header changes, blank or duplicate names and rules over 64 KiB fail. Add `--expect examples/expected.csv` to compare parsed records against an independently prepared reference. Verification emits no CSV and exits with a nonzero status on mismatch. See the two batches above.

Contributions are welcome. Include a synthetic example and a regression test. Keep confidential data out of issues and pull requests. Apache-2.0 applies to the code here. The license grants no rights to present a fork as an official CodeGhost release.
