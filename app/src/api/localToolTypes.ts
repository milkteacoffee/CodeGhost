export type CsvDelimiter = 'comma' | 'semicolon' | 'tab';
export type LocalToolRole = 'inputs' | 'expected' | 'holdout' | 'holdoutExpected' | 'destination';
export type FieldKind = 'string' | 'nonNegativeInteger';
export interface LocalToolField { name: string; kind: FieldKind; required: boolean }
export interface LocalToolFilter { field: string; op: 'eq' | 'ne' | 'gt' | 'ge' | 'lt' | 'le'; value: string }
export interface LocalToolContract {
  schemaVersion: 1;
  toolId: string;
  name: string;
  delimiter: CsvDelimiter;
  fields: LocalToolField[];
  output: Array<{ from: string; to: string }>;
  filters: LocalToolFilter[];
  uniqueKey: string[];
  policies: { unknownColumns: 'reject'; invalidRows: 'fail'; duplicateKeys: 'fail'; blankRows: 'reject'; formulaCells: 'reject' };
}
export interface LocalToolSource { path: string; name: string; sha256: string; identity: string; bytes: number }
export interface LocalToolSelection {
  samples: Partial<Record<Exclude<LocalToolRole, 'destination'>, LocalToolSource[]>>;
  destination: { path: string; identity: string } | null;
}
export interface LocalToolPreviewFile {
  name: string; sha256: string; headers: string[]; rows: string[][];
  totalRows: number; shownRows: number; cellCharacterLimit: number;
}
export interface LocalToolPreview { inputs: LocalToolPreviewFile[]; expected: LocalToolPreviewFile; notice: string }
export interface FrozenLocalTool {
  candidateId: string;
  frozen: { engine: string; contract: LocalToolContract; inputs: LocalToolSource[]; expected: LocalToolSource;
    holdout: LocalToolSource[]; holdoutExpected: LocalToolSource; destination: { path: string; identity: string };
    allowedOperations: string[]; limits: Record<string, number>; outputEncoding: string };
}
export interface LocalToolArtifact { path: string; sha256: string; bytes: number }
export interface LocalToolVerification {
  passed: boolean;
  counts: { processed: number; accepted: number; rejected: number; skipped: number; issuesTotal: number;
    issues: Array<{ file: number; row: number; rule: string; message: string }>; rules: Record<string, number> };
  differenceCount: number;
  differences: Array<{ row: number; column: number; expected: string | null; actual: string | null }>;
  uncovered: string[];
  outputSha256: string | null;
}
export interface LocalToolTrial {
  candidateId: string; verificationId: string; training: LocalToolVerification; holdout: LocalToolVerification;
  passed: boolean; artifacts: LocalToolArtifact[];
}
export interface LocalToolActivation {
  toolId: string; version: number; candidateId: string; verificationId: string;
  manifestPath: string; artifacts: LocalToolArtifact[];
}
export interface LocalToolProposalRequest {
  providerId: string; model: string; messages: Array<{ role: 'system' | 'user'; content: string }>;
}

export function initialLocalToolContract(headers = ['sku', 'warehouse', 'quantity']): LocalToolContract {
  return { schemaVersion: 1, toolId: 'my-local-tool', name: '我的 CSV 小工具', delimiter: 'comma',
    fields: headers.map(name => ({ name, kind: 'string', required: true })),
    output: headers.map(name => ({ from: name, to: name })), filters: [], uniqueKey: [],
    policies: { unknownColumns: 'reject', invalidRows: 'fail', duplicateKeys: 'fail', blankRows: 'reject', formulaCells: 'reject' } };
}

export function describeLocalTool(contract: LocalToolContract): string[] {
  const ops = { eq: '等于', ne: '不等于', gt: '大于', ge: '大于等于', lt: '小于', le: '小于等于' };
  return [
    '按显示的输入文件顺序追加；列名及顺序必须完全一致。',
    ...contract.fields.map(field => field.name + '：' + (field.kind === 'string' ? '原样文本（保留前导零）' : '非负十进制整数（0 有效，不转换原值）') + (field.required ? '，必填' : '，可空')),
    ...contract.filters.map((filter, index) => '过滤 ' + (index + 1) + '：只保留 ' + filter.field + ' ' + ops[filter.op] + ' ' + JSON.stringify(filter.value)),
    '选择/映射：' + contract.output.map(item => item.from + ' → ' + item.to).join('；'),
    contract.uniqueKey.length ? '重复检查：' + contract.uniqueKey.join(' + ') + '，空键或任意重复均整批失败（包括被过滤的记录）。' : '未启用重复检查；不会自行去重。',
    '先校验必填、类型、公式和重复键，再依次过滤；数字空值不匹配任何过滤条件。',
    '缺列、增列、错序、空白记录、异常记录整批失败；过滤丢弃条数单独列出，不猜值、不静默删记录。',
    '公式策略：拒绝 =、+、-、@ 风险前缀（含前导空白）及制表/换行开头，不转义或改写合法标识；不适合带负号标识的数据。',
    '输出 UTF-8 BOM + CRLF，沿用选定分隔符；原文件只读，只创建新文件。',
  ];
}
