import { extractPasteConfig, hasBasicAuthorizationCredential } from './extract';

/** Run before queueing, expanding commands or creating a user message. Never returns the secret. */
export function containsPastedCredential(text: string): boolean {
  // Oversized paste cannot be safely classified; keep it out of the conversation.
  if (text.length > 128 * 1024) return true;
  // Environment-variable expressions refer to a credential; they are not its value.
  // Limit this exception to unquoted assignment values, leaving literal secrets intact.
  text = text.replace(/(\b(?:api[_-]?key|auth[_-]?token|access[_-]?token)\s*[:=]\s*)(?:process\.env\.[A-Za-z_][A-Za-z0-9_]*|import\.meta\.env\.[A-Za-z_][A-Za-z0-9_]*)(?=\s*(?:[;,}\n]|$))/gi, '$1');
  const candidates = extractPasteConfig(text);
  if (candidates.keys.length) return true;
  // Fail closed when parsing is capped, or when a recognizable credential is masked/malformed.
  return /(?:^|[^A-Za-z0-9_.-])(?:sk-[A-Za-z0-9_-]{8,}|AIza[A-Za-z0-9_-]{20,}|hf_[A-Za-z0-9_-]{12,})/.test(text)
    || /(?:api[_-]?key|auth[_-]?token|access[_-]?token)["']?\s*[:=]\s*["']?[^\s"']{12,}/i.test(text)
    || /(?:(?:Authorization|Proxy-Authorization)\s*:\s*Bearer\s+(?!process\.env\.|import\.meta\.env\.)(?=[A-Za-z0-9._~+/-]{12,}=*(?:[\s"'`<>]|$))[A-Za-z0-9._~+/-]+=*(?=[\s"'`<>]|$)|x-api-key\s*:\s*[^\s"']{12,})/i.test(text)
    || hasBasicAuthorizationCredential(text);
}
