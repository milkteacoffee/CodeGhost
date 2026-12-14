import { readPersistentItem } from './persistentKv';
import { listConfiguredProviders } from './keyring';
import { runAgent } from './agent';
import { runIndependentReview, formatReviewReport } from './reviewAgent';
import { executionFailureExitCode } from './executionFailure';
import { getLocaleEnhancementConfig } from './localeEnhancementStore';

/** 共享审查执行器与只读约束；CLI 不另建 Agent 循环。 */
export async function cliReview(workspacePath: string, staged: boolean) {
  const raw = await readPersistentItem('codeghost.prefs.v1');
  const prefs = JSON.parse(raw ?? '{}');
  if (!prefs || typeof prefs !== 'object' || Array.isArray(prefs)) throw new Error('模型偏好格式无效');
  const providerId = typeof prefs.providerId === 'string' ? prefs.providerId.trim() : '';
  const model = typeof prefs.model === 'string' ? prefs.model.trim() : '';
  if (!providerId || !model || !(await listConfiguredProviders([providerId])).includes(providerId)) {
    return { success: false, exitCode: 3, error: '审查缺少供应商、模型或凭据配置' };
  }
  let failure: number | undefined;
  const result = await runIndependentReview(workspacePath, {
    staged,
    parent: { providerId, model, workspacePath, useSelectedModel: true, maxIterations: 8,
      allowedTools: ['read_file', 'list_directory', 'search_content'], readOnlySubAgent: true },
    executor: async (instruction, options) => {
      // 子任务档位仍负责收紧权限/轮次，但独立 CLI 审查以当前手动选模为准。
      // 不沿用可能属于被覆盖供应商的凭据，交由共享传输按选定供应商读取。
      try { return await runAgent(instruction, { ...options, providerId, model, apiKey: undefined, useSelectedModel: true, localeEnhancement: getLocaleEnhancementConfig() }); }
      catch (error) { failure = executionFailureExitCode(error); throw new Error('模型审查执行失败，未输出上游错误正文'); }
    },
  });
  const exitCode = failure ?? (result.report.incomplete ? 1 : 0);
  return { success: exitCode === 0, exitCode, staged, report: result.report,
    usage: result.usage, text: formatReviewReport(result.report),
    note: '审查完成不代表代码无问题或验收通过；请检查 findings 与 incomplete。' };
}
