import './interaction-performance.browser';
import { createRoot, type Root } from 'react-dom/client';
import { ChatFileDialog } from '../components/ChatFileDialog';
import { previewClipboardContent } from '../api/previewClipboard';

// 此夹具验证原生IPC听写，不允许Chrome调用真实识别服务。
Object.assign(window, { SpeechRecognition: undefined, webkitSpeechRecognition: undefined });

const names = Array.from({ length: 160 }, (_, index) => `Mapper${String(index).padStart(3, '0')}.java`);
const content = (path: string) => `// ${path}\npublic class Example {\n`
  + Array.from({ length: 240 }, (_, index) => `  public int value${index}() { return ${index}; }`).join('\n') + '\n}\n';
const controls = { reads: [] as string[], fail: false, hold: '', release: () => {}, copyFail: false, copied: '',
  voice: { receive: (_event: { kind: string; text?: string }) => {}, finish: () => {}, opened: 0 },
  paginated: false, failRead: false, opened: [] as unknown[], failOpen: false, cancelOpen: false,
  root: 'D:/fixture/interaction-project', openedRoot: 'D:/fixture/interaction-project', grant: 0, readTokens: [] as string[],
  browserRequests: [] as Array<Record<string, unknown>>,
  includeResources: false, advanced: false, sniffFiles: {} as Record<string, string[]>,
  verifyClipboard: () => {
    const empty = document.createElement('div');
    let rejected = false;
    try { previewClipboardContent(empty); } catch { rejected = true; }
    if (!rejected) { throw new Error('非源码视图不能复制成代码'); }
    empty.innerHTML = '<div hidden><pre class="cg-code-source">wrong</pre></div><pre class="cg-code-source"></pre>';
    if (previewClipboardContent(empty).text !== '') { throw new Error('空文件复制或隐藏标签隔离失败'); }
  },
  showOther: () => {} };
