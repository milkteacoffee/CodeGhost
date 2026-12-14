const basename = (value: string) => value.replace(/[\\/]+$/, '').split(/[\\/]/).at(-1) || value;

export function backgroundProcessLabel(command: string): { title: string; runtime: string } {
  const match = command.trim().match(/^(?:"([^"]+)"|'([^']+)'|(.+?\.(?:exe|cmd|bat))(?=\s|$)|(\S+))\s*/i);
  if (!match) return { title: '后台进程', runtime: '进程' };
  const executable = basename(match[1] || match[2] || match[3] || match[4]);
  const runtime = executable.replace(/\.(?:exe|cmd|bat)$/i, '');
  const args = command.trim().slice(match[0].length).match(/"[^"]*"|'[^']*'|\S+/g)?.map(value => value.replace(/^["']|["']$/g, '')) || [];
  if (/^python(?:[\d.]*)?$/i.test(runtime)) {
    const moduleIndex = args.indexOf('-m');
    if (moduleIndex >= 0 && args[moduleIndex + 1]) return { title: args[moduleIndex + 1], runtime: 'Python' };
    const script = args.find(value => /\.pyw?$/i.test(value));
    return { title: script ? basename(script) : 'Python 进程', runtime: 'Python' };
  }
  if (/^(?:node|bun|deno)$/i.test(runtime)) {
    const script = args.find(value => /\.(?:[cm]?[jt]sx?)$/i.test(value));
    return { title: script ? basename(script) : runtime + ' 进程', runtime };
  }
  if (/^(?:npm|pnpm|yarn|npx)$/i.test(runtime)) {
    const operation = args[0] === 'run' ? args[1] : args.find(value => !value.startsWith('-'));
    return { title: operation ? runtime + ' · ' + basename(operation) : runtime, runtime };
  }
  return { title: runtime || '后台进程', runtime: runtime || '进程' };
}

export function backgroundWorkspaceLabel(path: string): string {
  return basename(path.replace(/^\\\\\?\\/, '')) || '工作区未指定';
}
