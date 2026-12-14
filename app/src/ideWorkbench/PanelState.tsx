import { AlertCircle, LoaderCircle } from 'lucide-react';
import { PanelState as SharedPanelState } from '../components/PanelState';
export { WIP } from '../components/PanelState';

/** 侧栏状态在当前位置内联展示，重试保持文字链接宽度；桌面仍可复用公共空状态。 */
export function PanelState(props: Parameters<typeof SharedPanelState>[0]) {
  if (props.kind !== 'error' && props.kind !== 'loading') return <SharedPanelState {...props} />;
  const failure = props.kind === 'error';
  const Icon = failure ? AlertCircle : LoaderCircle;
  return <div className={'ide-inline-state is-' + props.kind} role={failure ? 'alert' : 'status'}>
    <Icon size={16} strokeWidth={1.5} className={failure ? undefined : 'ide-spinner'} aria-hidden="true" />
    <div><strong>{props.title}</strong>{props.description && <p>{props.description}</p>}
      {props.onRetry && <button type="button" onClick={props.onRetry}>重试读取</button>}</div>
  </div>;
}
