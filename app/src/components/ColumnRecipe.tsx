import { useRef, useState } from 'react';
import type { LocalToolContract } from '../api/localToolTypes';
import { applyColumnRecipe, exportColumnRecipe, readColumnRecipe } from '../api/columnRecipe';

export function ColumnRecipe({ contract, disabled, onChange }: {
  contract: LocalToolContract; disabled: boolean; onChange: (value: LocalToolContract) => void;
}) {
  const [text, setText] = useState('');
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(false);
  const [preview, setPreview] = useState<ReturnType<typeof readColumnRecipe>>();
  const input = useRef<HTMLInputElement>(null);
  const reset = (value: string) => { setText(value); setNotice(''); setPreview(undefined); };
  const fail = (error: unknown) => setNotice(error instanceof Error ? error.message : '列规则处理失败。');
  return <details className="local-tool-details">
    <summary>导入或复制公开 CSV 列规则</summary>
    <p>第一行是输入表头，第二行是要保留的列。只处理列名，不导入样本或权限。</p>
    <input type="file" ref={input} hidden accept=".csv" aria-label="选择列规则文件" disabled={disabled || loading}
      onChange={async event => {
        const file = event.target.files?.[0];
        if (!file) return;
        event.target.value = '';
        reset(''); setLoading(true);
        try {
          if (file.size > 65536) throw Error('文件不能超过 64 KiB。');
          const value = new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer());
          const parsed = readColumnRecipe(value);
          setText(value); setPreview(parsed);
        } catch (error) { fail(error); } finally { setLoading(false); }
      }} />
    <textarea aria-label="两行 CSV 列规则" rows={3} maxLength={65536} placeholder={'id,item,quantity\nitem,id'}
      disabled={disabled || loading} value={text} onChange={event => reset(event.target.value)} />
    <div className="local-tool-actions">
      <button type="button" disabled={disabled || loading} onClick={() => input.current?.click()}>选择规则文件</button>
      <button type="button" disabled={disabled || loading || !text} onClick={() => {
        try { setPreview(readColumnRecipe(text)); setNotice(''); } catch (error) { fail(error); }
      }}>预览列规则</button>
      <button type="button" disabled={disabled || loading} onClick={async () => {
        try { await navigator.clipboard.writeText(exportColumnRecipe(contract)); setNotice('已复制当前草稿的列规则。'); }
        catch (error) { fail(error); }
      }}>复制草稿列规则</button>
    </div>
    {preview && <><pre>{'输入列  '+JSON.stringify(preview.input)+'\n输出列  '+JSON.stringify(preview.output)}</pre>
      <p>替换后使用逗号和可空文本列，清除原映射、过滤和唯一键。保留工具名称和标识，需重新冻结和验证。</p>
      <button type="button" disabled={disabled || loading} onClick={() => {
        onChange(applyColumnRecipe(contract,text)); reset(''); setNotice('列规则已应用到草稿，尚未激活。');
      }}>确认替换草稿规则</button></>}
    {notice && <p role="status">{notice}</p>}
  </details>;
}
