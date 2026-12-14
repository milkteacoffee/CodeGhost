// ══════════════════════════════════════════════════
// CodeGhost · 本机预览地址识别
//
// 开发服务器启动后会把地址打在输出里（Vite 打 Local、CRA 打 Local + On Your Network…），
// 用户本来要自己从一堆日志里把它捞出来复制粘贴。这里做的是：从进程输出里认出那个地址。
//
// **只认本机地址**。dev server 常带 `--host` 一起打印局域网地址（192.168.x.x），
// 预览按钮如果把用户引到局域网地址上，等于在劝他把开发服务器暴露给整个网段。
// 局域网地址被识别出来后一律不生成入口，并把原因回传给界面。
//
// 协议放宽在原生侧（`open_local_preview_url`）另做一次校验：
// 前端只负责「认出地址」，能不能打开由原生白名单说了算，两层不合并。
// ══════════════════════════════════════════════════

/** 只扫描输出前 8K：dev server 的就绪横幅都在开头，长日志里瞎猜容易误报。 */
export const PREVIEW_SCAN_LIMIT = 8_192;

/** 视为「本机」的主机名。`0.0.0.0` / `::` 是「监听全部网卡」，本机一定可达，归一到回环。 */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0', '::', '[::1]', '[::]']);

export interface PreviewUrlCandidate {
  url: string;
  host: string;
  /** 是否为本机地址；非本机地址不会生成预览入口。 */
  local: boolean;
}

export interface PreviewDetection {
  /** 可打开的预览地址（已归一）。没有本机地址时为 undefined。 */
  url?: string;
  /** 只发现了非本机地址时，这里给出被拒绝的主机名，供界面解释原因。 */
  rejectedHost?: string;
}

export function isLocalHost(host: string): boolean {
  return LOCAL_HOSTS.has(host.trim().toLowerCase());
}

/** `0.0.0.0` / `::` 归一到回环，保证原生侧白名单能通过，也保证浏览器真的能连上。 */
export function normalizePreviewUrl(raw: string): string | undefined {
  let parsed: URL;
  try { parsed = new URL(raw.trim()); } catch { return undefined; }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
  if (!parsed.port && parsed.protocol === 'http:' && !['80', ''].includes(parsed.port)) return undefined;
  const host = parsed.hostname.toLowerCase();
  if (!isLocalHost(host)) return undefined;
  // URL 对 IPv6 会带方括号；直接改 hostname 会得到非法 URL，所以按 host 重写。
  if (host === '0.0.0.0' || host === '::' || host === '[::]') parsed.hostname = '127.0.0.1';
  else if (host === '::1' || host === '[::1]') parsed.hostname = '[::1]';
  return parsed.toString();
}

/** dev server 输出里跟在地址后面的框线、括号、标点都要切掉。 */
const URL_PATTERN = /https?:\/\/[A-Za-z0-9._~:/?#\[\]@!$&'*+=%-]{1,2048}/g;
const TRAILING_PUNCTUATION = /[.,;:!?、。；：！？）】」』>]+$/;

/** 从一段输出里收集所有候选地址（含非本机地址，供调用方解释拒绝原因）。 */
export function collectPreviewCandidates(text: string): PreviewUrlCandidate[] {
  const candidates: PreviewUrlCandidate[] = [];
  const seen = new Set<string>();
  for (const match of text.slice(0, PREVIEW_SCAN_LIMIT).matchAll(URL_PATTERN)) {
    const trimmed = match[0].replace(TRAILING_PUNCTUATION, '');
    let parsed: URL;
    try { parsed = new URL(trimmed); } catch { continue; }
    // 端口必须落在合法区间；`http://localhost:0` 这种不是可访问的地址。
    const port = Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80));
    if (!Number.isInteger(port) || port < 1 || port > 65535) continue;
    const host = parsed.hostname.toLowerCase();
    const key = `${host}:${port}`;
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push({ url: parsed.toString(), host, local: isLocalHost(host) });
  }
  return candidates;
}

/**
 * 从进程输出里认出预览地址。
 *
 * 取**最后一个**本机地址：dev server 通常先打 Local 再打 Network，
 * 而 Network 往往是局域网地址——先过滤掉非本机地址再取最后一个，
 * 这样 Vite / CRA 这类输出都能正确选中 Local 那一行。
 */
export function detectPreviewUrl(text: string): PreviewDetection {
  const candidates = collectPreviewCandidates(text);
  const local = candidates.filter(candidate => candidate.local);
  if (local.length) {
    const url = normalizePreviewUrl(local.at(-1)!.url);
    if (url) return { url };
  }
  const rejected = candidates.find(candidate => !candidate.local);
  return rejected ? { rejectedHost: rejected.host } : {};
}

export interface PreviewOutputState {
  stdoutTail: string;
  stderrTail: string;
}

const PREVIEW_WINDOW_OVERLAP = PREVIEW_SCAN_LIMIT / 2;
/** Scan bounded overlapping windows so a ready URL remains detectable across output chunks. */
export function updatePreviewOutput(state: PreviewOutputState, raw: unknown): { state: PreviewOutputState; detection: PreviewDetection } {
  if (!raw || typeof raw !== 'object') return { state, detection: {} };
  const record = raw as Record<string, unknown>;
  const reset = record.output_reset === true || record.output_truncated === true;
  let detection: PreviewDetection = {};
  const scan = (previous: string, next: unknown) => {
    const chunk = typeof next === 'string' ? next.slice(-PREVIEW_SCAN_LIMIT * 64) : '';
    const combined = `${reset ? '' : previous}${chunk}`;
    const lastBreak = Math.max(combined.lastIndexOf('\n'), combined.lastIndexOf('\r'));
    const completeLength = lastBreak + 1;
    const firstOffset = reset ? Math.max(0, completeLength - PREVIEW_SCAN_LIMIT * 64) : 0;
    for (let offset = firstOffset; offset < completeLength; offset += PREVIEW_SCAN_LIMIT - PREVIEW_WINDOW_OVERLAP) {
      const found = detectPreviewUrl(combined.slice(offset, Math.min(offset + PREVIEW_SCAN_LIMIT, completeLength)));
      if (found.url) detection = found;
      else if (!detection.url && found.rejectedHost) detection = found;
    }
    return reset ? '' : combined.slice(-PREVIEW_SCAN_LIMIT);
  };
  const nextState = {
    stdoutTail: scan(state.stdoutTail, record.stdout),
    stderrTail: scan(state.stderrTail, record.stderr),
  };
  return { state: nextState, detection };
}

/** 从工具结果对象里取输出文本。字段名随工具不同，全部尝试一遍即可。 */
function outputTextOf(raw: unknown): string {
  if (!raw || typeof raw !== 'object') return '';
  const record = raw as Record<string, unknown>;
  return ['stdout', 'stderr', 'output', 'text', 'summary', 'message']
    .map(key => (typeof record[key] === 'string' ? record[key] as string : ''))
    .filter(Boolean)
    .join('\n');
}

export function detectPreviewFromResult(raw: unknown): PreviewDetection {
  return detectPreviewUrl(outputTextOf(raw));
}

/** 界面提示文案：认出地址、被拒绝、没认出，三种情况都要说清楚。 */
export function describePreviewDetection(detection: PreviewDetection): string {
  if (detection.url) return `已识别本机预览地址：${detection.url}`;
  if (detection.rejectedHost) {
    return `输出里只有非本机地址 ${detection.rejectedHost}，未生成预览入口——预览只打开本机回环地址，避免把开发服务器引到局域网。`;
  }
  return '输出里没有可识别的本机预览地址。';
}
