import assert from 'node:assert/strict';
import {test} from 'node:test';
import {externalAgentUsage,externalUsageRuns,observeExternalAgentUsage} from '../api/externalAgentUsage';
import type {ExternalAgentKind,ExternalAgentRun} from '../api/externalAgents';

function run(events:unknown[],patch:Partial<ExternalAgentRun>={}):ExternalAgentRun {
  return {runId:crypto.randomUUID(),probe:false,timedOut:false,outputOmitted:false,
    snapshot:{running:false,exit_code:0,stdout:events.map(value=>JSON.stringify(value)).join('\n'),stderr:''},...patch};
}
const codex={type:'turn.completed',usage:{input_tokens:100,cached_input_tokens:80,cache_write_input_tokens:10,output_tokens:7}};

test('四种已核CLI分别归一；Claude输入须加缓存，Qwen不得重复加',()=>{
  for(const kind of ['codex','claude','gemini','qwen'] as ExternalAgentKind[]){
    const event=kind==='codex'?codex:kind==='gemini'?{type:'result',status:'success',stats:{input_tokens:100,output_tokens:7,cached:80}}
      :{type:'result',is_error:false,session_id:'fixture',usage:{input_tokens:kind==='claude'?10:100,output_tokens:7,cache_read_input_tokens:80,cache_creation_input_tokens:10}};
    const value=externalAgentUsage(kind,run([event]))!;assert.ok(value);assert.equal(value.inputTokens,100);
    assert.equal(value.readTokens,80);assert.equal(value.outputTokens,7);assert.equal(value.partial,false);
  }
});
test('仅结构化终止回执可用，普通文本、嵌套工具输出与未适配Kimi保持未知',()=>{
  assert.equal(externalAgentUsage('codex',run([{type:'item.completed',item:{usage:codex.usage}}])),undefined);
  assert.equal(externalAgentUsage('kimi',run([codex])),undefined);
  const value=run([]);value.snapshot.stdout='输入100，已缓存90%，$0.01';assert.equal(externalAgentUsage('codex',value),undefined);
  assert.equal(externalAgentUsage('codex',run([codex],{probe:true})),undefined);
});
test('相同Token的两个真实回执照常累加，只有显式事件身份才去重',()=>{
  assert.equal(externalAgentUsage('codex',run([codex,codex]))?.inputTokens,200);
  assert.equal(externalAgentUsage('codex',run([{...codex,uuid:'one'},{...codex,uuid:'one'}]))?.inputTokens,100);
});
test('取消和错误仍保留计数；缺失读数未知，非法和溢出拒绝',()=>{
  const value=run([codex],{timedOut:true});value.snapshot.exit_code=1;
  assert.equal(externalAgentUsage('codex',value)?.readTokens,80);
  assert.equal(externalAgentUsage('codex',run([{type:'turn.completed',usage:{input_tokens:100}}]))?.readTokens,undefined);
  for(const usage of [{input_tokens:100,cached_input_tokens:101},{input_tokens:-1},{input_tokens:1.5}])
    assert.equal(externalAgentUsage('codex',run([{type:'turn.completed',usage}])),undefined);
  assert.equal(externalAgentUsage('codex',run([{type:'turn.completed',usage:{input_tokens:Number.MAX_SAFE_INTEGER}},
    {type:'turn.completed',usage:{input_tokens:1}}])),undefined);
});
test('旧宿主、运行中、截断和不完整JSON都明确限定观察范围',()=>{
  for(const patch of [{outputOmitted:true},{outputOmitted:undefined}])assert.equal(externalAgentUsage('codex',run([codex],patch))?.partial,true);
  const running=run([codex]);running.snapshot.running=true;assert.equal(externalAgentUsage('codex',running)?.partial,true);
  const partial=run([codex]);partial.snapshot.stdout+='\n{"type":';assert.equal(externalAgentUsage('codex',partial)?.partial,true);
});
test('重复轮询替换同一运行快照，不把输出或凭据保存在观测中；历史有界',()=>{
  const value=run([codex]);observeExternalAgentUsage('codex',value);observeExternalAgentUsage('codex',value);
  assert.equal(externalUsageRuns.getSnapshot().runs.filter(row=>row.runId===value.runId).length,1);
  assert.doesNotMatch(JSON.stringify(externalUsageRuns.getSnapshot()),/stdout|session_id|usage"|fixture/);
  for(let index=0;index<33;index++)observeExternalAgentUsage('codex',run([codex]));
  assert.equal(externalUsageRuns.getSnapshot().runs.length,32);assert.ok(externalUsageRuns.getSnapshot().omitted>0);
});
