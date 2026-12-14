import assert from 'node:assert/strict';

/** 从真实计算样式验证密度与对比度，防止旧主题权重重新撑高设置页。 */
export async function checkSettingsDensity(evaluate, viewport) {
  const result = await evaluate(`(()=>{
    const style=s=>getComputedStyle(document.querySelector(s));
    const rect=s=>document.querySelector(s).getBoundingClientRect();
    const canvas=document.createElement('canvas');canvas.width=canvas.height=1;
    const context=canvas.getContext('2d');
    const rgb=color=>{context.clearRect(0,0,1,1);context.fillStyle=color;context.fillRect(0,0,1,1);return [...context.getImageData(0,0,1,1).data];};
    const luminance=c=>c.slice(0,3).map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;}).reduce((s,v,i)=>s+v*[.2126,.7152,.0722][i],0);
    const contrast=(a,b)=>{const x=luminance(rgb(a)),y=luminance(rgb(b));return (Math.max(x,y)+.05)/(Math.min(x,y)+.05);};
    const workspace=style('.settings-workspace'),card=style('.settings-preference-group'),title=style('#settings-title');
    const label=style('.settings-preference-group .lbl'),description=style('.settings-page-heading p');
    const toggle=rect('[role=switch][aria-label=修改后自动验证]');
    const thumb=rect('[role=switch][aria-label=修改后自动验证] .cg-switch-thumb');
    return {background:workspace.backgroundColor,cardBackground:card.backgroundColor,cardBorder:card.borderTopWidth,
      cardShadow:card.boxShadow,titleSize:parseFloat(title.fontSize),titleWeight:Number(title.fontWeight),
      labelSize:parseFloat(label.fontSize),descriptionSize:parseFloat(description.fontSize),
      titleContrast:contrast(title.color,workspace.backgroundColor),labelContrast:contrast(label.color,card.backgroundColor),
      descriptionContrast:contrast(description.color,workspace.backgroundColor),contentWidth:rect('.settings-content').width,
      rows:[...document.querySelectorAll('.settings-preference-group .set-row')].map(e=>e.getBoundingClientRect().height),
      navigation:[...document.querySelectorAll('.settings-tabs [role=tab]')].map(e=>e.getBoundingClientRect().height),
      iconCount:document.querySelectorAll('.settings-nav-icon').length,
      searchBackground:style('.settings-navigation-search input').backgroundColor,
      toggle:{width:toggle.width,height:toggle.height,thumbWidth:thumb.width,thumbLeft:thumb.left-toggle.left,thumbRight:toggle.right-thumb.right},
      groupBottom:rect('.settings-preference-group').bottom,
      sidebarOverflow:document.querySelector('.settings-sidebar').scrollWidth>document.querySelector('.settings-sidebar').clientWidth+1};
  })()`);
  const z=viewport.zoom;
  assert.ok(result.rows.every(height=>height/z>=50&&height/z<=66),JSON.stringify(result));
  assert.ok(result.navigation.every(height=>Math.abs(height/z-36)<1),JSON.stringify(result.navigation));
  assert.equal(result.iconCount,11);assert.equal(result.sidebarOverflow,false);
  assert.ok(result.contentWidth/z<=897);assert.equal(result.titleSize,24);assert.ok(result.titleWeight>=700);
  assert.ok(result.labelSize>result.descriptionSize);assert.ok(result.titleContrast>=12);
  assert.ok(result.labelContrast>=10);assert.ok(result.descriptionContrast>=4.5);
  // Chrome在125%与150%缩放时把细线量化到物理像素，不能直接比较计算值字符串。
  const borderPixels=parseFloat(result.cardBorder)*z;
  assert.ok(borderPixels>=.99&&borderPixels<=z+.01);
  assert.notEqual(result.cardBackground,result.background);assert.notEqual(result.cardShadow,'none');
  assert.equal(result.searchBackground,'rgba(0, 0, 0, 0)');
  assert.ok(Math.abs(result.toggle.width/z-44)<1);assert.ok(Math.abs(result.toggle.height/z-24)<1);
  assert.ok(Math.abs(result.toggle.thumbWidth/z-18)<1);
  assert.ok(result.toggle.thumbLeft>=2*z&&result.toggle.thumbRight>=2*z);
  if(viewport.theme==='dark')assert.equal(result.background,'rgb(17, 17, 21)');
  return result;
}

/** 遍历受共享样式影响的设置页，只观察合成配置，不点击检测、登录或连接操作。 */
export async function checkSettingsPages({evaluate,screenshot,viewport}) {
  const pages=[];
  for(const id of ['models','usage','agent','search','language','diagnostics','feedback','about']) {
    await evaluate(`document.querySelector('#settings-tab-${id==='language'?'developer':id}').click()`);
    await evaluate('new Promise(r=>setTimeout(r,350))');
    assert.deepEqual(await evaluate('window.fullscreenSettingsConsoleErrors'),[],id);
    const layout=await evaluate(`(()=>{const e=document.querySelector('.settings-content');return {heading:document.querySelector('#settings-title').textContent,
      empty:e.innerText.trim().length===0,overflow:e.scrollWidth>e.clientWidth+1,dialogs:document.querySelectorAll('[role=dialog]').length};})()`);
    assert.equal(layout.empty,false,id);assert.equal(layout.overflow,false,id);assert.equal(layout.dialogs,1,id);
    await screenshot(viewport.name+'-'+id);pages.push({id,...layout});
  }
  await evaluate("document.querySelector('#settings-tab-general').click()");
  await evaluate('new Promise(r=>setTimeout(r,240))');
  return pages;
}
