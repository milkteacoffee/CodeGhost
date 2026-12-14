import {registerHooks} from 'node:module';
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
const hook=registerHooks({load(url,context,next){return url.endsWith('.css')?{format:'module',source:'',shortCircuit:true}:next(url,context);}});
const {ComposerFrame}=await import('../components/ComposerFrame');hook.deregister();

// Node 的独立 TSX 工作者沿用仓库 SSR 夹具的 React 绑定；不影响浏览器入口。
Object.assign(globalThis, { React });

for (const landing of [undefined, false, true]) {
  for (const archived of [false, true]) {
    test(`输入容器保留子内容与归档状态：首屏=${String(landing)}，归档=${archived}`, () => {
      const html = renderToStaticMarkup(<ComposerFrame archived={archived} landing={landing}>
        <div data-testid="heading">CodeGhost</div>
        <textarea aria-label="需求草稿" defaultValue="保留这段输入" />
        <button type="button">示例只填入草稿</button>
      </ComposerFrame>);
      assert.equal(html.includes('composer--landing'), landing === true);
      assert.equal(html.includes('max-w-[800px]'), landing === true);
      assert.equal(html.includes('is-archived'), archived);
      assert.ok(html.includes('composer mx-auto w-full'));
      assert.ok(html.includes('data-testid="heading"'));
      assert.ok(html.includes('保留这段输入'));
      assert.ok(html.includes('示例只填入草稿'));
      assert.equal((html.match(/<textarea/g) ?? []).length, 1);
    });
  }
}
