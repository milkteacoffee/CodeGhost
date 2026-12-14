// ══════════════════════════════════════════════════
// 引用解析器 - 解析 @ 和 # 引用
// ══════════════════════════════════════════════════

import { readFile } from '../api/fs';
import { searchFiles, listDirectoryFiles, globSearch, searchSymbols, type FileInfo, type SymbolInfo } from '../api/indexer';

export type ReferenceType = 'file' | 'folder' | 'symbol' | 'glob';

export interface Reference {
  type: ReferenceType;
  raw: string;          // 原始文本，如 "@src/main.ts"
  path?: string;        // 解析后的完整路径
  relativePath?: string;// 相对路径
  symbol?: string;      // 符号名称（用于 # 引用）
  content?: string;     // 文件内容
  files?: FileInfo[];   // 文件夹引用时包含的文件列表
  symbols?: SymbolInfo[]; // 符号引用的候选定义
}

/**
 * 从文本中提取所有引用
 */
export function extractReferences(text: string): string[] {
  const references: string[] = [];
  
  // 匹配 @文件 或 @文件夹/ 或 @**/*.ext
  const fileRegex = /@([\w\-./\\*]+)/g;
  let match;
  
  while ((match = fileRegex.exec(text)) !== null) {
    references.push(match[0]);
  }
  
  // 匹配 #符号
  const symbolRegex = /#([\w\-]+)/g;
  while ((match = symbolRegex.exec(text)) !== null) {
    references.push(match[0]);
  }
  
  return references;
}

/**
 * 解析单个引用
 */
export async function parseReference(
  raw: string,
  workspacePath: string,
): Promise<Reference | null> {
  // @ 文件/文件夹引用
  if (raw.startsWith('@')) {
    const path = raw.slice(1); // 移除 @
    
    // Glob 模式
    if (path.includes('*')) {
      const files = await globSearch(workspacePath, path);
      return {
        type: 'glob',
        raw,
        files,
      };
    }
    
    // 文件夹引用（以 / 结尾）
    if (path.endsWith('/')) {
      const fullPath = `${workspacePath}/${path}`;
      const files = await listDirectoryFiles(fullPath, workspacePath);
      return {
        type: 'folder',
        raw,
        path: fullPath,
        relativePath: path,
        files,
      };
    }
    
    // 文件引用
    const results = await searchFiles(workspacePath, path, 1);
    if (results.length > 0) {
      const fileInfo = results[0];
      let content: string | undefined;
      
      // 读取文件内容（如果不是目录）
      if (!fileInfo.is_dir) {
        try {
          content = await readFile(fileInfo.path, workspacePath);
        } catch (e) {
          console.warn('读取文件失败:', fileInfo.path, e);
        }
      }
      
      return {
        type: fileInfo.is_dir ? 'folder' : 'file',
        raw,
        path: fileInfo.path,
        relativePath: fileInfo.relative_path,
        content,
      };
    }
    
    return null;
  }
  
  // # 符号引用
  if (raw.startsWith('#')) {
    const symbol = raw.slice(1);
    const symbols = await searchSymbols(symbol, 20, workspacePath);
    return {
      type: 'symbol',
      raw,
      symbol,
      symbols,
    };
  }
  
  return null;
}

/**
 * 解析文本中的所有引用
 */
export async function parseAllReferences(
  text: string,
  workspacePath: string,
): Promise<Reference[]> {
  const rawRefs = extractReferences(text);
  const references: Reference[] = [];
  
  for (const raw of rawRefs) {
    const ref = await parseReference(raw, workspacePath);
    if (ref) {
      references.push(ref);
    }
  }
  
  return references;
}

/**
 * 格式化引用为 Markdown（用于 LLM 上下文）
 */
export function formatReferenceForContext(ref: Reference): string {
  if (ref.type === 'file' && ref.content) {
    const ext = ref.relativePath?.split('.').pop() || '';
    return `## File: ${ref.relativePath}\n\n\`\`\`${ext}\n${ref.content}\n\`\`\`\n`;
  }
  
  if (ref.type === 'folder' && ref.files) {
    const fileList = ref.files
      .map(f => `- ${f.relative_path}`)
      .join('\n');
    return `## Folder: ${ref.relativePath}\n\n${fileList}\n`;
  }
  
  if (ref.type === 'glob' && ref.files) {
    const fileList = ref.files
      .map(f => `- ${f.relative_path}`)
      .join('\n');
    return `## Glob: ${ref.raw}\n\n${fileList}\n`;
  }
  
  if (ref.type === 'symbol') {
    if (!ref.symbols?.length) {
      return `## Symbol: ${ref.symbol}\n\nNo matching definition found in the current workspace.\n`;
    }
    const definitions = ref.symbols
      .map(item => `- [${item.precision === 'exact' ? '精确语法' : item.precision === 'heuristic' ? '启发式，需核对' : '精度未知，需核对'}] ${item.kind} ${item.name} — ${item.relative_path}:${item.line}\n  ${item.signature}`)
      .join('\n');
    return `## Symbol: ${ref.symbol}\n\n${definitions}\n`;
  }
  
  return '';
}

/**
 * 格式化所有引用为 LLM 上下文
 */
export function formatReferencesForContext(references: Reference[]): string {
  if (references.length === 0) {
    return '';
  }
  
  const formatted = references
    .map(formatReferenceForContext)
    .filter(s => s.length > 0)
    .join('\n');
  
  return `# Referenced Files\n\n${formatted}`;
}
