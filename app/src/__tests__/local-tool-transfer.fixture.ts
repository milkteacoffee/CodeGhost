import type { TransferView, PortablePackage, TransferAction } from '../api/localToolTransferTypes';
import { createLocalToolTransfer } from '../api/localToolTransfer';
export function portableFixture(): PortablePackage {
  return { schemaVersion:1,format:'codeghost-open-tool-v1',engine:'csv-rules-v1',runtime:'node-22-or-24-builtins-v1',license:'UNLICENSED',sourceId:'a'.repeat(64),version:2,highWatermark:4,
    contract:{schemaVersion:1,toolId:'stock',name:'库存整理',delimiter:'comma',fields:[{name:'sku',kind:'string',required:true},{name:'quantity',kind:'nonNegativeInteger',required:true}],output:[{from:'sku',to:'sku'},{from:'quantity',to:'quantity'}],filters:[],uniqueKey:['sku'],policies:{unknownColumns:'reject',invalidRows:'fail',duplicateKeys:'fail',blankRows:'reject',formulaCells:'reject'}},
    lineage:[{sourceId:'a'.repeat(64),parentId:'b'.repeat(64),version:2,payloadIncluded:true},{sourceId:'b'.repeat(64),parentId:null,version:1,payloadIncluded:false}],
    cases:[{id:'protected',label:'旧独立案例',role:'protected',originVersion:'b'.repeat(64),inputs:[{sha256:'c'.repeat(64),bytes:20}],expected:{kind:'reject'},revisions:[]},
      {id:'holdout',label:'独立保留案例',role:'holdout',originVersion:'a'.repeat(64),inputs:[{sha256:'d'.repeat(64),bytes:20}],expected:{kind:'reject'},revisions:[]}],
    blobs:[{sha256:'c'.repeat(64),bytes:20,name:'c'.repeat(64)+'.csv',content:null},{sha256:'d'.repeat(64),bytes:20,name:'d'.repeat(64)+'.csv',content:null}] };
}
export function transferView(mode: 'export' | 'import' = 'export'): TransferView {
  const packageItem = portableFixture(); return {mode,review:{id:'review-1',package:packageItem,canonicalJson:JSON.stringify(packageItem,null,2),missing:mode === 'import' ? packageItem.blobs.map(({sha256,bytes})=>({sha256,bytes})) : [],conflicts:[],warning:'散列不是可信签名；样本默认排除。旧机授权不迁移；历史载荷仅元数据。'},
    destination:null,localContract:mode === 'import' ? {...packageItem.contract,toolId:'stock-copy'} : null,proofs:[],verificationId:null,artifacts:[],notice:null,completed:false};
}
export function transferFixture(mode: 'export' | 'import' = 'export') {
  const fixture = {view:transferView(mode),calls:[] as Array<{command:string;args?:Record<string,unknown>}>,leases:0,released:0,fail:'',snapshotFail:false,pending:undefined as undefined | Promise<unknown>,failedProof:false};
  const controller = createLocalToolTransfer(mode === 'export' ? 'a'.repeat(64) : undefined,{
    invoke:async <Result>(command:string,args?:Record<string,unknown>) => {
      fixture.calls.push({command,args}); if (fixture.pending && command.endsWith('_begin')) return await fixture.pending as Result;
      if (command.endsWith('_begin')) return {sessionId:'session',view:structuredClone(fixture.view)} as Result;
      if (command.endsWith('_cancel') || command.endsWith('_close')) return true as Result;
      const action = args?.action as TransferAction;
      if (fixture.fail && action.kind !== 'snapshot') throw Error(fixture.fail); if (fixture.snapshotFail) throw Error('snapshot failed');
      if (action.kind === 'destination') { fixture.view.destination={path:'D:/fixture/new-assets',identity:'directory'};fixture.view.verificationId=null;fixture.view.review!.id+='-destination'; }
      if (action.kind === 'pick') { fixture.view=transferView('import'); }
      if (action.kind === 'discard') { fixture.view={...transferView('import'),review:null}; }
      if (action.kind === 'previewExport') { fixture.view.review!.id+='-updated';fixture.view.review!.package.license=action.license;
        for(const blob of fixture.view.review!.package.blobs) blob.content=action.caseIds.length?'synthetic approved sample':null;
        fixture.view.review!.canonicalJson=JSON.stringify(fixture.view.review!.package,null,2); }
      if (action.kind === 'bind') fixture.view.review!.missing=fixture.view.review!.missing.filter(blob=>blob.sha256!==action.sha256);
      if (action.kind === 'copyIdentity') {fixture.view.localContract={...fixture.view.localContract!,toolId:action.toolId,name:action.name};fixture.view.verificationId=null;}
      if (action.kind === 'verify') {fixture.view.proofs=fixture.view.review!.package.cases.map(item=>({caseId:item.id,passed:!fixture.failedProof,rejected:true,outputSha256:null,differenceCount:fixture.failedProof?1:0}));fixture.view.verificationId=fixture.failedProof?null:'verification';}
      if(action.kind==='export'||action.kind==='activate') {fixture.view.completed=true;fixture.view.artifacts=[{path:'D:/fixture/new-assets/tool.cgtool.json',sha256:'f'.repeat(64),bytes:32}];fixture.view.notice='已创建独立副本；无模型请求';}
      return structuredClone(fixture.view) as Result;
    },acquire:()=>{fixture.leases+=1;return {bindNative:async()=>{},release:()=>{fixture.released+=1;}};},
  }); return {fixture,controller};
}
export function deferred<Value>() { let resolve!: (value:Value)=>void; let reject!: (error:Error)=>void;const promise=new Promise<Value>((accept,fail)=>{resolve=accept;reject=fail;});return {promise,resolve,reject}; }
