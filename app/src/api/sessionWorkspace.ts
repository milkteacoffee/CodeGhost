function canonicalWindowsPath(path: string): boolean {
  const drive = /^[a-z]:\//i.test(path);
  const tail = path.slice(drive ? 3 : 2);
  if (drive && !tail) return true;
  const parts = tail.replace(/\/$/, '').split('/');
  if (!drive && parts.length < 2) return false;
  if (parts.some(part => !part || part === '.' || part === '..' || /[.\s]$/.test(part)
    || /[<>:"|?*\x00-\x1f\x7f]/.test(part))) return false;
  return !(drive ? parts : parts.slice(2)).some(part => /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part));
}

export function sessionWorkspaceKey(value: string): string | undefined {
  const trimmed = value.trim();
  if (!trimmed) return '';
  let normalized = trimmed.replace(/\\/g, '/');
  if (normalized.startsWith('//?/')) {
    if (value !== trimmed || !trimmed.startsWith('\\\\?\\') || trimmed.includes('/')) return;
    const remainder = normalized.slice(4);
    if (/^[a-z]:\//i.test(remainder)) normalized = remainder;
    else if (/^unc\//i.test(remainder)) normalized = '//' + remainder.slice(4);
    else return;
  }
  if (normalized.startsWith('//./') || normalized.startsWith('/??/') || /[\x00-\x1f\x7f]/.test(trimmed)) return;
  if (/^[a-z]:/i.test(normalized) || normalized.startsWith('//')) {
    if (!/^[a-z]:\//i.test(normalized) && !normalized.startsWith('//')) return;
    if (!canonicalWindowsPath(normalized)) return;
    const withoutTrailing = normalized.replace(/\/+$/, '');
    return 'windows:' + (/^[a-z]:$/i.test(withoutTrailing) ? withoutTrailing + '/' : withoutTrailing).toLowerCase();
  }
  return 'literal:' + (trimmed.replace(/\/+$/, '') || '/');
}
