import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ResourceFilePreview } from '../components/ResourceFilePreview';
import { prepareHtmlPreview, prepareInteractiveDocument } from '../api/htmlFilePreview';
import { LocalFileBrowser } from '../components/LocalFileBrowser';
import { FilePreviewLayout } from '../components/FilePreviewLayout';
import '../globals.css';
import '../design.css';

const hash = 'a'.repeat(64);
const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aLj8AAAAASUVORK5CYII=';
const source = '<!doctype html><html><head><link rel="stylesheet" href="styles.css"></head><body>'
  + '<h1>主区网页预览</h1><img src="assets/test.png"><a href="https://outside.invalid">外部链接</a>'
  + '<script>parent.__unsafeExecuted=true;fetch("https://outside.invalid")</script>'
  + '<div>' + 'a'.repeat(935331) + '</div><footer>完整页尾</footer></body></html>';
const controls = { reads: 0, opens: 0, office: 0, nativeOpens: 0, fail: false, failAssets: false, hold: false, release: () => {}, source,
  prepareHtmlPreview, prepareInteractiveDocument, image, runtime: [] as Record<string, unknown>[], scriptReads: 0 };
const bytes = new TextEncoder().encode(source);
const readPage = (offset: number) => {
  const end = Math.min(offset + 16 * 1024, bytes.length);
  return { text: new TextDecoder().decode(bytes.slice(offset, end)), offset, totalBytes: bytes.length,
    next: end === bytes.length ? null : end, revision: hash };
};
Object.assign(window, { isTauri: true, __TAURI_INTERNALS__: { invoke: async (command: string, args: { request?: Record<string, unknown>; owner?: string }) => {
  if (command === 'plugin:dialog|open') return 'D:/fixture';
  const r = args?.request;
  if (command === 'html_file_preview') {
    controls.runtime.push({ ...r, owner: args.owner });
    return r?.action === 'close' ? 'closed' : 'ready';
  }
  if (command !== 'local_file_browser') throw Error('未授权夹具调用');
  if (r?.action === 'open') return { root: 'D:/fixture', token: 'fixture', path: '', omitted: false,
    entries: [{ name: 'index.html', path: 'pages/index.html', directory: false }] };
  if (r?.action === 'readPage') {
    if (r.path === 'pages/styles.css') { const text = 'h1{color:green}'; return { text, offset: 0, totalBytes: text.length, next: null, revision: hash }; }
    return readPage(Number(r.offset));
  }
  if (r?.action === 'read') return r.path === 'pages/assets/test.png' ? { kind: 'image', content: image }
    : { path: 'pages/index.html', kind: 'text', content: source.slice(0, 1024) };
  if (r?.action === 'openWeb') { controls.nativeOpens++; return { opened: true }; }
  if (r?.action === 'close') return {};
  throw Error('未授权夹具操作');
} } });
Object.assign(window, { __htmlFixture: controls });
export function Fixture() {
  const [path, setPath] = useState('pages/index.html');
  return <FilePreviewLayout><main style={{ height: '100vh', display: 'flex', flexDirection: 'column' }}>
    <nav><button onClick={() => setPath('pages/index.html')}>网页</button><button onClick={() => setPath('pages/dynamic.html')}>动态页</button><button onClick={() => setPath('report.xlsx')}>Office</button><button onClick={() => setPath('tree')}>文件树</button></nav>
    {path === 'tree' ? <LocalFileBrowser /> : <ResourceFilePreview key={path} path={path} loadPage={async request => {
      controls.reads++;
      if (controls.hold) await new Promise<void>(resolve => { controls.release = resolve; });
      if (controls.fail) throw Error('文件暂时不可读');
      if (path === 'pages/dynamic.html') {
        const text = '<script src="render.js" defer></script><canvas width="20" height="20"></canvas>';
        return { text, offset: 0, next: null, totalBytes: text.length, revision: hash };
      }
      return readPage(request.offset);
    }} loadText={async path => {
      if (controls.failAssets) throw Error('样式不可读');
      if (path === 'pages/render.js') {
        controls.scriptReads++;
        const text = 'document.querySelector("canvas").getContext("2d").fillRect(0,0,20,20)';
        return { text, offset: 0, next: null, totalBytes: text.length, revision: hash };
      }
      if (path !== 'pages/styles.css') throw Error('范围错误');
      const text = 'h1 { color: rgb(19, 120, 54); } div { overflow-wrap:anywhere }';
      return { text, offset: 0, next: null, totalBytes: text.length, revision: hash };
    }} loadImage={async source => { if (controls.failAssets || source !== 'assets/test.png') throw Error('图片范围错误'); return image; }}
    onOpenBrowser={async () => { controls.opens++; }} onOpenExternal={async () => { controls.office++; if (controls.fail) throw Error('未安装关联程序'); }} />}
  </main></FilePreviewLayout>;
}
createRoot(document.getElementById('app')!).render(<Fixture />);
