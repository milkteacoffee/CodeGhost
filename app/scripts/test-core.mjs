import { spawnSync } from 'node:child_process';
const files = [
  'src/__tests__/v5-delivery.test.ts', 'src/__tests__/mcp-stateless.test.ts',
  'src/__tests__/review-security.test.ts', 'src/__tests__/permission-policy.test.ts',
  'src/__tests__/provider-failover.test.ts', 'src/__tests__/reliability-version-cost-draft.test.tsx',
  'src/__tests__/task-result-details.test.tsx', 'src/__tests__/context-parallel.test.tsx',
  'src/__tests__/usage-ledger.test.ts', 'src/__tests__/usage-ledger-storage.test.ts',
  'src/__tests__/usage-budget.test.ts', 'src/__tests__/usage-budget-request.test.ts',
  'src/__tests__/usage-export.test.ts', 'src/__tests__/task-usage-budget.test.ts',
  'src/__tests__/plan-development.test.ts', 'src/__tests__/plan-approval.test.ts',
  'src/__tests__/long-development.test.ts',
];
const result = spawnSync(process.execPath, ['node_modules/tsx/dist/cli.mjs', '--tsconfig', 'tsconfig.app.json', '--test', ...files], { stdio: 'inherit' });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
