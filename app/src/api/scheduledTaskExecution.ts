import type { Session } from '../data/types';
import type { ScheduledRun, ScheduledTask } from './scheduledTaskTypes';
import type { ScheduledExecutionResult } from './scheduledTaskScheduler';
import { executeHeadless } from './headless';
import { getApiKey } from './keyring';
import { getConfiguredModels, getPricing, getProviderOverride, hasModelAccess } from './providerConfig';
import { providerById } from '../data/providers';
import { generationOnlyModelNotice } from './modelOutput';
import { authorizeWorkspace } from './workspace';
import { getAgentSettings } from './agentSettings';
import { formatProjectInstructions, readProjectInstructions } from './instructions';
import { TaskUsageBudget } from './taskUsageBudget';
import { parseUsageBudget, USAGE_BUDGET_KEY } from './usageBudget';
import { flushPersistentKv, persistentStorage } from './persistentKv';
import { beginExecutionLog } from './executionLog';
import { redactCredentialText } from './credentialRedaction';
import { abortable, createRequestDeadline } from './requestDeadline';

interface ExecutionHost {
  persist: (session: Session) => Promise<void>;
  execute?: typeof executeHeadless;
  credentials?: typeof getApiKey;
  authorize?: typeof authorizeWorkspace;
  instructions?: () => Promise<string>;
}

export async function executeScheduledTask(task: ScheduledTask, run: ScheduledRun, signal: AbortSignal,
  host: ExecutionHost): Promise<ScheduledExecutionResult> {
  const log = beginExecutionLog('task', 'task', { providerId: task.providerId, model: task.model, sessionId: run.sessionId });
  let session: Session = { id: run.sessionId!, title: '定时 · ' + task.name, model: task.model,
    workspacePath: task.workspace, workspaceKind: 'project', createdAt: new Date(run.startedAt).toISOString(),
    startedAt: new Date(run.startedAt).toISOString(), time: '', status: 'run', badge: ['run', '定时执行中'],
    meta: '独立定时任务', chips: [], messages: [], files: [] };
  const save = async (next: Session) => {
    await host.persist(next);
    await flushPersistentKv(['codeghost.sessions']);
    session = next;
  };
  try {
    await save(session);
    signal.throwIfAborted();
    const override = getProviderOverride(task.providerId);
    if (override.enabled === false || !getConfiguredModels(providerById(task.providerId)).includes(task.model)) {
      throw new Error('任务绑定的模型已停用或移除，请编辑任务重新确认');
    }
    if (generationOnlyModelNotice(task.providerId, task.model)) { throw new Error('定时 Agent 任务需要支持文本与工具的模型'); }
    if (!getPricing(task.providerId, task.model)) { throw new Error('请先在设置中配置此模型的单价，以便核对定时任务预算'); }
    const preparation = createRequestDeadline(30_000, signal, new Error('定时任务准备超时，请检查凭据与项目目录后重试'));
    let projectInstructionFiles: Awaited<ReturnType<typeof readProjectInstructions>> = [];
    let apiKey: string, projectInstructions: string, workspace: Awaited<ReturnType<typeof authorizeWorkspace>>;
    try {
      apiKey = await abortable((host.credentials ?? getApiKey)(task.providerId), preparation.signal);
      if (!hasModelAccess(task.providerId, apiKey)) { throw new Error('任务绑定的供应商未连接，请在设置中重新连接'); }
      workspace = await abortable((host.authorize ?? authorizeWorkspace)(task.workspace), preparation.signal);
      if (!host.instructions && getAgentSettings().projectRulesEnabled) {
        projectInstructionFiles = await abortable(readProjectInstructions(workspace.path), preparation.signal);
      }
      projectInstructions = host.instructions ? await abortable(host.instructions(), preparation.signal)
        : formatProjectInstructions(projectInstructionFiles);
      preparation.check();
    } finally { preparation.dispose(); }
    const globalLimit = parseUsageBudget(persistentStorage.getItem(USAGE_BUDGET_KEY)).task;
    const limit = globalLimit === undefined ? task.budget : Math.min(task.budget, globalLimit);
    const result = await (host.execute ?? executeHeadless)({ prompt: task.prompt, workspace: workspace.path,
      outputFormat: 'json', allowWrite: task.allowWrite, model: task.model, maxRounds: 12 }, {
      session, signal, projectInstructions, projectInstructionFiles, sanitizeProviderErrors: true,
      resolveModel: () => ({ providerId: task.providerId, model: task.model, apiKey }),
      taskUsageBudget: new TaskUsageBudget(limit),
      onApprovalRequest: async () => 'reject',
      onTaskBudgetExceeded: async () => false,
      persistSession: next => save({ ...next, status: 'run', badge: ['run', '定时执行中'] }),
    });
    const completedAt = new Date().toISOString();
    await save({ ...session, completedAt, attention: true,
      status: result.success ? 'done' : signal.aborted ? 'pending' : 'err',
      badge: result.success ? ['done', '已结束'] : signal.aborted ? ['pending', '已停止'] : ['err', '未完成'] });
    log.finish(result.success ? 'success' : 'failure', { signal });
    return { success: result.success, summary: result.success ? '执行已结束；请打开结果核对交付与验证。'
      : '本次未完成，任务已暂停；请打开结果查看原因后再启用。',
    stopUnconfirmed: result.payload.failureKind === 'stop_unconfirmed' };
  } catch (error) {
    const message = signal.aborted ? '已请求停止定时任务。' : redactCredentialText(error instanceof Error ? error.message : '任务执行失败');
    log.finish('failure', { error, signal });
    await save({ ...session, status: signal.aborted ? 'pending' : 'err', attention: true,
      completedAt: new Date().toISOString(), badge: ['err', '未完成'],
      messages: [...session.messages, { t: 'text', text: message }] });
    return { success: false, summary: message.slice(0, 600) };
  }
}
