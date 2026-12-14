import assert from 'node:assert/strict';

/** 等待有限的主题/分栏过渡完成，不等待精灵等无限循环动画。 */
export async function settleWorkbench(evaluate) {
  await evaluate(`(async()=>{document.querySelector('#app').getBoundingClientRect();
    await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
    const finite=document.getAnimations().filter(a=>Number.isFinite(a.effect?.getComputedTiming().iterations));
    await Promise.race([Promise.allSettled(finite.map(a=>a.finished)),new Promise((_,reject)=>setTimeout(()=>reject(Error('界面过渡未结束')),3000))]);
    await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
  })()`);
}

/** 按浏览器实际前景、透明背景合成结果检查，不把Token声明当成最终颜色。 */
export async function checkWorkbenchReadability({ evaluate, viewport }) {
  await evaluate(`new Promise((resolve,reject)=>{const end=performance.now()+10000;const check=()=>{
    if(document.querySelector('.review-file-basename'))return resolve(true);
    if(performance.now()>end)return reject(Error('审查文件列表未就绪'));requestAnimationFrame(check)};check()})`);
  await settleWorkbench(evaluate);
  const result = await evaluate(`(()=>{
    const canvas=document.createElement('canvas');canvas.width=canvas.height=1;const ctx=canvas.getContext('2d',{willReadFrequently:true});
    const rgba=color=>{ctx.clearRect(0,0,1,1);ctx.fillStyle=color;ctx.fillRect(0,0,1,1);return [...ctx.getImageData(0,0,1,1).data].map((x,i)=>i===3?x/255:x)};
    const mix=(fg,bg)=>fg.slice(0,3).map((x,i)=>x*fg[3]+bg[i]*(1-fg[3]));
    const lum=rgb=>rgb.slice(0,3).map(x=>{x/=255;return x<=.04045?x/12.92:((x+.055)/1.055)**2.4}).reduce((sum,x,i)=>sum+x*[.2126,.7152,.0722][i],0);
    const inspect=(selector,pseudo)=>{
      const el=document.querySelector(selector);if(!el)throw Error('缺少真实元素：'+selector);
      const style=getComputedStyle(el,pseudo);let bg=[255,255,255],opacity=1;const chain=[];
      for(let node=el;node;node=node.parentElement)chain.unshift(node);
      for(const node of chain){const s=getComputedStyle(node);bg=mix(rgba(s.backgroundColor),bg);opacity*=Number(s.opacity)}
      const fg=rgba(style.color);fg[3]*=opacity;const visible=mix(fg,bg);const a=lum(visible),b=lum(bg);
      return {selector,pseudo,color:style.color,background:bg,ratio:(Math.max(a,b)+.05)/(Math.min(a,b)+.05),opacity,
        weight:style.fontWeight,size:parseFloat(style.fontSize),line:parseFloat(style.lineHeight),
        padding:parseFloat(style.paddingTop),whiteSpace:style.whiteSpace,textOverflow:style.textOverflow,
        title:el.getAttribute('title'),text:el.textContent,scrollWidth:el.scrollWidth,clientWidth:el.clientWidth};
    };
    const selectors=['.cg-workspace-navigation button:not([aria-pressed="true"])','.cg-workspace-navigation button[aria-pressed="true"]',
      '.skills-navigation-entry','.session-item.active .s-title','.session-item:not(.active) .s-title','.session-item.active .s-meta',
      '.conversation-group-heading','.project-session-label','.review-title','.review-tab','.review-tab:not(.active)',
      '.right-panel-tabs > button','.right-panel-tabs > button[aria-selected="false"]',
      '.review-file-basename','.review-file-directory','.review-file-state','.review-file-delta.added','.review-file-delta.deleted',
      '.ctrl-project .workspace-session','.ctrl-project .branch-trigger'];
    const items=selectors.map(s=>inspect(s));items.push(inspect('#chatInput','::placeholder'));
    return {items,session:inspect('.session-item.active'),directories:[...document.querySelectorAll('.review-file-directory')].map(e=>({text:e.textContent,title:e.title,
      height:e.getBoundingClientRect().height,line:parseFloat(getComputedStyle(e).lineHeight),scrollWidth:e.scrollWidth,clientWidth:e.clientWidth})),
      fileNames:[...document.querySelectorAll('.review-file-basename')].map(e=>e.textContent),
      sessionWidth:document.querySelector('.session-item.active').getBoundingClientRect().width,
      rowWidth:document.querySelector('.session-item.active').closest('.session-managed-row').getBoundingClientRect().width,
      pageOverflow:document.documentElement.scrollWidth>innerWidth+1};
  })()`);
  for (const item of result.items) assert.ok(item.ratio >= 4.5, `${viewport.name} ${item.selector} 实际对比度 ${item.ratio.toFixed(2)} 不足 4.5:1`);
  const get = selector => result.items.find(item => item.selector === selector);
  assert.ok(get('.review-file-basename').ratio >= 7, '文件名须明显高于次要信息');
  assert.notEqual(get('.session-item.active .s-title').color,get('.session-item:not(.active) .s-title').color);
  assert.equal(get('.session-item.active .s-title').weight,'500');
  assert.ok(result.session.padding>=8);assert.equal(result.pageOverflow,false);
  assert.ok(result.sessionWidth>=result.rowWidth-1,'隐藏操作按钮不应常驻挤占会话标题宽度');
  assert.ok(result.fileNames.includes('provider.ts'));assert.ok(result.fileNames.includes('provider-audio-signature-integrity.test.ts'));
  for(const item of result.directories){assert.ok(item.title.startsWith('D:/fixture/'));assert.ok(item.height<=item.line*viewport.zoom+1,'路径只占一行');}
  assert.equal(get('.review-file-directory').whiteSpace,'nowrap');assert.equal(get('.review-file-directory').textOverflow,'ellipsis');
  assert.ok(result.directories.some(item=>item.scrollWidth>item.clientWidth),'长路径实际进入省略态，完整路径仍可悬停读取');
  result.keyboardActions = await evaluate(`(async()=>{const row=document.querySelector('.session-item.active').closest('.session-managed-row'),actions=row.querySelector('.session-row-actions'),button=actions.querySelector('button');
    button.focus();await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));const s=getComputedStyle(actions);const result={opacity:s.opacity,pointer:s.pointerEvents,focused:document.activeElement===button};button.blur();return result})()`);
  assert.equal(result.keyboardActions.focused,true);assert.equal(result.keyboardActions.opacity,'1');assert.equal(result.keyboardActions.pointer,'auto');
  await evaluate(`document.querySelector('.review-file-basename').scrollIntoView({block:'nearest',behavior:'instant'});new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))`);
  return {minimumRatio:Math.min(...result.items.map(x=>x.ratio)),...result};
}
