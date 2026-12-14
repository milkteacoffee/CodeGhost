import type { WorkspaceFailurePresentation } from '../api/workspaceFailurePresentation';
import { Tooltip } from './Tooltip';
import './workspace-failure-notice.css';

export function WorkspaceFailureNotice({ failure, disabled, onChoose }: {
  failure: WorkspaceFailurePresentation | null;
  disabled: boolean;
  onChoose: () => void;
}) {
  if (!failure) return null;
  return <div className="workspace-failure-notice" role="status">
    <p>{failure.summary}</p>
    <Tooltip label={failure.label} description={disabled
      ? '请等待当前操作结束；归档会话需先恢复。'
      : '选择其他项目文件夹，保留输入内容；选好后由你再次发送。'} placement="top">
      <button type="button" className="btn" disabled={disabled} onClick={onChoose}>{failure.label}</button>
    </Tooltip>
    <details key={failure.detail}><summary>查看详情</summary><pre>{failure.detail}</pre></details>
  </div>;
}
