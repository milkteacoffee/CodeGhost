import { lstat, readFile, readdir } from 'node:fs/promises';
import { join, relative } from 'node:path';

export async function assertProtectedAssets(directory) {
  const files = [];
  const pending = [directory];
  while (pending.length) {
    const current = pending.pop();
    if ((await lstat(current)).isSymbolicLink()) throw new Error('发布资产不得包含符号链接');
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const filename = join(current, entry.name);
      const name = relative(directory, filename).replaceAll('\\', '/');
      if (entry.isSymbolicLink()) throw new Error('发布资产不得包含符号链接');
      if (/(?:^|\/)(?:src|tests?|__tests__|fixtures?|\.git|\.env(?:\.[^/]*)?)(?:\/|$)|\.(?:map|ts|tsx|mts|cts|rs|pdb|dSYM|key|pem|p12|pfx)$/i.test(name)) throw new Error('发布资产包含源码、调试符号或敏感文件：' + name);
      if (entry.isDirectory()) pending.push(filename);
      else if (entry.isFile()) {
        if (/\.(?:[cm]?js|css|html)$/i.test(name)) {
          const text = await readFile(filename, 'utf8');
          if (/\/\/[#@]\s*sourceMappingURL\s*=|\/\*[#@]\s*sourceMappingURL\s*=/.test(text)) throw new Error('发布资产包含源码映射引用：' + name);
        }
        files.push(name);
      } else throw new Error('发布资产必须是普通文件');
    }
  }
  if (!files.length) throw new Error('发布资产不能为空');
  return { files: files.sort(), sourceMaps: false, rawApplicationSource: false };
}