const original = window.__TAURI_INTERNALS__.invoke;
window.__TAURI_INTERNALS__.invoke = async (command: string, args: any) => {
  if (command === 'recognize_voice_input') {
    controls.voice.opened++;
    controls.voice.receive = event => args.onEvent.onmessage(event);
    return new Promise(resolve => {
      controls.voice.finish = () => resolve(undefined);
      controls.voice.receive({ kind: 'listening' });
    });
  }
  if (command === 'finish_voice_input') { controls.voice.finish(); return undefined; }
  if (command === 'computer_capabilities') return { supported: true, platform: 'windows', windows: [{ id: 'isolated-window', title: '独立测试窗口', processId: 1 }] };
  if (command === 'plugin:dialog|open') return controls.root;
  if (command === 'open_artifact_with') {
    controls.opened.push(args);
    if (controls.failOpen) { throw new Error('合成编辑器打开失败'); }
    return controls.cancelOpen ? 'cancelled' : 'opened';
  }
  if (command !== 'local_file_browser') return original(command, args);
  const request = args.request;
  controls.browserRequests.push(request);
  if (request.action === 'open') controls.openedRoot = request.root;
  if (request.action === 'open' || request.action === 'list') return {
    root: controls.openedRoot, token: 'preview-fixture-' + (request.action === 'open' ? ++controls.grant : controls.grant), path: '', omitted: false,
    entries: request.path === 'empty-folder' ? [] : request.path === 'nested' ? [{ name: 'deep.ts', path: 'nested/deep.ts', directory: false },
      { name: 'Mapper000.java', path: 'nested/Mapper000.java', directory: false }]
      : [...names.map(name => ({ name, path: name, directory: false })), { name: 'nested', path: 'nested', directory: true },
        ...(controls.advanced ? [{ name: 'empty-folder', path: 'empty-folder', directory: true },
          ...['.env.develop', '.constant', 'brackets.ts', 'legacy.txt'].map(name => ({ name, path: name, directory: false }))] : []),
        ...Object.entries(controls.sniffFiles).map(([name, pages]) => ({ name, path: name, directory: false, bytes: new TextEncoder().encode(pages.join('')).length })),
        ...(controls.includeResources ? ['guide.md', 'page.html', 'tiny.png', 'report.pdf']
          .map(name => ({ name, path: name, directory: false })) : [])],
  };
  if (request.action === 'read') {
    if (controls.failRead) throw new Error('合成导航读取失败');
    if (request.path === 'tiny.png') { return { path: request.path, kind: 'image', content: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+kXWQAAAAASUVORK5CYII=' }; }
    return { path: request.path, kind: 'text', content: content(request.path) };
  }
  if (request.action === 'readPage') {
    controls.readTokens.push(request.token);
    controls.reads.push(request.path);
    if (request.path === controls.hold) await new Promise<void>(resolve => { controls.release = resolve; });
    if (controls.fail) throw new Error('合成文件暂时无法读取');
    if (Object.hasOwn(controls.sniffFiles, request.path)) {
      const pages = controls.sniffFiles[request.path];
      const bytes = pages.map(text => new TextEncoder().encode(text).length);
      const offset = request.offset ?? 0;
      let index = 0, position = 0;
      while (index < pages.length - 1 && position < offset) position += bytes[index++];
      if (position !== offset) throw new Error('合成分页位置不正确');
      const end = offset + bytes[index];
      return { text: pages[index], offset, end, next: index < pages.length - 1 ? end : null,
        totalBytes: bytes.reduce((sum, value) => sum + value, 0), revision: 'd'.repeat(64), encoding: 'UTF-8' };
    }
    if (request.path === '.env.develop' || request.path === '.constant' || request.path === 'brackets.ts' || request.path === 'legacy.txt') {
      const text = request.path === 'brackets.ts' ? 'const sample = ({ items: [1, { value: 2 }] }); // synthetic\n'
        : request.path === 'legacy.txt' ? '配置=合成文本\n' : '# synthetic only\nAPP_NAME="sample"\nPORT=3306\n';
      const legacy = request.path === 'legacy.txt';
      const end = legacy ? text.length * 2 + 2 : new TextEncoder().encode(text).length;
      return { text, offset: 0, end, next: null, totalBytes: end, revision: 'c'.repeat(64), encoding: legacy ? request.encoding ?? 'UTF-16LE' : 'UTF-8' };
    }
    if (controls.paginated) {
      const first = '// first page\n'; const second = '// second page\npublic int selected = 7;\n// end\n';
      const offset = request.offset ?? 0;
      const boundary = new TextEncoder().encode(first).length;
      return { text: offset ? second : first, offset, totalBytes: boundary + new TextEncoder().encode(second).length,
        next: offset ? null : boundary, revision: 'b'.repeat(64) };
    }
    const text = request.path === 'guide.md' ? '# 示例说明\n![示例](tiny.png)\n'
      : request.path === 'page.html' ? '<!doctype html><link rel="stylesheet" href="style.css"><h1>本机网页</h1><img src="tiny.png">'
      : request.path === 'style.css' ? 'h1 { color: green; }' : content(request.path);
    return { text, offset: 0, totalBytes: new TextEncoder().encode(text).length, next: null, revision: 'a'.repeat(64) };
  }
  if (request.action === 'close') return {};
  if (request.action === 'openExternal' || request.action === 'openWeb') { controls.opened.push(request); return {}; }
  throw new Error('预览夹具拒绝文件写入、外部打开或其他操作：' + request.action);
};
Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => {
  if (controls.copyFail) throw new Error('合成剪贴板不可用');
  controls.copied = text;
} } });
let other: Root | undefined;
controls.showOther = () => {
  if (!other) { const host = document.createElement('div'); document.body.append(host); other = createRoot(host); }
  other.render(<ChatFileDialog path="other-result.txt" onClose={() => other!.render(null)}>
    <button id="preview-nested-escape" onKeyDown={event => { if (event.key === 'Escape') event.preventDefault(); }}>保留内层Escape</button>
    <p>第二个来源的预览</p>
  </ChatFileDialog>);
};
Object.assign(window, { __previewDockFixture: controls });
