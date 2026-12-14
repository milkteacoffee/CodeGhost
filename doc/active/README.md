# CodeGhost 开发路线图

2026-12-14 · [返回项目](../../README.md) · [如何贡献](../../CONTRIBUTING.md) · [Windows 预览记录](../archive/windows-v0.0.6.2.md)

当前目标是让用户第二次修改同一项目时能沿用有效的检查、看懂失效原因，并在任务中断后保留自己的修改。以下是计划，具体行为以对应版本的源码和发布说明为准。

## 优先解决的问题

| 编号 | 计划 | 怎么确认改进有效 |
| --- | --- | --- |
| D01 | 已提供[离线重复修改样例](../../tools/agent-quality-repeat.mjs)，沿用[任务对照工具](../../tools/agent-quality-comparison.mjs) | 普通改动、空操作、检查后再次改文件和故意错误的预期能被区分 |
| D02 | 模型设置的单行、默认连接和工具测试已有[逐次确认](../../app/src/components/ModelProbeConfirmation.tsx)，目录、响应、工具和账单分开显示 | [合成浏览器测试](../../app/scripts/model-connection-browser.test.mjs)检查取消零推理、刷新失效和分组隔离。上游实际模型、余额和真实账单仍待独立核验 |
| D03 | [外部操作](../../app/src/api/externalOperations.ts)超时或开始核对后拒收旧执行方的迟到结果。官方 CLI 按运行 ID 和序号接收状态 | [双窗口核对](../../app/src/__tests__/external-operations.test.ts)覆盖并发冲突和重复回执。跨宿主、跨工作树的完整接手还需验证 |
| D04 | [文件检查状态](../../app/src/api/verificationScope.ts)显示检查来源、代码与环境指纹及复验原因 | [逐文件测试](../../app/src/__tests__/file-verification-evidence.test.ts)覆盖非零退出、缺少环境、损坏回执和越界路径。依赖关系不明确时仍需复验 |
| D05 | Node 兼容入口已补文件授权核销。继续检查其他工具的权限边界 | [计划专项](../../app/scripts/plan-safety-agent.test.mjs)覆盖未批准、拒绝、超时、执行、修复及外部冲突。[文件专项](../../app/scripts/file-intent.test.mjs)检查改参、取消、过期和重放 |
| D06 | [缓存档案](../../app/src/api/modelCachePolicy.ts)显示版本与复核期限。时钟回拨至复核日前、到期或路由失配时保留原请求 | [策略测试](../../app/src/__tests__/model-cache-policy.test.ts)核对 90 天边界与回执版本。迟到账单和退款修订仍待补齐 |

## 后续方向

- D07、D08 关注从第一次改动回到原任务，以及在另一台机器上复验本地规则。迁移时不携带执行权限。
- D09、D10 关注更新验签、公开下载入口、长会话和文件预览。性能报告需附版本、输入规模和运行环境。
- D11、D12 关注自愿反馈与 macOS 独立适配。未经同意不上传工作内容，Windows 验证结果不能代替 macOS 实机验收。
- D13、D14 仅在质量对照和具体集成需求成立后考虑自动调度与新增扩展接口。

## 如何帮助验证

使用 Node.js 22.18 或更新版本和 Git，在仓库根目录运行以下命令。基础样例无需模型、账号、前端依赖或其他仓库。

```sh
node tools/agent-quality-repeat.mjs
node --test tools/agent-quality-repeat.test.mjs
```

结果写入新的 `.dgb-local/agent-quality/repeat-*/report.json`，原四任务的详细尝试保存在同目录的 `fixed/execution.json`。核对源码提交、clean 状态、工具摘要、各组尝试数、实际接受数和拒绝数。固定脚本应通过四项，空操作应全部失败。另有中文表单、CSV 和费用记录共 16 项，预期拒绝也算一次尝试，mismatches 应为零。合成检查仅说明脚本能发现这些错误，不能推断付费模型效果或用户节省的时间。

另有桌面草稿、Rust 与迁移包之间的互通专项。需要干净检出、可离线构建的 Cargo 以及 app 依赖。在 app 目录执行 `node --import tsx --test ../tools/csv-interoperability.test.mjs`。

在可丢弃的示例工程中，先让 Agent 为表单补一条校验，再修改规则并保留第一轮已通过的行为。记录中途是否需要重复解释、是否出现过期的“已通过”，以及需要手工纠正的步骤。提交反馈时附编号、版本、最小合成输入、预期和实际结果。不要附账号、密钥、真实项目、原始对话或完整日志。涉及安全问题请遵循[安全说明](../../SECURITY.md)。
