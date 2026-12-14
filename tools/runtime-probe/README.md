# 任务 L：嵌入式运行时前置原型

这是独立、非发布工具，不改变桌面/CLI 现有执行路径。编排层仍复用 TypeScript，禁止复制成 Rust Agent 循环。

运行：`node tools/runtime-probe/verify.mjs`。需要现有 Rust/C 构建工具；脚本不安装工具链。锁定 rquickjs 0.11.0（声明 MSRV 1.85），使用其 [async_with / AsyncContext API](https://docs.rs/rquickjs/0.11.0/rquickjs/struct.AsyncContext.html)；本机实际编译器版本记录在报告中，不冒充最低 Rust 版本验证。

验证四项：

- `invoke('get_cwd')` 返回本机目录，Rust 异步 Future 转 Promise，未知命令作为 rejected Promise 返回。
- 回环 TCP 服务发送真实 SSE 响应；必须收到 JS 消费第一块的通知才发第二块。若桥接层缓冲整个响应，会触发超时而不能通过。
- JS 故意在第二行抛错，断言原始栈保留对应行号。
- 相同 release 参数、相同 Cargo.lock 构建关闭与开启引擎的二进制，比较字节数，门槛增量不超过 8 MB。

只访问自己创建的回环服务，不使用用户密钥，不发送付费请求。10 秒运行总期限、32 MiB 引擎内存上限。重复运行三次，产物与 JSON 留在 `.dgb-local/runtime-probe-时间/`。

统一验证脚本还会通过 `node app/scripts/build-headless-core.mjs` 将真实 headless 编排打成单个无外部模块的 IIFE（需要已有 app 构建依赖），拒绝 Node 内置模块。原型附加该 bundle 路径，断言真实导出的请求解析与默认只读工具策略；加载缺口单独记录为 `sharedCoreLoad.requiresHostApi`，并使验证脚本失败。不能将“能加载”当成“能执行 Agent”。

`app/src-tauri/src/js_runtime/crypto.rs` 与 `crypto.js` 是待正式接入的共享宿主模块，当前由原型编译验证：系统安全随机数生成 UUID v4、整数 TypedArray 原位填充（含 65536 字节上限与子视图边界）、SHA-256 标准向量。拒绝浮点视图、伪造类型标签、超额请求和未支持的摘要算法；随机数失败不回退到 Math.random。只实现现有核心所需的 Web Crypto 子集，不宣称覆盖全部 Web Crypto 标准。

后续仍须真实原生桥接、Web API 宿主适配、取消/流式边界、实际开发任务、最终产品体积、共享会话和无 Node 跨机器验收。
