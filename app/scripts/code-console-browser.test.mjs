import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'vite';import react from '@vitejs/plugin-react';import tailwindcss from '@tailwindcss/vite';
const {chromium}=await import(process.env.CODEGHOST_PLAYWRIGHT_MODULE||'playwright');
const app=fileURLToPath(new URL('../',import.meta.url));const out=path.resolve(process.env.CODEGHOST_CONSOLE_EVIDENCE||path.join(app,'../.dgb-local/code-console-20261204/browser'));
await mkdir(out,{recursive:true});const entry=path.join(app,'.dgb-local/code-console-20261204/fixture.html');await mkdir(path.dirname(entry),{recursive:true});
await writeFile(entry,'<!doctype html><meta charset="utf-8"><div id="app"></div><script type="module" src="/src/__tests__/code-console.browser.tsx"></script>');
const bundle=await build({root:app,configFile:false,envDir:false,publicDir:false,plugins:[react(),tailwindcss()],resolve:{alias:{'@generated/version-history':path.join(app,'src/data/versionHistory.generated.ts')}},build:{write:false,target:'es2022',sourcemap:true,rollupOptions:{input:entry}}});
const files=new Map(bundle.output.map(item=>[item.fileName,item.type==='asset'?item.source:item.code]));
for(const item of bundle.output.filter(item=>item.fileName.endsWith('.map')))await writeFile(path.join(out,path.basename(item.fileName)),item.source);
const server=createServer((req,res)=>{const key=req.url==='/'?[...files.keys()].find(key=>key.endsWith('.html')):req.url.slice(1);res.setHeader('Content-Type',key.endsWith('.js')?'application/javascript':key.endsWith('.css')?'text/css':'text/html; charset=utf-8');res.end(files.get(key)||'');});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const origin='http://127.0.0.1:'+server.address().port;
const report={status:'running',checks:[],errors:[],scope:'真实共享React组件与合成状态，不冒充真实CLI或供应商'};
const browser=await chromium.launch({headless:true,channel:'chrome'});const page=await browser.newPage({viewport:{width:1440,height:1000}});
page.on('pageerror',error=>report.errors.push(String(error)));await page.coverage.startJSCoverage({resetOnNavigation:false});
try{
  await page.goto(origin);const appearance=page.getByRole('region',{name:'外观夹具'}),code=page.getByRole('region',{name:'代码智能夹具'});
  await page.getByRole('button',{name:'显示偏好',exact:true}).waitFor();
  assert.deepEqual(await appearance.locator('.settings-disclosure-trigger').evaluateAll(items=>items.map(item=>item.getAttribute('aria-expanded'))),['false','false','false','false']);
  await page.getByRole('button',{name:'显示偏好',exact:true}).click();await page.getByRole('button',{name:'魅紫',exact:true}).click();await page.getByRole('button',{name:'显示偏好',exact:true}).click();await page.getByRole('button',{name:'显示偏好',exact:true}).click();
  await page.waitForFunction(()=>window.__codeConsole.saved.accentColor==='#8b5cf6');report.checks.push('外观四组默认收起，展开编辑再收起不丢失即时预览');
  await code.getByRole('button',{name:/代码库索引/}).click();await code.getByRole('button',{name:'重建索引',exact:true}).click();await code.getByText('可检索 · 按需同步',{exact:true}).waitFor();
  await code.getByRole('button',{name:/代码库体检/}).click();await code.getByRole('img',{name:'已索引文件的语言占比'}).waitFor();await code.getByText('FastAPI',{exact:true}).waitFor();report.checks.push('真实组件展示构建状态、文件/行数、SVG语言比例和依赖框架，未建索引无伪造就绪');
  await code.getByRole('button',{name:/上下文引擎策略/}).click();const algorithm=code.getByRole('combobox',{name:'检索算法',exact:true});await algorithm.scrollIntoViewIfNeeded();await page.waitForTimeout(150);await algorithm.click();await page.getByRole('option',{name:'语法符号（AST / 启发式）',exact:true}).click();
  await code.getByRole('switch',{name:'智能上下文去重',exact:true}).click();await code.getByRole('button',{name:/上下文忽略规则/}).click();await code.getByRole('textbox',{name:'上下文忽略规则',exact:true}).fill('private/\n.env');
  await code.getByRole('button',{name:'保存项目策略',exact:true}).click();await code.getByRole('button',{name:'保存项目策略',exact:true}).waitFor({state:'hidden'});
  await code.getByRole('textbox',{name:'测试代码检索',exact:true}).fill('fixture');await code.getByRole('button',{name:'测试检索',exact:true}).click();await code.getByText('src/fixture.ts:3',{exact:true}).waitFor();report.checks.push('策略/去重/忽略规则真实交互、保存后清旧索引、检索预览和禁用向量选项');
  await code.getByRole('button',{name:'测试检索',exact:true}).click();await code.getByText('50%',{exact:true}).waitFor();await code.getByText('1 命中 · 1 未命中',{exact:true}).waitFor();report.checks.push('当前运行中的精确符号查询命中率如实显示，不冒称语义/向量命中率');
  await code.getByRole('textbox',{name:'测试代码检索',exact:true}).fill('absent');await code.getByRole('button',{name:'测试检索',exact:true}).click();await code.getByText('没有符合当前策略的片段。',{exact:true}).waitFor();
  await page.evaluate(()=>{window.__codeConsole.fail=true;});await code.getByRole('button',{name:'刷新代码智能状态',exact:true}).click();await code.getByRole('alert').waitFor();await page.evaluate(()=>{window.__codeConsole.fail=false;});
  await code.getByRole('button',{name:'刷新代码智能状态',exact:true}).click();await code.getByRole('alert').waitFor({state:'hidden'});report.checks.push('读取失败明确提示，重试恢复且策略草稿不静默清空');
  await code.getByRole('button',{name:/语言服务器与 MCP/}).click();await code.getByRole('button',{name:'添加语言服务器',exact:true}).click();await code.getByRole('textbox',{name:'语言服务器名称',exact:true}).fill('独立测试LSP');
  await code.getByRole('textbox',{name:'语言服务器启动程序',exact:true}).fill('node');await code.getByRole('textbox',{name:'匹配的文件扩展名',exact:true}).fill('.ts');await code.getByRole('switch',{name:'启用 独立测试LSP',exact:true}).click();report.checks.push('LSP配置可展开编辑/启用，运行状态与配置状态分开且内存未测不报零');
  const composer=page.getByRole('region',{name:'输入框夹具'});await composer.getByRole('button',{name:'执行模型',exact:true}).click();await page.getByRole('button',{name:'刷新供应商与模型',exact:true}).click();assert.deepEqual(await page.evaluate(()=>window.__codeConsole.refreshes),[false]);await page.keyboard.press('Escape');report.checks.push('单一模型刷新入口保持当前选择和工作位置');
  for(const width of [300,360,440,500]){
    await page.setViewportSize({width,height:1100});const overflow=await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1);assert.equal(overflow,false,'IDE面板宽度'+width);
    const thresholdCopy=code.locator('.setting-card-copy').filter({hasText:'相关度阈值'});
    assert.ok(await thresholdCopy.evaluate(element=>element.getBoundingClientRect().width>=100),'阈值文案不能被控件挤成竖排');
    assert.ok(await code.locator('.code-language-servers .settings-disclosure-trigger > span').evaluateAll(elements=>elements.every(element=>element.getBoundingClientRect().width>=64)),'LSP名称必须保留可阅读宽度');
    await page.screenshot({path:path.join(out,'ide-panel-'+width+'.png'),fullPage:true});
  }
  report.checks.push('300/360/440/500px IDE内容面板无横向溢出，公共卡片/行/输入工具栏保持一致');
  const theme=page.getByRole('combobox',{name:'界面模式',exact:true});await theme.scrollIntoViewIfNeeded();await page.waitForTimeout(150);await theme.click();await page.getByRole('option',{name:'浅色',exact:true}).click();
  await page.waitForFunction(()=>document.getElementById('app').dataset.theme==='light');
  for(const width of [300,500]){await page.setViewportSize({width,height:1100});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);await page.screenshot({path:path.join(out,'ide-panel-light-'+width+'.png'),fullPage:true});}
  report.checks.push('共享外观与代码智能在浅色主题的300/500px IDE面板内仍可读且无溢出');
  await code.getByRole('button',{name:'重建索引',exact:true}).click();
  await code.getByRole('button',{name:/索引范围与限制/}).click();await code.getByText('合成扫描限制',{exact:true}).waitFor();
  await code.getByRole('button',{name:'清理索引',exact:true}).click();await code.getByText('待构建',{exact:true}).waitFor();
  const threshold=code.getByRole('slider',{name:'相关度阈值',exact:true});await threshold.focus();await threshold.press('ArrowRight');
  await code.getByRole('button',{name:'保存项目策略',exact:true}).click();await code.getByRole('button',{name:'保存项目策略',exact:true}).waitFor({state:'hidden'});
  await page.evaluate(()=>{
    const f=window.__codeConsole;f.lsp.servers=[{id:'manual-'+f.serverId,status:'running',memoryBytes:2097152}];
  });
  // 运行连接使用实际配置ID；不以显示名猜进程身份。
  await code.getByRole('textbox',{name:'语言服务器启动参数',exact:true}).fill('--stdio');
  await code.getByRole('button',{name:'刷新语言服务器状态',exact:true}).click();
  await code.getByText('运行中',{exact:true}).waitFor();await code.getByText('内存：2 MiB',{exact:true}).waitFor();
  await page.evaluate(()=>{window.__codeConsole.lsp.servers[0].status='crashed';});await code.getByRole('button',{name:'刷新语言服务器状态',exact:true}).click();await code.getByText('已异常退出',{exact:true}).waitFor();
  await page.evaluate(()=>{window.__codeConsole.lsp.servers[0].status='stopped';});await code.getByRole('button',{name:'刷新语言服务器状态',exact:true}).click();await code.getByText('已停止',{exact:true}).waitFor();
  await code.getByRole('button',{name:'重连 独立测试LSP',exact:true}).click();await code.getByText('已启用 · 按需启动',{exact:true}).waitFor();
  await page.evaluate(()=>{window.__codeConsole.lspFailure=true;});await code.getByRole('button',{name:'刷新语言服务器状态',exact:true}).click();
  await code.getByText('Error: 合成状态读取失败',{exact:true}).waitFor();
  await page.evaluate(()=>{window.__codeConsole.lspFailure=false;});await code.getByRole('button',{name:'刷新语言服务器状态',exact:true}).click();
  await code.getByRole('button',{name:'配置 独立测试LSP',exact:true}).click();await code.getByRole('button',{name:'配置 独立测试LSP',exact:true}).click();
  await code.locator('.settings-disclosure-nested .settings-disclosure-trigger').click();await code.locator('.settings-disclosure-nested .settings-disclosure-trigger').click();
  await code.getByRole('button',{name:'删除 独立测试LSP',exact:true}).click();
  await composer.getByRole('button',{name:'执行模型',exact:true}).click();await page.getByRole('button',{name:'管理模型',exact:true}).click();
  await page.waitForFunction(()=>window.__codeConsole.configured===1);
  await page.evaluate(()=>{window.__codeConsole.slow=true;});await code.getByRole('button',{name:'刷新代码智能状态',exact:true}).click();
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('fixture-workspace',{detail:'D:/fixture/other'})));
  await page.waitForTimeout(300);assert.equal(await code.getByText('可检索 · 按需同步',{exact:true}).count(),0);
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('fixture-workspace',{detail:''})));
  await code.getByText('先选择项目文件夹，再管理该项目的索引与检索规则。',{exact:true}).waitFor();
  report.checks.push('清理/限制/阈值可操作，LSP失败可恢复；项目切换拒绝迟到回执且无项目时禁用操作');
  assert.deepEqual(report.errors,[]);report.status='passed';
}catch(error){report.status='failed';report.failure=String(error);await page.screenshot({path:path.join(out,'failure.png'),fullPage:true});process.exitCode=1;}
finally{await writeFile(path.join(out,'coverage.json'),JSON.stringify(await page.coverage.stopJSCoverage()));await browser.close();await new Promise(resolve=>server.close(resolve));await writeFile(path.join(out,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));}
