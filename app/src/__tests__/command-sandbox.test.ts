import assert from 'node:assert/strict';
import { executionEnvironmentNote } from '../api/sandboxState';
import type { CommandSandboxStatus } from '../api/workspace';

// ── 执行环境文案 ──────────────────────────────────────────────
// 这几条断言守的是「诚实性」：界面上的隔离说明必须与后端真实状态一致。
// 写反了比不写更糟——用户会据此判断风险。

const status = (overrides: Partial<CommandSandboxStatus>): CommandSandboxStatus => ({
  available: true,
  enabled: false,
  reason: null,
  capability_note: '沙箱限制命令写入工作区之外的位置。',
  failure_policy: 'refuse',
  ...overrides,
});

assert.equal(
  executionEnvironmentNote(null),
  '执行环境：本机 · 无沙箱隔离',
  '状态未加载时必须保守地写"无沙箱隔离"，不能假定已开启',
);

assert.match(
  executionEnvironmentNote(status({ enabled: true })),
  /受限沙箱/,
  '开启且可用时必须写"受限沙箱"',
);

assert.match(
  executionEnvironmentNote(status({ enabled: false })),
  /无沙箱隔离/,
  '未开启时必须写"无沙箱隔离"',
);

assert.match(
  executionEnvironmentNote(status({ enabled: true, available: false })),
  /无沙箱隔离/,
  '开关开着但能力不可用时，实际没有隔离，文案必须回到"无沙箱隔离"',
);

assert.match(
  executionEnvironmentNote(status({ enabled: true })),
  /禁止直接联网/,
  '受限沙箱的文案必须说明直接联网限制',
);

console.log('✓ 命令沙箱执行环境文案');

assert.match(executionEnvironmentNote(status({ enabled: true })), /项目与专属临时目录可写/);
assert.match(executionEnvironmentNote(status({ enabled: true })), /子进程继承限制/);
assert.match(executionEnvironmentNote(status({ enabled: true })), /AppContainer 禁止直接联网/);
