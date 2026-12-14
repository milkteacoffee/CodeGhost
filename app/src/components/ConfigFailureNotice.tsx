import { isKnownProviderConsoleUrl, type ConfigFailurePresentation } from '../api/configFailurePresentation';
import { Tooltip } from './Tooltip';
import './config-failure-notice.css';

export function ConfigFailureNotice({ failure, onAction, disabled = false }: {
  failure: ConfigFailurePresentation; onAction: () => void; disabled?: boolean;
}) {
  const consoleUrl = failure.action === 'console' && failure.providerId && failure.consoleUrl
    && isKnownProviderConsoleUrl(failure.providerId, failure.consoleUrl) ? failure.consoleUrl : undefined;
  return <div className="config-failure-notice" role="alert" aria-label="配置测试未通过">
    <p>{failure.summary}</p>
    <Tooltip label={consoleUrl ? failure.label : failure.action === 'console' ? '检查连接信息' : failure.label} description={consoleUrl ? '打开已识别供应商的官方控制台；余额与账单信息以供应商页面为准。' : failure.action === 'none' ? '此页面缺少桌面运行桥接，请在 CodeGhost 桌面客户端中操作；本次没有请求供应商。' : failure.action === 'retry' ? failure.kind === 'upstream' ? '供应商服务器返回错误；稍后可手动重试，重试可能产生少量模型用量。' : '检查网络或等待片刻，点击后重新执行本次测试；可能产生少量模型用量。' : failure.action === 'budget' ? '打开设置，在“用量”中查看自己设置的花费上限。' : '回到对应输入处检查连接信息，不会自动发送请求或保存配置。'}>
      {consoleUrl
        ? <a className="btn" href={consoleUrl} target="_blank" rel="noopener noreferrer">{failure.label}</a>
        : <button type="button" className="btn" disabled={disabled || failure.action === 'none'} onClick={onAction}>{failure.action === 'console' ? '检查连接信息' : failure.label}</button>}
    </Tooltip>
    <details key={`${failure.kind}:${failure.detail}`}><summary>查看详情</summary><pre>{failure.detail}</pre></details>
  </div>;
}
