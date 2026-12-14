import { invoke } from '@tauri-apps/api/core';
import type { LanguageServerConfig } from './agentSettings';
import { findSemanticDefinition, findSemanticReferences, languageServerForPath, type LanguageLocation } from './lsp';

export interface ReferenceQuery {
  symbol: string;
  path?: string;
  line?: number;
  column?: number;
  max_results?: number;
}

export function codeIntelligence(request: Record<string, unknown>, workspacePath?: string): Promise<any> {
  return invoke('code_intelligence', { request, workspacePath });
}

export async function findCodeReferences(query: ReferenceQuery, servers: LanguageServerConfig[], workspacePath?: string) {
  const limit = Math.max(1, Math.min(500, Math.trunc(query.max_results ?? 200)));
  const positioned = typeof query.path === 'string' && Number.isInteger(query.line) && Number(query.line) > 0
    && Number.isInteger(query.column) && Number(query.column) > 0;
  const server = positioned ? languageServerForPath(servers, query.path!) : undefined;
  let fallbackReason = positioned ? '该文件未配置启用的语言服务器' : '未提供精确path/line/column，不能用名称推断语义位置';
  if (server) {
    try {
      const request = { path: query.path!, line: query.line!, column: query.column, workspacePath, includeDeclaration: true, maxResults: 500 };
      const locations = await findSemanticReferences(server, request);
      let definitions: LanguageLocation[] | null = null;
      let definitionNote = '';
      try { definitions = await findSemanticDefinition(server, request); }
      catch (error) { definitionNote = `定义查询失败，is_definition为null：${String(error)}`; }
      return {
        items: locations.slice(0, limit).map(location => ({ ...location, confidence: 'semantic',
          is_definition: definitions === null ? null : definitions.some(definition => definition.relative_path === location.relative_path
            && definition.line === location.line && definition.column === location.column) })),
        confidence: 'semantic', returned: Math.min(locations.length, limit), total: null,
        omitted: Math.max(0, locations.length - limit), more_possible: true,
        note: `语义引用仅限LSP返回的工作区内位置；原生LSP接口最多500项，未提供上游总数，omitted仅计已收到但未展示项；预览最多240字符，未提供原始长度。${definitionNote}`,
      };
    } catch (error) { fallbackReason = `语言服务器失败：${String(error)}`; }
  }
  const result = await codeIntelligence({ operation: 'find_references', symbol: query.symbol, max_results: limit }, workspacePath);
  return { ...result, fallback_reason: fallbackReason };
}
