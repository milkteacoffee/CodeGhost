// ══════════════════════════════════════════════════
// CodeGhost · 结果预览
//
// 预览的内容是「模型刚写出来的文件」，默认不可信：
// 内嵌预览绝不执行脚本，也绝不发起外部请求。
//
// 三道防线，缺一不可：
//   1. 文本复用原生 read_file；位图/音频走工作区限定的有界附件读取；
//   2. 清洗明显可执行内容（script / iframe / 内联事件 / javascript: URL）；
//   3. 渲染层用 sandbox iframe + CSP 兜底（见 TaskArtifacts.tsx 与 wrapPreviewDocument）。
//
// 正则清洗只是第二层，不宣称能对抗任意混淆的 HTML；
// 真正的兜底是第 3 层——即使清洗漏了什么，沙箱与 CSP 也不会让它执行或联网。
// ══════════════════════════════════════════════════
import { readFile } from './fs';
import { invoke } from '@tauri-apps/api/core';
import { readWorkspaceAttachment, MAX_AUDIO_ATTACHMENT_BYTES, MAX_IMAGE_ATTACHMENT_BYTES } from './attachments';
import type { GeneratedArtifact } from './generation/types';

export type PreviewKind = 'html' | 'markdown' | 'text' | 'image' | 'audio' | 'video' | 'none';

/** 与原生文本 `read_file` 的 MAX_READ_BYTES 对齐；二进制另受附件上限限制。 */
export const PREVIEW_SIZE_LIMIT = 2 * 1024 * 1024;
/** 内嵌展示的字符上限；超出时明确跳过，不静默截断成半截内容。 */
export const PREVIEW_TEXT_LIMIT = 200_000;

const BY_EXTENSION: Record<string, PreviewKind> = {
  html: 'html', htm: 'html',
  md: 'markdown', markdown: 'markdown',
  txt: 'text', log: 'text', json: 'text', csv: 'text', tsv: 'text',
  yaml: 'text', yml: 'text', toml: 'text', ini: 'text', xml: 'text',
  java: 'text', kt: 'text', kts: 'text', cs: 'text', c: 'text', h: 'text', cpp: 'text', cc: 'text', hpp: 'text',
  js: 'text', jsx: 'text', mjs: 'text', cjs: 'text', ts: 'text', tsx: 'text', mts: 'text', cts: 'text', vue: 'text',
  py: 'text', pyw: 'text', go: 'text', rs: 'text', php: 'text', rb: 'text', swift: 'text', dart: 'text', scala: 'text',
  sql: 'text', sh: 'text', ps1: 'text', css: 'text', scss: 'text', less: 'text', svelte: 'text',
  png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image',
  svg: 'image', mp3: 'audio', wav: 'audio', m4a: 'audio', ogg: 'audio',
};

export const MAX_GENERATED_VIDEO_PREVIEW_BYTES = 16 * 1024 * 1024;

export function isGeneratedVideoPreviewEligible(path: string, generated?: GeneratedArtifact): boolean {
  const extension = previewExtension(path);
  const expectedMime = extension === 'mp4' ? 'video/mp4' : extension === 'webm' ? 'video/webm' : '';
  return Boolean(generated && generated.kind === 'video'
    && generated.path.replace(/\\/g, '/') === path.replace(/\\/g, '/') && expectedMime && generated.mime === expectedMime && Number.isSafeInteger(generated.bytes)
    && generated.bytes > 0 && generated.bytes <= MAX_GENERATED_VIDEO_PREVIEW_BYTES
    && /^[a-f0-9]{64}$/i.test(generated.sha256));
}

/** 预览文档的 CSP：阻断一切外部请求，只留内联样式与 data: 图片。 */
export const PREVIEW_CSP = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; media-src data:; form-action 'none'; base-uri 'none'";

/** 会被整段删除的标签：能执行代码或拉取外部内容的都算。 */
const DROPPED_TAGS = ['script', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'base', 'link'] as const;

export function previewExtension(path: string): string {
  const name = path.replace(/\\/g, '/').split('/').pop() ?? '';
  const index = name.lastIndexOf('.');
  return index > 0 ? name.slice(index + 1).toLowerCase() : '';
}

export function classifyPreview(path: string): { kind: PreviewKind; reason?: string } {
  const extension = previewExtension(path);
  if (!extension) return { kind: 'none', reason: '没有扩展名，无法判断预览类型' };
  const kind = BY_EXTENSION[extension];
  return kind ? { kind } : { kind: 'none', reason: `暂不支持预览 .${extension} 文件` };
}

export interface SanitizeResult {
  html: string;
  removedCount?: number;
  /** 被移除的内容类别，用于如实告诉用户「预览里少了什么」。 */
  removed: string[];
}

/**
 * 移除明显可执行的内容。
 *
 * 注意：这是第二层防护，不是唯一防护。渲染侧仍然使用 sandbox iframe 与 CSP，
 * 所以这里的漏网之鱼也不会被执行或联网。
 */
