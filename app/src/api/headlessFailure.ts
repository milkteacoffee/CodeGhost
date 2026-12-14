import { presentFailure, providerTransportFailureCode } from './failurePresentation';

export function headlessFailureMessage(message: string, exitCode: number): string {
  if (exitCode !== 4) return message;
  const presentation = presentFailure(message);
  const status = message.match(/^API_(\d{3})(?::|$)/)?.[1];
  return [status ? 'API_' + status : providerTransportFailureCode(message) ?? 'PROVIDER_FAILURE', presentation.summary,
    '上游错误正文已省略；请按错误分类核对本地模型配置，导出日志只记录固定错误分类。'].join('：');
}
