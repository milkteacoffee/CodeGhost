import type { MessageReference } from '../api/messageQuote';
import { quoteSummary } from '../api/messageQuote';
import './message-quote.css';

export function MessageQuote({ reference, onLocate }: { reference: MessageReference; onLocate?: () => void }) {
  return <button type="button" className="message-quote" aria-label="查看引用的原消息" onClick={onLocate} disabled={!onLocate}>
    <small>{reference.role === 'user' ? '你' : 'CodeGhost'}</small><span>{quoteSummary(reference.text) || '查看原消息'}</span>
  </button>;
}
