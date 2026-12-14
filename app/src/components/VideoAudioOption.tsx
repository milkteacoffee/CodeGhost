import { useId, useState } from 'react';
import { AudioLines, Info } from 'lucide-react';
import { Tooltip } from './Tooltip';

export function VideoAudioOption({ checked, disabled, onChange }: {
  checked: boolean;
  disabled: boolean;
  onChange: (value: boolean) => void;
}) {
  const helpId = useId();
  const [expanded, setExpanded] = useState(false);
  return <div className="video-audio-option">
    <div className="composer-video-row">
      <label>
        <AudioLines size={16} />
        <span>视频语音转写</span>
        <input type="checkbox" checked={checked} disabled={disabled}
          aria-describedby={helpId} onChange={event => onChange(event.target.checked)} />
      </label>
      <Tooltip label="视频转写说明" placement="top" suppressed={expanded}>
        <button type="button" aria-label="视频转写说明" aria-expanded={expanded} aria-controls={helpId}
          onClick={() => setExpanded(value => !value)}><Info size={14} /></button>
      </Tooltip>
    </div>
    <p id={helpId} hidden={!expanded}>仅对新添加的视频生效。在本机提取第一条音轨，发送时逐次确认是否向语音识别服务发送音频，批准后才会产生外发及费用。</p>
  </div>;
}
