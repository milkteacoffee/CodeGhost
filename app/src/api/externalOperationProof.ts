import { verificationDigest } from './verificationIdentity';

export interface McpOperationRecoveryRule { id: string; writeTool: string; statusTool: string }
export interface McpOperationProof {
  kind: 'mcp-operation-v1'; serverId: string; ruleId: string; writeTool: string; connectionDigest: string; ruleDigest: string;
  operationId: string; argumentsDigest: string; failureIdentity: string;
}
const name = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(value);
const digest = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

/** MCP 写操作和 Shell 发布共用同一只读回执格式。 */
export function completedOperationStatus(value: unknown, proof: Pick<McpOperationProof, 'operationId' | 'argumentsDigest'>): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const result = value as { isError?: unknown; content?: unknown; structuredContent?: unknown };
  if (result.isError !== undefined && result.isError !== false) return false;
  if (!Array.isArray(result.content) || result.content.length !== 1) return false;
  const block = result.content[0];
  if (block?.type !== 'text' || typeof block.text !== 'string' || block.text.length > 64000) return false;
  const matches = (status: unknown) => !!status && typeof status === 'object' && !Array.isArray(status)
    && 'operation_id' in status && status.operation_id === proof.operationId
    && 'arguments_digest' in status && status.arguments_digest === proof.argumentsDigest
    && 'state' in status && status.state === 'completed';
  try {
    return matches(JSON.parse(block.text)) && (result.structuredContent === undefined || matches(result.structuredContent));
  } catch { return false; }
}

export function parseMcpRecoveryRules(value: unknown): McpOperationRecoveryRule[] {
  if (!Array.isArray(value) || value.length > 16) throw new Error('恢复适配器必须是最多16项的JSON数组');
  const rows = value.map(row => {
    if (!row || !name(row.id) || !name(row.writeTool) || !name(row.statusTool) || row.writeTool === row.statusTool) {
      throw new Error('每项恢复适配器须有准确的id、writeTool和独立的statusTool');
    }
    return { id: row.id, writeTool: row.writeTool, statusTool: row.statusTool };
  });
  if (new Set(rows.map(row => row.id)).size !== rows.length || new Set(rows.map(row => row.writeTool)).size !== rows.length) {
    throw new Error('恢复适配器id及写工具不能重复');
  }
  return rows;
}
export function mcpRecoveryRuleDigest(rule: McpOperationRecoveryRule): string {
  return verificationDigest(JSON.stringify([rule.id, rule.writeTool, rule.statusTool]));
}
export function validMcpOperationProof(value: unknown): value is McpOperationProof {
  if (!value || typeof value !== 'object') return false;
  const proof = value as McpOperationProof;
  return proof.kind === 'mcp-operation-v1' && name(proof.serverId) && name(proof.ruleId) && name(proof.writeTool)
    && [proof.connectionDigest, proof.ruleDigest, proof.argumentsDigest, proof.failureIdentity].every(digest)
    && typeof proof.operationId === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(proof.operationId);
}

/** JSON对象键顺序不改变原参数身份；只持久化摘要，不保存命令或MCP原始参数。 */
export function operationArgumentsDigest(value: unknown): string {
  let nodes = 0;
  const canonical = (item: unknown, depth = 0): unknown => {
    if (++nodes > 10000 || depth > 32) throw new Error('操作参数超过可恢复身份的结构上限');
    return Array.isArray(item) ? item.map(child => canonical(child, depth + 1))
      : item && typeof item === 'object' ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, child]) => [key, canonical(child, depth + 1)])) : item;
  };
  const text = JSON.stringify(canonical(value));
  if (!text || text.length > 64000) throw new Error('操作参数超过可恢复身份的64000字符上限');
  return verificationDigest(text);
}
