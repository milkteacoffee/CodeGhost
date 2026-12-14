import './ssr-css-loader';
import React from 'react';
import test from 'node:test';
import assert from 'node:assert/strict';
import {renderToStaticMarkup} from 'react-dom/server';
import {searchConversation} from '../ideWorkbench/conversationSearch';
import type {Turn} from '../ideWorkbench/protocol';
Object.assign(globalThis,{React});
const {ExecutionDetails}=await import('../ideWorkbench/ExecutionDetails');
const {Processes}=await import('../ideWorkbench/Processes');
const options={matchCase:false,wholeWord:false,regex:false};
const turns:Turn[]=[{id:1,text:'Parse ERROR errorCount',reply:'已检查',thinking:'检查依赖',attachments:[],tools:[]},
 {id:2,text:'other',reply:'lower error',thinking:'',attachments:[],tools:[{id:'read',name:'read_file',preview:'file.ts',summary:'内容',success:true}]}];

test('插件搜索覆盖大小写、单词边界、思考与工具日志，不执行复杂回溯结构',()=>{
 assert.deepEqual(searchConversation(turns,'error',options).ids,[1,2]);
 assert.deepEqual(searchConversation(turns,'ERROR',{...options,matchCase:true}).ids,[1]);
 assert.deepEqual(searchConversation(turns,'errorC',{...options,wholeWord:true}).ids,[]);
 assert.deepEqual(searchConversation(turns,'ERROR',{...options,wholeWord:true}).ids,[1,2]);
 assert.deepEqual(searchConversation(turns,'file.ts',options).ids,[2]);
 assert.deepEqual(searchConversation(turns,'检查依赖',options).ids,[1]);
 assert.deepEqual(searchConversation(turns,'^Parse .+',{...options,regex:true}).ids,[1]);
 assert.ok(searchConversation(turns,'[',{...options,regex:true}).error);
 assert.ok(searchConversation(turns,'[',{...options,regex:true,wholeWord:true}).error);
 assert.ok(searchConversation(turns,'(a+)+$',{...options,regex:true}).error);
 assert.ok(searchConversation(turns,'a+b',{...options,regex:true}).error);
 assert.ok(searchConversation(turns,'^a+a+', {...options,regex:true}).error);
 assert.ok(searchConversation(turns,'a'.repeat(161),options).error);
 assert.deepEqual(searchConversation(turns,'',options),{ids:[],error:''});
});

test('执行详情显示真实工具状态及复制入口，空记录有明确反馈',()=>{
 const html=renderToStaticMarkup(<ExecutionDetails turns={turns} onClose={()=>{}}/>);
 assert.match(html,/任务与执行记录/);assert.match(html,/read_file/);assert.match(html,/完成/);assert.match(html,/复制工具记录 read/);
 const pending=renderToStaticMarkup(<ExecutionDetails turns={[{...turns[0],tools:[{id:'pending',name:'exec_command',preview:'test',summary:''},{id:'failed',name:'exec_command',preview:'bad',summary:'failed',success:false}]}]} onClose={()=>{}}/>);
 assert.match(pending,/执行中/);assert.match(pending,/失败/);
 assert.match(renderToStaticMarkup(<ExecutionDetails turns={[]} onClose={()=>{}}/>),/暂无匹配的执行记录/);
});

test('进程页不凭空显示PID，空状态有刷新入口',()=>{
 const html=renderToStaticMarkup(<Processes/>);assert.match(html,/刷新进程/);assert.match(html,/正在读取进程/);assert.doesNotMatch(html,/PID \d+/);
});
