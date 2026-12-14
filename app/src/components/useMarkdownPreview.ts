import { useEffect, useEffectEvent, useState } from 'react';
import type { Root } from 'mdast';
import { loadMarkdownPreview, markdownPages } from '../api/filePreviewPresentation';
import type { TextPageLoader } from '../api/textFilePage';

interface Preview {
  pages?: string[]; index?: number; plain?: boolean; requestedIndex?: number;
  path: string; revision: number; content?: string; tree?: Root; tooLarge?: boolean; error?: string;
}

export function useMarkdownPreview(path: string, enabled: boolean, revision: number, load: TextPageLoader) {
  const [result, setResult] = useState<Preview>();
  const [turn, setTurn] = useState<{ path: string; revision: number; index: number }>();
  const [first, setFirst] = useState<{ path: string; revision: number; text: string }>();
  const current = result?.path === path ? result : undefined;
  const read = useEffectEvent(load);
  const previous = useEffectEvent(() => current);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    let worker: Worker | undefined;
    const stop = () => { controller.abort(); worker?.terminate(); clearTimeout(timer); };
    const finish = (value: Partial<Preview>) => {
      if (controller.signal.aborted) return;
      stop();
      setFirst(undefined);
      setResult({ path, revision, requestedIndex: cached?.index, ...value });
    };
    const fail = (error: string) => {
      const old = previous();
      finish({ content: old?.content, tree: old?.tree, pages: old?.pages, index: old?.index, plain: old?.plain,
        error: old?.content !== undefined ? error + '，仍显示上次内容。' : error });
    };
    const timer = setTimeout(() => fail('预览超时，可切换源码或重试'), 30000);
    const showFirst = (text: string) => {
      if (previous()?.content === undefined) setFirst({ path, revision, text: text.slice(0, 4096) });
    };
    const cached = turn?.path === path && turn.revision === revision ? turn : undefined;
    const open = async () => {
      const pages = (cached && previous()?.pages) ?? await loadMarkdownPreview(request => read(request), controller.signal, showFirst)
        .then(value => value.text === undefined ? undefined : markdownPages(value.text));
      if (controller.signal.aborted) return;
      if (!pages) return finish({ tooLarge: true });
      const old = previous();
      const index = Math.min(cached?.index ?? old?.index ?? 0, pages.length - 1);
      const content = pages[index];
      const view = { content, pages, index };
      if (old?.content === content && !old.plain) return finish({ ...view, tree: old.tree });
      if (content.length < 8192 && !/[^\n]{1024}/.test(content)) return finish(view);
      showFirst(content);
      worker = new Worker(new URL('./markdownPreview.worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = ({ data }: MessageEvent<Root | null>) => {
        if (data) finish({ ...view, tree: data });
        else finish({ ...view, plain: true, error: '本页结构过于复杂，显示原文，可继续翻页。' });
      };
      worker.onerror = event => { event.preventDefault(); fail('文档排版失败，请切换源码查看'); };
      worker.postMessage(content);
    };
    void open().catch(cause => {
      if (!controller.signal.aborted) fail(cause instanceof Error ? cause.message : '文档读取失败');
    });
    return stop;
  }, [path, revision, enabled, turn]);
  const go = (index: number) => {
    if (current?.pages && current.pages[index] !== undefined) setTurn({ path, revision, index });
  };
  const turning = turn?.path === path && turn.revision === revision && turn.index !== current?.requestedIndex;
  return { current, go, turning, pending: enabled && (current?.revision !== revision || turning),
    first: first?.path === path && first.revision === revision ? first.text : undefined };
}
