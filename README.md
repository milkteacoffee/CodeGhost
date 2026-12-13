# CodeGhost · CSV

[English](#english) · [Apache-2.0](LICENSE)

这是 CodeGhost 首个独立开源组件，包含 Rust 库和命令行工具。它在本地检查 CSV 列数、规范引号和换行，保留前导零、空字段及引号内的换行。无需模型、账号或第三方 Rust 依赖。

本仓库仅提供 CSV 组件。桌面 Agent、模型调度和成本优化仍由私有项目维护。

## 试用

安装稳定版 Rust 与 Cargo 后，在仓库根目录执行

```sh
cargo test --locked --offline
cargo run --locked --offline -- examples/orders.csv
```

将示例路径换成自己的文件。第二个参数可选 comma、semicolon 或 tab，默认 comma。程序将 UTF-8 BOM 和 CRLF 格式的结果写入标准输出。保存时请使用支持原始字节重定向的终端和新的目标文件，避免覆盖输入。

命令行输入上限 12 MiB，输出上限 4 MiB。首行为标题，最多 20,000 条数据、64 列，每个字段最多 8,192 个 UTF-8 字节。拒绝空白记录、无效引号和不一致的列数。字段内容按原值保留，表格软件可能执行公式，请谨慎打开不可信输入。

## English

CodeGhost CSV is a standalone Rust library and command-line tool for UTF-8 delimited files. The desktop agent is developed separately. Run the commands above with stable Rust. The CLI checks row widths and writes normalized CSV to stdout, preserving field values. It does not neutralize spreadsheet formulas.

```rust
use codeghost_csv::{parse, encode, Delimiter};
let rows = parse(b"id,item\n001,Milk\n", Delimiter::Comma).unwrap();
assert_eq!(rows[1][0], "001");
let bytes = encode(&rows, Delimiter::Comma).unwrap();
```

The library allows ragged rows. The CLI additionally requires each record to match the header width. Input limits for the CLI are 12 MiB, 20,000 data records plus a header, 64 fields per row and 8,192 bytes per field. Encoded output is limited to 4 MiB.

Contributions are welcome. Include a synthetic example and a regression test. Keep confidential data out of issues and pull requests. Apache-2.0 applies to the code here. The license grants no rights to present a fork as an official CodeGhost release.
