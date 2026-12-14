import type { InteractionMode } from '../data/types';
import './interaction-mode-switch.css';

/** 主入口只改变下轮合同；在途任务由宿主禁用切换。 */
export function InteractionModeSwitch({ value, disabled, onChange, english = false }: {
  value: InteractionMode; disabled?: boolean; english?: boolean; onChange: (mode: InteractionMode) => void;
}) {
  return <div className="interaction-mode-switch" role="group" aria-label={english ? 'Task mode' : '任务模式'}>
    {(['chat', 'execute'] as const).map(mode => <button key={mode} type="button" aria-pressed={value === mode}
      disabled={disabled} onClick={() => onChange(mode)} title={mode === 'chat'
        ? '讨论和解释，只使用对话、附件与引用，不执行本机操作' : '修改文件、运行检查和完成已授权操作'}>
      {mode === 'chat' ? english ? 'Chat' : '对话' : english ? 'Execute' : '执行'}
    </button>)}
  </div>;
}
