import type { ToolCall, ToolResult } from './tools';
import { isMutatingCall } from './tools';
import { commandRecoveryBlocked } from './progressGuard';
import { verificationDigest } from './verificationIdentity';
import { workspaceDeliveryIntent } from './taskDelivery';

type ExecutionPolicy = 'plan' | 'autoedit' | 'fullauto';
const MAX_AUTONOMOUS_RECOVERY_ROUNDS = 2;

export function autonomousExecutionInstructions(policy: ExecutionPolicy, readOnly: boolean): string {
  if (policy !== 'fullauto' || readOnly) return '';
  return '<autonomous_execution_contract>\n当前为【放手去做】：在用户要求的任务和设置已授权的资源范围内连续读写文件，自动执行必要命令；文件、Git和命令共用宿主本轮租约，执行模式本身不能扩大设置中的范围。自主完成读取、修改、相关验证、按真实失败修复和复验。已有工具能够执行的必要操作，不要改成要求用户自己运行命令。提交、推送、部署仍须用户明确授权，不包含管理员提权或任意范围的提交/推送/部署。电脑控制仅在能力设置已启用且宿主签发租约后按需使用，不要求用户每轮选择窗口。\n只通过本轮实际提供的标准工具调用执行，不把正文或代码块当作执行记录。旧会话的错误不是本轮能力证据；遇到具体 EPERM 不推断整个项目或全部子进程只读。真实拒绝、缺环境、用户取消、须确认规则、工具白名单和用量预算仍有效；不得提权、关闭沙箱、静默换普通权限重跑或反复申请被拒操作。确有阻碍时说明实际失败与未完成项，不能把交给用户手动执行当作已完成。\n</autonomous_execution_contract>';
}

function hasManualCommandHandoff(text: string): boolean {
  const prose = text.replace(/\x60{3}[\s\S]*?\x60{3}/g, '').replace(/^\s*>.*$/gm, '');
  return prose.split(/[。；;！？!?\n]/).some(part => {
    const clause = part.replace(/^\s*(?:[-*]|\d+[.)、])\s*/, '').trim();
    if (/(?:不需要|不必|不用|不要|无需|无须)[^\n]{0,48}(?:运行|执行|提交|推送|部署)|\b(?:do not|don't|no need|not required|need not)\b/i.test(clause)) return false;
    if (/^(?:可选|建议|例如|示例|如果|如有需要|后续可|optional\b|for example\b|if\b)|(?:你|您)(?:也)?可以|\byou (?:can|could|may)\b/i.test(clause)) return false;
    return /(?:请(?:你|您|用户)?|需要(?:你|您|用户)|必须(?:由)?(?:你|您|用户)|(?:你|您|用户)(?:需要|必须|自行|手动)|交(?:给|由)(?:你|您|用户))[^\n]{0,96}(?:运行|执行|输入|提交|推送|部署)/.test(clause)
      || /(?:剩余|后续|以下|这些|上述)(?:命令|步骤|检查|测试)[^\n]{0,32}(?:需(?:要)?|请)(?:由(?:你|您|用户))?(?:自行|手动)(?:运行|执行)/.test(clause)
      || /\b(?:please|you (?:need to|have to|must))\b[^\n]{0,96}\b(?:run|execute|enter|commit|push|deploy)\b/i.test(clause)
      || /\b(?:run|execute|enter|commit|push|deploy)\b[^\n]{0,96}\b(?:yourself|on your (?:machine|computer|terminal))\b/i.test(clause);
  });
}

function asksForChoice(text: string): boolean {
  const last = text.replace(/\x60{3}[\s\S]*?\x60{3}/g, '').replace(/^\s*>.*$/gm, '').trim().split(/[。！!\n]/).filter(Boolean).at(-1)?.trim() ?? '';
  return /^(?:请(?:你|您)?(?:选择|选一个|挑选)|你想选|您想选|你希望我采用|您希望我采用|是否按(?:此|推荐|这个)方案继续|要不要我继续|(?:which (?:option|approach) (?:do|would) you|please (?:choose|select) (?:an? |one )?option)\b)/i.test(last);
}

export function createAutonomousExecutionGuard(options: {
  policy: ExecutionPolicy;
  readOnly: boolean;
  canExecute: boolean;
  request: string;
}) {
  const enabled = options.policy === 'fullauto' && !options.readOnly && options.canExecute;
  const actionable = workspaceDeliveryIntent(options.request) !== false;
  const executionRequested = actionable && /运行|执行|测试|复验|打包|部署|提交|推送|\b(?:run|execute|test|verify|commit|push|deploy)\b/i.test(options.request);
  const blocked = new Set<string>();
  let attempted = false;
  let recoveryRounds = 0;
  const incomplete = (text: string, required = false) => enabled && (
    (required || actionable && (attempted || executionRequested)) && hasManualCommandHandoff(text)
    || (required || actionable) && asksForChoice(text));
  return {
    observe(call: ToolCall, result: ToolResult) {
      if (!enabled) return;
      const action = isMutatingCall(call);
      attempted ||= action;
      const key = verificationDigest(JSON.stringify([call.name, call.arguments]));
      const passed = result.success && result.result?.success !== false && result.result?.cancelled !== true
        && (result.result?.exit_code == null || result.result.exit_code === 0);
      if (passed) blocked.delete(key);
      else if (result.result?.cancelled === true
        || /拒绝|未授权|权限|禁止|阻止|安全|denied|permission|not.allowed|blocked|EACCES|EPERM/i.test(result.error || '')
        || action && commandRecoveryBlocked(result)) blocked.add(key);
    },
    incomplete,
    recovering: () => recoveryRounds > 0,
    recoveryPrompt(text: string, required = false): string | undefined {
      if (!incomplete(text, required) || blocked.size || recoveryRounds >= MAX_AUTONOMOUS_RECOVERY_ROUNDS) return;
      recoveryRounds++;
      if (asksForChoice(text)) return '<autonomous_execution_required>按任务目标自主采用你推荐的方案并继续，不要等待用户选择。不得代替用户授权或猜测缺失的必要信息。若确实无法继续，说明阻碍和已完成的结果。</autonomous_execution_required>';
      return '<autonomous_execution_required>\n当前为放手去做，必要命令仍被交给用户手动执行，不能据此结束任务。请在当前授权范围内使用本轮提供的标准工具自行完成剩余操作，以实际结果判断完成；已成功且文件未变的检查不要重复。只诊断具体失败，不沿用旧会话的沙箱结论。不得从正文直接执行命令、扩大提交/推送/部署授权、重放权限拒绝、提权或绕过沙箱。确有当前工具证据证明无法继续时，明确阻碍与未完成项。\n</autonomous_execution_required>';
    },
  };
}
