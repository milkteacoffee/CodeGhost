export function VideoAudioOption({ checked, disabled, onChange }: {
  checked: boolean;
  disabled: boolean;
  onChange: (value: boolean) => void;
}) {
  return <div className="video-audio-option">
    <label><input type="checkbox" checked={checked} disabled={disabled}
      aria-describedby="video-audio-help" onChange={event => onChange(event.target.checked)} />
      同时转写新视频的声音
    </label>
    <p id="video-audio-help">仅对之后添加的视频生效。发送前会确认转写服务和费用。</p>
    <details><summary>视频处理说明</summary><p>默认只分析采样画面。开启后先在本机提取第一条音轨；发送时逐次确认是否向语音识别服务发送音频，批准后才会产生外发及费用。</p></details>
  </div>;
}
