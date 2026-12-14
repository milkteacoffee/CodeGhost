import { isStandaloneCredentialCandidate } from './credentialPatterns';

const environmentReference = /^(?:process\.env\.[A-Za-z_][A-Za-z0-9_]*|import\.meta\.env\.[A-Za-z_][A-Za-z0-9_]*);?$/;
export const credentialOption = /^--?(?:api[_-]?key|access[_-]?token|auth[_-]?token|token|password|passwd|pwd|secret|credential|authorization)$/i;

const marker = (match: string, preferred = '[REDACTED]') => preferred.length <= match.length ? preferred : '*'.repeat(match.length);

function mayBecomeStandaloneCredentialCandidate(value: string): boolean {
  if (!value || value.length > 8191 || !/^[A-Za-z0-9_-]+$/.test(value)) return false;
  if (/^[0-9a-f]{32,}$/i.test(value)
    || /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
    || /^(?:undefined|null|your[-_]|example|placeholder)/i.test(value)
    || /(?:^|[-_])(?:fake|example|placeholder|test[-_]?key|your[-_]?key)(?:$|[-_])/i.test(value)
    || /\.{3}|^sk-x+$/i.test(value)) return false;
  let suffix = '';
  if (!/[a-z]/.test(value)) suffix += 'a';
  if (!/[A-Z]/.test(value)) suffix += 'A';
  if (!/[0-9]/.test(value)) suffix += '0';
  if (/^[a-f0-9]+$/i.test(value)) suffix += 'g';
  if (value.length + suffix.length < 24) suffix += 'x'.repeat(24 - value.length - suffix.length);
  const candidate = value + suffix;
  return candidate.length <= 8192 && isStandaloneCredentialCandidate(candidate);
}

function redactStandaloneCredentialLines(value: string): string {
  const lines = value.split(/(\r?\n)/);
  for (let i = 0; i < lines.length; i += 2) {
    const token = lines[i].trim();
    if (isStandaloneCredentialCandidate(token)) lines[i] = lines[i].replace(token, marker(token));
  }
  return lines.join('');
}

/** Redact recognizable credential syntax without increasing text length or changing control characters. */
export function redactCredentialText(value: string): string {
  const redacted = value
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)([^\s/\\?#@]+)@/gi,
      (_match, scheme: string, userinfo: string) => scheme + marker(userinfo) + '@')
    .replace(/(^|[\s;|&("'])(--?(?:api[_-]?key|access[_-]?token|auth[_-]?token|token|password|passwd|pwd|secret|credential|authorization))([\t ]+)((?:(?:Basic|Bearer|Digest|Token)[\t ]+)?(?:"[^"\r\n]*"|'[^'\r\n]*'|(?!--)[^\s"';|&]+))/gi,
      (_match, prefix: string, option: string, spacing: string, secret: string) => prefix + option + spacing + secret.replace(/[^\t ]+/g, part => marker(part)))
    .replace(/(?:proxy-)?authorization["']?\s*[:=]\s*(?:(?:Basic|Bearer|Digest|Token)\s+)?(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s"',;}]+)/gi, match => marker(match, 'Authorization: [REDACTED]'))
    .replace(/(?:api[_-]?key|access[_-]?token|auth[_-]?token|token|password|passwd|pwd|secret|credential)["']?\s*[=:]\s*(?:(?:Basic|Bearer|Digest|Token)\s+)?(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s"',}]+)/gi,
      match => environmentReference.test(match.slice(match.search(/[=:]/) + 1).trim()) ? match : marker(match))
    .replace(/\bBearer\s+[^\s"']+/gi, match => marker(match, 'Bearer [REDACTED]'));
  return redactStandaloneCredentialLines(redacted);
}

/** Hide a plausible credential suffix until its current line is delimited. */
export function redactStreamingCredentialText(value: string): string {
  const redacted = redactCredentialText(value);
  const lineStart = redacted.lastIndexOf('\n') + 1;
  const line = redacted.slice(lineStart);
  const match = line.match(/^(\s*)([A-Za-z0-9_-]+)(\r?)$/);
  if (!match || !mayBecomeStandaloneCredentialCandidate(match[2])) return redacted;
  return redacted.slice(0, lineStart) + match[1] + match[3];
}


/** Copy session data before encoding; never rewrite serialized JSON or Markdown frame lengths. */
export function redactCredentialData<T>(value: T): T {
  if (typeof value === 'string') return redactCredentialText(value) as T;
  if (Array.isArray(value)) return value.map(item => redactCredentialData(item)) as T;
  if (value && typeof value === 'object') return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, key === 'args' && Array.isArray(item)
      ? item.map((arg, index) => index > 0 && typeof item[index - 1] === 'string' && credentialOption.test(item[index - 1]) && typeof arg === 'string'
        ? marker(arg) : redactCredentialData(arg))
      : redactCredentialData(item)]),
  ) as T;
  return value;
}
