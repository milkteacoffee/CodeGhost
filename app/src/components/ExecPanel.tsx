// ══════════════════════════════════════════════════
// 执行方式下拉：计划模式 / 自动编辑 / 全自动
// ══════════════════════════════════════════════════
import { useEffect, useRef } from 'react';
import { useAppState, useAppDispatch } from '../store/store';
import { I } from './Icons';
import type { ExecMode } from '../data/types';
import { Tooltip } from './Tooltip';
import { useBoundedMenu } from './useBoundedMenu';
import { executionEnvironmentNote, useSandboxStatus } from '../api/sandboxState';
import { EXECUTION_LABELS } from '../api/executionLabels';

const EXEC_MODES: { id: ExecMode; icon: string }[] = [
  { id: 'plan', icon: 'i-doc' },
  { id: 'autoedit', icon: 'i-edit' },
  { id: 'fullauto', icon: 'i-zap' },
];

export function ExecPanel() {
  const state = useAppState(['exec']);
  const dispatch = useAppDispatch();
  const ref = useRef<HTMLDivElement>(null);
  useBoundedMenu(ref, { side: 'top', onDismiss: () => dispatch({ type: 'SET', payload: { execPanelOpen: false } }) });
  const sandboxStatus = useSandboxStatus();

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.parentElement?.contains(e.target as Node)) {
        dispatch({ type: 'SET', payload: { execPanelOpen: false } });
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        dispatch({ type: 'SET', payload: { execPanelOpen: false } });
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [dispatch]);

  return (
    <div className="composer-dropdown exec-dropdown" ref={ref}>
      <div className="execution-environment">{executionEnvironmentNote(sandboxStatus, state.exec)}</div>
      {EXEC_MODES.map((m) => (
        <Tooltip key={m.id} label={EXECUTION_LABELS[m.id].name} description={EXECUTION_LABELS[m.id].desc} placement="left">
          <button
            className={`dd-item dd-exec ${state.exec === m.id ? 'on' : ''}`}
            onClick={() => {
              dispatch({ type: 'SET', payload: { exec: m.id, execPanelOpen: false } });
            }}
            aria-label={`执行方式：${EXECUTION_LABELS[m.id].name}`}
          >
          <I name={m.icon} size={13} />
          <div className="dd-exec-col">
            <span className="dd-name">{EXECUTION_LABELS[m.id].name}</span>
            <span className="dd-desc">{EXECUTION_LABELS[m.id].desc}</span>
          </div>
            {state.exec === m.id && <I name="i-check" size={13} className="dd-check" />}
          </button>
        </Tooltip>
      ))}
    </div>
  );
}
