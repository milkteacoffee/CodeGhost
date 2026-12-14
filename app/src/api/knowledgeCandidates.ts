import type { MemorySourceMessage } from './autoMemory';
import { redactCredentialText } from './credentialRedaction';
import type { KnowledgeCategory, KnowledgeDraft } from './knowledge';

export interface KnowledgeCandidate extends KnowledgeDraft { id: string; reason: string }
export interface KnowledgeCandidates { items: KnowledgeCandidate[]; total: number; omitted: number; skipped: number; scannedMessages: number; omittedMessages: number }
const signals: Array<{ category: KnowledgeCategory; pattern: RegExp; reason: string }> = [
  { category: 'decision', pattern: /(?:架构决策|架构决定|技术决策|长期方案|architecture decision)[:：\s]/i, reason: '用户明确表述架构或技术决策' },
  { category: 'pitfall', pattern: /(?:踩坑经验|长期注意|已确认的坑|pitfall)[:：\s]/i, reason: '用户明确表述可复用踩坑经验' },
  { category: 'concept', pattern: /(?:领域概念|术语定义|domain concept)[:：\s]/i, reason: '用户明确给出领域概念定义' },
  { category: 'convention', pattern: /(?:项目约定|团队约定|长期约定|project convention)[:：\s]/i, reason: '用户明确给出长期项目约定' },
];

export function extractKnowledgeCandidates(messages: MemorySourceMessage[]): KnowledgeCandidates {
  const recent = messages.slice(-200);
  const seen = new Set<string>();
  const candidates: KnowledgeCandidate[] = [];
  let skipped = 0;
  for (const message of recent) {
    if (message.role !== 'user') continue;
    if (message.text.length > 12000) { skipped++; continue; }
    for (const raw of message.text.split('\n')) {
      const content = raw.trim();
      const signal = signals.find(signal => signal.pattern.test(content));
      if (!signal || seen.has(content)) continue;
      if (content.length < 10 || content.length > 6000 || /[?？]\s*$/.test(content)
        || /(?:是否|要不要|建议|可能|还未确认|待确认)/.test(content)
        || /(?:[A-Za-z]:[\\/]|\/Users\/|\/home\/|AppData|\.env\b|-----BEGIN)/i.test(content)
        || redactCredentialText(content) !== content) { skipped++; continue; }
      seen.add(content);
      candidates.push({ id: 'knowledge-' + candidates.length, category: signal.category, content,
        title: [...content.replace(signal.pattern, '').trim()].slice(0, 60).join(''), reason: signal.reason });
    }
  }
  const items = candidates.slice(-8);
  return { items, total: candidates.length, omitted: candidates.length - items.length, skipped,
    scannedMessages: recent.length, omittedMessages: messages.length - recent.length };
}
