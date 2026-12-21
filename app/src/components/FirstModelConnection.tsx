import { useRef } from 'react';
import { ModalModels } from './ModalModels';
import { useDialogFocus } from './useDialogFocus';
import { useAppDispatch } from '../store/store';

export default function FirstModelConnection({ onClose }: { onClose: () => void }) {
  const guard = useRef<() => Promise<boolean>>(undefined);
  const closing = useRef(false);
  const dispatch = useAppDispatch();
  const close = async (advanced = false) => {
    if (closing.current) return;
    closing.current = true;
    try {
      if (guard.current && !await guard.current()) return;
      onClose();
      if (advanced) dispatch({ type: 'SET', payload: { modalSettings: true, settingsInitialTab: 'models' } });
    } finally { closing.current = false; }
  };
  const dialog = useDialogFocus<HTMLDivElement>(true, () => void close());
  return <div className="modal-mask">
    <div ref={dialog} className="modal first-model-connection" role="dialog" aria-modal="true" aria-label="连接模型" tabIndex={-1}>
      <div className="modal-head">
        <strong className="modal-title">连接模型</strong>
        <div className="flex-sp" />
        <button type="button" className="btn ghost" onClick={() => void close(true)}>完整模型设置</button>
        <button type="button" className="btn primary" onClick={() => void close()}>完成并返回任务</button>
      </div>
      <div className="modal-body">
        <ModalModels quickConnect onBeforeLeave={next => { guard.current = next; }} />
      </div>
    </div>
  </div>;
}
