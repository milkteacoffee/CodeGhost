import {Children,isValidElement,forwardRef,useCallback,useEffect,useLayoutEffect,useImperativeHandle,useRef,useState,type ReactNode,type HTMLAttributes,type TextareaHTMLAttributes} from 'react';
import type { ComposerEditHistory } from '../api/composerEdits';
import { useComposerEdits } from './useComposerEdits';
import './composer-shared.css';
import './composer-frame.css';
import { copyMessageContent, readMessageClipboard, COMPOSER_PASTE_EVENT } from '../api/messageClipboard';
import { MessageClipboardMenu } from './MessageClipboardMenu';

export function ComposerSurface({ children, className='', ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div {...props} className={'composer-box cg-composer-surface '+className}>{children}</div>;
}

/** PC与IDE共享工具栏顺序和密度，宿主只注入自己的动作。 */
export function ComposerToolbar({children,className='',...props}:HTMLAttributes<HTMLDivElement>){
  const controls = Children.toArray(children).filter(child => !isValidElement<{className?: string}>(child) || child.props.className !== 'cg-composer-divider');
  const left = (child: ReactNode) => isValidElement<{name?: string}>(child) && child.type === ComposerSlot && ['shortcuts', 'project'].includes(child.props.name ?? '');
  return <div {...props} className={'cg-composer-toolbar '+className}>
    <div className="cg-composer-group cg-composer-left">{controls.filter(left)}</div>
    <div className="cg-composer-group cg-composer-right">{controls.filter(child => !left(child))}</div>
  </div>;
}

/** 统一项目、添加、模型和发送的结构，宿主差异只存在于槽内动作。 */
export function ComposerSlot({ name, children, ...props }: HTMLAttributes<HTMLDivElement> & { name: 'project' | 'shortcuts' | 'models' | 'workspace' | 'submit' | 'execution' | 'enhance' | 'context' | 'voice' }) {
  return <div {...props} className={'ctrl-grp ctrl-' + name}>{children}</div>;
}

type EditorProps = TextareaHTMLAttributes<HTMLTextAreaElement> & {
  onCopyAll?: () => void;
  pasteKey?: string;
  localPaste?: boolean;
  editHistory?: ComposerEditHistory;
};

// 经过受控输入的 onChange 和宿主校验，保留原生选择、输入法与光标位置。
function replaceSelection(editor: HTMLTextAreaElement, text: string) {
  const { selectionStart: start, selectionEnd: end } = editor;
  const next = editor.value.slice(0, start) + text + editor.value.slice(end);
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(editor, next);
  const caret = start + text.replace(/\r\n?/g, '\n').length;
  editor.setSelectionRange(caret, caret);
  editor.dispatchEvent(new Event('input', { bubbles: true }));
}

function pasteContent(editor: HTMLTextAreaElement, content: { text: string; html?: string; files?: File[] }) {
  const data = new DataTransfer();
  data.setData('text/plain', content.text);
  if (content.html) data.setData('text/html', content.html);
  content.files?.forEach(file => data.items.add(file));
  // 纯文本和图文都先交给宿主，不能绕过凭据拦截。
  const unhandled = editor.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  if (unhandled && content.text) replaceSelection(editor, content.text);
}

/** 宿主保留业务快捷键和附件校验，编辑器统一键盘、右键和撤销历史。 */
export const ComposerEditor = forwardRef<HTMLTextAreaElement, EditorProps>(function ComposerEditor(
  { onCopyAll, pasteKey, localPaste, editHistory, ...props }, ref
) {
  const input = useRef<HTMLTextAreaElement>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; selected: boolean; canUndo?: boolean; canRedo?: boolean;
    key?: string; revision?: string | number } | null>(null);
  const [notice, setNotice] = useState<{ key?: string; text: string }>();
  const identity = useRef(0);
  const key = useRef(pasteKey);
  const plain = useRef(false);
  const composing = useRef(false);
  useLayoutEffect(() => {
    key.current = pasteKey;
    identity.current++;
    plain.current = false;
    composing.current = false;
  }, [pasteKey, editHistory?.revision]);
  useImperativeHandle(ref, () => input.current!);
  const history = useComposerEdits(input, pasteKey, editHistory);

  const paste = useCallback(async (textOnly = false) => {
    const editor = input.current;
    if (!editor || editor.disabled || editor.readOnly) return;
    setNotice(undefined);
    const version = identity.current, value = editor.value;
    const start = editor.selectionStart, end = editor.selectionEnd;
    try {
      const content = await readMessageClipboard();
      if (!input.current) return;
      if (version !== identity.current || editor.value !== value || editor.disabled || editor.readOnly) {
        setNotice({ key: key.current, text: '输入或会话已变化，请重新粘贴' });
        return;
      }
      editor.focus();
      editor.setSelectionRange(start, end);
      pasteContent(editor, textOnly ? { text: content.text } : content);
    } catch {
      setNotice({ key: key.current, text: '无法读取系统剪贴板，请在输入框使用 Ctrl+V' });
    }
  }, []);
  useEffect(() => {
    if (localPaste) return;
    const receive = () => { void paste(); };
    window.addEventListener(COMPOSER_PASTE_EVENT, receive);
    return () => window.removeEventListener(COMPOSER_PASTE_EVENT, receive);
  }, [localPaste, paste]);

  const copy = async (action: 'all' | 'selection' | 'cut') => {
    const editor = input.current;
    if (!editor) return;
    const version = identity.current;
    const { value, selectionStart: start, selectionEnd: end } = editor;
    const selected = action === 'all' ? value : value.slice(start, end);
    if (!selected) return;
    setNotice(undefined);
    try {
      await copyMessageContent(selected);
      if (action !== 'cut' || !input.current || version !== identity.current) return;
      if (editor.value !== value || editor.readOnly || editor.disabled || start !== editor.selectionStart || end !== editor.selectionEnd) {
        setNotice({ key: pasteKey, text: '输入已变化，已复制并保留原文' });
        return;
      }
      editor.focus();
      history.capture();
      replaceSelection(editor, '');
    } catch {
      setNotice({ key: pasteKey, text: '复制失败，原文已保留' });
    }
  };
  return <><textarea {...props} ref={input} className={'cg-composer-editor ' + (props.className ?? '')}
    onSelect={event => { if (!composing.current) history.capture(); props.onSelect?.(event); }}
    onCompositionStart={event => {
      composing.current = true;
      history.capture();
      history.separate();
      props.onCompositionStart?.(event);
    }}
    onCompositionEnd={event => { composing.current = false; props.onCompositionEnd?.(event); }}
    onBlur={event => { composing.current = false; plain.current = false; history.separate(); props.onBlur?.(event); }}
    onKeyDown={event => {
      const shortcut = !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229 && !event.altKey && (event.ctrlKey || event.metaKey);
      const letter = event.key.toLowerCase();
      plain.current = shortcut && event.shiftKey && letter === 'v';
      if (editHistory && shortcut && (letter === 'z' || (!event.shiftKey && letter === 'y'))) {
        event.preventDefault();
        history.move(event.shiftKey || letter === 'y');
        return;
      }
      props.onKeyDown?.(event);
    }}
    onKeyUp={event => { plain.current = false; props.onKeyUp?.(event); }}
    onPaste={event => {
      history.separate();
      history.capture();
      if (plain.current) {
        plain.current = false;
        event.preventDefault();
        pasteContent(event.currentTarget, { text: event.clipboardData.getData('text/plain') });
        return;
      }
      props.onPaste?.(event);
    }}
    onContextMenu={event => {
      props.onContextMenu?.(event);
      if (event.defaultPrevented) return;
      event.preventDefault();
      const { selectionStart, selectionEnd } = event.currentTarget;
      setMenu({ x: event.clientX, y: event.clientY, selected: selectionStart !== selectionEnd,
        key: pasteKey, revision: editHistory?.revision, ...history.actions() });
    }}/>
    <MessageClipboardMenu position={menu?.key === pasteKey && menu?.revision === editHistory?.revision ? menu : null}
      label="输入复制粘贴" onClose={() => setMenu(null)}
      onCopy={onCopyAll ?? (() => void copy('all'))} onText={onCopyAll ? () => void copy('all') : undefined}
      onPaste={() => void paste()} editor={editHistory ? {
        undo: menu?.canUndo ? () => history.move(false) : undefined,
        redo: menu?.canRedo ? () => history.move(true) : undefined,
        cut: menu?.selected && !props.readOnly ? () => void copy('cut') : undefined,
        copy: menu?.selected ? () => void copy('selection') : undefined,
        pasteText: () => void paste(true),
        select: () => { input.current?.focus(); input.current?.select(); },
      } : undefined}/>
    {notice?.key === pasteKey && notice?.text && <small role="status">{notice.text}</small>}</>;
});

/** 首屏让品牌、输入和示例共用限宽容器，历史会话仍沿用原输入布局。 */
export function ComposerFrame({ children, archived, landing = false }: {
  children: ReactNode; archived: boolean; landing?: boolean;
}) {
  const landingClass = landing ? ' composer--landing flex max-w-[800px] flex-col items-center' : '';
  return <div className={'composer mx-auto w-full' + landingClass + (archived ? ' is-archived' : '')}>
    {children}
  </div>;
}
