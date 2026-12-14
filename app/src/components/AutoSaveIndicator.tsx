import { Check, Clock3, Loader2, AlertCircle } from 'lucide-react';
import type { AutoSaveStatus } from '../api/autoSaveQueue';

export function AutoSaveIndicator({ status, error }: { status: AutoSaveStatus; error?: string }) {
  const text = status === 'error' ? error || '未保存，修改已保留' : status === 'saving' ? '保存中' : status === 'pending' ? '待保存' : status === 'saved' ? '已保存' : '自动保存';
  return <span className={`autosave-indicator autosave-${status}`} role="status" title={text}>
    {status === 'saving' ? <Loader2 size={13} className="autosave-spinner" />
      : status === 'pending' ? <Clock3 size={13} /> : status === 'error' ? <AlertCircle size={13} /> : <Check size={13} />}<span>{text}</span>
  </span>;
}
