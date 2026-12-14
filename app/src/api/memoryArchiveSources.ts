import { MAX_MEMORY_ARCHIVE_SOURCES } from './memoryArchiveData';
import { projectMemoryWorkspaceKey } from './projectMemory';

export function memoryArchiveSources(paths: string[]): Array<{ path: string; workspace: string }> {
  const sources = new Map<string, { path: string; workspace: string }>();
  const identities = new Map<string, string>();
  for (const input of paths) {
    if (typeof input !== 'string' || !input.trim() || input.includes('\0')) throw new Error('请选择有效的知识来源文件夹');
    const directory = input.trim().replace(/\\/g, '/');
    const unc = directory.startsWith('//');
    const windows = unc || /^[a-z]:\//i.test(directory);
    const absolute = unc ? /^\/\/[^/?]+\/[^/]+(?:\/|$)/.test(directory) : /^(?:[a-z]:\/|\/)/i.test(directory);
    if (!absolute || directory.startsWith('//./') || directory.split('/').some(part => part === '.' || part === '..')) {
      throw new Error('知识来源必须是明确的绝对项目目录，不接受相对路径或路径别名');
    }
    const normalized = directory.replace(/\/+$/, '');
    const selectedPath = normalized === '' || /^[a-z]:$/i.test(normalized) ? normalized + '/' : normalized;
    const identity = windows ? selectedPath.toLowerCase() : selectedPath;
    if (sources.has(identity)) continue;
    const workspace = projectMemoryWorkspaceKey(selectedPath);
    if (identities.has(workspace)) throw new Error('不同来源目录的项目哈希碰撞，请分别备份，不能合并来源');
    sources.set(identity, { path: selectedPath, workspace });
    identities.set(workspace, identity);
    if (sources.size > MAX_MEMORY_ARCHIVE_SOURCES) throw new Error('一次最多选择12个知识来源项目，未截断；请分批备份');
  }
  return [...sources.values()];
}
