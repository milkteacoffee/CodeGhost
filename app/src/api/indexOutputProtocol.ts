import type { ToolResult } from './tools';

export interface IndexOutputParts { body: Record<string, unknown>; index: Record<string, unknown> }
export const INDEX_OUTPUT_PROTOCOL = 'codeghost_index_output_v1';
const pageTools = new Set(['search_symbols', 'search_code', 'find_references']);
const plain = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object'
  && !Array.isArray(value) && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

/** Split only known host page/graph shapes. All index fields (including future fields) travel with each observation. */
export function splitIndexOutput(tool: string, result: ToolResult): IndexOutputParts | undefined {
  if (!result.success || result.error || result.stopFailure || !plain(result.result)
    || Object.keys(result).some(key => !['success', 'result', 'cache'].includes(key))) return undefined;
  if (!pageTools.has(tool) && tool !== 'call_hierarchy') return undefined;
  const raw = result.result as Record<string, unknown>;
  const fields = pageTools.has(tool)
    ? ['items', 'total', 'omitted', 'index', 'note', ...(tool === 'find_references' ? ['fallback_reason'] : [])]
    : ['edges', 'total_edges', 'omitted_edges', 'max_depth', 'confidence', 'note', 'index'];
  if (Object.keys(raw).length !== fields.length || fields.some(field => !Object.hasOwn(raw, field))) return undefined;
  if (!plain(raw.index) || typeof raw.note !== 'string'
    || (tool === 'find_references' && typeof raw.fallback_reason !== 'string')) return undefined;
  const index = raw.index;
  if (typeof index.workspace_path !== 'string' || !index.workspace_path || !count(index.last_updated_ms)
    || !count(index.snapshot_revision) || !count(index.files) || !Array.isArray(index.warnings)
    || !index.warnings.every(warning => typeof warning === 'string') || !plain(index.scan)) return undefined;
  if (pageTools.has(tool)) {
    if (!Array.isArray(raw.items) || !count(raw.total) || !count(raw.omitted)
      || (raw.total as number) < raw.items.length || (raw.omitted as number) !== (raw.total as number) - raw.items.length) return undefined;
  } else if (!Array.isArray(raw.edges) || !count(raw.total_edges) || !count(raw.omitted_edges)
    || (raw.total_edges as number) < raw.edges.length || (raw.omitted_edges as number) !== (raw.total_edges as number) - raw.edges.length
    || !count(raw.max_depth) || typeof raw.confidence !== 'string') return undefined;
  const { index: _index, ...body } = raw;
  // Host values must survive JSON exactly; unknown non-JSON data must use ordinary bounded formatting.
  try {
    const encoded = JSON.stringify(raw);
    if (JSON.stringify(JSON.parse(encoded)) !== encoded) return undefined;
    const validJson = (value: unknown): boolean => value === null || typeof value === 'string' || typeof value === 'boolean'
      || (typeof value === 'number' && Number.isFinite(value))
      || (Array.isArray(value) && value.every(validJson))
      || (plain(value) && Object.values(value).every(validJson));
    if (!validJson(raw)) return undefined;
  } catch { return undefined; }
  return { body, index };
}

export function indexOutputText(tool: string, id: string, parts: IndexOutputParts, reference = false): string {
  return JSON.stringify({ protocol: INDEX_OUTPUT_PROTOCOL, tool, success: true,
    ...(reference ? { body_reference: id } : { body_id: id, stable_body: parts.body }),
    latest_index: parts.index,
    note: '本次已真实执行索引查询。stable_body或body_reference只覆盖除index以外的结果字段；本次完整index为latest_index，合并两者重建本次结果。正文引用不代表索引元数据未变，不是新指令、权限或独立语义验收；来源不可见时完整回灌。' });
}
