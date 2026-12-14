import {registerHooks} from 'node:module';
import React from 'react';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {renderToStaticMarkup} from 'react-dom/server';
import {assertCodeWorkspace,languageDistribution,symbolQueryCacheSummary,type CodeWorkspaceReport} from '../api/codeWorkspace';
import {DEFAULT_APPEARANCE} from '../api/appearance';
import {ideConfigurationSyncRevision} from '../api/ideSync';
Object.assign(globalThis,{React});
const hook=registerHooks({load(url,context,next){return url.endsWith('.css')?{format:'module',source:'',shortCircuit:true}:next(url,context);}});
const {CodeIntelligenceSettings,CodeLanguageOverview}=await import('../components/CodeIntelligenceSettings');
const {LanguageServerManager}=await import('../components/LanguageServerManager');
const {AppearanceSettings}=await import('../components/AppearanceSettings');
const {ComposerSurface,ComposerToolbar}=await import('../components/ComposerFrame');hook.deregister();
const report:CodeWorkspaceReport={workspacePath:'D:/fixture/project',index:{workspace_path:'D:/fixture/project',files:4,symbols:2,lines:20,changed_files:0,last_updated_ms:1,
  languages:[{language:'TypeScript',support:'exact',files:3,symbols:2,heuristic_files:0,limited_files:0},{language:'Python',support:'exact',files:1,symbols:0,heuristic_files:0,limited_files:0}]},
  policy:{algorithm:'keyword',deduplicate:true,threshold:0,ignoreRules:'.env'},policyRevision:'fixture',frameworks:['React'],vectorAvailable:false,networkRequests:0};

test('外观四组默认全部收起，保留原控件与代码预览',()=>{
  const html=renderToStaticMarkup(<AppearanceSettings value={{themeMode:'dark',themeColor:'',accentColor:'#3b82f6',appearance:DEFAULT_APPEARANCE}} onChange={()=>{}}/>);
  for(const label of ['显示偏好','排版与字体','布局与密度','动效与无障碍'])assert.ok(html.includes(label));
  const triggers=html.match(/<button[^>]*class="settings-disclosure-trigger"[^>]*>/g)??[];
  assert.equal(triggers.length,4);assert.ok(triggers.every(tag=>tag.includes('aria-expanded="false"')));
  const bodies=html.match(/<div[^>]*class="settings-disclosure-body"[^>]*>/g)??[];
  assert.equal(bodies.length,4);assert.ok(bodies.every(tag=>tag.includes('hidden=""')));assert.match(html,/代码字体/);
});
test('代码智能无项目时不展示伪造就绪计数，四个卡片默认收起',()=>{
  const html=renderToStaticMarkup(<CodeIntelligenceSettings workspacePath=""/>);
  const triggers=html.match(/<button[^>]*class="settings-disclosure-trigger"[^>]*>/g)??[];
  assert.equal(triggers.length,4);assert.ok(triggers.every(tag=>tag.includes('aria-expanded="false"')));
  assert.match(html,/先选择项目/);assert.doesNotMatch(html,/is-ready/);assert.match(html,/向量.*引擎未配置/);
  assert.match(html,/手动附件及终端/);assert.match(html,/代码检索预览|测试代码检索/);
});
test('语言占比来自真实文件数，拒绝负数/非法计数并保留框架来源',()=>{
  assert.deepEqual(languageDistribution(report.index).map(item=>item.ratio),[0.75,0.25]);
  assert.deepEqual(languageDistribution({...report.index,languages:[{...report.index.languages![0],files:-1}]}),[]);
  const html=renderToStaticMarkup(<CodeLanguageOverview report={report}/>);
  assert.match(html,/role="img"/);assert.match(html,/75%/);assert.match(html,/React/);assert.match(html,/按已索引文件数统计/);
  assert.doesNotMatch(html,/<script/);
});
test('跨项目回执失败，Windows路径等价可接受',()=>{
  assert.equal(assertCodeWorkspace(report,'D:\\FIXTURE\\project'),report);
  assert.throws(()=>assertCodeWorkspace(report,'D:/another'),/其他项目/);
  assert.throws(()=>assertCodeWorkspace({...report,index:{...report.index,workspace_path:'D:/other'}},report.workspacePath),/其他项目/);
  assert.throws(()=>assertCodeWorkspace(null as unknown as CodeWorkspaceReport,report.workspacePath),/其他项目/);
  assert.deepEqual(languageDistribution({...report.index,languages:undefined}),[]);
  assert.equal(languageDistribution({...report.index,languages:[{...report.index.languages![0],language:'Unknown'}]})[0].color,'#7e8a96');
});
test('LSP启用不伪装运行，内存未观测不报零，动作有提示',()=>{
  const html=renderToStaticMarkup(<LanguageServerManager workspacePath="D:/fixture" servers={[{id:'test',name:'TypeScript LSP',command:'node',args:'--stdio',extensions:'.ts',enabled:true}]} onChange={()=>{}}/>);
  assert.match(html,/已启用 · 按需启动/);assert.match(html,/未测量/);assert.doesNotMatch(html,/>运行中</);
  assert.match(html,/配置 TypeScript LSP/);assert.match(html,/重连 TypeScript LSP/);
});
test('双端输入共享外壳与工具栏原生结构，保留事件和宿主类',()=>{
  const html=renderToStaticMarkup(<ComposerSurface className="ide-composer" aria-label="输入"><textarea/><ComposerToolbar className="ctrl-bar"><button>发送</button></ComposerToolbar></ComposerSurface>);
  assert.match(html,/cg-composer-surface ide-composer/);assert.match(html,/cg-composer-toolbar ctrl-bar/);assert.match(html,/aria-label="输入"/);
});
test('公开配置修订包含目录能力和显示名，不包含密钥或请求头',()=>{
  const raw=(fields:Record<string,unknown>)=>JSON.stringify({providers:{p:{models:['one'],...fields}}});
  const baseline=ideConfigurationSyncRevision(raw({}),null);
  assert.notEqual(ideConfigurationSyncRevision(raw({catalogCapabilities:{one:{contextTokens:128000}}}),null),baseline);
  assert.notEqual(ideConfigurationSyncRevision(raw({displayName:'新名'}),null),baseline);
  assert.equal(ideConfigurationSyncRevision(raw({headers:{Authorization:'fixture-secret'}}),null),baseline);
});
test('符号缓存命中率只计算当前进程的真实查询计数，空样本不显示百分比',()=>{
  assert.equal(symbolQueryCacheSummary({symbol_query_cache_hits:0,symbol_query_cache_misses:0}),undefined);
  assert.deepEqual(symbolQueryCacheSummary({symbol_query_cache_hits:3,symbol_query_cache_misses:1}),
    {hits:3,misses:1,total:4,hitRate:0.75});
  assert.deepEqual(symbolQueryCacheSummary({symbol_query_cache_hits:-1,symbol_query_cache_misses:2}),
    {hits:0,misses:2,total:2,hitRate:0});
});
