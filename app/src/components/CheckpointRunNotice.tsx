import { openBackgroundManager } from '../api/backgroundActivity';
import './task-changes.css';

export function CheckpointRunNotice({ stopping = false, onStop }: { stopping?: boolean; onStop?: () => void }) {
  return <div className="checkpoint-run-notice" role="status">
    <span>{stopping ? '正在停止，等待文件操作收尾' : '修改中，结束后可审查'}</span>
    <button type="button" className="btn ghost" disabled={stopping} onClick={onStop || openBackgroundManager}>
      {stopping ? '正在停止…' : onStop ? '停止并审查' : '查看后台运行'}
    </button>
  </div>;
}
