import { lazy, Suspense, useEffect, useState } from 'react';
import { useAppDispatch, useAppState } from '../store/store';
import { DialogReturnFocusProvider } from './DialogReturnFocus';
import { ErrorBoundary } from './ErrorBoundary';
import { Tooltip } from './Tooltip';
import { useDialogFocus } from './useDialogFocus';
import { SettingsWorkspaceFrame } from './SettingsWorkspaceFrame';

type SettingsDialogKind = 'settings' | 'context';

const ModalSettings = lazy(() => import('./Modals').then(module => ({ default: module.ModalSettings })));
const ModalCtx = lazy(() => import('./Modals').then(module => ({ default: module.ModalCtx })));
const AgentSkillsDialog = lazy(() => import('./AgentSkillsDialog'));

export function SettingsDialogFallback({ kind, failed = false }: { kind: SettingsDialogKind; failed?: boolean }) {
  const dispatch = useAppDispatch();
  const close = () => dispatch({ type: 'SET', payload: kind === 'settings' ? { modalSettings: false } : { modalCtx: false } });
  const state = useAppState(['settingsInitialTab']);
  const ref = useDialogFocus<HTMLDivElement>(kind === 'context', close);
  const title = kind === 'settings' ? '设置' : '对话上限';
  if (kind === 'settings') return <SettingsWorkspaceFrame selected={state.settingsInitialTab ?? 'general'}
    onSelect={tab => dispatch({ type: 'SET', payload: { settingsInitialTab: tab } })} onBack={close}>
    <p role={failed ? 'alert' : 'status'}>{failed ? '设置界面加载失败。请先保存当前工作，再重新启动应用。当前对话未被清除。' : '正在加载设置…'}</p>
  </SettingsWorkspaceFrame>;
  return <div className="modal-mask" onClick={close}>
    <div ref={ref} className="modal modal-sm" role="dialog" aria-modal="true" aria-labelledby={`loading-${kind}-title`} tabIndex={-1} onClick={event => event.stopPropagation()}>
      <div className="modal-head"><span id={`loading-${kind}-title`} className="modal-title">{title}</span></div>
      <div className="modal-body">
        <p data-dialog-initial tabIndex={-1} role={failed ? 'alert' : 'status'}>{failed ? `${title}界面加载失败。请先保存当前工作，再重新启动应用。当前对话未被清除。` : `正在加载${title}…`}</p>
        <Tooltip label="返回对话" description="关闭提示，不中断正在运行的任务，也不清除当前输入。" shortcut="Esc">
          <button type="button" onClick={close}>返回对话</button>
        </Tooltip>
      </div>
    </div>
  </div>;
}

export function SettingsDialog({ kind }: { kind: SettingsDialogKind }) {
  const state = useAppState(['settingsInitialTab']);
  // 仅首次从侧栏进入技能时走轻量入口，后续页内切换不能卸载有草稿的模型设置。
  const [directSkills, setDirectSkills] = useState(() => state.settingsInitialTab === 'skills');
  useEffect(() => { if (state.settingsInitialTab !== 'skills') setDirectSkills(false); }, [state.settingsInitialTab]);
  const Dialog = kind === 'settings' ? directSkills && state.settingsInitialTab === 'skills' ? AgentSkillsDialog : ModalSettings : ModalCtx;
  return <DialogReturnFocusProvider>
    <ErrorBoundary fallback={<SettingsDialogFallback kind={kind} failed />}>
      <Suspense fallback={<SettingsDialogFallback kind={kind} />}><Dialog /></Suspense>
    </ErrorBoundary>
  </DialogReturnFocusProvider>;
}
