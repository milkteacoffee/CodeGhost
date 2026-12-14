import type { VerificationRecord } from '../data/types';

/** 区分真实检查失败、平台回执异常和文件观察不足，不改变底层验证结论。 */
export function verificationProblem(verification: VerificationRecord): { title: string; description: string } {
  if (verification.status === 'failed') {
    if (verification.exitCode === 0 && !verification.diagnosticCount && !verification.testFailureCount) return {
      title: '检查结果未完整返回', description: '命令退出码为 0，但输出或执行回执未完整收集，尚不能确认验证通过；请查看检查详情。',
    };
    return { title: '项目检查未通过', description: '检查命令返回失败或检测到诊断错误；请查看退出码和失败摘要，修复后重跑相同检查。' };
  }
  if (verification.failureKind === 'environment') return {
    title: '检查环境待恢复', description: '验证程序尚未成功启动；先检查命令、工作目录与已安装工具，这不代表项目代码测试失败。',
  };
  const observationMissing = verification.diagnosticPreview?.some(text => /工作区变化观察|工作区文件检测|扫描原因/.test(text));
  return observationMissing ? {
    title: '文件检测未完成，验证待确认', description: '执行结果与当前文件的对应关系尚未确认；请查看扫描限制或监听原因，不能将此状态当作项目测试失败或验证通过。',
  } : { title: '当前文件待验证', description: '当前文件还没有有效的检查通过证据；修改后的代码需要重新执行相关检查。' };
}
