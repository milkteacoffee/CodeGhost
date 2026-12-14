import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readGeminiCacheTemplate,geminiTemplateDigest,projectGeminiCachedRequest} from '../api/geminiCacheTemplate';
import {createGeminiCacheService} from '../api/geminiCacheObjects';
import {restoreGeminiCacheState,type GeminiCacheEndpoint,type GeminiCacheObject} from '../api/geminiCacheState';

const endpoint:GeminiCacheEndpoint={id:'text::fixture',providerId:'gemini-fixture',shape:'gemini-text',baseUrl:'https://generativelanguage.googleapis.com/v1beta',
  enabled:true,models:['gemini-fixture']},model=endpoint.models[0];
const template=readGeminiCacheTemplate({systemInstruction:{parts:[{text:'private-system-template'}]},
  tools:[{functionDeclarations:[{name:'read_file',description:'read only',parametersJsonSchema:{type:'object',properties:{path:{type:'string'}}}}]}],
  toolConfig:{functionCallingConfig:{mode:'AUTO'}}});
const now=1797090000000,price={storagePerMillionHour:4,writePerMillion:2};
function fixture(){
  let raw:string|null=null;const calls:Array<{method:string;body:any}>=[];let charged=0;
  const service=createGeminiCacheService({read:async()=>raw,write:async(before,next)=>{if(raw!==before)return false;raw=next;return true;},current:()=>[endpoint],
    budget:async()=>{},account:()=>{charged++;},now:()=>now,
    request:async(_endpoint,_model,path,method,body)=>{
      calls.push({method,body});if(path.endsWith(':countTokens'))return {totalTokens:2048};
      return {name:'cachedContents/fixture',model:'models/'+model,displayName:(body as any).displayName,usageMetadata:{totalTokenCount:2048},expireTime:new Date(now+300000).toISOString()};
    }});
  return {service,calls,raw:()=>raw,charged:()=>charged};
}

test('文本模板按完整generateContentRequest计数和创建，逐次确认且本地只留摘要',async()=>{
  const f=fixture();const plan=await f.service.prepareCreate(endpoint,model,'private-prefix',300,price,undefined,template);
  assert.deepEqual(f.calls[0].body,{generateContentRequest:{model:'models/'+model,contents:[{role:'user',parts:[{text:'private-prefix'}]}],...template}});
  assert.equal(f.calls[0].body.contents,undefined);assert.equal(f.calls[0].body.model,undefined);
  assert(Object.isFrozen(plan.template!.tools![0].functionDeclarations[0].parametersJsonSchema));
  assert.throws(()=>{plan.template!.systemInstruction!.parts[0].text='changed';});
  const row=await f.service.execute(f.service.approve(plan));assert.equal(row.templateDigest,geminiTemplateDigest(template));
  assert.deepEqual(f.calls[1].body.tools,template.tools);assert.equal(f.charged(),1);
  assert(!f.raw()!.includes('private-'));assert.equal(restoreGeminiCacheState(f.raw()).objects[0].templateDigest,row.templateDigest);
  await f.service.bind(endpoint,model,row.id,true);const bound=(await f.service.list())[0];
  const request={...template,contents:[{role:'user',parts:[{text:'live request'}]}],generationConfig:{maxOutputTokens:4096}};
  const projected=projectGeminiCachedRequest(request,bound,now);
  assert.equal(projected.request.cachedContent,row.name);assert.equal(projected.additionalInputTokens,2048);
  assert.equal(projected.request.tools,undefined);assert.equal(projected.request.systemInstruction,undefined);assert.equal(projected.request.toolConfig,undefined);
  assert.deepEqual(projected.request.contents,request.contents);assert.deepEqual(projected.request.generationConfig,request.generationConfig);
  assert(request.tools);await assert.rejects(f.service.execute(plan),/逐次确认/);
});

test('实际模板、工具、期限或证明变化时拒绝，不使用过期事实',()=>{
  const binding:GeminiCacheObject={id:'a',routeDigest:'a'.repeat(64),endpointId:endpoint.id,providerId:'gemini-fixture',model,displayName:'fixture',
    prefixDigest:'b'.repeat(64),tokens:2048,createdAt:now,expiresAt:now+300000,name:'cachedContents/fixture',state:'active',bound:true,templateDigest:geminiTemplateDigest(template)};
  const request={...template,contents:[{role:'user',parts:[{text:'live'}]}]};
  for(const change of [{...request,systemInstruction:{parts:[{text:'different'}]}},{...request,tools:[]},{...request,toolConfig:undefined},
    {...request,cachedContent:'cachedContents/other'}])assert.throws(()=>projectGeminiCachedRequest(change,binding,now));
  for(const change of [{...binding,templateDigest:undefined},{...binding,expiresAt:now+30000},{...binding,bound:false},
    {...binding,tokens:NaN},{...binding,tokens:2000001},{...binding,state:'unknown' as const}])assert.throws(()=>projectGeminiCachedRequest(request,change,now));
  assert.equal(projectGeminiCachedRequest(request,undefined,now).request,request);
  assert.throws(()=>restoreGeminiCacheState(JSON.stringify({revision:1,objects:[{...binding,id:'b1e8d5d4-1163-4201-b815-72a0b668c881',displayName:'codeghost-b1e8d5d4-1163-4201-b815-72a0b668c881',templateDigest:['a'.repeat(64)]}]})));
});

test('模板拒绝认证、模型、媒体和服务端工具；深度与数量有界',()=>{
  for(const value of [[],null,{model:'models/other'},{apiKey:'private'}, {contents:[]},
    {systemInstruction:{parts:[{inlineData:{data:'private'}}]}},{tools:[{googleSearch:{}}]},
    {tools:[{functionDeclarations:Array(257).fill({name:'f'})}]},{toolConfig:{functionCallingConfig:{mode:'ANY'}}}])assert.throws(()=>readGeminiCacheTemplate(value));
  let deep:unknown={};for(let index=0;index<30;index++)deep={properties:{p:deep}};
  assert.throws(()=>readGeminiCacheTemplate({tools:[{functionDeclarations:[{name:'f',parametersJsonSchema:deep}]}]}));
  const reversed=JSON.parse(JSON.stringify(template));reversed.tools[0].functionDeclarations[0].parametersJsonSchema={properties:{path:{type:'string'}},type:'object'};
  assert.equal(geminiTemplateDigest(template),geminiTemplateDigest(reversed));
});
