import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const appRoot = process.cwd();
const modal = fs.readFileSync(path.join(appRoot, 'src/components/Modals.tsx'), 'utf8');
const api = fs.readFileSync(path.join(appRoot, 'src/api/support.ts'), 'utf8');
const rust = fs.readFileSync(path.join(appRoot, 'src-tauri/src/support.rs'), 'utf8');

assert(modal.includes('诊断与支持') && modal.includes('runSupportDiagnostics'), '设置中提供诊断与支持入口');
assert(modal.includes('exportSupportDiagnostics') && modal.includes('导出报告'), '诊断结果可导出为支持报告');
assert(modal.includes('不会包含任何凭据') && modal.includes('目录路径') && modal.includes('源码或模型回复'), '界面明确说明诊断报告隐私边界');
assert(api.includes("invoke<SupportDiagnostics>('run_support_diagnostics'") && api.includes("invoke<void>('export_support_diagnostics'"), '前端调用原生诊断与导出命令');
assert(rust.includes('https://modelghost.cn/') && rust.includes('client-config/codeghost'), '诊断检查官网 HTTPS 与公开发布清单');
assert(rust.includes('发布清单结构与产品标识有效') && rust.includes('Some("codeghost")'), '诊断校验发布清单内容而非仅检查状态码');
assert(rust.includes('MAX_REPORT_BYTES') && rust.includes('path.is_absolute()') && rust.includes('eq_ignore_ascii_case("json")'), '原生导出限制绝对 JSON 路径和报告大小');
assert(rust.includes('proxy_configured: bool') && !rust.includes('proxy_url:'), '报告只记录是否配置代理，不记录代理地址');
assert(!rust.includes('api_key:') && !rust.includes('access_token:'), '报告结构不包含模型密钥或登录令牌字段');
assert(rust.includes('报告不会包含路径'), '工作区与本地数据检查不会返回真实目录');

const secret = 'supportFixture0123456789';
const unknownToken = 'xqU9mL4vB2cN7pR5tK8wY3zA';
const nativeReport = {
  schemaVersion: 1, generatedAt: 1, appVersion: '0.1.0', runtimeVersion: '0.1.0', platform: 'windows', architecture: 'x86_64', proxyConfigured: true,
  checks: [{ id: 'git', label: 'Git', status: 'passed' as const, detail: `git --token ${secret}\n${unknownToken}\ncheck completed`, latencyMs: 7 },
    { id: 'network', label: `api_key=${secret}`, status: 'failed' as const, detail: `https://user:${secret}@example.test/health` }],
};
const before = JSON.stringify(nativeReport);
let exportArgs: Record<string, unknown> | undefined;
let failExport = false;
Object.assign(globalThis, {
  localStorage: { getItem: () => null },
  window: { __TAURI_INTERNALS__: { invoke: async (command: string, args: Record<string, unknown>) => {
    if (command === 'run_support_diagnostics') return nativeReport;
    if (command === 'export_support_diagnostics') {
      if (failExport) throw new Error('fixture export failure');
      exportArgs = args;
      return;
    }
    throw new Error('unexpected invoke: ' + command);
  } } },
});
const { runSupportDiagnostics, exportSupportDiagnostics } = await import('../api/support');
const displayed = await runSupportDiagnostics(undefined, '0.1.0');
assert.ok(!JSON.stringify(displayed).includes(secret), 'native result is sanitized before display');
assert.ok(!JSON.stringify(displayed).includes(unknownToken), 'standalone unknown token is sanitized before display');
assert.ok(displayed.checks[0].detail.includes('check completed'), 'safe report detail remains intact');
assert.equal(displayed.checks[0].status, 'passed');
assert.equal(displayed.checks[0].latencyMs, 7);
assert.equal(displayed.schemaVersion, 2);
assert.ok(displayed.endpointStats);
assert.equal(JSON.stringify(nativeReport), before, 'display keeps native result unchanged');
await exportSupportDiagnostics('D:/fixture/support.json', nativeReport);
assert.equal(exportArgs?.path, 'D:/fixture/support.json', 'destination is not a report text field');
assert.ok(!JSON.stringify(exportArgs?.report).includes(secret), 'old or imported report is sanitized before native export');
assert.ok(!JSON.stringify(exportArgs?.report).includes(unknownToken), 'standalone unknown token is sanitized before native export');
assert.equal(JSON.stringify(nativeReport), before, 'display and export keep the source report unchanged');
failExport = true;
await assert.rejects(exportSupportDiagnostics('D:/fixture/support.json', nativeReport), /fixture export failure/);
console.log('support diagnostics: static contracts, dynamic display/export redaction, source immutability and error propagation passed (IPC fixture)');
