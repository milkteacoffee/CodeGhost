import {useEffect,useRef,useState} from 'react';
import {CACHE_PROFILES,cacheProfileReview,modelCacheRouteBinding,parseModelCachePolicy,resolveModelCacheProfile,type CachePricing,type CacheProfileId,type CacheRoute,type CacheTtl,type ModelCachePolicy} from '../api/modelCachePolicy';
import {BoundedSelect} from './BoundedSelect';
import {SettingsDisclosure} from './SettingsDisclosure';
import './model-cache-policy.css';
import {getCachePolicyCircuit} from '../api/cachePolicyCircuit';
import {captureCacheGuardBaseline} from '../api/cachePolicyGuard';
import {readUsageLedger} from '../api/usageLedger';
import {recentRequestAuditView} from '../api/recentRequestAudits';

/** 只编辑当前模型的声明；确认不连接供应商，不预热或创建缓存。 */
export function ModelCachePolicyEditor(props:{route:CacheRoute;pricing:CachePricing;value?:ModelCachePolicy;onChange:(value:ModelCachePolicy|undefined)=>void}) {
  return <ScopedCachePolicyEditor key={JSON.stringify([props.route.providerId,props.route.apiModel,props.route.protocol,props.route.endpoint])} {...props}/>;
}
function ScopedCachePolicyEditor({route,pricing,value,onChange}:{route:CacheRoute;pricing:CachePricing;value?:ModelCachePolicy;onChange:(value:ModelCachePolicy|undefined)=>void}) {
  const policy=parseModelCachePolicy(value)??{enabled:false};
  const profile=resolveModelCacheProfile(route,policy.profile);
  const review = profile && cacheProfileReview(profile);
  const [busy,setBusy]=useState(false),[notice,setNotice]=useState('');
  const lifecycle=useRef({active:true,generation:0});
  const scope=JSON.stringify([route,policy,pricing]);
  useEffect(()=>{const current=lifecycle.current;current.active=true;current.generation++;return()=>{current.active=false;current.generation++;};},[scope,onChange]);
  const update=(patch:Partial<ModelCachePolicy>)=>{setNotice('');onChange({...policy,...patch,routeBinding:undefined,guardBaseline:undefined});};
  const ttls=profile?.id==='openai-modern'&&route.protocol==='openai'?['30m'] as const:profile?.ttl??[];
  const needsPrice=profile?.writes===true;
  const priced=typeof pricing.inputPerMillion==='number'&&Number.isFinite(pricing.inputPerMillion)&&pricing.inputPerMillion>=0
    &&typeof pricing.cacheWritePerMillion==='number'&&Number.isFinite(pricing.cacheWritePerMillion)&&pricing.cacheWritePerMillion>=0;
  const manual=policy.profile!==undefined&&policy.profile!=='auto';
  const ready=policy.enabled&&profile&&!review?.reason&&(!needsPrice||priced&&policy.retentionApproved&&policy.writePricingApproved)&&(!manual||policy.gatewayConfirmed)
    &&(!ttls.length||ttls.includes(policy.ttl as never));
  const confirm=async()=>{
    if(!ready||!profile||busy)return;
    const current=lifecycle.current,token=++current.generation;setBusy(true);setNotice('');
    try{
      const routeBinding=await modelCacheRouteBinding(route,profile,policy.ttl,pricing);
      if(!current.active||token!==current.generation)return;
      if (cacheProfileReview(profile).reason) {
        setNotice('档案复核时间无效，已保留服务默认设置。');
        return;
      }
      let guardBaseline:ModelCachePolicy['guardBaseline'];
      try{
        const ledger=readUsageLedger();
        const view=recentRequestAuditView(ledger.requestAuditHistory,ledger.budgetReceipts);
        guardBaseline=view.unavailable?undefined:captureCacheGuardBaseline(view.receipts,{providerId:route.providerId,model:route.apiModel});
      }catch{/* 统计不可用不清空账本，也不阻止原有连接确认。 */}
      onChange({...policy,namespace:crypto.randomUUID(),routeBinding,guardBaseline});
      setNotice('已确认当前连接与费率，随模型设置保存。运行时仍会核对，确认本身不调用模型。');
    }catch{if(current.active&&token===current.generation)setNotice('当前连接无法建立明确的缓存绑定，保持服务默认；请检查HTTPS地址与所选档案。');}
    finally{if(current.active)setBusy(false);}
  };
  const summary = !policy.enabled ? '服务默认' : !profile ? '无匹配档案' : review?.reason ? '已暂停'
    : policy.routeBinding ? '已确认 · 运行时复核' : '待确认';
  return <SettingsDisclosure className="model-cache-policy" label="缓存与费用（按模型）" summary={summary}>
    <p className="hint">关闭额外控制时保持服务默认，不代表关闭供应商自动缓存。未知型号不推测，兼容网关需要逐档确认。</p>
    <label>平台缓存控制<BoundedSelect aria-label="平台缓存控制" value={String(policy.enabled)} disabled={busy}
      onChange={event=>update({enabled:event.target.value==='true',namespace:policy.namespace??crypto.randomUUID()})}>
      <option value="false">保持服务默认</option><option value="true">按已确认规则启用</option>
    </BoundedSelect></label>
    {policy.enabled&&<>
      <label>接口规则<BoundedSelect aria-label="缓存接口规则" value={policy.profile??'auto'} disabled={busy}
        onChange={event=>update({profile:event.target.value as CacheProfileId|'auto',ttl:undefined,gatewayConfirmed:false,retentionApproved:false,writePricingApproved:false})}>
        <option value="auto">自动识别实际端点与模型</option>
        {CACHE_PROFILES.filter(item=>item.protocols.includes(route.protocol)).map(item=><option key={item.id} value={item.id}>{item.title}</option>)}
      </BoundedSelect></label>
      <p className="hint">{profile?profile.title+' · '+profile.evidence:'尚未确认此模型的缓存合同。保留原请求；只有核实兼容网关合同后才手动选档案。'}</p>
      {profile && <p className="hint">版本 {profile.revision} · 复核 {profile.checkedAt}
        {review?.expiresAt && ' · 到期 ' + review.expiresAt + ' 00:00 UTC'}</p>}
      {review?.reason && <p className="hint" role="status">{review.reason === 'clock-unavailable'
        ? '系统时间与复核日期不符，已暂停附加缓存参数。' : '档案已过期或日期无效，已暂停附加缓存参数。'}</p>}
      {profile?.minimumPrefixTokens&&<p className="hint">该模型的已核最小前缀为{profile.minimumPrefixTokens} Token；不添加填充文字，实际命中以服务回执为准。</p>}
      {ttls.length>0&&<label>允许的保留期限<BoundedSelect aria-label="缓存保留期限" value={policy.ttl??''} disabled={busy}
        onChange={event=>update({ttl:event.target.value as CacheTtl||undefined,retentionApproved:false,writePricingApproved:false})}>
        <option value="">请选择并确认</option>{ttls.map(ttl=><option key={ttl} value={ttl}>{ttl}</option>)}
      </BoundedSelect></label>}
      {manual&&profile&&<label className="cache-policy-ack"><input type="checkbox" checked={policy.gatewayConfirmed===true} disabled={busy}
        onChange={event=>update({gatewayConfirmed:event.target.checked})}/>我已确认这个端点、模型和协议支持所选规则</label>}
      {needsPrice&&<>
        {priced&&<p className="hint">当前单价：输入{pricing.inputPerMillion}、缓存写入{pricing.cacheWritePerMillion}／百万Token，{pricing.currency??'币种未说明'}，倍率{pricing.multiplier??1}。</p>}
        <label className="cache-policy-ack"><input type="checkbox" checked={policy.retentionApproved===true} disabled={busy}
          onChange={event=>update({retentionApproved:event.target.checked})}/>允许服务按以上期限或已核默认期限保留输入前缀</label>
        <label className="cache-policy-ack"><input type="checkbox" checked={policy.writePricingApproved===true} disabled={busy||!priced}
          onChange={event=>update({writePricingApproved:event.target.checked})}/>确认已设置的缓存写入单价覆盖此期限的费用</label>
        {!priced&&<p className="hint">先在模型计价中填写普通输入和缓存写入单价；未知价格不能按免费处理。</p>}
      </>}
      <button className="btn" type="button" disabled={!ready||busy} onClick={()=>void confirm()}>{busy?'正在生成绑定…':'确认当前连接与费率'}</button>
      {policy.routeBinding&&<p className="hint">已有确认摘要；模型、连接、协议、期限或费率变化后，旧绑定不能继续启用额外字段。</p>}
      <p className="hint">{policy.guardBaseline?`已有${policy.guardBaseline.samples}条可比较的服务默认基线，保留7天；同会话、模板、费率和输入输出规模下积累8条后，成本、首段输出延迟、观测覆盖或响应异常明显变差会暂停附加控制。`
        :'尚无可比较基线。正常使用服务默认积累至少8条请求后，可重新确认建立基线；不会为此预热或追加模型请求。'}这项观察不代替项目测试与任务验收。</p>
      {getCachePolicyCircuit(policy)!=='closed'&&<p className="hint">附加缓存参数已暂停，模型仍可使用服务默认。重新确认会创建新的配置周期，不移除原失败与费用记录。</p>}
      <p className="hint">项目验证另行关联实际运行。只有初始项目、首请求、连接、模板、费率与验证合同一致的8条默认和8条实验任务才比较；失败或缺证占比增加超过20个百分点时暂停附加控制24小时。取消、混合路由或缺少可比样本保持未知，不为收集样本调用模型。</p>
      <p className="hint">首次冷请求、短前缀、过期、压缩和切换可能降低命中。这里的配置不是90%效果保证，也不会为了预热新增付费请求。</p>
    </>}
    {notice&&<p role="status" className="hint">{notice}</p>}
  </SettingsDisclosure>;
}
