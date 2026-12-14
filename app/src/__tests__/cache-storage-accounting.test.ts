import assert from 'node:assert/strict';
import {test} from 'node:test';
import {appendUsage,parseUsageLedger} from '../api/usageLedger';
import {evaluateUsageBudget} from '../api/usageBudget';
test('缓存存储费用使用独立用途和既有财务账本，不冒充输入Token或模型推理',()=>{
  const now=Date.now();
  const ledger=appendUsage({entries:[],expiredRequests:0,omittedRequests:0},{providerId:'synthetic-google',model:'gemini-fixture',probe:false,
    outcome:'success',durationMs:0,mediaCost:{amount:0.25,currency:'CNY'},audit:{attemptId:crypto.randomUUID(),providerId:'synthetic-google',model:'gemini-fixture',
      selectedProviderId:'synthetic-google',selectedModel:'gemini-fixture',routeReason:'selected',outcome:'success',retryAttempt:0}},'cache',undefined,undefined,now);
  assert.equal(ledger.entries[0].purpose,'cache');assert.equal(ledger.entries[0].cost,0.25);assert.equal(ledger.entries[0].inputTokens,0);
  assert.equal(ledger.entries[0].estimatedRequests,1,'存储是配置估算，不是供应商实际账单');
  assert.equal(evaluateUsageBudget({daily:0.2},parseUsageLedger(JSON.stringify(ledger)),now)[0].blocked,true);
  const failed=appendUsage(ledger,{providerId:'synthetic-google',model:'gemini-fixture',probe:false,outcome:'failure',durationMs:0},'cache',undefined,undefined,now);
  assert.equal(failed.entries[0].cost,0.25);assert.equal(failed.entries[0].unpricedRequests,1);
});
