import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = process.env.CODEGHOST_BROWSER_CLI;
const executable = process.env.CODEGHOST_BROWSER_EXECUTABLE;
if (!cli || !executable) throw new Error('请设置 CODEGHOST_BROWSER_CLI 与 CODEGHOST_BROWSER_EXECUTABLE，使用独立的无头浏览器测试');
const session = `codeghost-companion-test-${process.pid}`;
const baseUrl = process.env.CODEGHOST_PREVIEW_URL || 'http://127.0.0.1:1420';
assert.equal(new URL(baseUrl).hostname, '127.0.0.1');
const evidence = fileURLToPath(new URL('../../.dgb-local/companion', import.meta.url));
mkdirSync(evidence, { recursive: true });
const browser = (...args) => {
  {
    const log = path.join(evidence, args[0] === '--executable-path' ? 'browser-launch.log' : 'browser-command.log');
    const descriptor = openSync(log, 'w');
    try {
      const result = spawnSync(cli, ['--session', session, ...args], { timeout: 25000, windowsHide: true, stdio: ['ignore', descriptor, descriptor] });
      if (result.error || result.status !== 0) throw new Error(`${args[0]} ${String(args[1]).slice(0, 180)}：${result.error?.message || readFileSync(log, 'utf8')}`);
      return readFileSync(log, 'utf8');
    } finally { closeSync(descriptor); }
  }
};
const evaluate = body => browser('eval', `(async () => { const check = (value, message) => { if (!value) throw new Error(message); }; const panel = document.querySelector('.coding-companion'); ${body}; return 'passed'; })()`);
const phase = expected => evaluate(`check(panel.dataset.phase === ${JSON.stringify(expected)}, '精灵状态应为 ${expected}'); check(panel.querySelector('.codeghost-sprite')?.dataset.phase === ${JSON.stringify(expected)}, '角色与状态标签保持一致');`);
const viewport = (width, height) => {
  try { browser('set', 'viewport', String(width), String(height)); }
  catch (error) {
    if (!String(error).includes('EOF while parsing')) throw error;
    console.log('浏览器 CLI 调整尺寸返回 EOF，接下来独立核对真实窗口尺寸');
  }
  evaluate(`check(innerWidth === ${width} && innerHeight === ${height}, '真实视口尺寸不符合测试要求');`);
};

