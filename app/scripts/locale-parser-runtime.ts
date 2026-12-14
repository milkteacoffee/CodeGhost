import { statSync } from 'node:fs';
import { isAbsolute } from 'node:path';

export type LocalePython = { status: 'ready'; source: 'explicit'; executable: string } |
  { status: 'unavailable'; source: 'explicit' | 'none'; error: string };

export function resolveLocalePython(options: { env?: NodeJS.ProcessEnv } = {}): LocalePython {
  const env = options.env ?? process.env;
  if (env.CODEGHOST_LOCALE_PYTHON === undefined) {
    return { status: 'unavailable', source: 'none',
      error: 'Python 不是平台随包依赖；此维护者专项验收须显式设置 CODEGHOST_LOCALE_PYTHON，不自动寻找工具' };
  }
  const executable = env.CODEGHOST_LOCALE_PYTHON.trim();
  if (!isAbsolute(executable)) {
    return { status: 'unavailable', source: 'explicit', error: 'CODEGHOST_LOCALE_PYTHON 必须是 Python 可执行文件的绝对路径' };
  }
  try {
    if (statSync(executable).isFile()) {
      return { status: 'ready', source: 'explicit', executable };
    }
  } catch {
    return { status: 'unavailable', source: 'explicit', error: '所选 Python 文件不可用；不会回退系统或其他工具的 Python' };
  }
  return { status: 'unavailable', source: 'explicit', error: '所选 Python 不是文件；不会回退系统或其他工具的 Python' };
}

export function localeParserEnvironment(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const allowed = new Set(['SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP', 'LANG', 'LC_ALL']);
  return Object.fromEntries(Object.entries(env).filter(([name]) => allowed.has(name.toUpperCase())));
}
