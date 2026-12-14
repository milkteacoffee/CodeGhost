import assert from 'node:assert/strict';
import { test } from 'node:test';
import { restoreDisclosureAnchor } from '../lib/disclosureViewport';

test('收起定位只滚动所属容器，空/已移除节点安全，保持键盘焦点', () => {
  const previous={raf:globalThis.requestAnimationFrame,style:globalThis.getComputedStyle};
  let queued:(()=>void)|undefined, focused=0;
  (globalThis as any).requestAnimationFrame=(callback:()=>void)=>{queued=callback;};
  (globalThis as any).getComputedStyle=(node:{overflow:string})=>({overflowY:node.overflow});
  const scroll={overflow:'auto',scrollTop:1000,parentElement:null,getBoundingClientRect:()=>({top:100,bottom:800})};
  const section={parentElement:{overflow:'visible',parentElement:scroll}} as unknown as HTMLElement;
  let bounds={top:-900,bottom:-860};
  const heading={isConnected:true,getBoundingClientRect:()=>bounds,focus:(options:FocusOptions)=>{assert.equal(options.preventScroll,true);focused++;}} as HTMLElement;
  try {
    restoreDisclosureAnchor(null,heading);assert.equal(queued,undefined);
    restoreDisclosureAnchor(section,null);assert.equal(queued,undefined);
    restoreDisclosureAnchor(section,heading);queued!();assert.equal(scroll.scrollTop,-12);assert.equal(focused,1);
    bounds={top:200,bottom:240};restoreDisclosureAnchor(section,heading);queued!();assert.equal(scroll.scrollTop,-12);
    bounds={top:1000,bottom:1040};restoreDisclosureAnchor(section,heading);queued!();assert.equal(scroll.scrollTop,876);
    restoreDisclosureAnchor({parentElement:null} as HTMLElement,heading);queued!();assert.equal(focused,4);
    Object.defineProperty(heading,'isConnected',{value:false});restoreDisclosureAnchor(section,heading);queued!();assert.equal(focused,4);
  } finally {globalThis.requestAnimationFrame=previous.raf;globalThis.getComputedStyle=previous.style;}
});
