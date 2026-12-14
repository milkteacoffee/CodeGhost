import type { ToolCall, ToolResult } from './tools';
import { commandSucceeded } from './commandOutcome';
import { verificationDigest } from './verificationIdentity';
import { FILE_ENCODINGS } from './fileEncoding';
import type { TextFileIdentity } from './fs';
import { FILE_WINDOW_CHARS, FILE_WINDOW_LINES } from './toolOutput';

function target(path: unknown, workspace: string): string | undefined {
  if (typeof path !== 'string' || !path.trim() || !workspace.trim()) return undefined;
  const root = workspace.replace(/\\/g, '/').replace(/\/$/, '');
  const value = path.replace(/\\/g, '/');
  if (/[^\S ]|[<>|;&`$*?]/.test(value) || value.split('/').some(part => part === '..')) return undefined;
  const full = /^(?:[a-z]:\/|\/)/i.test(value) ? value : `${root}/${value.replace(/^\.\//, '')}`;
  const normalized = full.replace(/\/+/g, '/');
  const windows = /^[a-z]:\//i.test(root);
  const compare = windows ? normalized.toLowerCase() : normalized;
  const base = windows ? root.toLowerCase() : root;
  return compare.startsWith(`${base}/`) ? compare : undefined;
}

export function readCommandTarget(call: ToolCall, workspace: string): string | undefined {
  if (call.name !== 'exec_command' || call.arguments.verification === true) return undefined;
  const command = String(call.arguments.cmd ?? '').toLowerCase();
  if (!['cat', 'type', 'get-content'].includes(command)) return undefined;
  const args = call.arguments.args;
  if (!Array.isArray(args) || !args.every(value => typeof value === 'string')) return undefined;
  const positional = args.filter(value => !['-raw', '-path', '-literalpath'].includes(value.toLowerCase()));
  if (positional.length !== 1 || positional[0].startsWith('-')) return undefined;
  const cwd = call.arguments.cwd;
  if (cwd !== undefined && String(cwd).replace(/\\/g, '/').replace(/\/$/, '').toLowerCase() !== workspace.replace(/\\/g, '/').replace(/\/$/, '').toLowerCase()) return undefined;
  return target(positional[0], workspace);
}

function completeRead(args: Record<string, unknown>, value: unknown): boolean {
  if (Object.keys(args).some(key => key !== 'path' && key !== 'encoding')) return false;
  const plain = typeof value === 'string';
  const body = value as { path?: unknown; text?: unknown; text_identity?: TextFileIdentity } | null;
  const text = plain ? value : body?.text;
  if (typeof text !== 'string' || text.length > FILE_WINDOW_CHARS || text.split(/\r\n|\n|\r/).length > FILE_WINDOW_LINES) return false;
  // 旧宿主只返回完整字符串。带行列范围或字节续页的请求在上面已排除。
  if (plain) return true;
  if (!body || body.path !== args.path || Object.keys(body).some(key => !['path', 'text', 'text_identity'].includes(key))) return false;
  const id = body.text_identity;
  if (!id || id.guessed !== false || id.roundtrip !== true || typeof id.rawSha256 !== 'string'
    || !/^[a-f0-9]{64}$/.test(id.rawSha256) || !FILE_ENCODINGS.some(label => label === id.encoding)
    || !Number.isSafeInteger(id.sourceBytes) || id.sourceBytes < 0 || id.sourceBytes > 2 * 1024 * 1024
    || ![0, 2, 3].includes(id.bomBytes) || id.bomBytes > id.sourceBytes) return false;
  if (args.encoding !== undefined && (typeof args.encoding !== 'string'
    || !['auto', id.encoding.toLowerCase()].includes(args.encoding.trim().toLowerCase()))) return false;
  if (id.encoding === 'UTF-8') {
    return id.bomBytes === (text.startsWith('\ufeff') ? 3 : 0)
      && id.sourceBytes === new TextEncoder().encode(text).length && verificationDigest(text) === id.rawSha256;
  }
  return typeof id.readSha256 === 'string' &&
    verificationDigest([id.rawSha256, id.encoding, id.bomBytes, id.sourceBytes, text].join('\n')) === id.readSha256;
}

export function successfulReadTargets(call: ToolCall, result: ToolResult, workspace: string): string[] {
  if (result.cache?.hit || result.outcomeUnknown || result.stopFailure || result.commandNotStarted) return [];
  if (call.name === 'exec_command' && commandSucceeded(call, result)) {
    const path = readCommandTarget(call, workspace);
    const stdout = result.result?.stdout;
    const truncated = typeof stdout === 'string'
      && /(?:\n\[CodeGhost：输出超过 1 MiB，后续内容已截断[^\n]*\]|\n…（输出已截断）)\s*$/.test(stdout);
    return path && typeof stdout === 'string' && !truncated && result.result?.truncated !== true
      && result.result?.output_truncated !== true ? [path] : [];
  }
  if (call.name === 'read_file' && result.success && completeRead(call.arguments, result.result)) {
    const path = target(call.arguments.path, workspace);
    return path ? [path] : [];
  }
  if (call.name !== 'read_files') return [];
  const requests = call.arguments.files;
  const entries = result.result?.files;
  if (!Array.isArray(requests) || !Array.isArray(entries) || requests.length !== entries.length) return [];
  return requests.flatMap((request, index) => {
    const entry = entries[index];
    if (!request || entry?.success !== true || request.path !== entry.path || !completeRead(request, entry.result)) return [];
    const path = target(request.path, workspace);
    return path ? [path] : [];
  });
}
