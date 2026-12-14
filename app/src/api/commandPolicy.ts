/** Command policy is not a shell sandbox. Opaque shell/interpreter dispatch must not bypass deny rules. */
export function commandCandidates(command: string): string[] {
  const normalized = command.trim().replace(/\s+/g, ' ');
  const executable = normalized.match(/^(?:"([^"]+)"|'([^']+)'|(\S+))(.*)$/);
  if (!executable) return [normalized];
  const name = (executable[1] || executable[2] || executable[3]).replace(/\\/g, '/').split('/').at(-1)!.replace(/\.(?:exe|cmd|bat)$/i, '');
  return [...new Set([normalized, `${name}${executable[4]}`])];
}
export function isOpaqueCommand(command: string): boolean {
  return commandCandidates(command).some(candidate => /^(?:sh|bash|zsh|fish|cmd|powershell|pwsh|wscript|cscript|python\d*|node|ruby|perl)(?:\s|$)/i.test(candidate));
}
