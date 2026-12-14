import { createContext, useContext, useEffect, useMemo, useSyncExternalStore, type ReactNode } from 'react';
import type { UnsavedProbeConfig } from '../api/chat';
import { ModelConnectionTester, type ModelConnectionSnapshot } from '../api/modelConnectionTest';
import type { ModelOutputType } from '../api/modelOutputTypes';
import { I } from './Icons';
import { useProbeConfirmation } from './ModelProbeConfirmation';
import { probeEvidenceText } from '../api/modelProbeEvidence';

const TestContext = createContext<{ tester: ModelConnectionTester; snapshot: ModelConnectionSnapshot;
  ask: ReturnType<typeof useProbeConfirmation>['ask'] } | null>(null);

export function ModelConnectionTests({ config, scope, onTestingChange, children }: {
  config: UnsavedProbeConfig; scope: string; onTestingChange: (testing: boolean) => void; children: ReactNode;
}) {
  const tester = useMemo(() => new ModelConnectionTester(config), [config, scope]);
  const snapshot = useSyncExternalStore(tester.subscribe, tester.getSnapshot);
  const { ask, dialog } = useProbeConfirmation(scope, config.baseUrl, config.protocol, !!snapshot.activeModel);
  useEffect(() => () => tester.cancel(), [tester]);
  useEffect(() => {
    onTestingChange(snapshot.activeModel !== undefined);
    return () => onTestingChange(false);
  }, [snapshot.activeModel, onTestingChange]);
  return <TestContext.Provider value={{ tester, snapshot, ask }}>{children}{dialog}</TestContext.Provider>;
}

export function ModelConnectionTest({ model, types, disabled, compact = false }: {
  model: string; types: readonly ModelOutputType[]; disabled: boolean; compact?: boolean;
}) {
  const context = useContext(TestContext);
  if (!context) return null;
  const { tester, snapshot } = context;
  const result = snapshot.results.get(model);
  const testing = snapshot.activeModel === model;
  const supported = types.includes('text');
  const status = result?.status;
  const summary = status === 'success' ? '连接正常' : status === 'cancelled' ? '已取消'
    : status === 'failure' ? result?.failure?.summary : status === 'testing' ? '测试中…'
      : status === 'unsupported' ? '未发送聊天请求' : '';
  return <div className={'mm-model-test' + (compact ? ' is-compact' : '')} data-model={model} data-state={status}>
    <div className="mm-model-test-action">
      <button type="button" className="mm-default-model mm-test-connection"
        aria-label={`${testing ? '取消测试' : '测试连接'} ${model}`}
        disabled={disabled || (!testing && (snapshot.activeModel !== undefined || !supported))}
        title={supported ? '使用当前填写的连接配置，可能产生少量模型用量；不改变默认模型'
          : '生成专用模型需要实际生成才能验证，本测试不会发送聊天请求或产生生成费用'}
        onClick={() => testing ? tester.cancel() : context.ask({ model, kind: 'connection', send: () => void tester.test(model, types) })}>
        {compact ? <I name={testing ? 'i-x' : 'i-refresh'} size={14} /> : testing ? '取消测试' : status === 'failure' ? '重试连接' : status === 'success' ? '重新测试' : '测试连接'}
      </button>
      {!supported && <span className="mm-model-test-note">需实际生成验证</span>}
    </div>
    {result && <div className={`mm-model-test-result ${status}`} role="status" aria-label={`${model} 连接测试结果`}>
      <span>{summary}{status !== 'testing' && status !== 'unsupported' ? ` · ${result.durationMs} ms` : ''}</span>
      {result.evidence && <details><summary>试跑回执</summary><span>{probeEvidenceText(result.evidence)}</span></details>}
      {result.failure && <details><summary>错误详情</summary><pre>{result.failure.detail}</pre></details>}
    </div>}
  </div>;
}
