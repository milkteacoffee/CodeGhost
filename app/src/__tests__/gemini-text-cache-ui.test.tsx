import assert from 'node:assert/strict';
import {test} from 'node:test';
import {renderToStaticMarkup} from 'react-dom/server';
import {createElement,Fragment} from 'react';
import {GeminiCacheManager} from '../components/GeminiCacheManager';
import {ContextPopover} from '../components/ContextPopover';
import type {GeminiCacheEndpoint} from '../api/geminiCacheState';
import {measureContextUsage} from '../api/contextUsage';
import {withGeminiCachedContext} from '../api/geminiTextRequest';
Object.assign(globalThis,{React:{createElement,Fragment}});

const endpoint:GeminiCacheEndpoint={id:'text::fixture',providerId:'fixture',shape:'gemini-text',enabled:true,
  baseUrl:'https://generativelanguage.googleapis.com/v1beta',models:['gemini-fixture']};
test('文本管理入口含显式模板读取和逐次内容费用确认，图片入口保留原有合同',()=>{
  const text=renderToStaticMarkup(<GeminiCacheManager endpoint={endpoint} model="gemini-fixture"/>);
  assert(text.includes('读取最近请求模板'));assert(text.includes('Gemini文本缓存模板'));
  assert(text.includes('此前缀')&&text.includes('及系统与工具模板'));assert(text.includes('计算Token并准备创建'));
  const image=renderToStaticMarkup(<GeminiCacheManager endpoint={{...endpoint,shape:'gemini-content-image'}} model="gemini-fixture"/>);
  assert(!image.includes('Gemini文本缓存模板'));assert(image.includes('计算Token并准备创建'));
  assert.equal(renderToStaticMarkup(<GeminiCacheManager endpoint={{...endpoint,enabled:false}} model="gemini-fixture"/>),'');
});
test('上下文明确标出完整对象的保守预留，不能把它展示成缓存命中',()=>{
  const usage=withGeminiCachedContext(measureContextUsage([{role:'user',content:'fixture'}],[]),{additionalInputTokens:2048});
  const html=renderToStaticMarkup(<ContextPopover snapshot={usage} total={usage.estimatedTotal} limit={16000}/>);
  assert(html.includes('显式缓存额外预留'));assert(html.includes('不代表本次命中'));assert(html.includes('未回传'));
});
