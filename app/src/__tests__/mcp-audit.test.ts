import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const values = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
  getItem: (key: string) => values.get(key) ?? null,
  setItem: (key: string, value: string) => values.set(key, value),
  removeItem: (key: string) => values.delete(key),
} });

const { clearMcpAuditEntries, createMcpAuditExport, listMcpAuditEntries, recordMcpAuditEntry } = await import('../api/mcpAudit');

clearMcpAuditEntries();
recordMcpAuditEntry({ serverId: 'docs', serverName: '文档服务', toolName: 'search', durationMs: 128.4, outcome: 'succeeded', detail: '调用完成' });
recordMcpAuditEntry({ serverId: 'deploy', serverName: '部署服务', toolName: 'publish', durationMs: 456, outcome: 'recovered', detail: '连接已恢复，未自动重放工具' });
const entries = listMcpAuditEntries();
assert.equal(entries.length, 2);
assert.equal(entries[0].serverId, 'deploy');
assert.equal(entries[0].durationMs, 456);
assert(!JSON.stringify(entries).includes('arguments') && !JSON.stringify(entries).includes('result'), '审计记录不包含参数或返回内容');
const exported = createMcpAuditExport(entries);
assert.equal(exported.schemaVersion, 1);
assert.equal(exported.product, 'CodeGhost');
assert.equal(exported.entries.length, 2);
assert(!JSON.stringify(exported).includes('serverId') && !JSON.stringify(exported).includes('"id"'), '导出不包含本机记录或配置 ID');
assert(!JSON.stringify(exported).includes('arguments') && !JSON.stringify(exported).includes('result'), '导出只包含调用摘要');

const modal = fs.readFileSync(path.resolve(process.cwd(), 'src/components/Modals.tsx'), 'utf8');
const auditSettings = fs.readFileSync(path.resolve(process.cwd(), 'src/components/McpAuditSettings.tsx'), 'utf8');
const skills = fs.readFileSync(path.resolve(process.cwd(), 'src/components/AgentSkillsWorkspace.tsx'), 'utf8');
const native = fs.readFileSync(path.resolve(process.cwd(), 'src-tauri/src/mcp_audit_export.rs'), 'utf8');
const commands = fs.readFileSync(path.resolve(process.cwd(), 'src-tauri/src/lib.rs'), 'utf8');
assert(auditSettings.includes('exportMcpAudit') && auditSettings.includes('导出 MCP 审计') && skills.includes('<McpAuditSettings'), '技能仓库的 MCP 分类提供原有审计导出');
assert(!modal.includes("settingsTab === 'mcp'"), 'MCP 不再有独立开发者页面');
assert(commands.includes('mcp_audit_export::export_mcp_audit'), '原生 MCP 审计导出命令已注册');
assert(native.includes('MAX_ENTRIES') && native.includes('MAX_EXPORT_BYTES') && native.includes('deny_unknown_fields'), '原生端限制记录数、文件大小和字段集合');
assert(native.includes('path.is_absolute()') && native.includes('eq_ignore_ascii_case("json")'), '原生端只允许绝对 JSON 路径');

for (let index = 0; index < 110; index += 1) {
  recordMcpAuditEntry({ serverId: 'bounded', serverName: '限量', toolName: `tool-${index}`, durationMs: index, outcome: 'failed', detail: '调用失败' });
}
assert.equal(listMcpAuditEntries().length, 100, '审计记录严格限制为最近 100 条');
clearMcpAuditEntries();
assert.equal(listMcpAuditEntries().length, 0, '审计记录可由用户清空');

console.log('MCP 调用审计测试通过');
