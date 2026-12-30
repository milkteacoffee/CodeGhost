import { sanitizePreviewHtml, PREVIEW_CSP } from './artifactPreview';
import { previewResourcePath } from './filePreviewPresentation';
import { validateTextPage, type TextPageLoader } from './textFilePage';

export const MAX_HTML_PREVIEW_BYTES = 4 * 1024 * 1024;
const MAX_ASSET_BYTES = 2 * 1024 * 1024;
const MAX_ASSETS = 24;
const PAGE_TIMEOUT_MS = 8000;
const PREVIEW_TIMEOUT_MS = 20_000;

/** 完整读取同一修订的文档；取消、超时或越界时不采用残缺内容。 */
export async function loadPreviewText(load: TextPageLoader, options: { limit?: number; signal?: AbortSignal } = {}): Promise<string> {
  const chunks: string[] = [];
  let offset = 0, revision: string | undefined, totalBytes: number | undefined;
  const started = Date.now();
  for (;;) {
    options.signal?.throwIfAborted();
    if (Date.now() - started > PREVIEW_TIMEOUT_MS) throw new Error('预览读取超时，请刷新或使用本机浏览器打开');
    const request = { offset, revision };
    const page = validateTextPage(await boundedRead(load(request), options.signal), request);
    options.signal?.throwIfAborted();
    if (totalBytes !== undefined && totalBytes !== page.totalBytes) throw new Error('网页在读取时变化，请刷新预览');
    totalBytes = page.totalBytes;
    if (page.totalBytes > (options.limit ?? MAX_HTML_PREVIEW_BYTES)) throw new Error('文件超过预览上限，请使用源码分页或本机浏览器查看完整内容');
    chunks.push(page.text); revision = page.revision;
    if (page.next === null) return chunks.join('');
    offset = page.next;
  }
}

async function boundedRead<T>(read: Promise<T>, signal?: AbortSignal): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort: (() => void) | undefined;
  try {
    return await Promise.race([read, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('预览读取超时，请刷新重试')), PAGE_TIMEOUT_MS);
      abort = () => reject(signal?.reason ?? new Error('预览已取消'));
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort();
    })]);
  } finally {
    clearTimeout(timer);
    if (abort) signal?.removeEventListener('abort', abort);
  }
}

export interface HtmlPreviewAssets {
  path: string;
  loadText?: (path: string, request: Parameters<TextPageLoader>[0]) => ReturnType<TextPageLoader>;
  loadImage?: (path: string) => Promise<string>;
  signal?: AbortSignal;
}

export interface PreparedHtml {
  html: string;
  notices: string[];
  /** Never set as the host iframe's srcDoc. Only the separate WebView2 may receive this document. */
  interactive?: string;
}

