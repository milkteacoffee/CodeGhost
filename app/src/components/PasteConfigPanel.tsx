import { useEffect, useRef, useState } from 'react';
import { PROVIDERS } from '../data/providers';
import { resolvePasteConfig, selectPasteProvider, type PasteSelection } from '../api/pasteConfig/resolve';
import type { PasteCandidates } from '../api/pasteConfig/extract';
import type { PasteResolution } from '../api/pasteConfig/resolve';
import { PasteConfigChoices } from './PasteConfigChoices';
import { maskCredential } from '../api/pasteConfig/keyPatterns';
import { verifyPasteConfig, verifyPasteCodingModel, verifyPasteModelChoice, PasteModelChoiceRequired, selectPasteEconomyModel, type VerifiedPasteConfig } from '../api/pasteConfig/verify';
import { applyPasteConfig, PasteConfigRecoveryError } from '../api/pasteConfig/apply';
import { useAppDispatch } from '../store/store';
import { presentConfigFailure, type ConfigFailurePresentation } from '../api/configFailurePresentation';
import { ConfigFailureNotice } from './ConfigFailureNotice';
import { Tooltip } from './Tooltip';
import { BoundedSelect } from './BoundedSelect';
import './PasteConfigPanel.css';

/** Credentials stay in this component's memory and never enter application state or session storage. */
export function PasteConfigPanel({ initialText = '', onDone, onCancel }: {
  initialText?: string; onDone?: () => void; onCancel?: () => void;
}) {
  const dispatch = useAppDispatch();
  const input = useRef<HTMLTextAreaElement>(null);
  const [failure, setFailure] = useState<ConfigFailurePresentation>();
  const [text, setText] = useState(initialText);
  const [message, setMessage] = useState('把密钥或整段配置粘贴到这里。连接测试会产生少量模型用量。');
  const [keyHelp, setKeyHelp] = useState<PasteResolution['keyHelp']>();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<VerifiedPasteConfig>();
  const [pendingModel, setPendingModel] = useState<PasteModelChoiceRequired>();
  const [pendingModelChoice, setPendingModelChoice] = useState('');
  const pendingModelInput = useRef<HTMLButtonElement>(null);
  const [changingEconomy, setChangingEconomy] = useState(false);
  const [economyChoice, setEconomyChoice] = useState('');
  const [changingModel, setChangingModel] = useState(false);
  const [modelChoice, setModelChoice] = useState('');
  const modelInput = useRef<HTMLButtonElement>(null);
  const [chooseProvider, setChooseProvider] = useState(false);
  const [choices, setChoices] = useState<PasteCandidates>();
  const [selection, setSelection] = useState<PasteSelection>({});
  const [relay, setRelay] = useState(false);
  const [masked, setMasked] = useState('');
  const controller = useRef<AbortController | null>(null);
  const active = useRef(true);
  useEffect(() => { active.current = true; return () => { active.current = false; controller.current?.abort(); }; }, []);
  const connect = async (supplied = text) => {
    if (busy || controller.current && !controller.current.signal.aborted) return;
    setChangingModel(false); setChangingEconomy(false);
    const resolution = resolvePasteConfig(supplied, choices ? selection : undefined);
    setResult(undefined); setPendingModel(undefined); setPendingModelChoice(''); setChooseProvider(false); setFailure(undefined);
    setKeyHelp(resolution.keyHelp); setMessage(resolution.message);
    if (resolution.status === 'needs-choice') { setChoices(resolution.candidates); return; }
    if (resolution.status === 'needs-provider') { setChooseProvider(true); return; }
    if (resolution.status !== 'ready') return;
    const config = resolution.configs[0];
    setMasked(maskCredential(config.apiKey)); setRelay(config.isRelay);
    const run = new AbortController(); controller.current = run;
    setBusy(true); setMessage('正在连接并测试编程工具…');
    try {
      const verified = await verifyPasteConfig(config, run.signal);
      if (!active.current || run.signal.aborted) return;
      setResult(verified); setText(''); setMessage(verified.message);
    } catch (error) {
      if (active.current) {
        if (run.signal.aborted) setMessage('已停止连接，可以重新粘贴。');
        else if (error instanceof PasteModelChoiceRequired) {
          setPendingModel(error); setPendingModelChoice(''); setChoices(undefined); setSelection({}); setText(''); setMessage(error.message);
        } else { setMessage(''); setFailure(presentConfigFailure(error, 'test', [config.apiKey], { providerId: config.providerId, baseUrl: config.baseUrl })); }
      }
    } finally { if (controller.current === run) { controller.current = null; if (active.current) setBusy(false); } }
  };
  const changeModel = async () => {
    if (!result || busy || controller.current || !modelChoice || modelChoice === result.codingModel) return;
    const run = new AbortController(); controller.current = run;
    setBusy(true); setFailure(undefined); setMessage('正在测试选中的模型…');
    try {
      const verified = await verifyPasteCodingModel(result, modelChoice, run.signal);
      if (!active.current || run.signal.aborted) return;
      setResult(verified); setChangingModel(false); setMessage(verified.message);
    } catch (error) {
      if (active.current) {
        setMessage(run.signal.aborted ? '已停止测试，仍保留原来通过的模型。' : '没有切换，仍保留原来通过的模型。');
        if (!run.signal.aborted) setFailure(presentConfigFailure(error, 'test', [], { providerId: result.providerId, baseUrl: result.baseUrl }));
      }
    } finally { if (controller.current === run) { controller.current = null; if (active.current) setBusy(false); } }
  };
  const testModelChoice = async () => {
    if (!pendingModel || !pendingModelChoice || busy || controller.current) return;
    const run = new AbortController(); controller.current = run;
    setBusy(true); setFailure(undefined); setMessage('正在测试选中的模型…');
    try {
      const verified = await verifyPasteModelChoice(pendingModel, pendingModelChoice, run.signal);
      if (!active.current || run.signal.aborted) return;
      setResult(verified); setPendingModel(undefined); setMessage(verified.message);
    } catch (error) {
      if (active.current) {
        setMessage(run.signal.aborted ? '已停止测试，可以选择模型后再测试。' : '所选模型未通过，尚未保存连接。');
        if (!run.signal.aborted) setFailure(presentConfigFailure(error, 'test'));
      }
    } finally { if (controller.current === run) { controller.current = null; if (active.current) setBusy(false); } }
  };
  const pickProvider = (id: string) => {
    if (busy || controller.current) return;
    const supplied = selectPasteProvider(text, selection, id);
    const provider = PROVIDERS.find(item => item.id === id);
    if (!supplied || !provider) return;
    const resolution = resolvePasteConfig(supplied);
      setText(supplied); setChooseProvider(false); setChoices(undefined); setSelection({}); setKeyHelp(resolution.keyHelp);
      setMessage(resolution.status === 'ready'
      ? `已选择 ${provider.name}，点击“识别并连接”测试。` : resolution.message);
  };
  const save = async () => {
    if (!result || busy || controller.current || changingModel || changingEconomy) return;
    const run = new AbortController(); controller.current = run;
    setBusy(true);
    try {
      const target = await applyPasteConfig(result, run.signal);
      if (!active.current || run.signal.aborted) return;
      dispatch({ type: 'SET', payload: { providerId: target.providerId, mmProvider: target.providerId,
        model: target.model, modelSelectionExplicit: true } });
      setText(''); setResult(undefined); setMessage('已保存并选用这个模型，可以开始做项目了。');
      onDone?.();
    } catch (error) { if (active.current) setMessage(error instanceof PasteConfigRecoveryError ? error.message : '未能保存连接，请检查系统凭据与存储后重试。'); }
    finally { if (controller.current === run) { controller.current = null; if (active.current) setBusy(false); } }
  };
  return <section className="paste-config-panel" aria-label="粘贴密钥连接模型">
    <h3>把你拿到的密钥或配置粘贴到这里</h3>
    {!result && !pendingModel && !choices && <textarea ref={input} aria-label="密钥或配置" autoComplete="off" spellCheck={false} value={text} disabled={busy}
      onChange={event => { setText(event.target.value); setChooseProvider(false); setKeyHelp(undefined); }} placeholder="粘贴密钥、环境变量、curl 或整段配置" />}
    {message && <p role="status">{message}</p>}
    {keyHelp && !result && <p>打开 <a href={keyHelp.url} target="_blank" rel="noopener noreferrer">{keyHelp.providerName} 密钥页面</a>，复制密钥后粘贴到上方。</p>}
    {!result && choices && <PasteConfigChoices candidates={choices} selection={selection} disabled={busy} onChange={value => {
      setSelection(value); setFailure(undefined); setChooseProvider(false);
      setMessage('选好后再确认连接，选择本身不会发送请求。');
    }} />}
    {failure && <ConfigFailureNotice failure={failure} disabled={busy} onAction={() => {
      if (busy || failure.action === 'none') return;
      if (failure.action === 'retry') { if (result) void changeModel(); else if (pendingModel) void testModelChoice(); else void connect(); return; }
      if (pendingModel && failure.action === 'model') { pendingModelInput.current?.focus(); return; }
      if (result && failure.action === 'model') { modelInput.current?.focus(); return; }
      if (failure.action === 'budget') {
        dispatch({ type: 'SET', payload: { modalSettings: true, modalModels: false, settingsInitialTab: 'usage' } });
        return;
      }
      setResult(undefined); setPendingModel(undefined); setPendingModelChoice(''); setChangingModel(false); setChangingEconomy(false); setFailure(undefined);
      setChoices(undefined); setSelection({}); setChooseProvider(false);
      requestAnimationFrame(() => input.current?.focus());
    }} />}
    {chooseProvider && <div className="paste-config-choices" aria-label="这个密钥是哪家的">
      {PROVIDERS.filter(provider => provider.type === 'official' && provider.base).map(provider =>
        <Tooltip key={provider.id} label={`选择 ${provider.name}`} description="使用这个厂商的官方地址，随后由你点击连接测试。"><button type="button" className="btn" onClick={() => pickProvider(provider.id)}>{provider.name}</button></Tooltip>)}
      <p>第三方中转站请把连接地址和密钥一并粘贴。</p>
    </div>}
    {pendingModel && <div className="paste-coding-model-choice">
      <label>选择写代码模型<BoundedSelect ref={pendingModelInput} aria-label="选择写代码模型" value={pendingModelChoice} disabled={busy} onChange={event => {
        setPendingModelChoice(event.target.value); setFailure(undefined); setMessage('选好后点击测试，选择本身不会联网。');
      }}><option value="">请选择一个模型</option>{pendingModel.models.map(model => <option key={model} value={model}>{model}</option>)}</BoundedSelect></label>
      <p>目录有 {pendingModel.models.length} 个模型，测试通过后才能保存使用。选择不会联网；点击测试只检查所选模型，可能产生少量用量。</p>
      {relay && <p>这是第三方中转站，测试内容会经过它。</p>}
    </div>}
    {result && <div>
      <strong>已通过测试：{result.providerName}</strong>
      <p>密钥 {masked} · 写代码用：{result.codingModel}</p>
      {!changingModel && !changingEconomy && result.models.length > 1 && <Tooltip label="换一个写代码模型" description="从当前连接的列表选模型，测试通过后再保存。"><button type="button" className="btn" disabled={busy} onClick={() => {
        setModelChoice(result.codingModel); setChangingModel(true); setFailure(undefined);
      }}>换一个写代码模型</button></Tooltip>}
      {changingModel && <div className="paste-coding-model-choice">
        <label>选择写代码模型<BoundedSelect ref={modelInput} aria-label="选择写代码模型" value={modelChoice} disabled={busy} onChange={event => {
          setModelChoice(event.target.value); setFailure(undefined);
        }}>{result.models.map(model => <option key={model} value={model}>{model}</option>)}</BoundedSelect></label>
        <p>选择不会联网。点击测试只检查这个模型，不会自动换成别的模型。</p>
        <div className="paste-config-actions">
          <Tooltip label="测试这个模型" description="向当前连接测试所选模型，可能产生少量用量。"><button type="button" className="btn primary" disabled={busy || modelChoice === result.codingModel} onClick={() => void changeModel()}>测试这个模型</button></Tooltip>
          <Tooltip label="保留原模型" description="放弃这次选择，继续使用原来通过的模型。"><button type="button" className="btn" disabled={busy} onClick={() => {
            setChangingModel(false); setFailure(undefined); setMessage('已保留原来通过的模型，点击“开始使用”后保存。');
          }}>保留原模型</button></Tooltip>
        </div>
      </div>}
      <p>日常只读任务用：{result.economyModel || '本次不设置新模型'}。</p>
      {!changingModel && !changingEconomy && <Tooltip label="更换日常只读模型" description="从当前连接中选择，或保留已有省钱设置。"><button type="button" className="btn" disabled={busy} onClick={() => {
        setEconomyChoice(result.economyModel || ''); setChangingEconomy(true); setFailure(undefined);
      }}>更换日常只读模型</button></Tooltip>}
      {changingEconomy && <div className="paste-coding-model-choice">
        <label>选择日常只读模型<BoundedSelect aria-label="选择日常只读模型" value={economyChoice} disabled={busy} onChange={event => setEconomyChoice(event.target.value)}>
          <option value="">本次不设置新日常模型</option>
          {result.models.map(model => <option key={model} value={model}>{model}</option>)}
        </BoundedSelect></label>
        <p>选择不联网、不额外测试模型能力或价格。是否更省钱取决于厂商计费。</p>
        <div className="paste-config-actions">
          <Tooltip label="确认日常模型" description="仅更新本次选择，点击开始使用后才保存。"><button type="button" className="btn primary" disabled={busy} onClick={() => {
            if (!result || busy || controller.current) return;
            const chosen = selectPasteEconomyModel(result, economyChoice || undefined);
            setResult(chosen); setChangingEconomy(false); setMessage(chosen.message);
          }}>确认日常模型</button></Tooltip>
          <Tooltip label="保留原日常选择" description="放弃这次选择，保留本次连接原来的日常模型。"><button type="button" className="btn" disabled={busy} onClick={() => setChangingEconomy(false)}>保留原日常选择</button></Tooltip>
        </div>
      </div>}
      <p>{result.economyModel ? '开始使用后，将开启只读经济路由并使用上述日常模型；目录推荐不代表已核验价格或工具能力。' : '本次不修改已有省钱设置；已有路由开启时仍按原设置使用。'}</p>
      <p>最近一次验证用量：{result.usage.estimated ? '约 ' : ''}{result.usage.inputTokens + result.usage.outputTokens} token；已计入探活用量。失败或停止的测试也可能产生用量。</p>
      {relay && <p>这是第三方中转站，你的对话内容会经过它。</p>}
      {result.untestedCandidates > 0 && <p>另有 {result.untestedCandidates} 个候选模型未测试。</p>}
    </div>}
    <div className="paste-config-actions">
      {result ? <Tooltip label="开始使用" description="保存已经通过测试的连接，成功后选用这个模型。"><button type="button" className="btn primary" disabled={busy || changingModel || changingEconomy} onClick={() => void save()}>开始使用</button></Tooltip>
        : pendingModel ? <Tooltip label="测试这个模型" description="只向当前连接测试所选模型，测试通过后再保存。"><button type="button" className="btn primary" disabled={busy || !pendingModelChoice} onClick={() => void testModelChoice()}>测试这个模型</button></Tooltip>
        : <Tooltip label={choices ? '确认选择并连接' : '识别并连接'} description="本机识别配置并测试能否帮你写代码，可能产生用量。"><button type="button" className="btn primary" disabled={busy || !text.trim() || Boolean(choices && resolvePasteConfig(text, selection).status === 'needs-choice')} onClick={() => void connect()}>{choices ? '确认选择并连接' : '识别并连接'}</button></Tooltip>}
      {busy && <Tooltip label="停止" description="取消当前连接或保存操作。"><button type="button" className="btn" onClick={() => controller.current?.abort()}>停止</button></Tooltip>}
      {!busy && (result || choices || pendingModel) && <Tooltip label="重新粘贴" description="放弃本次选择和验证结果，填写新的配置。"><button type="button" className="btn" onClick={() => {
        setResult(undefined); setPendingModel(undefined); setPendingModelChoice(''); setChoices(undefined); setSelection({}); setText(''); setFailure(undefined); setChooseProvider(false);
        setMessage('把密钥或整段配置粘贴到这里。连接测试会产生少量模型用量。');
      }}>重新粘贴</button></Tooltip>}
      {onCancel && <Tooltip label="取消配置" description="清除本次粘贴内容并返回对话，保留原有草稿。"><button type="button" className="btn" onClick={() => { controller.current?.abort(); setText(''); setResult(undefined); setPendingModel(undefined); onCancel(); }}>取消配置</button></Tooltip>}
    </div>
    <details><summary>还没有密钥？看看去哪里领</summary>
      <div className="paste-config-choices">{PROVIDERS.filter(provider => provider.consoleUrl && provider.type === 'official').map(provider =>
        <a key={provider.id} href={provider.consoleUrl} target="_blank" rel="noreferrer">{provider.name}</a>)}</div>
    </details>
  </section>;
}
