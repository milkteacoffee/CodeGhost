import assert from 'node:assert/strict';
import {test} from 'node:test';
import {appendRecentRequestAudit as append,readRecentRequestAudits as read,recentRequestAuditView as view,MAX_RECENT_AUDIT_BYTES} from '../api/recentRequestAudits';
import type {UsageBudgetReceipt} from '../api/usageBudgetReceipt';
function receipt(n:number):UsageBudgetReceipt{return {requestId:'synthetic-'+n,day:'2026-12-11',cost:0.1,uncertaintyUnits:0,
  audit:{selectedProviderId:'fixture',selectedModel:'model',providerId:'fixture',model:'model',routeReason:'selected',outcome:'success',retryAttempt:0}};}
test('无预算预约请求的独立观测能往返恢复，不制造财务回执',()=>{
  const input=receipt(1),raw=append(undefined,input),state=read(JSON.parse(JSON.stringify(raw)));
  assert.equal(state.state,'available');assert.deepEqual(view(raw).receipts,[input]);assert.equal('budgetReceipts' in (raw as object),false);
});
test('同请求审计幂等，新旧窗口合并不重复且财务金额不被覆盖',()=>{
  const first=append(undefined,receipt(1));assert.equal(append(first,receipt(1)),first);
  const merged=view(first,[{...receipt(1),cost:0.3,uncertaintyUnits:1},receipt(2)]);
  assert.equal(merged.receipts.length,2);assert.equal(merged.receipts[0].cost,0.3);assert.equal(merged.receipts[0].uncertaintyUnits,1);
});
test('512条按新旧淘汰并明确计数，不重写旧对象',()=>{
  let raw:unknown;for(let n=0;n<520;n++)raw=append(raw,receipt(n));const result=view(raw);
  assert.equal(result.receipts.length,512);assert.equal(result.omitted,8);assert.equal(result.receipts[0].requestId,'synthetic-519');
  assert.equal(receipt(0).requestId,'synthetic-0');
});
test('损坏辅助历史保留原文，预算历史仍可显示且不作为空历史',()=>{
  for(const raw of ['damaged',{revision:9,omitted:0,receipts:[]},{revision:1,omitted:-1,receipts:[]},
    {revision:1,omitted:0,receipts:[receipt(1),receipt(1)]}]){
    assert.equal(read(raw).state,'invalid');assert.equal(append(raw,receipt(2)),raw);
    const result=view(raw,[receipt(3)]);assert.equal(result.unavailable,true);assert.equal(result.receipts.length,1);
  }
});
test('记录只恢复审计白名单，不保留额外正文',()=>{
  const input={...receipt(1),rawPrompt:'synthetic-private',audit:{...receipt(1).audit!,rawPrompt:'synthetic-private'}};
  const raw=append(undefined,input);assert.doesNotMatch(JSON.stringify(raw),/synthetic-private|rawPrompt/);
});
test('同时限制序列化字节，不靠512条限制假设日志一定足够小',()=>{
  let raw:unknown;for(let n=0;n<512;n++){
    const row=receipt(n);row.audit!.reportedModel='中文'.repeat(120);row.audit!.providerReceiptId='界'.repeat(240);row.audit!.reasoning='层'.repeat(240);raw=append(raw,row);
  }
  const state=read(raw);assert.equal(state.state,'available');assert.ok(new TextEncoder().encode(JSON.stringify(raw)).byteLength<=MAX_RECENT_AUDIT_BYTES);
  assert.ok(view(raw).omitted>0);assert.ok(view(raw).receipts.length<512);
});
test('遵守核心账本剩余空间，淘汰辅助详情且明确计数',()=>{
  const raw=append(undefined,receipt(1),128),state=read(raw);assert.equal(state.state,'available');
  assert.equal(view(raw).receipts.length,0);assert.equal(view(raw).omitted,1);
  assert.ok(new TextEncoder().encode(JSON.stringify(raw)).byteLength<128);
  const prior=append(undefined,receipt(2));const resized=append(prior,undefined,128);
  assert.equal(view(resized).receipts.length,0);assert.equal(view(resized).omitted,1);
});
