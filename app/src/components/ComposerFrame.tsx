import {Children,isValidElement,forwardRef,useEffect,useLayoutEffect,useImperativeHandle,useRef,useState,type ReactNode,type HTMLAttributes,type TextareaHTMLAttributes} from 'react';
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

/** 宿主保留自己的键盘/附件事件，文本编辑器结构和视觉只维护一份。 */
export const ComposerEditor=forwardRef<HTMLTextAreaElement,TextareaHTMLAttributes<HTMLTextAreaElement> & {onCopyAll?:()=>void;pasteKey?:string}>(function ComposerEditor({onCopyAll,pasteKey,...props},ref){
  const input=useRef<HTMLTextAreaElement>(null), [menu,setMenu]=useState<{x:number;y:number}|null>(null);
  const [notice,setNotice]=useState<{key?:string;text:string}>();
  const identity=useRef(pasteKey);
  useLayoutEffect(()=>{identity.current=pasteKey;},[pasteKey]);
  useImperativeHandle(ref,()=>input.current!);
  useEffect(()=>{
    const paste=()=>{if(!input.current||input.current.disabled||input.current.readOnly)return;
      setNotice(undefined);
      const key=identity.current,value=input.current.value,start=input.current.selectionStart,end=input.current.selectionEnd;
      void readMessageClipboard().then(content=>{
        const editor=input.current;if(!editor)return;
        if(identity.current!==key||editor.value!==value||editor.disabled||editor.readOnly){setNotice({key:identity.current,text:'输入或会话已变化，请重新粘贴'});return;}
        editor.focus();editor.setSelectionRange(start,end);
        const data=new DataTransfer();data.setData('text/plain',content.text);if(content.html)data.setData('text/html',content.html);
        content.files.forEach(file=>data.items.add(file));
        const unhandled=editor.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));
        if(unhandled&&content.text){
          const next=editor.value.slice(0,start)+content.text+editor.value.slice(end);
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(editor,next);
          editor.dispatchEvent(new Event('input',{bubbles:true}));editor.setSelectionRange(start+content.text.length,start+content.text.length);
        }
      }).catch(()=>setNotice({key:identity.current,text:'无法读取系统剪贴板，请在输入框使用 Ctrl+V'}));
    };
    window.addEventListener(COMPOSER_PASTE_EVENT,paste);return()=>window.removeEventListener(COMPOSER_PASTE_EVENT,paste);
  },[]);
  const copy=()=>{const editor=input.current;setNotice(undefined);if(editor)void copyMessageContent(editor.value.slice(editor.selectionStart,editor.selectionEnd)||editor.value).catch(()=>setNotice({key:identity.current,text:'复制失败，请重试'}));};
  return <><textarea {...props} ref={input} className={'cg-composer-editor '+(props.className??'')}
    onContextMenu={event=>{props.onContextMenu?.(event);if(!event.defaultPrevented){event.preventDefault();setMenu({x:event.clientX,y:event.clientY});}}}/>
    <MessageClipboardMenu position={menu} label="输入复制粘贴" onClose={()=>setMenu(null)} onCopy={onCopyAll??copy} onText={onCopyAll?copy:undefined}/>
    {notice?.key===pasteKey&&notice?.text&&<small role="status">{notice.text}</small>}</>;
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
