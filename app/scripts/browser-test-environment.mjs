import { statSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

function existingFile(name, input) {
  const value = input?.trim();
  if (!value || !isAbsolute(value)) {
    throw new Error(`${name} 必须显式指定已有文件的绝对路径；不安装依赖或读取个人配置`);
  }
  let metadata;
  try {
    metadata = statSync(value);
  } catch {
    throw new Error(`${name} 文件不可用；不自动寻找其他工具的安装目录`);
  }
  if (!metadata.isFile()) {
    throw new Error(`${name} 必须指向文件，不能指向目录`);
  }
  return value;
}

export function browserTestEnvironment(scriptUrl, env = process.env) {
  const appRoot = fileURLToPath(new URL('../', scriptUrl));
  const modulePath = existingFile('CODEGHOST_BROWSER_MODULE', env.CODEGHOST_BROWSER_MODULE);
  const browser = existingFile('CODEGHOST_BROWSER_EXE', env.CODEGHOST_BROWSER_EXE);
  const versionHistory = existingFile('CODEGHOST_VERSION_HISTORY_PATH', env.CODEGHOST_VERSION_HISTORY_PATH ??
    join(appRoot, 'src', 'data', 'versionHistory.generated.ts'));
  return { appRoot: resolve(appRoot), repositoryRoot: resolve(appRoot, '..'), node: process.execPath,
    moduleUrl: pathToFileURL(modulePath).href, browser, versionHistory };
}
