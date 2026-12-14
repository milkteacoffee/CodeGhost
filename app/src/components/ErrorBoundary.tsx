// ══════════════════════════════════════════════════
// 错误边界：捕获子组件错误并显示到页面上
// ══════════════════════════════════════════════════
import { Component, type ReactNode, type ErrorInfo } from 'react';
import { executionErrorSummary, recordExecutionLog } from '../api/executionLog';

interface Props {
  children: ReactNode;
  fallback?: ReactNode;
}

interface State {
  error: Error | null;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    recordExecutionLog({ category: 'runtime', phase: 'failure', operation: 'error_boundary', ...executionErrorSummary(error) });
    console.error('ErrorBoundary caught:', error, info);
  }

  render() {
    if (this.state.error) {
      if (this.props.fallback !== undefined) return this.props.fallback;
      return (
        <section role="alert" className="m-4 rounded-lg border border-foreground/10 bg-foreground/5 p-4 text-sm">
          <h2 className="font-medium">界面暂时无法显示</h2>
          <p className="my-2 text-muted">错误已记录，本地历史未删除。可以重试显示，或重新打开工作台后核对任务状态。</p>
          <div className="flex gap-2"><button type="button" onClick={() => this.setState({ error: null })}>重试显示</button>
            <button type="button" onClick={() => window.location.reload()}>重新打开工作台</button></div>
        </section>
      );
    }
    return this.props.children;
  }
}
