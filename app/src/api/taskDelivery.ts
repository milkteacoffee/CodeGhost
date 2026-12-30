import type { ToolCall, ToolResult } from './tools';
import type { VerificationRecord } from '../data/types';
import { isOriginalTaskFollowup, SUMMARY_CONTINUE_PROMPT } from './taskFollowupPrompts';
import { inspectCommandObservation } from './commandVerificationEvidence';

export interface WorkspaceDelivery {
  required: boolean;
  /** 成功工具报告的文件变更路径，不代表内容正确或独立验收通过。 */
  changedPaths: string[];
  /** 仅保存本机写工具首次观察为不存在的路径，跨轮保留新建后删除的判定。 */
  createdPaths?: string[];
  /** 新修改要求的独立交付记录；空记录不能借用原成果完成，可跨轮补交。 */
  revision?: { changedPaths: string[]; createdPaths?: string[] };
}

function requestText(request: string): string {
  return request.replace(/```[\s\S]*?```/g, '').replace(/^\s*>.*$/gm, '').trim();
}

function responseOnly(text: string): boolean {
  if (isOriginalTaskFollowup(text)) return false;
  const globalReadOnly = /(?:不(?:要|用|需要)?|无需)(?:实际)?(?:写入|保存|写|落盘)(?:任何)?(?:文件)?(?:[，,。；;！!\s]|$)|(?:不(?:要|用|需要)?|无需)(?:修改|改动)(?:任何)?(?:文件|项目|工作区)(?:[，,。；;！!\s]|$)|\b(?:do not (?:write|save|modify) (?:any )?files|without (?:writing|saving|modifying) files)\b/i;
  const restriction = globalReadOnly.exec(text);
  const clauses = requestClauses(text);
  const replyOnly = /只(?:需|需要|要)?(?:给|提供|输出|回复)?(?:我)?(?:代码(?!库)|示例|思路|说明|解释|方案)|只(?:给出|提供|回复|输出)(?:我)?(?:诊断(?:结论)?|结论|分析结果)|只(?:做|补充|生成|提供)(?:最终)?(?:说明|总结)(?!(?:文档|文件|工具|网页|模块|组件))|\bexample only\b/i;
  const requestsChanges = (parts: string[]) => parts.some(clause => !replyOnly.test(clause) && !negatedAction.test(clause) && action.test(clause));
  if (restriction) return !requestsChanges(requestClauses(text.slice(restriction.index + restriction[0].length)));
  return clauses.some(clause => replyOnly.test(clause))
    && !requestsChanges(clauses);
}

