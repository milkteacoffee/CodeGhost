import { invoke } from '@tauri-apps/api/core';
import type { IndexStatus } from './indexer';
import { sessionWorkspaceKey } from './sessionWorkspace';

export interface ContextPolicy {
  algorithm: 'keyword' | 'syntax'; deduplicate: boolean; threshold: number; ignoreRules: string;
  sourceEncoding?: string;
}
export interface CodeWorkspaceReport {
  workspacePath: string; index: IndexStatus; policy: ContextPolicy; policyRevision: string;
  frameworks: string[]; vectorAvailable: false; networkRequests: 0;
  results?: { items: Array<{ relative_path: string; line: number; snippet: string; score: number }>; note: string };
}
export type CodeWorkspaceTransport = (workspacePath: string, payload: Record<string, unknown>) => Promise<CodeWorkspaceReport>;

export interface SymbolQueryCacheSummary { hits: number; misses: number; total: number; hitRate: number }

/** 只展示后端报告的进程内精确符号查询缓存；缺失或零查询时不伪造百分比。 */
export function symbolQueryCacheSummary(index?: Pick<IndexStatus, 'symbol_query_cache_hits' | 'symbol_query_cache_misses'>): SymbolQueryCacheSummary | undefined {
  const reportedHits = index?.symbol_query_cache_hits ?? 0;
  const reportedMisses = index?.symbol_query_cache_misses ?? 0;
  const hits = Number.isSafeInteger(reportedHits) && reportedHits >= 0 ? reportedHits : 0;
  const misses = Number.isSafeInteger(reportedMisses) && reportedMisses >= 0 ? reportedMisses : 0;
  const total = hits + misses;
  return total > 0 ? { hits, misses, total, hitRate: hits / total } : undefined;
}

/** 两端只传项目和操作，状态与检索策略均以同一原生核心为准。 */
export const codeWorkspace: CodeWorkspaceTransport = (workspacePath, payload) => invoke('code_workspace', { workspacePath, payload });

export function assertCodeWorkspace(report: CodeWorkspaceReport, workspace: string) {
  if (!report || sessionWorkspaceKey(report.workspacePath) !== sessionWorkspaceKey(workspace)
    || sessionWorkspaceKey(report.index?.workspace_path) !== sessionWorkspaceKey(workspace)) {
    throw new Error('代码智能返回了其他项目的数据，已拒绝显示');
  }
  return report;
}

const LANGUAGE_COLORS: Record<string,string> = { TypeScript:'#3178c6',JavaScript:'#b5a327',Python:'#c6a52b',Rust:'#b76737',
  Go:'#00a0b6',Java:'#a76119',CSS:'#663399',HTML:'#d94824','C++':'#b84686','C#':'#178600',Vue:'#41b883',JSON:'#7e8a96' };

/** 语言占比按实际索引文件数计算；不把文件比例误称为代码行比例。 */
export function languageDistribution(index: IndexStatus) {
  const languages=(index.languages??[]).filter(item=>Number.isSafeInteger(item.files)&&item.files>0);
  const total=languages.reduce((sum,item)=>sum+item.files,0);
  return languages.map(item=>({ ...item, ratio:total?item.files/total:0, color:LANGUAGE_COLORS[item.language]??'#7e8a96' }));
}
