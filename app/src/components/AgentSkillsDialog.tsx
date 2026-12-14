import { useAppDispatch, useAppState } from '../store/store';
import { AgentSkillsWorkspace } from './AgentSkillsWorkspace';

/** 从主侧栏直接按需加载，不先挂载整套设置与其环境探测。 */
export default function AgentSkillsDialog() {
  const state = useAppState(['workspacePath', 'sessions', 'mode', 'sessionId']);
  const dispatch = useAppDispatch();
  return <AgentSkillsWorkspace workspacePath={state.workspacePath || undefined}
    onNavigate={tab => dispatch({ type: 'SET', payload: { settingsInitialTab: tab } })}
    candidates={(state.sessions[state.mode] ?? []).find(session => session.id === state.sessionId)?.skillCandidates ?? []}
    onClose={() => dispatch({ type: 'SET', payload: { modalSettings: false, settingsInitialTab: undefined } })} />;
}
