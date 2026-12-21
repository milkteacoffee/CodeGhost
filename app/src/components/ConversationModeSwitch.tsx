import { I } from './Icons';
import { Tooltip } from './Tooltip';
import './conversation-start.css';

export function ConversationModeSwitch({ project, disabled, defaultPath, onDefault, onBrowse }: {
  project: boolean; disabled: boolean; defaultPath: string; onDefault: () => void; onBrowse: () => void;
}) {
  return <div className="new-conversation-modes" role="group" aria-label="选择工作目录">
    <Tooltip label="普通对话" description={defaultPath ? '使用默认目录 ' + defaultPath : '使用默认保存位置，可在输入区更改。'}>
      <button type="button" aria-pressed={!project} disabled={disabled} onClick={onDefault}><I name="i-chat" size={16} />普通对话</button>
    </Tooltip>
    <button type="button" aria-pressed={project} disabled={disabled} onClick={onBrowse}><I name="i-folder" size={16} />打开已有项目</button>
  </div>;
}
