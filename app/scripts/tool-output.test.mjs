import assert from 'node:assert/strict';
import { fileReadWindow, formatToolResults, formatToolResult, FILE_WINDOW_CHARS } from '../src/api/toolOutput.ts';
import { createPersistentKvFixture } from '../src/__tests__/persistent-kv-fixture.ts';
assert.equal(fileReadWindow('hello\r\nworld',{path:'a.txt'}),'hello\r\nworld');
assert.equal(fileReadWindow('',{path:'empty'}),'');
const source=Array.from({length:1000},(_,i)=>`第${i+1}行`).join('\r\n');
let args={path:'big.ts'}, collected=[];
for(let i=0;i<10;i++){
  const page=fileReadWindow(source,args);collected.push(...page.rows.map(row=>row.text));
  assert(page.rows.length<=200);if(!page.truncated)break;args=page.next_read;
}
assert.equal(collected.length,1000);assert.equal(collected.join('\r\n'),source);
const long='a'.repeat(FILE_WINDOW_CHARS-1)+'𠀀'+'b'.repeat(25000);
let longArgs={path:'long.json'}, fragments=[];
for(let i=0;i<10;i++){const page=fileReadWindow(long,longArgs);fragments.push(...page.rows.map(row=>row.text));if(!page.truncated)break;longArgs=page.next_read;}
assert.equal(fragments.join(''),long);assert(fragments.every(part=>!/[\uD800-\uDBFF]$/.test(part)));
assert.equal(fileReadWindow(source,{start_line:501,line_count:2}).rows[0].text,'第501行');
for(const invalid of [{start_line:0},{line_count:501},{line_count:'2'},{start_column:NaN},{start_line:1002},{start_column:100}])assert.throws(()=>fileReadWindow(source,invalid));
console.log('PASS 大文件多页无遗漏，CRLF/小文件原文兼容，超长单行Unicode续读和无效范围拒绝');

const bigResult={success:false,error:'测试失败',result:{stdout:'x'.repeat(200000),stderr:'关键堆栈',exit_code:1,success:false,workspace_changes:{paths:['src/main.ts'],total:1,complete:true}}};
const original=JSON.stringify(bigResult);
const text=formatToolResults([bigResult],[{name:'exec_command',arguments:{}}],8000);
assert(text.length<=8000);assert(text.includes('输出已截断'));assert(text.includes('"exit_code":1'));assert(text.includes('关键堆栈'));assert(text.includes('失败1项'));assert.equal(JSON.stringify(bigResult),original);
assert(text.slice(0,1000).includes('"workspace_changes":{"total":1,"complete":true}'), 'File change evidence precedes large output');
for(const size of [2000,8000,32000,NaN,Infinity]){const r=formatToolResults(Array.from({length:100},()=>bigResult),[],size);assert(r.length<=(Number.isFinite(size)?size:32000));assert(r.includes('失败100项'));assert(r.includes('36项未展示'));}
const cyclic={};cyclic.self=cyclic;assert(formatToolResults([{success:true,result:cyclic}]).includes('不可序列化'));
const page=fileReadWindow(source,{path:'big.ts'});
assert(formatToolResults([{success:true,result:page}],[{name:'read_file',arguments:{path:'big.ts'}}]).includes('"next_read"'));
console.log('PASS 单项/整批回灌预算、退出码和尾部错误保留、未展示数量、循环对象与不修改真实结果');

const storage=new Map();globalThis.localStorage={getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key)};
let reads=0;
const invoke=createPersistentKvFixture(async(command,args)=>{if(command==='get_api_key')return 'offline-test-key';if(command==='read_file'){reads++;assert.equal(args.workspacePath,'D:/repo');return {success:true,data:source};}return null;});
globalThis.window={__TAURI__:{core:{invoke}},__TAURI_INTERNALS__:{invoke},__CODEGHOST_TEST__:true};
const {executeTool}=await import('../src/api/tools.ts');
const actual=await executeTool({name:'read_file',arguments:{path:'big.ts',start_line:601,line_count:2}},{workspacePath:'D:/repo'});
assert.equal(actual.success,true);assert.equal(actual.result.rows[0].line,601);assert.equal(actual.result.rows.length,2);
const {runAgent}=await import('../src/api/agent.ts');let requests=0;
globalThis.fetch=async(_url,init)=>{const body=JSON.parse(init.body);requests++;let delta;
if(requests===1){assert(body.tools.find(tool=>tool.function.name==='read_file').function.parameters.properties.start_line);delta={tool_calls:[{index:0,id:'r1',type:'function',function:{name:'read_file',arguments:JSON.stringify({path:'big.ts',start_line:701,line_count:2})}}]};}
else{const result=body.messages.findLast(message=>typeof message.content==='string'&&message.content.includes('<tool_results>')).content;assert(result.includes('第701行'));assert(!result.includes('第1行'));assert(result.includes('next_read'));assert(result.length<=8000);delta={content:'已经阅读指定范围'};}
return new Response('data: '+JSON.stringify({choices:[{delta}],usage:{prompt_tokens:7,completion_tokens:3}})+'\n\ndata: [DONE]\n\n',{status:200,headers:{'content-type':'text/event-stream'}});};
const result=await runAgent('定位相关函数',{providerId:'deepseek',model:'DeepSeek V3.2',apiKey:'offline-test-key',workspacePath:'D:/repo',maxIterations:3,maxContextTokens:6000});
assert.equal(result.text,'已经阅读指定范围');assert.equal(requests,2);assert.equal(reads,2);
console.log('PASS 生产工具范围读取→模型收到有界结果→完成总结（离线桥与SSE夹具）');

let archived;
window.__TAURI_INTERNALS__.invoke = async (command, args) => {
  if (command === 'persist_tool_output') { archived = args; return 'D:/data/tool-outputs/' + args.id + '.json'; }
  return null;
};
const archivedText = await formatToolResult(bigResult, { name: 'exec_command', arguments: {} }, 8000);
assert.equal(JSON.parse(archived.content).stdout.length, 200000);
assert(archivedText.includes('read_tool_output') && archivedText.includes('"exit_code":1'));
assert(archivedText.length <= 8000);
window.__TAURI_INTERNALS__.invoke = async () => { throw new Error('disk full'); };
assert((await formatToolResult(bigResult, { name: 'exec_command', arguments: {} }, 8000)).includes('落盘失败'));
console.log('PASS 超大输出落盘引用、原始退出码保留与落盘失败可见回退');
