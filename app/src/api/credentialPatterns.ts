const credentialPlaceholder = /(?:^(?:undefined|null|your[-_]|example|placeholder)|(?:^|[-_])(?:fake|example|placeholder|test[-_]?key|your[-_]?key)(?:$|[-_])|\.{3}|^sk-x+$)/i;

export function isCredentialCandidate(value: string): boolean {
  return value.length >= 12 && value.length <= 8192
    && /^[A-Za-z0-9_.-]+$/.test(value)
    && !credentialPlaceholder.test(value);
}

export function isBearerCredentialCandidate(value: string): boolean {
  const token = value.match(/^([A-Za-z0-9._~+/-]{12,})(=*)$/);
  return value.length <= 8192 && Boolean(token) && !credentialPlaceholder.test(token?.[1] ?? '');
}

function decodeBase64Url(value: string): Uint8Array | undefined {
  if (!value || !/^[A-Za-z0-9_-]+$/.test(value)) return undefined;
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const bytes: number[] = [];
  let accumulator = 0;
  let bits = 0;
  for (const character of value) {
    const digit = alphabet.indexOf(character);
    if (digit < 0) return undefined;
    accumulator = (accumulator << 6) | digit;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((accumulator >> bits) & 0xff);
      accumulator &= (1 << bits) - 1;
    }
  }
  if (bits === 6 || accumulator !== 0) return undefined;
  return Uint8Array.from(bytes);
}

function decodeJwtJsonSegment(value: string): Record<string, unknown> | undefined {
  const bytes = decodeBase64Url(value);
  if (!bytes) return undefined;
  try {
    const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : undefined;
  } catch {
    return undefined;
  }
}

/** Conservative compact signed JWT shape check; it does not verify the signature. */
export function isJwtCredentialCandidate(value: string): boolean {
  if (value.length > 8192) return false;
  const parts = value.split('.');
  if (parts.length !== 3) return false;
  const [encodedHeader, encodedPayload, encodedSignature] = parts;
  const header = decodeJwtJsonSegment(encodedHeader);
  const payload = decodeJwtJsonSegment(encodedPayload);
  const signature = decodeBase64Url(encodedSignature);
  return typeof header?.alg === 'string' && Boolean(header.alg.trim()) && header.alg.trim().toLowerCase() !== 'none'
    && Boolean(payload) && Boolean(signature?.length);
}

/** Conservative shape check only; this does not validate a credential or identify its provider. */
export function isStandaloneCredentialCandidate(value: string): boolean {
  return value.length >= 24 && value.length <= 8192
    && /^[A-Za-z0-9_-]+$/.test(value)
    && /[a-z]/.test(value) && /[A-Z]/.test(value) && /[0-9]/.test(value)
    && !/^[A-F0-9]{32,}$/i.test(value)
    && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
    && isCredentialCandidate(value);
}
