const HISTORY_TOOLS = new Set(['search_history', 'read_history', 'list_project_facts', 'propose_project_fact']);
export const EPHEMERAL_HISTORY_NOTICE = '当前Node兼容CLI使用一次性内存会话，不加载桌面历史与已确认项目事实；需要持久记忆时请使用CodeGhost原生CLI或桌面入口。';

/** 只有一次性兼容宿主明确声明限制；桌面与原生QuickJS默认必须读取真实事实，失败仍阻断。 */
export function supportsPersistentHistory(): boolean {
  return typeof window === 'undefined' || window.__CODEGHOST_EPHEMERAL_HISTORY__ !== true;
}
export function availableHistoryTool(name: string): boolean {
  return supportsPersistentHistory() || !HISTORY_TOOLS.has(name);
}
declare global { interface Window { __CODEGHOST_EPHEMERAL_HISTORY__?: boolean } }
