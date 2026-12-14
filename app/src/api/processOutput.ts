import type { ProcessSnapshot } from './processes';

export interface ProcessOutputCursor {
  stdoutLength: number;
  stderrLength: number;
  // 旧版只有长度的游标允许读取，但无法证明连续性，必须回退当前窗口。
  stdoutFingerprint?: string;
  stderrFingerprint?: string;
}

const MAX_OUTPUT_CHARS = 524288;

/** 校验发生在调用原生桥之前；不把字符串、NaN 或负数静默转换成偏移。 */
export function validateProcessOutputCursor(previous?: ProcessOutputCursor): void {
  if (!previous) return;
  for (const stream of ['stdout', 'stderr'] as const) {
    const length = previous[`${stream}Length`];
    const signature = previous[`${stream}Fingerprint`];
    if (!Number.isInteger(length) || length < 0 || length > MAX_OUTPUT_CHARS) {
      throw new Error(`${stream}_length 必须为0–${MAX_OUTPUT_CHARS}的整数`);
    }
    if (signature !== undefined && (typeof signature !== 'string' || !/^v1:[0-9]{1,6}:[0-9a-f]{8}$/.test(signature)
      || Number(signature.split(':')[1]) !== length)) {
      throw new Error(`${stream}_fingerprint 必须与上次返回的长度和指纹一致`);
    }
  }
}

/** 有界全文 FNV-1a；仅为连续性启发式检测，不是原生序列号或安全身份凭据。 */
function fingerprint(value: string): string {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) hash = Math.imul(hash ^ value.charCodeAt(index), 16777619);
  return `v1:${value.length}:${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

export interface ProcessOutputDelta {
  stdout: string;
  stderr: string;
  cursor: ProcessOutputCursor;
  reset: boolean;
  truncated: boolean;
}

/** 比对新窗口已读前缀的完整指纹，覆盖等长和增长后的滚动；不能恢复已被原生缓冲淘汰的日志。 */
export function processOutputDelta(snapshot: ProcessSnapshot, previous?: ProcessOutputCursor): ProcessOutputDelta {
  validateProcessOutputCursor(previous);
  const cursor = {
    stdoutLength: snapshot.stdout.length, stderrLength: snapshot.stderr.length,
    stdoutFingerprint: fingerprint(snapshot.stdout), stderrFingerprint: fingerprint(snapshot.stderr),
  };
  if (!previous) return { stdout: snapshot.stdout, stderr: snapshot.stderr, cursor, reset: false, truncated: false };
  const reset = (['stdout', 'stderr'] as const).some(stream => {
    const length = previous[`${stream}Length`];
    return length > snapshot[stream].length
      || !previous[`${stream}Fingerprint`]
      || fingerprint(snapshot[stream].slice(0, length)) !== previous[`${stream}Fingerprint`];
  });
  // 任一流不连续时返回双流当前窗口；truncated 表示连续性不确定，不证明一定丢过日志。
  if (reset) return { stdout: snapshot.stdout, stderr: snapshot.stderr, cursor, reset: true, truncated: true };
  return {
    stdout: snapshot.stdout.slice(previous.stdoutLength), stderr: snapshot.stderr.slice(previous.stderrLength),
    cursor, reset: false, truncated: false,
  };
}
