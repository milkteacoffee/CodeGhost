import { useEffect, useRef, useState } from 'react';
import { requestCompanionReply, MAX_COMPANION_INPUT, type CompanionMessage } from '../api/companionChat';
import { personalizationIdentity, type Personalization } from '../api/personalization';
import { redactCredentialText } from '../api/credentialRedaction';
import { isLocalModelProvider } from '../api/localModelServices';
import { Settings } from 'lucide-react';
import './companion-personalization.css';

/** 小窗记录仅留在当前挂载内存；关闭、换主会话或停用即取消并清空，不混入项目历史。 */
export function CompanionChat({ settings, onClose, onSettings, complete = requestCompanionReply }: {
  settings: Personalization; onClose: () => void; onSettings?: () => void; complete?: typeof requestCompanionReply;
}) {
  const [messages, setMessages] = useState<CompanionMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [stream, setStream] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | undefined>(undefined);
  const revision = useRef(0);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => () => { revision.current++; pending.current?.abort(); }, []);
  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [messages, stream]);
  const send = async () => {
    if (pending.current || !draft.trim()) { return; }
    const prompt = draft;
    const token = ++revision.current;
    const controller = new AbortController(); pending.current = controller;
    setBusy(true); setError(''); setStream('');
    try {
      const result = await complete({ prompt, history: messages.slice(-10), expected: personalizationIdentity(settings), signal: controller.signal,
        onDelta: text => { if (token === revision.current && !controller.signal.aborted) { setStream(previous => previous + text); } } });
      if (token !== revision.current || controller.signal.aborted) { return; }
      setMessages(previous => [...previous, { role: 'user', text: prompt } as CompanionMessage,
        { role: 'assistant', text: result.text } as CompanionMessage].slice(-12));
      setDraft(''); setStream('');
    } catch (cause) {
      if (token === revision.current) { setStream(''); setError(controller.signal.aborted ? '已停止，输入已保留。'
        : redactCredentialText(cause instanceof Error ? cause.message : '陪伴回复失败，请稍后重试').slice(0, 240)); }
    } finally {
      if (pending.current === controller) { pending.current = undefined; }
      if (token === revision.current) { setBusy(false); }
    }
  };
  return <aside className="companion-chat" aria-label="精灵独立聊天" onKeyDown={event => {
    if (event.key === 'Escape') { event.stopPropagation(); onClose(); }
  }}>
    <header><div><strong>{settings.name}</strong><small>独立闲聊 · 不操作项目</small></div>
      {onSettings && <button type="button" aria-label="个性化与陪伴设置" onClick={onSettings}><Settings size={14} /></button>}
      <button type="button" aria-label="清空精灵聊天" disabled={busy} onClick={() => { setMessages([]); setError(''); }}>清空</button>
      <button type="button" aria-label="关闭精灵聊天" onClick={onClose}>×</button></header>
    <p className="companion-chat-route">{settings.companionModel
      ? `${settings.companionModel.model} · ${isLocalModelProvider(settings.companionModel.providerId) ? '本地模型，使用设备资源' : '远程模型，按供应商计费'}`
      : '请到设置 → 编码精灵选择陪伴模型'}</p>
    <div ref={list} className="companion-chat-messages" aria-live="polite" aria-relevant="additions text">
      {!messages.length && !busy && <p className="companion-chat-empty">想聊什么？这里的文字只用于本次精灵对话。</p>}
      {messages.map((message, index) => <div key={index} data-role={message.role}><small>{message.role === 'user' ? '你' : settings.name}</small><p>{message.text}</p></div>)}
      {busy && <div data-role="assistant"><small>{settings.name}</small><p>{stream || '正在回复…'}</p></div>}
    </div>
    {error && <p className="companion-chat-error" role="alert">{error}</p>}
    <div className="companion-chat-composer"><label className="sr-only" htmlFor="companion-chat-input">和精灵说句话</label>
      <textarea id="companion-chat-input" autoFocus rows={2} value={draft} maxLength={MAX_COMPANION_INPUT} disabled={busy}
        placeholder="和精灵说句话…" onChange={event => setDraft(event.target.value)} onKeyDown={event => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
            event.preventDefault(); void send();
          }
        }} />
      {busy ? <button type="button" onClick={() => pending.current?.abort()}>停止回复</button>
        : <button type="button" disabled={!draft.trim() || !settings.companionModel} onClick={() => void send()}>发送</button>}
    </div>
  </aside>;
}
