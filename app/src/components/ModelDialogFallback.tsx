import { useAppDispatch } from '../store/store';
import { useDialogFocus } from './useDialogFocus';
import { Tooltip } from './Tooltip';

export function ModelDialogFallback({ failed = false }: { failed?: boolean }) {
  const dispatch = useAppDispatch();
  const close = () => dispatch({ type: 'SET', payload: { modalModels: false } });
  const ref = useDialogFocus<HTMLDivElement>(true, close);
  return <div className="modal-mask" onClick={close}>
    <div ref={ref} className="modal" role="dialog" aria-modal="true" aria-labelledby="model-loading-title" tabIndex={-1} onClick={event => event.stopPropagation()}>
      <div className="modal-head"><span id="model-loading-title" className="modal-title">模型中心</span></div>
      <div className="modal-body">
        <p role={failed ? 'alert' : 'status'}>{failed ? '模型配置界面加载失败。请先保存当前工作，再重新启动应用。当前对话未被清除。' : '正在加载模型配置…'}</p>
        <Tooltip label="关闭提示" description="返回当前对话，不中断正在运行的任务。" shortcut="Esc"><button type="button" onClick={close}>返回对话</button></Tooltip>
      </div>
    </div>
  </div>;
}
