import { LoaderCircle } from 'lucide-react';
import type { ToolFormatRecoveryEvent } from '../api/toolFormatRecovery';

export function ToolFormatRecoveryNotice({ event }: { event?: ToolFormatRecoveryEvent }) {
  if (!event || event.phase !== 'correcting') return null;
  return <p className="tool-format-recovery" role="status" aria-live="polite">
    <LoaderCircle size={13} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
    正在修正工具格式 ({event.attempt}/{event.maxAttempts})…
  </p>;
}
