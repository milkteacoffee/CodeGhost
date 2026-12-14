import { useEffect, useId, useRef, useState } from 'react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import * as Dialog from '@radix-ui/react-dialog';
import { Share2, ClipboardCopy, Download } from 'lucide-react';
import { save } from '@tauri-apps/plugin-dialog';
import type { Session } from '../data/types';
import { generateShareContent, inspectSharePrivacy, redactShareContent } from '../api/sessionShare';
import { exportSessionMarkdown, safeSessionFileName } from '../api/sessionExport';
import { copyMessageContent } from '../api/messageClipboard';
import { ActionTooltip } from './ActionTooltip';
import './session-share-menu.css';

type ExportKind = 'copy' | 'file';
interface ExportSnapshot { content: string; filename: string; kind: ExportKind; categories: string[] }

/** 每次操作冻结点击时的会话快照；跨会话卸载后不采用迟到历史或继续旧导出。 */
export function SessionShareMenu({ session, loadSession, onNotice }: {
  session: Session; loadSession: (session: Session) => Promise<Session>; onNotice: (text: string) => void;
}) {
  const [pending, setPending] = useState<ExportSnapshot>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lock = useRef(false), alive = useRef(true), titleId = useId(), descriptionId = useId();
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const finish = async (snapshot: ExportSnapshot, redact: boolean) => {
    if (!alive.current || lock.current) return;
    lock.current = true; setBusy(true); setError('');
    try {
      const content = redact ? redactShareContent(snapshot.content) : snapshot.content;
      if (snapshot.kind === 'copy') {
        await copyMessageContent(content);
        if (alive.current) onNotice('Markdown 已复制到剪贴板');
      } else {
        const target = await save({ title: '导出会话分享', defaultPath: snapshot.filename, filters: [{ name: 'Markdown', extensions: ['md'] }] });
        if (target && alive.current) { await exportSessionMarkdown(target, content); if (alive.current) onNotice('会话分享已导出为 Markdown'); }
      }
      if (alive.current) setPending(undefined);
    } catch { if (alive.current) {
      const message = snapshot.kind === 'copy' ? '复制失败，请重试或导出本地文件' : '会话导出失败，请检查目标位置后重试';
      setError(message); onNotice(message);
    } }
    finally { lock.current = false; if (alive.current) setBusy(false); }
  };
  const prepare = async (kind: ExportKind) => {
    if (lock.current) return;
    lock.current = true; setBusy(true);
    let snapshot: ExportSnapshot | undefined;
    try {
      const full = await loadSession(session);
      if (!alive.current) return;
      const content = generateShareContent(full);
      snapshot = { content, kind, categories: inspectSharePrivacy(content), filename: safeSessionFileName(redactShareContent(full.title) + '-分享') };
      if (snapshot.categories.length) setPending(snapshot);
    } catch { if (alive.current) onNotice('分享内容生成失败，历史记录可能尚未读全，请重试'); }
    finally { lock.current = false; if (alive.current) setBusy(false); }
    if (snapshot && !snapshot.categories.length) await finish(snapshot, false);
  };
  const portal = typeof document === 'undefined' ? undefined : document.getElementById('app') ?? undefined;
  return <>
    <DropdownMenu.Root><ActionTooltip label="分享会话">
      <DropdownMenu.Trigger asChild><button type="button" className="icon-btn" aria-label="分享会话" disabled={busy}><Share2 size={15} /></button></DropdownMenu.Trigger>
    </ActionTooltip><DropdownMenu.Portal container={portal}><DropdownMenu.Content className="cg-share-menu" align="end" sideOffset={6} collisionPadding={8} aria-label="会话导出与分享">
      <DropdownMenu.Item onSelect={() => void prepare('copy')}><ClipboardCopy size={14} />复制摘要（Markdown）</DropdownMenu.Item>
      <DropdownMenu.Item onSelect={() => void prepare('file')}><Download size={14} />导出摘要（Markdown）</DropdownMenu.Item>
    </DropdownMenu.Content></DropdownMenu.Portal></DropdownMenu.Root>
    <Dialog.Root open={Boolean(pending)} onOpenChange={open => { if (!open && !busy) setPending(undefined); }}>
      <Dialog.Portal container={portal}><Dialog.Overlay className="cg-share-overlay" /><Dialog.Content className="cg-share-confirm" aria-labelledby={titleId} aria-describedby={descriptionId}
        onEscapeKeyDown={event => { if (busy) event.preventDefault(); }} onInteractOutside={event => { if (busy) event.preventDefault(); }}>
        <Dialog.Title id={titleId}>检测到可能包含敏感信息</Dialog.Title>
        <Dialog.Description id={descriptionId}>检测到{pending?.categories.join('、')}。将导出点击分享时的会话摘要；请选择脱敏导出，或确认仍要导出原文。内容仅复制到剪贴板或保存到您选择的本地文件。</Dialog.Description>
        {error && <p role="alert">{error}</p>}
        <div><button type="button" className="btn ghost" disabled={busy} onClick={() => setPending(undefined)}>取消</button>
          <button type="button" className="btn ghost" disabled={busy} onClick={() => pending && void finish(pending, false)}>仍导出原文</button>
          <button type="button" className="btn primary" disabled={busy} onClick={() => pending && void finish(pending, true)}>脱敏后导出</button></div>
      </Dialog.Content></Dialog.Portal>
    </Dialog.Root>
  </>;
}
