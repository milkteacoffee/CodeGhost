import { readFile } from './fs';

const MAX_PREVIEW_CHARACTERS = 256 * 1024;
const MAX_PREVIEW_LINES = 2_000;
const FILE_READ_TIMEOUT_MS = 15_000;

export function reviewFilePreview(text: string) {
  const lines = text.slice(0, MAX_PREVIEW_CHARACTERS).split(/\r?\n/);
  return { lines: lines.slice(0, MAX_PREVIEW_LINES), truncated: text.length > MAX_PREVIEW_CHARACTERS || lines.length > MAX_PREVIEW_LINES };
}

export function loadReviewFileContent(request: { path: string; workspacePath: string }, dependencies = { read: readFile, timeoutMs: FILE_READ_TIMEOUT_MS }): Promise<string> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('读取文件超时，请重试。')), dependencies.timeoutMs);
    Promise.resolve().then(() => dependencies.read(request.path, request.workspacePath))
      .then(resolve, reject).finally(() => clearTimeout(timer));
  });
}