/** 静态预览仅把有界、目录授权内的 CSS 和位图内联。 */
export async function prepareHtmlPreview(source: string, assets: HtmlPreviewAssets): Promise<PreparedHtml> {
  assets.signal?.throwIfAborted();
  const started = Date.now();
  const check = () => {
    assets.signal?.throwIfAborted();
    if (Date.now() - started > PREVIEW_TIMEOUT_MS) throw new Error('网页资源读取超时，请刷新或使用本机浏览器');
  };
  const document = new DOMParser().parseFromString(source, 'text/html');
  const notices = new Set<string>();
  let count = 0, bytes = 0;
  const reserve = (value: string) => {
    bytes += new TextEncoder().encode(value).length;
    if (bytes > MAX_ASSET_BYTES) throw new Error('资源总量超限');
    return value;
  };
  const image = async (from: string, source: string) => {
    if (/^data:image\/(?:png|jpeg|webp|gif|bmp);base64,[a-z\d+/=\s]+$/i.test(source)) return source;
    if (!assets.loadImage || ++count > MAX_ASSETS) throw new Error('图片未载入');
    const path = previewResourcePath(from, source);
    if (!/\.(?:png|jpe?g|webp|gif|bmp)$/i.test(path)) throw new Error('图片类型不支持');
    const result = await boundedRead(assets.loadImage(source), assets.signal);
    if (!/^data:image\/(?:png|jpeg|webp|gif|bmp);base64,[a-z\d+/=\s]+$/i.test(result)) throw new Error('图片回执无效');
    return reserve(result);
  };
  for (const link of document.querySelectorAll('link')) {
    check();
    try {
      if (link.rel !== 'stylesheet' || !assets.loadText || ++count > MAX_ASSETS) throw new Error('样式未载入');
      const path = previewResourcePath(assets.path, link.getAttribute('href') ?? '');
      if (!/\.css$/i.test(path)) throw new Error('样式类型不支持');
      const css = reserve(await loadPreviewText(request => assets.loadText!(path, request), { limit: MAX_ASSET_BYTES, signal: assets.signal }));
      const style = document.createElement('style');
      // CSS中的外部资源仍由CSP阻断，不能把地址变成具有应用权限的请求。
      style.textContent = css.replace(/<\/style/gi, '<\\/style'); link.replaceWith(style);
    } catch { notices.add('部分样式或资源未载入，可用本机浏览器查看'); link.remove(); }
    assets.signal?.throwIfAborted();
  }
  for (const element of document.querySelectorAll('img')) {
    check();
    const src = element.getAttribute('src') ?? '';
    element.removeAttribute('srcset');
    try { element.setAttribute('src', await image(assets.path, src)); }
    catch { element.removeAttribute('src'); notices.add('部分图片未载入，可用本机浏览器查看'); }
    assets.signal?.throwIfAborted();
  }
  for (const element of document.querySelectorAll('[href], [xlink\\:href]')) {
    for (const attribute of ['href', 'xlink:href']) {
      if (!element.getAttribute(attribute)?.startsWith('#')) element.removeAttribute(attribute);
    }
  }
  // 净化只作为辅助；空sandbox和最前置CSP共同隔离应用权限及所有网络请求。
  const markup = document.documentElement.outerHTML;
  const sanitized = sanitizePreviewHtml(markup);
  const dynamic = Array.from(document.scripts).some(script =>
    /^(?:module|(?:text|application)\/(?:java|ecma)script)?$/i.test(script.type.trim()))
    || sanitized.removed.some(label => label.startsWith('内联事件'));
  const csp = `${PREVIEW_CSP}; navigate-to 'none'; frame-src 'none'; connect-src 'none'`;
  return { html: `<!doctype html><meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="referrer" content="no-referrer">${sanitized.html}`,
    notices: [...notices], interactive: dynamic ? markup : undefined };
}

/** Resolve local script files only after a user starts an interactive preview. */
export async function prepareInteractiveDocument(markup: string, assets: HtmlPreviewAssets): Promise<string> {
  const document = new DOMParser().parseFromString(markup, 'text/html');
  const scripts = document.querySelectorAll<HTMLScriptElement>('script[src]');
  const started = Date.now();
  if (scripts.length > MAX_ASSETS) throw new Error('脚本过多，请用本机浏览器打开');
  let remaining = MAX_ASSET_BYTES;
  for (const script of scripts) {
    const source = script.getAttribute('src') ?? '';
    let path: string;
    try { path = previewResourcePath(assets.path, source); }
    catch { throw new Error('无法加载外部脚本，请用本机浏览器打开'); }
    if (!assets.loadText || !/\.m?js$/i.test(path) || script.hasAttribute('integrity')) {
      throw new Error('脚本需要完整浏览器环境，请用本机浏览器打开');
    }
    if (Date.now() - started > PREVIEW_TIMEOUT_MS) throw new Error('脚本读取超时，请重试');
    const code = await loadPreviewText(request => assets.loadText!(path, request), { limit: remaining, signal: assets.signal });
    remaining -= new TextEncoder().encode(code).length;
    script.removeAttribute('src');
    script.textContent = code.replace(/<\/script/gi, '<\\/script');
    if (script.defer && !script.async && script.type !== 'module') document.body.append(script);
  }
  return document.documentElement.outerHTML;
}