try {
  browser('--executable-path', executable, '--allowed-domains', '127.0.0.1', 'open', baseUrl);
  browser('wait', '.coding-companion');
  evaluate(`localStorage.setItem('codeghost.sessions', JSON.stringify({ work: [{ id: 'companion-fixture', title: '编码精灵浏览器验证', model: 'test-model', time: '12:00', status: 'done', badge: ['done', '已完成'], meta: '隔离浏览器样例', chips: [], messages: [], files: [] }] }));`);
  browser('reload');
  browser('wait', '.coding-companion');
  viewport(1440, 1000);
  phase('idle');
  evaluate(`check(panel.querySelector('.codeghost-sprite').dataset.depth==='2.5d','角色明确采用轻量2.5D');check(panel.querySelector('.ghost-shell-depth')&&panel.querySelector('.ghost-visor-depth'),'壳体与面罩具有分离的厚度层');`);
  evaluate(`const art=panel.querySelector('.codeghost-sprite'); check(art?.dataset.silhouette==='spectral' && art.querySelector('.ghost-expression-code'), '代码幽灵角色正确渲染'); check(!art.querySelector('pattern') && !art.querySelector('.ghost-body > rect'), '角色没有方块底板或网格'); check(getComputedStyle(panel.querySelector('.companion-scene')).backgroundImage==='none', '场景保持透明'); const face=art.querySelector('.ghost-face').getBoundingClientRect(); const feet=[...art.querySelectorAll('.ghost-foot')].map(foot=>foot.getBoundingClientRect()); check(feet.length===2 && feet.every(foot=>foot.top>face.bottom), '面罩和短足缩小后仍保持分离'); check(art.querySelectorAll('.ghost-hand').length===2,'双手独立于短足');`);
  browser('screenshot', path.join(evidence, 'sprite-idle.png'));
  evaluate(`window.beforePat=JSON.parse(localStorage.getItem('codeghost.companion.memory.v1'));window.beforeRun=panel.dataset.phase;`);
  browser('click', '.companion-character');
  evaluate(`check(panel.dataset.reaction==='pat','点击角色触发摸头');check(panel.querySelector('.companion-speech').textContent.includes('摸摸'),'摸头有回应');check(panel.dataset.phase===window.beforeRun,'互动不改变任务阶段');check(JSON.parse(localStorage.getItem('codeghost.companion.memory.v1')).interactions.pat===window.beforePat.interactions.pat+1,'互动记忆只增加一次');const shell=panel.querySelector('.ghost-shell');const before=getComputedStyle(shell).transform;await new Promise(resolve=>setTimeout(resolve,190));check(getComputedStyle(shell).transform!==before,'摸头有真实动画帧');`);
  browser('screenshot', path.join(evidence, 'interactive-pat.png'));
  browser('wait', '[data-reaction="none"]');
  evaluate(`const button=panel.querySelector('.companion-character');const box=button.getBoundingClientRect();button.dispatchEvent(new PointerEvent('pointermove',{bubbles:true,clientX:box.right-2,clientY:box.top+2,pointerType:'mouse'}));await new Promise(requestAnimationFrame);check(parseFloat(button.style.getPropertyValue('--ghost-look-x'))>0,'面罩跟随指针');check(parseFloat(button.style.getPropertyValue('--ghost-tilt-y'))>0,'身体同步转向指针');check(getComputedStyle(panel.querySelector('.ghost-perspective')).transform!=='none','立体透视层实际生效');`);
  evaluate(`if(panel.dataset.controls==='closed')panel.querySelector('[aria-label="精灵操作菜单"]')?.click();`);
  browser('click', '.companion-profile-button');
  browser('fill', '.companion-name-field input', '码灵');
  evaluate(`panel.querySelector('.companion-name-field input').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,bubbles:true}));check(!panel.querySelector('.companion-brand').textContent.includes('码灵'),'中文输入法确认候选字不提前保存');`);
  browser('click', '[aria-label="保存精灵名字"]');
  evaluate(`check(panel.querySelector('.companion-brand').textContent.includes('码灵'),'名字立即更新');check(panel.dataset.reaction==='hello','改名有招呼动作');`);
  browser('click', '[aria-label="关闭主动问候"]');
  browser('reload');
  browser('wait', '.coding-companion');
  browser('set', 'media', 'dark', 'no-preference');
  evaluate(`const memory=JSON.parse(localStorage.getItem('codeghost.companion.memory.v1'));check(memory.name==='码灵' && memory.lastSeenAt>1000000000000,'昵称和见面时间在重启后保留');check(!panel.querySelector('.companion-speech').textContent.includes('认识一下'),'关闭问候后不再自我介绍');`);
  evaluate(`if(panel.dataset.controls==='closed')panel.querySelector('[aria-label="精灵操作菜单"]')?.click();`);
  browser('click', '.companion-profile-button');
  browser('fill', '.companion-name-field input', '   ');
  browser('click', '[aria-label="保存精灵名字"]');
  evaluate(`check(panel.querySelector('.companion-form-error'),'空名字应提示');check(panel.querySelector('.companion-brand').textContent.includes('码灵'),'无效名字不覆盖');`);
  browser('click', '[aria-label="恢复默认名字"]');
  browser('click', '[aria-label="开启主动问候"]');
  evaluate(`if(panel.dataset.controls==='closed')panel.querySelector('[aria-label="精灵操作菜单"]')?.click();`);
  browser('click', '.companion-profile-button');
  evaluate(`if(panel.dataset.controls==='closed')panel.querySelector('[aria-label="精灵操作菜单"]')?.click();`);
  browser('click', '[aria-label="预览精灵动作"]');
  phase('coding');
  evaluate(`check(panel.textContent.includes('仅演示动画'), '预览必须标明不是真实任务'); check(getComputedStyle(panel.querySelector('.ghost-keyboard')).display !== 'none', '编码时应显示悬浮键盘'); const hand = panel.querySelector('.ghost-hand-left'); const samples=[];for(const delay of [0,90,140,210]){await new Promise(resolve=>setTimeout(resolve,delay));samples.push(getComputedStyle(hand).transform)}check(new Set(samples).size>1,'敲键盘应有真实逐帧动画：'+JSON.stringify({samples,hidden:document.hidden,motion:panel.dataset.motion,reaction:panel.dataset.reaction,animation:getComputedStyle(hand).animationName}));`);
  browser('screenshot', path.join(evidence, 'coding.png'));
  evaluate(`const keyboard=panel.querySelector('.ghost-keyboard').getBoundingClientRect(); check(panel.querySelector('.ghost-face').getBoundingClientRect().bottom < keyboard.top, '键盘不遮挡面罩'); check([...panel.querySelectorAll('.ghost-foot')].every(foot=>foot.getBoundingClientRect().bottom>keyboard.bottom+3),'短足在键盘下方仍然可见');`);
  for (const value of ['thinking', 'reading', 'running', 'verifying', 'responding', 'waiting', 'done', 'attention', 'error', 'stopped', 'idle']) {
    browser('select', '.companion-preview select', value);
    phase(value);
    if (['thinking', 'running', 'done'].includes(value)) browser('screenshot', path.join(evidence, 'sprite-' + value + '.png'));
  }
  browser('select', '.companion-preview select', 'running');
  evaluate(`const body=panel.querySelector('.ghost-body'); const before=getComputedStyle(body).transform; await new Promise(resolve=>setTimeout(resolve,180)); check(getComputedStyle(body).transform!==before,'执行时有悬浮动画');`);
  browser('select', '.companion-preview select', 'coding');
  browser('click', '[aria-label="关闭精灵动画"]');
  evaluate(`check(getComputedStyle(panel.querySelector('.ghost-hand-left')).animationName === 'none', '关闭动画应真正停下'); check(getComputedStyle(panel.querySelector('.ghost-hand-left')).transform !== 'none', '关闭动画后仍保持敲键盘的姿态');`);
  browser('click', '[aria-label="收起编码精灵"]');
  evaluate(`check(!panel.querySelector('.codeghost-sprite'), '收起后不保留动画节点');`);
  browser('reload');
  browser('wait', '.coding-companion.compact');
  browser('click', '[aria-label="展开编码精灵"]');
  evaluate(`check(panel.dataset.motion === 'off', '刷新后保留动画偏好'); check(panel.dataset.phase === 'idle', '预览不会持久化成运行状态');`);
  evaluate(`if(panel.dataset.controls==='closed')panel.querySelector('[aria-label="精灵操作菜单"]')?.click();`);
  browser('click', '[aria-label="开启精灵动画"]');
  evaluate(`if(panel.dataset.controls==='closed')panel.querySelector('[aria-label="精灵操作菜单"]')?.click();`);
  browser('click', '[aria-label="预览精灵动作"]');
  evaluate(`const source=await (await fetch('/src/components/CodingCompanion.tsx')).text(); const moduleUrl=[...source.matchAll(/from "([^"]+)"/g)].map(match=>match[1]).find(url=>url.includes('/api/agentActivity.ts')); window.companionModule = await import(moduleUrl); window.companionRun = window.companionModule.agentActivities.begin('work:companion-fixture', 'D:/companion-fixture'); window.companionRun.publish({ phase: 'coding', detail: '模拟活动事件：正在修改', file: 'src/example.ts' });`);
  phase('coding');
  evaluate(`check(!panel.querySelector('select'), '真实运行状态必须立即退出预览'); check(panel.querySelector('button[aria-label="预览精灵动作"]').disabled, '运行中不能打开预览'); check(panel.textContent.includes('src/example.ts'), '显示当前文件');`);
  browser('click', '.companion-interactions button:last-child');
  evaluate(`check(panel.dataset.reaction==='cheer' && panel.dataset.phase==='coding','运行中打气有独立回应');check(panel.querySelector('.companion-file').textContent==='src/example.ts','互动期间保留真实文件');`);
  evaluate(`window.companionRun.publish({ phase: 'waiting', detail: '等待用户确认' });`);
  phase('waiting');
  evaluate(`check(panel.dataset.reaction==='none','审批状态立即清理过时打气文案');`);
  browser('click', '.companion-interactions button:last-child');
  evaluate(`check(panel.dataset.reaction==='comfort','审批时可陪伴');check(window.companionModule.agentActivities.get('work:companion-fixture').phase==='waiting','陪伴不代替授权');`);
  evaluate(`
    const modalSource=await(await fetch('/src/components/ModalApproval.tsx')).text();
    const mainSource=await(await fetch('/src/main.tsx')).text();
    const dependency=(source,part)=>[...source.matchAll(/from "([^"]+)"/g)].map(match=>match[1]).find(url=>url.includes(part));
    const React=(await import(dependency(modalSource,'/react.js'))).default;
    const {createRoot}=(await import(dependency(mainSource,'/react-dom_client.js'))).default;
    const {ModalApproval}=await import('/src/components/ModalApproval.tsx');
    window.approvalHost=document.createElement('div');document.body.append(approvalHost);
    window.approvalRoot=createRoot(approvalHost);window.approvalDecisions=0;
    window.beforeApprovalComfort=JSON.parse(localStorage.getItem('codeghost.companion.memory.v1')).interactions.comfort;
    approvalRoot.render(React.createElement(ModalApproval,{pending:{summary:'模拟审批：node --version',toolName:'exec_command',highRisk:true,detail:'只读版本查询'},companionRun:{sessionKey:'work:companion-fixture',runId:companionModule.agentActivities.get('work:companion-fixture').runId},onApprove:()=>{window.approvalDecisions++},onReject:()=>{window.approvalDecisions++},onApproveAll:()=>{window.approvalDecisions++}}));
  `);
  browser('wait', '.approval-companion');
  browser('click', '[aria-label="审批时陪我一会儿"]');
  evaluate(`check(window.approvalDecisions===0,'弹窗内陪伴不触发任何审批回调');check(document.querySelector('.approval-companion').textContent.includes('仍未执行'),'弹窗明确仍未执行');check(companionModule.agentActivities.get('work:companion-fixture').phase==='waiting'&&panel.dataset.reaction==='comfort','真实遮罩内点击仍只回应陪伴');check(JSON.parse(localStorage.getItem('codeghost.companion.memory.v1')).interactions.comfort===beforeApprovalComfort+1,'一次点击只记录一次陪伴');`);
  browser('screenshot', path.join(evidence, 'approval-comfort.png'));
  evaluate(`approvalRoot.unmount();approvalHost.remove();`);
  evaluate(`window.otherRun = window.companionModule.agentActivities.begin('work:background', 'D:/other'); window.otherRun.publish({ phase: 'error', detail: '后台错误' });`);
  phase('waiting');
  evaluate(`window.companionRun.publish({ phase: 'stopping', detail: '正在停止' }); window.companionRun.publish({ phase: 'responding', detail: '迟到的输出' });`);
  phase('stopping');
  evaluate(`window.companionRun.finish('stopped', '已停止'); window.companionRun.finish('done', '迟到完成');`);
  phase('stopped');
  evaluate(`window.nextRun = window.companionModule.agentActivities.begin('work:companion-fixture', 'D:/fixture'); window.companionRun.publish({ phase: 'error', detail: '旧轮次错误' }); window.nextRun.finish('attention', '验证失败，仍待继续');`);
  phase('attention');
  browser('click', '.companion-interactions button:last-child');
  evaluate(`check(panel.dataset.reaction==='comfort' && panel.dataset.phase==='attention' && panel.querySelector('.companion-detail').textContent.includes('验证失败'),'失败拥抱保持真实结果');window.recordedRuns=JSON.parse(localStorage.getItem('codeghost.companion.memory.v1')).sharedRuns;window.nextRun.finish('done','迟到的完成');check(JSON.parse(localStorage.getItem('codeghost.companion.memory.v1')).sharedRuns===window.recordedRuns,'迟到完成不重复计数');`);
  browser('screenshot', path.join(evidence, 'verification-failed.png'));
  evaluate(`window.successfulRun=window.companionModule.agentActivities.begin('work:companion-fixture','D:/fixture');`);
  evaluate(`window.successfulRun.finish('done','模拟完成');`);
  phase('done');
  evaluate(`check(panel.querySelector('.companion-speech').textContent.includes('击个掌'),'完成主动邀请');`);
  browser('click', '.companion-interactions button:last-child');
  evaluate(`check(panel.dataset.reaction==='highFive','完成后击掌');const hand=panel.querySelector('.ghost-hand-right').getBoundingClientRect();const art=panel.querySelector('.codeghost-sprite').getBoundingClientRect();check(hand.left>=art.left && hand.right<=art.right && hand.top>=art.top,'击掌手臂不会飞出画布');`);
  browser('screenshot', path.join(evidence, 'interactive-high-five.png'));
  browser('click', '[aria-label="新建对话"]');
  phase('idle');
  evaluate(`const review = document.querySelector('.review').getBoundingClientRect(); const sprite = panel.getBoundingClientRect(); check(review.bottom <= sprite.top, '精灵不能遮挡审查'); check(sprite.bottom <= innerHeight, '精灵不能溢出窗口');`);
  evaluate(`if(panel.dataset.controls==='closed')panel.querySelector('[aria-label="精灵操作菜单"]')?.click();`);
  browser('click', '[aria-label="预览精灵动作"]');
  browser('select', '.companion-preview select', 'coding');
  browser('set', 'media', 'dark', 'reduced-motion');
  evaluate(`check(matchMedia('(prefers-reduced-motion: reduce)').matches, '系统减少动画模拟成功'); check(getComputedStyle(panel.querySelector('.ghost-hand-left')).animationName === 'none', '遵循系统减少动态效果');`);
  viewport(1024, 640);
  evaluate(`const sprite = panel.getBoundingClientRect(); check(sprite.bottom <= innerHeight, '小窗口精灵应可见'); check(document.querySelector('.review').getBoundingClientRect().bottom <= sprite.top, '小窗口审查与精灵不重叠');`);
  browser('screenshot', path.join(evidence, 'compact-viewport.png'));
  evaluate(`if(panel.dataset.controls==='closed')panel.querySelector('[aria-label="精灵操作菜单"]')?.click();`);
  browser('click', '.companion-profile-button');
  evaluate(`check(panel.getBoundingClientRect().bottom<=innerHeight,'窄窗档案可见');check(document.querySelector('.review').getBoundingClientRect().bottom<=panel.getBoundingClientRect().top,'档案展开不重叠审查');`);
  browser('screenshot', path.join(evidence, 'compact-profile.png'));
  browser('click', '[aria-label="收起编码精灵"]');
  evaluate(`if(panel.dataset.controls==='closed')panel.querySelector('[aria-label="精灵操作菜单"]')?.click();`);
  browser('click', '.companion-profile-button');
  evaluate(`check(panel.querySelector('.companion-profile') && !panel.classList.contains('compact'),'收起时档案按钮会展开');`);
  browser('click', '.companion-character');
  evaluate(`check(panel.querySelector('.codeghost-sprite').getAnimations({subtree:true}).length===0,'减少动态效果时互动也无动画');`);
  evaluate(`window.originalSetItem=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){if(key.startsWith('codeghost.companion'))throw new Error('测试存储失败');return window.originalSetItem.call(this,key,value)};`);
  browser('click', '.companion-interactions button:first-child');
  evaluate(`check(panel.textContent.includes('无法保存到本机'),'存储失败明确显示仅本窗口生效');Storage.prototype.setItem=window.originalSetItem;`);
  console.log('编码精灵浏览器实际点击与动画测试通过；运行状态采用注入事件，未调用真实模型或原生工具。');
  console.log(`证据：${evidence}`);
} catch (error) {
  try {
    console.error(browser('eval', `JSON.stringify({hidden:document.hidden,reduced:matchMedia('(prefers-reduced-motion: reduce)').matches,phase:document.querySelector('.coding-companion')?.dataset,animations:document.getAnimations().map(animation=>({name:animation.animationName,time:animation.currentTime,state:animation.playState}))})`));
    browser('screenshot', path.join(evidence, 'failed-check.png'));
  } catch (diagnosticError) { console.error(String(diagnosticError)); }
  throw error;
} finally {
  browser('close');
}
