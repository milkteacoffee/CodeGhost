import assert from 'node:assert/strict';
import './ssr-css-loader';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createLocalToolTransfer } from '../api/localToolTransfer';
import { isConversationSidebarAvailable } from '../api/firstConversation';
import { transferFixture, transferView, deferred } from './local-tool-transfer.fixture';
test('迁移审阅列明运行要求，较早快照独立标记且不声称恢复历史载荷', async () => {
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { LocalToolTransferReview } = await import('../components/LocalToolTransferReview');
  const { controller } = transferFixture('import');
  const view = transferView('import');
  const render = () => renderToStaticMarkup(createElement(LocalToolTransferReview, { view, controller, disabled: false }));
  const history = render();
  assert.match(history, /csv-rules-v1/);
  assert.match(history, /Node 22 \/ 24/);
  assert.match(history, /历史快照 v2/);
  assert.match(history, /不可恢复\/执行/);
  view.review!.package.highWatermark = view.review!.package.version;
  assert.doesNotMatch(render(), /历史快照 v/);
});
test('inactive imported versions cannot enter the W-only physical purge UI',async()=>{
  const { createElement }=await import('react');const { renderToStaticMarkup }=await import('react-dom/server');
  const { LocalToolMaintenanceVersions }=await import('../components/LocalToolMaintenanceVersions');
  const { maintenanceView,maintenanceFixture }=await import('./local-tool-maintenance.fixture');
  for(const imported of [true,false]){
    const view=maintenanceView();view.versions=[{...view.baseline,id:'e'.repeat(64),version:2,manifest:{...view.baseline.manifest,name:imported?'tool-v2.imported.json':'tool-v2.version.json'}}];
    const html=renderToStaticMarkup(createElement(LocalToolMaintenanceVersions,{view,disabled:false,controller:maintenanceFixture().controller}));
    const button=html.match(/<button([^>]*)>审阅删除此版本样本副本<\/button>/);assert.ok(button);assert.equal(button[1].includes('disabled'),imported);
    assert.match(html,/此删除入口仅支持非活动 W/);
  }
});
test('start is idempotent and late open closes native session',async()=>{
  const first=transferFixture();await first.controller.start();await first.controller.start();assert.equal(first.fixture.calls.filter(item=>item.command.endsWith('_begin')).length,1);
  const late=transferFixture();const pending=deferred<unknown>();late.fixture.pending=pending.promise;const opening=late.controller.start();await late.controller.dispose();pending.resolve({sessionId:'late',view:transferView()});await opening;
  assert.ok(late.fixture.calls.some(item=>item.command.endsWith('_close')&&item.args?.sessionId==='late'));await late.controller.start();
});
test('serial actions notify subscribers and preserve default privacy',async()=>{
  const {fixture,controller}=transferFixture();let notifications=0;const off=controller.subscribe(()=>{notifications+=1;});await controller.start();assert.ok(fixture.view.review!.package.blobs.every(blob=>blob.content===null));
  await controller.action({kind:'destination'});assert.ok(controller.getSnapshot().view?.destination);assert.ok(notifications>=4);off();await controller.dispose();await controller.dispose();assert.equal(fixture.calls.filter(item=>item.command.endsWith('_close')).length,1);
});
test('export requires exact preview and directory, releases lease on success',async()=>{
  const {fixture,controller}=transferFixture();await controller.start();await controller.action({kind:'export',reviewId:'stale',confirmed:true});assert.match(controller.getSnapshot().error,/独立确认/);
  await controller.action({kind:'export',reviewId:fixture.view.review!.id,confirmed:true});assert.match(controller.getSnapshot().error,/新空目录/);
  await controller.action({kind:'destination'});await controller.action({kind:'export',reviewId:fixture.view.review!.id,confirmed:false});assert.equal(fixture.leases,0);
  await controller.action({kind:'export',reviewId:fixture.view.review!.id,confirmed:true});assert.equal(fixture.leases,1);assert.equal(fixture.released,1);assert.equal(controller.getSnapshot().view?.completed,true);
  await controller.action({kind:'verify'});assert.match(controller.getSnapshot().error,/已完成/);await controller.action({kind:'snapshot'});
});
test('activate rejects absent/stale authorization and accepts current proof only',async()=>{
  const {fixture,controller}=transferFixture('import');await controller.start();for(const id of ['','old']){await controller.action({kind:'activate',verificationId:id,confirmed:true});assert.match(controller.getSnapshot().error,/本机验证/);}
  await controller.action({kind:'verify'});await controller.action({kind:'destination'});assert.equal(controller.getSnapshot().view!.verificationId,null);await controller.action({kind:'verify'});
  await controller.action({kind:'activate',verificationId:'verification',confirmed:false});assert.equal(fixture.leases,0);
  await controller.action({kind:'activate',verificationId:'verification',confirmed:true});assert.equal(fixture.released,1);assert.equal(controller.getSnapshot().view!.completed,true);
});
test('failed write retains evidence and releases workspace, no automatic replay',async()=>{
  const {fixture,controller}=transferFixture();await controller.start();await controller.action({kind:'destination'});fixture.fail='CAS rejected';await controller.action({kind:'export',reviewId:fixture.view.review!.id,confirmed:true});
  assert.equal(fixture.released,1);assert.equal(controller.getSnapshot().error,'CAS rejected');assert.equal(fixture.calls.filter(item=>(item.args?.action as {kind?:string})?.kind==='export').length,1);
  fixture.snapshotFail=true;await controller.action({kind:'verify'});assert.equal(controller.getSnapshot().view!.review,null);assert.equal(controller.getSnapshot().view!.verificationId,null);
});
test('cancel/dispose failures are visible and disposed actions do nothing',async()=>{
  const {controller,fixture}=transferFixture();await controller.cancel();await controller.start();await controller.cancel();assert.ok(fixture.calls.some(item=>item.command.endsWith('_cancel')));await controller.dispose();const before=fixture.calls.length;await controller.cancel();await controller.action({kind:'verify'});assert.equal(before,fixture.calls.length);
  const failure=createLocalToolTransfer(undefined,{invoke:async()=>{throw 'native failure';}});await failure.start();assert.equal(failure.getSnapshot().error,'native failure');
  const missing=createLocalToolTransfer(undefined,{invoke:async <Result>()=>({sessionId:'',view:transferView()}) as Result});await missing.action({kind:'verify'});assert.match(missing.getSnapshot().error,/Windows/);await missing.start();await missing.action({kind:'verify'});assert.match(missing.getSnapshot().error,/Windows/);
});
test('busy opening blocks simultaneous action, close and open errors do not fabricate success',async()=>{
  const {fixture,controller}=transferFixture();const pending=deferred<unknown>();fixture.pending=pending.promise;const opening=controller.start();await controller.action({kind:'verify'});assert.equal(fixture.calls.length,1);pending.resolve({sessionId:'session',view:transferView()});await opening;
  const failing=createLocalToolTransfer(undefined,{invoke:async <Result>(command:string)=>{if(command.endsWith('_begin'))return {sessionId:'session',view:transferView()} as Result;throw Error('denied');}});await failing.start();await failing.cancel();assert.match(failing.getSnapshot().error,/停止请求失败/);await assert.rejects(failing.dispose(),/denied/);
});
test('integration exposes import/export lazily and keeps first conversation sidebar rule',()=>{
  const app=readFileSync(new URL('../App.tsx',import.meta.url),'utf8');const library=readFileSync(new URL('../components/LocalToolLibrary.tsx',import.meta.url),'utf8');
  assert.match(app,/const LocalToolTransfer = lazy/);assert.match(app,/codeghost:local-tool-transfer/);
  assert.equal(isConversationSidebarAvailable({ sessionId:'', sessions:{work:[]} }),true);
  assert.match(app,/useAppSelector\(isConversationSidebarAvailable\)/);
  assert.match(app,/sidebarVisible = sidebarAvailable && !state.sidebarCollapsed/);
  assert.match(library,/导入开放工具包/);assert.match(library,/审阅导出开放资产/);
  const native=readFileSync(new URL('../../src-tauri/src/local_tools/library/portable/actions.rs',import.meta.url),'utf8');assert.match(native,/NativeLease::acquire/);assert.doesNotMatch(native,/Command::|reqwest|provider/);
});