const action = /(?:编写|实现|开发|创建|新建|修改|改成|改为|改(?:大|小|宽|窄|高|矮|亮|暗|粗|细)|修复|重构|优化|调整|完善|补齐|接入|添加|新增|删除|生成|制作|写(?:一)?(?:个|份|篇|段)|写(?:设计|代码|文档|方案)|做(?:一)?(?:个|份|款|套)?[^，。；！？\n]{0,24}(?:网页|网站|页面|主页|游戏|工具|应用|程序|软件|脚本|项目|产品|文档|设计|原型|代码|算法|函数|组件|模块|清单)|增加|写入|保存|落盘)|\b(?:implement|develop|build|create|write|fix|refactor|optimize|update|change|edit|add|remove|generate|save)\b/i;
const negatedAction = /^(?:(?:请|也|但|但是|只|仅)\s*)*(?:不(?:要|用|需要)?|无需)(?:再|实际)?\s*(?:编写|实现|开发|创建|新建|修改|改动|修复|重构|优化|调整|完善|添加|新增|删除|生成|制作|写|保存|落盘|调用|执行)|^(?:please\s+)?(?:do not|don't|never|without)\b/i;

function requestClauses(text: string): string[] {
  return text.split(/[，,。；;！？!\n]|然后|并且|接着|再(?=\s*(?:请|帮我)?\s*(?:修复|修改|创建|保存|实现|编写|开发))|\b(?:then|and|but)\b/i)
    .map(clause => clause.trim()).filter(Boolean);
}

/** 只识别明确的制作/修改请求；不从模型正文推断交付意图或授权。 */
export function workspaceDeliveryIntent(request: string): boolean | undefined {
  const text = requestText(request);
  const fileTarget = /(?:写入|保存|落盘|文件|项目|工作区|仓库|代码库)|\b(?:file|project|workspace|repository|save)\b/i.test(text);
  if (text === SUMMARY_CONTINUE_PROMPT || responseOnly(text)) return false;
  if (!fileTarget && /(?:示例|示范)|\b(?:example|sample)\b/i.test(text)) return false;
  const question = /^(?:(?:请|帮我|麻烦|能否|能帮我|可以)\s*)*(?:解释|讲解|介绍|分析|评估|审查|查看|阅读|读取|检查|梳理|讨论|比较|为什么|如何|怎么|怎样|如果|假如|要是)|^(?:please\s+)?(?:(?:can|could|would) you\s+)?(?:explain|review|read|inspect|analy[sz]e|compare|what|why|how)\b/i;
  const explanation = /^(?:(?:请|帮我|麻烦)\s*)*做(?:一)?(?:个|份)?(?:简单|简短|详细|快速)?(?:比喻|类比|比较|对比|解释|说明|总结|分析|评估|审查|讨论|介绍|回答)(?!(?:工具|应用|程序|软件|脚本|页面|网页|模块|组件|文档))/;
  const questionSuffix = /^[^，。；！？\n]*(?:的步骤是什么|有什么影响|会怎么(?:运行|工作|执行)|是什么意思)[？?]?$/;
  const followupAction = new RegExp(`(?:然后|并且|并|再|接着|同时|[，,。；;！？!\\n]|\\bthen\\b|\\band\\b)\\s*(?:请|帮我|直接|实际|动手)*\\s*(?:${action.source})`, 'i');
  // 调研对象本身可能包含“生成报告”“代码优化”等动作词。只有另行要求制作时才期待文件。
  const research = /^(?:(?:请|你|帮我|先|继续|去|只|仅|做个|做一下)\s*)*(?:调研|调查|查找|研究|搜索)|^(?:please\s+)?(?:research|investigate|look into)\b/i;
  if (research.test(text) && !followupAction.test(text) && !/(?:写入|保存到|落盘|输出到)/.test(text)) {
    const next = text.split(/(?:调研后|调查后|研究后|查找后|之后|然后|接着|并且|同时|\bthen\b)/i).slice(1);
    if (!next.some(clause => !negatedAction.test(clause.trim()) && action.test(clause))) return false;
  }
  if ((question.test(text) || explanation.test(text) || questionSuffix.test(text)) && !followupAction.test(text)) return false;
  return requestClauses(text).some(clause => !negatedAction.test(clause) && action.test(clause)) ? true : undefined;
}

export function requiresWorkspaceDelivery(request: string): boolean {
  return workspaceDeliveryIntent(request) === true;
}

/** 补充问题不撤销原交付要求；明确改为只回复时才解除文件交付门。 */
export function updateDeliveryRequirement(required: boolean, request: string): boolean {
  if (responseOnly(requestText(request))) return false;
  return required || requiresWorkspaceDelivery(request);
}

const FILE_TOOLS = new Set(['write_file', 'write_binary_file', 'replace_text']);
const GENERATION_TOOLS = new Set(['generate_image', 'generate_audio', 'generate_video', 'generate_asset_batch']);

interface DeliveryTracker {
  requireChanges(request: string): void;
  observe(call: ToolCall, result: ToolResult): void;
  snapshot(required: boolean): WorkspaceDelivery;
}

/** 只采集已执行的文件记录；建空目录、Git 提交和声明的子任务范围不算交付。 */
export function createDeliveryTracker(seed?: WorkspaceDelivery, request?: string): DeliveryTracker {
  const paths = new Set(seed?.changedPaths ?? []);
  let revision: DeliveryTracker | undefined = seed?.revision
    ? createDeliveryTracker({ required: true, ...seed.revision }) : undefined;
  const requireChanges = (text: string) => {
    if (responseOnly(requestText(text))) revision = undefined;
    else if (paths.size && !isOriginalTaskFollowup(text) && requiresWorkspaceDelivery(text)) {
      revision = createDeliveryTracker();
    }
  };
  if (request !== undefined) requireChanges(request);
  const created = new Set(seed?.createdPaths?.filter(path => paths.has(path)) ?? []);
  const normalize = (path: unknown) => typeof path === 'string' ? path.trim().replace(/\\/g, '/') : '';
  const add = (path: unknown) => {
    const value = normalize(path);
    if (value && value !== '.' && value !== '..' && !value.endsWith('/')) paths.add(value);
  };
  return {
    requireChanges,
    observe(call: ToolCall, result: ToolResult) {
      revision?.observe(call, result);
      const report = result.result;
      if (!result.success || report?.success === false || report?.cancelled || report?.incomplete) return;
      const path = call.arguments.path ?? call.arguments.file_path;
      if (FILE_TOOLS.has(call.name)) {
        if (result.changed !== true) return;
        if (call.name === 'replace_text' && typeof report === 'string' && /^Replaced 0 occurrence\(s\)/.test(report)) return;
        const value = normalize(path);
        if (!paths.has(value) && result.fileChange?.existedBefore === false && normalize(result.fileChange.path) === value) created.add(value);
        add(path);
      } else if (call.name === 'delete_file') {
        // 只有本机明确观察为新建的目标，写后删除才抵消交付证据。
        if (created.delete(normalize(path))) paths.delete(normalize(path));
        else add(path);
      } else if (call.name === 'git_discard_file') {
        paths.delete(normalize(path));
        created.delete(normalize(path));
      } else if (call.name === 'exec_command' && report?.exit_code === 0) {
        const observation = inspectCommandObservation(report.workspace_changes);
        if (observation.status === 'changed') observation.changes!.paths.forEach(add);
      } else if (['batch_replace', 'rename_symbol'].includes(call.name) && report?.status === 'committed') {
        if (Array.isArray(report.changed)) report.changed.forEach(add);
      } else if (call.name === 'dispatch_subagents' && Array.isArray(report?.tasks)) {
        for (const task of report.tasks) {
          if (task.status === 'completed' && Array.isArray(task.delivery?.changedPaths)) task.delivery.changedPaths.forEach(add);
        }
      } else if (GENERATION_TOOLS.has(call.name) && Array.isArray(report?.succeeded)) {
        report.succeeded.forEach((artifact: { path?: string }) => add(artifact.path));
      }
    },
    snapshot: (required: boolean): WorkspaceDelivery => {
      const current = revision?.snapshot(true);
      return { required, changedPaths: [...paths], ...(created.size ? { createdPaths: [...created] } : {}),
        ...(current ? { revision: { changedPaths: current.changedPaths, ...(current.createdPaths ? { createdPaths: current.createdPaths } : {}) } } : {}) };
    },
  };
}

export function needsWorkspaceDelivery(delivery?: WorkspaceDelivery): boolean {
  return delivery?.required === true && (!delivery.changedPaths.length || delivery.revision?.changedPaths.length === 0);
}

export function deliverySummary(delivery?: WorkspaceDelivery, verification?: Pick<VerificationRecord, 'status'>): string {
  if (!delivery) return '最终结果';
  if (needsWorkspaceDelivery(delivery) && delivery.changedPaths.length) return `${delivery.changedPaths.length} 项原文件变更 · 本次修改尚未交付`;
  if (!delivery.changedPaths.length) return delivery.required ? '尚未交付 · 本轮未确认文件变更' : '最终结果';
  const status = verification?.status === 'passed' ? '验证通过' : verification?.status === 'failed' ? '验证失败' : '待验证';
  return `${delivery.changedPaths.length} 项文件变更 · ${status}`;
}

export const DELIVERY_NOT_PRODUCED = '尚未交付：尚未取得满足当前要求的文件变更记录。下方回复不能替代项目产物；请检查执行过程后继续任务。';
