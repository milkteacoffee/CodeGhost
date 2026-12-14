import type { ActivityEntry } from '../api/agentActivity';

/** 操作大类，用于把连续同类操作合并成一个批次组。 */
export type ToolCategory = 'read' | 'edit' | 'run' | 'search' | 'git' | 'process' | 'other';

/** 批次组标题用的中文动作名，单数形式由 entry.label 自己提供。 */
const CATEGORY_LABELS: Record<ToolCategory, string> = {
  read: '读取文件',
  edit: '编辑文件',
  run: '运行命令',
  search: '搜索',
  git: 'Git 操作',
  process: '进程操作',
  other: '操作',
};

const CATEGORY_BY_TOOL: Record<string, ToolCategory> = {
  search_knowledge: 'search', read_knowledge: 'read', write_knowledge: 'edit',
  read_skill: 'read',
  read_file: 'read', read_files: 'read', list_dir: 'read', list_project_files: 'read', get_runtime_environment: 'read', discover_project_checks: 'read',
  write_file: 'edit', replace_text: 'edit', delete_file: 'edit', create_dir: 'edit',
  exec_command: 'run',
  search_content: 'search', search_files: 'search', glob_search: 'search', search_symbols: 'search', find_references: 'search',
  search_code: 'search', project_overview: 'search', call_hierarchy: 'search',
  git_status: 'git', git_diff: 'git',
  start_process: 'process', process_status: 'process', process_write_stdin: 'process', stop_process: 'process', resize_process: 'process',
};

export function toolCategory(entry: ActivityEntry): ToolCategory {
  return (entry.tool && CATEGORY_BY_TOOL[entry.tool]) || 'other';
}

export function categoryLabel(category: ToolCategory): string {
  return CATEGORY_LABELS[category] || CATEGORY_LABELS.other;
}

const CATEGORY_ICONS: Record<ToolCategory, string> = { read: 'i-doc', edit: 'i-edit', run: 'i-terminal', search: 'i-search', git: 'i-branch', process: 'i-zap', other: 'i-more' };

export function categoryIcon(category: ToolCategory): string {
  return CATEGORY_ICONS[category] || CATEGORY_ICONS.other;
}

export interface ToolBatch {
  kind: 'batch';
  /** 稳定 key：取组内第一条的 id，不随渲染顺序变化。 */
  key: number;
  category: ToolCategory;
  entries: ActivityEntry[];
  failed: number;
  blocked: number;
  running: number;
  /** 仅执行中默认展开；结束后的失败与未执行数量保留在组头。 */
  defaultOpen: boolean;
}

export interface ToolSingle {
  kind: 'single';
  key: number;
  entry: ActivityEntry;
}

export type ToolGroup = ToolBatch | ToolSingle;

const FAILED_STATUSES: ReadonlyArray<ActivityEntry['status']> = ['failed', 'interrupted'];

/**
 * 把连续同类工具操作折叠为批次组，其余记录保持单行。
 * 只做展示分组：不修改、不重排、不丢弃任何 entry。
 */
export function groupToolEntries(entries: ActivityEntry[]): ToolGroup[] {
  const groups: ToolGroup[] = [];
  let run: ActivityEntry[] = [];
  let runCategory: ToolCategory | null = null;

  const flush = () => {
    if (run.length === 0) return;
    if (run.length === 1) {
      groups.push({ kind: 'single', key: run[0].id, entry: run[0] });
    } else {
      const failed = run.filter(entry => FAILED_STATUSES.includes(entry.status)).length;
      const blocked = run.filter(entry => entry.status === 'blocked').length;
      const running = run.filter(entry => entry.status === 'running' || entry.status === 'pending').length;
      groups.push({
        kind: 'batch',
        key: run[0].id,
        category: runCategory || 'other',
        entries: run,
        failed,
        blocked,
        running,
        defaultOpen: running > 0,
      });
    }
    run = [];
    runCategory = null;
  };

  for (const entry of entries) {
    // 只有真实工具调用参与合批；阶段、Hook 和子任务各自独立展示。
    if (entry.kind !== 'tool') {
      flush();
      groups.push({ kind: 'single', key: entry.id, entry });
      continue;
    }
    const category = toolCategory(entry);
    if (runCategory !== null && category !== runCategory) flush();
    runCategory = category;
    run.push(entry);
  }
  flush();
  return groups;
}

/** 批次组标题右侧的聚合结论；没有失败时返回成功计数。 */
export function batchSummary(batch: ToolBatch): string {
  const parts: string[] = [];
  if (batch.failed > 0) parts.push(`${batch.failed} 失败`);
  if (batch.blocked > 0) parts.push(`${batch.blocked} 未执行`);
  if (batch.running > 0) parts.push(`${batch.running} 进行中`);
  if (!parts.length) parts.push(`${batch.entries.length} 已结束`);
  return parts.join(' · ');
}
