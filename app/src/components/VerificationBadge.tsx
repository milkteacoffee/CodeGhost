import { ShieldAlert, ShieldCheck, ShieldQuestion } from 'lucide-react';
import './reliability-status.css';

export type VerificationBadgeStatus = 'valid' | 'stale' | 'checking' | 'unknown';

/** Only a trusted execution receipt and matching workspace snapshot may render valid. */
export function VerificationBadge({ version, status, reason }: {
  version?: string; status: VerificationBadgeStatus; reason?: string;
}) {
  const Icon = status === 'valid' ? ShieldCheck : status === 'stale' ? ShieldAlert : ShieldQuestion;
  const label = status === 'valid' ? '已验证' : status === 'stale' ? '验证已过期 (文件已变更)'
    : status === 'checking' ? '正在核对验证版本' : '验证版本待核对';
  return <span className={`verification-badge is-${status}`} role="status"
    title={reason || '只证明对应检查在记录的代码状态下通过，不代表全部业务正确。'}>
    <Icon size={13} aria-hidden="true" /><span>{label}</span>
    {version && status === 'valid' && <><span aria-hidden="true">@</span><code>{version}</code></>}
  </span>;
}
