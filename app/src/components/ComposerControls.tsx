import { useAppDispatch, useAppState } from '../store/store';
import { getProviderConnectionName } from '../api/providerKeyGroups';
import { ExecutionModeMenu } from './ExecutionModeMenu';
import type { ExecMode } from '../data/types';
import { executionEnvironmentNote, useSandboxStatus } from '../api/sandboxState';
import { ModelPanel } from './ModelPanel';
import { ComposerModelButton } from './ComposerButtons';
import type { PowerLevel } from '../data/types';

export function ComposerExecutionControl({ disabled = false, conversationOnly = false, wish = false, onChoose }: {
  disabled?: boolean; conversationOnly?: boolean; wish?: boolean; onChoose?: (wish?: boolean) => void;
}) {
  const { exec, execPanelOpen } = useAppState(['exec', 'execPanelOpen']);
  const dispatch = useAppDispatch();
  const sandboxStatus = useSandboxStatus();
  return <ExecutionModeMenu value={conversationOnly ? 'chat' : exec} wish={wish} open={execPanelOpen} disabled={disabled}
    note={conversationOnly ? '纯对话 · 先选择执行方式，再开启许愿' : executionEnvironmentNote(sandboxStatus, exec)}
    onOpenChange={open => dispatch({ type: 'SET', payload: { execPanelOpen: open, modelPanelOpen: false } })}
    onChange={value => {
      if (value === 'wish') { onChoose?.(!wish); return; }
      onChoose?.();
      dispatch({ type: 'SET', payload: { exec: value as ExecMode } });
    }} />;
}

export function ComposerModelControl({ selection, label, onGenerationSelect, onTextSelect, reasoningDisabled, boundReasoning }: {
  selection: { providerId: string; model: string }; label: string;
  onGenerationSelect?: (selection: { providerId: string; model: string }) => void;
  onTextSelect?: () => void;
  reasoningDisabled?: boolean; boundReasoning?: PowerLevel;
}) {
  const { modelPanelOpen } = useAppState(['modelPanelOpen']);
  const dispatch = useAppDispatch();
  return <div className="composer-control-anchor">
      <ComposerModelButton model={selection.model} label={label} aria-label={'模型：' + label} aria-expanded={modelPanelOpen}
        hint={selection.model ? getProviderConnectionName(selection.providerId) + ' · ' + label : '先连接模型，再选择要用的模型。'}
        onClick={() => dispatch({ type: 'TOGGLE_COMPOSER_PANEL', payload: 'model' })}>
      </ComposerModelButton>
    {modelPanelOpen && <ModelPanel selection={selection} onGenerationSelect={onGenerationSelect} onTextSelect={onTextSelect}
      reasoningDisabled={reasoningDisabled} boundReasoning={boundReasoning} />}
  </div>;
}
