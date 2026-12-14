import {useEffect,useRef,useState} from 'react';
import {SettingsDisclosure} from './SettingsDisclosure';
import {geminiCacheObjects,type GeminiCachePlan} from '../api/geminiCacheObjects';
import {geminiCacheRoute,type GeminiCacheObject,type GeminiCacheEndpoint} from '../api/geminiCacheState';
import {readGeminiCacheTemplate} from '../api/geminiCacheTemplate';
import {recentGeminiTextTemplate} from '../api/geminiTextTemplates';

export function GeminiCacheManager({endpoint,model}:{endpoint:GeminiCacheEndpoint;model:string}) {
  let identity:string;try{identity=geminiCacheRoute(endpoint,model).routeDigest;}catch{return null;}
  return <CacheManager key={identity} endpoint={endpoint} model={model} identity={identity}/>;
}
function CacheManager({endpoint,model,identity}:{endpoint:GeminiCacheEndpoint;model:string;identity:string}) {
  const [rows,setRows]=useState<GeminiCacheObject[]>([]),[text,setText]=useState(''),[ttl,setTtl]=useState('300');
  const [storage,setStorage]=useState(''),[write,setWrite]=useState(''),[ack,setAck]=useState(false);
  const [plan,setPlan]=useState<GeminiCachePlan>(),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
  const [template,setTemplate]=useState('{}');
  const isText=endpoint.shape==='gemini-text',purpose=isText?'文本请求':'生成';
  const active=useRef(true);
  useEffect(()=>{active.current=true;void geminiCacheObjects.list().then(values=>{if(active.current)setRows(values.filter(row=>row.routeDigest===identity));})
    .catch(()=>{if(active.current)setNotice('本地缓存对象记录不可用，原记录保留，请先核对存储。');});return()=>{active.current=false;};},[identity]);
  const price=()=>{if(!storage.trim()||!write.trim())throw new Error('请填写CNY存储与写入单价；明确免费时填写0。');
    return {storagePerMillionHour:Number(storage),writePerMillion:Number(write)};};
  const execute=async(action:()=>Promise<unknown>)=>{
    if(busy)return;setBusy(true);setNotice('');
    try{await action();const values=await geminiCacheObjects.list();if(active.current)setRows(values.filter(row=>row.routeDigest===identity));}
    catch(error){if(active.current)setNotice(error instanceof Error?error.message:'缓存操作未完成，请核对远端；不自动重试。');}
    finally{if(active.current)setBusy(false);}
  };
  const invalidate=()=>setPlan(undefined);
  return <SettingsDisclosure label="Google显式缓存（可选）" summary={rows.length?rows.length+'个本地对象记录':'未启用'}>
    <p className="hint">仅为此模型明确保存可复用前缀，服务会保留内容并可能持续计收存储费用。
      不自动创建、预热或续期；本地取消等待不代表远端未执行。这里只管理你在此处建立的对象。</p>
    <label>要缓存的前缀<textarea aria-label="Gemini缓存前缀" rows={4} maxLength={524288} value={text} disabled={busy}
      onChange={event=>{setText(event.target.value);invalidate();}}/></label>
    {isText&&<SettingsDisclosure label="系统与工具模板" summary="须与实际请求一致">
      <p className="hint">可读取最近5分钟内此连接、此模型已准备请求的系统与工具定义，核对后再创建。仅在内存暂存，不含用户正文，不会额外调用模型。
        当前任务未准备过请求时先正常使用一次；模板不同的任务会停止使用已绑定对象，避免丢失指令。</p>
      <button type="button" className="btn" disabled={busy} onClick={()=>{
        try{const value=recentGeminiTextTemplate(endpoint,model);if(!value){setNotice('没有最近5分钟的请求模板，请先正常使用此模型。');return;}
          setTemplate(JSON.stringify(value,null,2));invalidate();setNotice('已读取本机内存模板，请核对内容与费用。');}
        catch{setNotice('当前连接模板不可用，请保存连接并重新准备请求。');}
      }}>读取最近请求模板</button>
      <label>待确认的模板 JSON<textarea aria-label="Gemini文本缓存模板" rows={5} maxLength={524288} value={template} disabled={busy}
        onChange={event=>{setTemplate(event.target.value);invalidate();}}/></label>
    </SettingsDisclosure>}
    <div className="set-row"><label>保留秒数（300–3600）<input aria-label="缓存保留秒数" type="number" min={300} max={3600} value={ttl} disabled={busy}
      onChange={event=>{setTtl(event.target.value);invalidate();}}/></label>
      <label>存储单价（CNY／百万Token小时）<input aria-label="缓存存储单价" type="number" min={0} value={storage} disabled={busy}
        onChange={event=>{setStorage(event.target.value);invalidate();}}/></label>
      <label>写入单价（CNY／百万Token）<input aria-label="缓存写入单价" type="number" min={0} value={write} disabled={busy}
        onChange={event=>{setWrite(event.target.value);invalidate();}}/></label></div>
    <label><input type="checkbox" checked={ack} disabled={busy} onChange={event=>{setAck(event.target.checked);invalidate();}}/>
      我已核对该模型支持显式缓存与上述单价，允许把此前缀{isText?'及系统与工具模板':''}发送给Google计算Token数</label>
    <button type="button" className="btn" disabled={busy||!ack||!text.trim()} onClick={()=>void execute(async()=>{
      const candidate=await geminiCacheObjects.prepareCreate(endpoint,model,text,Number(ttl),price(),undefined,isText?readGeminiCacheTemplate(template):undefined);if(active.current)setPlan(candidate);
    })}>计算Token并准备创建</button>
    {plan&&<div role="status"><p>{plan.operation==='create'?'新建':'续期'} · {plan.tokens.toLocaleString('zh-CN')} Token · {plan.ttlSeconds}秒 · 配置估算 ¥{plan.estimate.toFixed(6)}。
      估算不是账单或硬费用上限，尚未执行。有限日／月／任务额度下会阻止新增存储。</p>
      <button type="button" className="btn" disabled={busy||!ack} onClick={()=>void execute(async()=>{
        await geminiCacheObjects.execute(geminiCacheObjects.approve(plan));if(active.current){setPlan(undefined);setText('');setNotice('远端对象已建立；默认未绑定，需另行选择用于后续'+purpose+'。');}
      })}>确认内容、期限与费用并{plan.operation==='create'?'创建':'续期'}</button>
      <button type="button" className="btn" disabled={busy} onClick={()=>setPlan(undefined)}>取消准备</button></div>}
    {rows.map(row=><div className="set-row" key={row.id}><div className="grow"><p>{row.model} · {row.state} · {row.tokens.toLocaleString('zh-CN')} Token{row.bound?' · 后续'+purpose+'使用此缓存':''}</p>
      <p className="hint">{row.name??'远端身份待核对'}{row.expiresAt?' · 到期 '+new Date(row.expiresAt).toLocaleString():''}</p>
      <button type="button" className="btn" disabled={busy||row.state==='released'} onClick={()=>void execute(()=>geminiCacheObjects.reconcile(endpoint,model,row.id))}>只读核对远端</button>
      {row.state==='active'&&<><button type="button" className="btn" disabled={busy} onClick={()=>void execute(async()=>{
        if(row.bound||window.confirm('后续此模型的原生'+purpose+'将使用这个已存储前缀。'+(isText?'系统与工具模板须完全一致，过期或不符将停止请求。':'')+'确认绑定？'))await geminiCacheObjects.bind(endpoint,model,row.id,!row.bound);
      })}>{row.bound?'停止使用':'用于后续'+purpose}</button>
      <button type="button" className="btn" disabled={busy||!ack} onClick={()=>void execute(async()=>{
        const candidate=await geminiCacheObjects.prepareRenew(endpoint,model,row.id,Number(ttl),price());if(active.current)setPlan(candidate);
      })}>准备续期</button></>}
      {row.name&&['active','expired','unknown'].includes(row.state)&&<button type="button" className="btn" disabled={busy} onClick={()=>void execute(async()=>{
        if(window.confirm('释放Google缓存对象并停止后续使用？已发生的费用保留。'))await geminiCacheObjects.release(endpoint,model,row.id);
      })}>释放远端缓存</button>}
      {row.state==='released'&&<button type="button" className="btn" disabled={busy} onClick={()=>void execute(()=>geminiCacheObjects.forgetReleased(row.id))}>移除已释放的本地记录</button>}
    </div></div>)}
    {notice&&<p role="status" className="hint">{notice}</p>}
  </SettingsDisclosure>;
}