export function sanitizePreviewHtml(input: string): SanitizeResult {
  const removed: string[] = [];
  let removedCount = 0;
  let html = input;
  const drop = (pattern: RegExp, label: string) => {
    const next = html.replace(pattern, () => { removedCount++; return ''; });
    if (next === html) return;
    if (!removed.includes(label)) removed.push(label);
    html = next;
  };
  for (const tag of DROPPED_TAGS) {
    // 先删成对标签（含内容），再删自闭合或未闭合的残留。
    drop(new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}\\s*>`, 'gi'), `<${tag}> 元素`);
    drop(new RegExp(`<${tag}\\b[^>]*\\/?>`, 'gi'), `<${tag}> 元素`);
  }
  // meta refresh 会把预览上下文整个跳走。
  drop(/<meta\b[^>]*http-equiv\s*=\s*["']?\s*refresh\s*["']?[^>]*>/gi, 'meta refresh 跳转');

  const eventAttributes = new Set<string>();
  html = html.replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, match => {
    removedCount++;
    eventAttributes.add(match.trim().split(/\s*=/)[0].toLowerCase());
    return '';
  });
  if (eventAttributes.size) removed.push(`内联事件处理器（${[...eventAttributes].sort().join('、')}）`);

  const executableUrls = new Set<string>();
  html = html.replace(
    /\b(href|src|xlink:href|action|formaction|poster)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi,
    (match, attribute: string, doubleQuoted?: string, singleQuoted?: string, bare?: string) => {
      const value = String(doubleQuoted ?? singleQuoted ?? bare ?? '').trim();
      if (!/^(?:javascript|vbscript)\s*:/i.test(value) && !/^data\s*:\s*text\/html/i.test(value)) return match;
      executableUrls.add(attribute.toLowerCase());
      removedCount++;
      return `${attribute}="about:blank"`;
    },
  );
  if (executableUrls.size) removed.push(`可执行 URL（${[...executableUrls].sort().join('、')}）`);

  return { html, removed, removedCount };
}

export function sanitizePreviewSvg(input: string): SanitizeResult {
  const base = sanitizePreviewHtml(input);
  let html = base.html;
  let removedCount = base.removedCount || 0;
  const removed = [...base.removed];
  const drop = (pattern: RegExp, label: string) => {
    html = html.replace(pattern, () => { removedCount++; if (!removed.includes(label)) removed.push(label); return ''; });
  };
  drop(/<!DOCTYPE(?:[^\[>"']|"[^"]*"|'[^']*')*(?:\[[\s\S]*?\]\s*)?>/gi, 'XML文档类型声明');
  drop(/<!ENTITY[\s\S]*?>/gi, 'XML实体声明');
  for (const tag of ['foreignObject', 'animate', 'animateMotion', 'animateTransform', 'set', 'style']) {
    drop(new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}\\s*>`, 'gi'), `<${tag}>元素`);
    drop(new RegExp(`<${tag}\\b[^>]*\\/?>`, 'gi'), `<${tag}>元素`);
  }
  drop(/<\?[\s\S]*?\?>/g, 'XML处理指令');
  html = html.replace(/\s(href|xlink:href|src)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi, (match, _attribute, quoted, single, bare) => {
    const value = String(quoted ?? single ?? bare ?? '').trim();
    if (/^#[a-zA-Z_][\w:.-]*$/.test(value)) return match;
    if (value !== 'about:blank') removedCount++;
    if (!removed.includes('外部或可执行引用')) removed.push('外部或可执行引用');
    return '';
  });
  drop(/\s(?:style|fill|stroke|filter|clip-path|mask)\s*=\s*(?:"[^"]*(?:url\s*\(|@import|expression\s*\()[^"]*"|'[^']*(?:url\s*\(|@import|expression\s*\()[^']*'|[^\s>]*(?:url\(|@import)[^\s>]*)/gi, 'CSS资源引用');
  if (!/^\s*<svg[\s>]/i.test(html) || !/<\/svg\s*>\s*$/i.test(html)) throw new Error('SVG根元素无效，不能预览');
  return { html, removed, removedCount };
}

/**
 * 预览文档外壳。
 *
 * 用白底深字而不是跟随应用主题：预览的是用户自己的 HTML，
 * 它大概率按浅色画布写的，跟随暗色主题会让内容不可读。
 */
export function wrapPreviewDocument(body: string): string {
  return [
    '<!DOCTYPE html><html><head><meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${PREVIEW_CSP}">`,
    '<style>html,body{margin:0;padding:12px;background:#fff;color:#111;font:13px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif}',
    'img{max-width:100%}pre{overflow:auto}table{border-collapse:collapse}td,th{border:1px solid #ddd;padding:4px 6px}</style>',
    '</head><body>',
    body,
    '</body></html>',
  ].join('');
}

export interface PreviewLoad {
  ok: boolean;
  kind: PreviewKind;
  /** 可内嵌展示的内容；`html` 已清洗并套上 CSP 外壳。 */
  content?: string;
  reason?: string;
  removed?: string[];
  html?: string;
  notice?: string;
}

function cleanReason(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return message.replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200) || '未知错误';
}

/**
 * 读取并准备预览内容。
 *
 * 读取失败（越界、超限、非 UTF-8、非普通文件）都返回 `ok: false` 与原因，
 * 不抛异常——预览失败不应该让整轮任务看起来像出错。
 */
export async function loadPreview(path: string, workspacePath?: string, generated?: GeneratedArtifact): Promise<PreviewLoad> {
  const classified = classifyPreview(path);
  const kind: PreviewKind = isGeneratedVideoPreviewEligible(path, generated) ? 'video' : classified.kind;
  const reason = kind === 'video' ? undefined : classified.reason;
  if (kind === 'none') return { ok: false, kind, reason: reason ?? '该文件不支持内嵌预览' };
  if (kind === 'video') {
    if (!workspacePath || !generated) return { ok: false, kind, reason: '生成视频预览需要成功的产物记录和授权工作区' };
    try {
      const result = await invoke<{ mime: string; size: number; content: string }>('read_generated_video_preview', {
        path, workspacePath, expectedMime: generated.mime, expectedSize: generated.bytes, expectedSha256: generated.sha256,
      });
      const expectedMime = previewExtension(path) === 'mp4' ? 'video/mp4' : 'video/webm';
      if (result.mime !== expectedMime || result.size !== generated.bytes || typeof result.content !== 'string'
        || result.content.length > Math.ceil(MAX_GENERATED_VIDEO_PREVIEW_BYTES / 3) * 4) throw new Error('视频预览响应与生成记录不符');
      const binary = atob(result.content);
      if (binary.length !== result.size || binary.length > MAX_GENERATED_VIDEO_PREVIEW_BYTES) throw new Error('视频预览字节数无效或超过16 MiB');
      const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
      if (typeof crypto.subtle?.digest !== 'function') throw new Error('当前运行环境不支持视频完整性校验');
      const digest = await crypto.subtle.digest('SHA-256', bytes);
      const actualSha256 = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
      if (actualSha256 !== generated.sha256.toLowerCase()) throw new Error('视频预览 SHA-256 与生成记录不符');
      return { ok: true, kind, content: URL.createObjectURL(new Blob([bytes], { type: result.mime })), notice: '仅本机预览；不将视频字节发送给模型' };
    } catch (error) { return { ok: false, kind, reason: `读取失败：${cleanReason(error)}` }; }
  }
  if ((kind === 'image' && previewExtension(path) !== 'svg') || kind === 'audio') {
    if (!workspacePath) return { ok: false, kind, reason: '二进制预览必须明确工作区，不能读取任意本机文件' };
    try {
      const attachment = await readWorkspaceAttachment(path, workspacePath);
      const maximum = kind === 'image' ? MAX_IMAGE_ATTACHMENT_BYTES : MAX_AUDIO_ATTACHMENT_BYTES;
      if (attachment.kind !== kind || attachment.size > maximum || !/^(?:image\/(?:png|jpeg|gif|webp)|audio\/(?:mpeg|wav|mp4|ogg))$/.test(attachment.mime)) throw new Error('二进制预览类型或大小无效');
      return { ok: true, kind, content: `data:${attachment.mime};base64,${attachment.content}`, notice: '仅本机预览；不将素材字节发送给模型' };
    } catch (error) { return { ok: false, kind, reason: `读取失败：${cleanReason(error)}` }; }
  }
  let raw: string;
  try {
    raw = await readFile(path, workspacePath);
  } catch (error) {
    return { ok: false, kind, reason: `读取失败：${cleanReason(error)}` };
  }
  if (raw.length > PREVIEW_TEXT_LIMIT) {
    return { ok: false, kind, reason: `文件超过 ${Math.round(PREVIEW_TEXT_LIMIT / 1000)}K 字符，已跳过内嵌预览` };
  }
  if (previewExtension(path) === 'svg') {
    try {
      const sanitized = sanitizePreviewSvg(raw);
      return { ok: true, kind: 'image', html: wrapPreviewDocument(sanitized.html), removed: sanitized.removed,
        notice: `已移除 ${sanitized.removedCount || 0} 处可执行内容或外部引用；预览与原文件可能不同` };
    } catch (error) { return { ok: false, kind, reason: cleanReason(error) }; }
  }
  if (kind === 'html') {
    const { html, removed } = sanitizePreviewHtml(raw);
    return { ok: true, kind, content: wrapPreviewDocument(html), removed };
  }
  return { ok: true, kind, content: raw };
}
