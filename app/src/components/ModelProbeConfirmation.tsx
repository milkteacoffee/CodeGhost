import { useEffect, useRef, useState } from 'react';
import type { ModelProtocol } from '../api/providerConfig';
import { ModelFormDialog } from './ModelFormDialog';

const protocols: Record<ModelProtocol, string> = {
  openai: 'Chat Completions', responses: 'Responses', anthropic: 'Anthropic Messages', gemini: 'Gemini 原生',
};

type ProbeRequest = { model: string; kind: 'connection' | 'development'; send: () => void };

export function useProbeConfirmation(scope: string, endpoint: string, protocol: ModelProtocol, disabled: boolean) {
  const [pending, setPending] = useState<ProbeRequest & { scope: string }>();
  const consumed = useRef(false);
  const origin = URL.canParse(endpoint) ? new URL(endpoint).origin : '';
  const close = () => setPending(undefined);
  useEffect(() => { setPending(undefined); }, [scope]);
  const ask = (request: ProbeRequest) => {
    if (!origin || disabled || pending) return;
    consumed.current = false;
    setPending({ ...request, scope });
  };
  const current = pending?.scope === scope ? pending : undefined;
  const confirm = () => {
    if (!current || !origin || disabled || consumed.current) return;
    consumed.current = true;
    close();
    current.send();
  };
  const dialog = current && <ModelFormDialog title="确认发送测试请求"
    description={current.kind === 'connection' ? '发送一条简短消息验证模型响应。' : '发送合成工具参数测试，不执行返回的代码。'}
    onClose={close} footer={<>
      <button type="button" className="btn" data-dialog-initial onClick={close}>取消</button>
      <button type="button" className="btn primary" disabled={disabled || !origin} onClick={confirm}>确认发送</button>
    </>}>
    <div style={{ overflowWrap: 'anywhere' }}>
      <p>接收方　{origin}</p>
      <p>模型　{current.model} · {protocols[protocol]}</p>
      <p className="hint">可能消耗订阅额度或产生费用，金额未知。以网关或供应商账单为准。</p>
    </div>
  </ModelFormDialog>;
  return { ask, dialog };
}
