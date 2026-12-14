import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import * as fs from 'node:fs';
import fsDefault from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { samplePackage, temp, cleanup } from './local-tool-transfer-runtime.fixture.mjs';
import { strictParse, validatePackage, validateContract, spec, sha } from '../src-tauri/src/local_tools/library/portable/runtime/schema.mjs';
import { parseCsv, encodeCsv } from '../src-tauri/src/local_tools/library/portable/runtime/csv.mjs';
import { execute, verifyPackage, formula } from '../src-tauri/src/local_tools/library/portable/runtime/engine.mjs';
import { readSafe, safePath, resolveBlobs, writeNew } from '../src-tauri/src/local_tools/library/portable/runtime/files.mjs';
import { run } from '../src-tauri/src/local_tools/library/portable/runtime/runner.mjs';
const runner=fileURLToPath(new URL('../src-tauri/src/local_tools/library/portable/runtime/runner.mjs',import.meta.url));
test('write failure removes only its own identity and preserves replaced files or directories',()=>{
  for(const mode of ['unchanged','file','directory']){
    const directory=temp();const out=path.join(directory,'out');fs.mkdirSync(out);const target=path.join(out,'result.csv');
    const hook=mock.method(fsDefault,'fsyncSync',()=>{
      if(mode==='file'){fs.renameSync(target,path.join(out,'own-moved.csv'));fs.writeFileSync(target,'replacement');}
      throw Error('injected sync failure');
    });
    const originalClose=fsDefault.closeSync;let moved=false;
    const closeHook=mode==='directory'?mock.method(fsDefault,'closeSync',descriptor=>{
      originalClose(descriptor);
      if(!moved){moved=true;fs.renameSync(out,path.join(directory,'own-directory'));fs.mkdirSync(out);fs.writeFileSync(target,'replacement');}
    }):undefined;syncBuiltinESMExports();
    try{
      assert.throws(()=>writeNew(out,'result.csv',Buffer.from('own')),mode==='unchanged'?/injected sync/:/cleanup incomplete/);
      if(mode==='unchanged')assert.deepEqual(fs.readdirSync(out),[]);else assert.equal(fs.readFileSync(target,'utf8'),'replacement');
    }finally{hook.mock.restore();closeHook?.mock.restore();syncBuiltinESMExports();cleanup(directory);}
  }
});
test('strict JSON rejects duplicate, malformed, deep, surrogate and trailing data',()=>{
  assert.deepEqual([...strictParse('[true,false,null,-1.5e2,"quote"]')],[true,false,null,-150,'quote']);assert.equal(strictParse('{"a":[],"b":{}}').a.length,0);
  for(const value of ['{"a":1,"a":2}','{"a" 1}','[1,]','{"x":}','"unfinished','0 trailing','{a:1}','[[[','[0 1]','"\\ud800"','['.repeat(65)+']'.repeat(65)])assert.throws(()=>strictParse(value),value);
});
test('portable compatibility errors name the expected contract without echoing input', () => {
  for (const [field, expected] of [['format', /codeghost-open-tool-v1/], ['engine', /csv-rules-v1/], ['runtime', /Node 22/]]) {
    const value = samplePackage();
    value[field] = 'fixture-private';
    assert.throws(() => validatePackage(value), error => expected.test(error.message) && !error.message.includes('fixture-private'));
  }
  const value = samplePackage();
  value.contract.schemaVersion = 2;
  assert.throws(() => validatePackage(value), /contract version 1/);
});
test('format validator covers unknown versions paths data tamper lineage and case protection',()=>{
  const base=samplePackage();assert.equal(validatePackage(base),base);assert.equal(validateContract(base.contract),base.contract);
  const changes=[item=>item.script='evil',item=>item.schemaVersion=2,item=>item.engine='js',item=>item.runtime='install',item=>item.license='unknown',item=>item.sourceId='x',item=>item.version=0,item=>item.highWatermark=100,
    item=>item.blobs=[],item=>item.blobs[0].name='../file',item=>item.blobs[0].content='wrong',item=>item.blobs.push(item.blobs[0]),item=>item.blobs[0].bytes=spec.fileBytes+1,item=>item.cases=[],item=>item.cases[0].role='script',item=>item.cases[1].inputs=item.cases[0].inputs,
    item=>item.cases[0].id='',item=>item.cases[0].expected={kind:'anything'},item=>item.cases[0].inputs[0].bytes+=1,item=>item.cases[0].revisions[0].reason='',item=>item.cases[0].revisions[0].at=-1,item=>item.lineage=[],item=>item.lineage[0].parentId=item.sourceId,item=>item.lineage[1].parentId=item.sourceId,item=>item.lineage[0].payloadIncluded=false,item=>item.lineage[0].version=0];
  for(const change of changes){const item=structuredClone(base);change(item);assert.throws(()=>validatePackage(item));}
  for(const [collection,key] of [['blobs','content'],['lineage','parentId']]){const item=structuredClone(base);delete item[collection][0][key];assert.throws(()=>validatePackage(item));}
  const invalid=[item=>item.schemaVersion=3,item=>item.toolId='BAD',item=>item.name='',item=>item.delimiter='pipe',item=>item.fields=[],item=>item.fields[0].kind='expression',item=>item.fields.push(item.fields[0]),item=>item.output=[],item=>item.output[0].from='unknown',item=>item.output[0].to='',item=>item.uniqueKey=['unknown'],item=>item.filters=[{field:'sku',op:'gt',value:'3'}],item=>item.filters=[{field:'quantity',op:'eq',value:'-1'}],item=>item.filters=[{field:'quantity',op:'shell',value:'1'}],item=>item.policies.invalidRows='ignore'];
  for(const change of invalid){const contract=structuredClone(base.contract);change(contract);assert.throws(()=>validateContract(contract));}
});
test('CSV encoding/quotes/unicode CRLF canonical output and malformed/size branches',()=>{
  const rows=[['sku','quantity'],['中文😀,x','0'],['"quote"','1'],['embedded\r\nline','2']];assert.deepEqual(parseCsv(encodeCsv(rows,','),','),rows);
  for(const text of ['', 'a\n\n','a\r1','a\n"oops','a\nq"x','a\n"q"x','a\n\0','a'.repeat(8193),Array(65).fill('a').join(',')])assert.throws(()=>parseCsv(Buffer.from(text),','));assert.throws(()=>parseCsv(Buffer.from([255]),','));
  assert.deepEqual(parseCsv(Buffer.from('a;b\n1;2'),' ;'.trim()),[['a','b'],['1','2']]);assert.throws(()=>encodeCsv([['x'.repeat(spec.outputBytes)]],','));
});
test('engine keeps zero and leading zeros, typed filters duplicates/formulas fail closed',()=>{
  const contract=samplePackage().contract;const data=Buffer.from('sku,warehouse,quantity\n0007,A,0\n');const result=execute(contract,[data]);assert.match(result.output.toString(),/0007,A,0/);assert.equal(result.counts.accepted,1);
  const rows=['0007,A,0\n0007,A,1','0007,A,-1','0007,A,','@bad,A,2','0007,A,18446744073709551616','0007,A,2,extra'];for(const row of rows)assert.equal(execute(contract,[Buffer.from('sku,warehouse,quantity\n'+row+'\n')]).output,null);
  for(const [op,value,accepted] of [['eq','0',1],['ne','0',0],['gt','0',0],['ge','0',1],['lt','1',1],['le','0',1]]){const candidate=structuredClone(contract);candidate.filters=[{field:'quantity',op,value}];assert.equal(execute(candidate,[data]).counts.accepted,accepted);}
  const optional=structuredClone(contract);optional.fields[2].required=false;optional.uniqueKey=[];optional.filters=[{field:'quantity',op:'ge',value:'0'}];assert.equal(execute(optional,[Buffer.from('sku,warehouse,quantity\n0007,A,\n')]).counts.skipped,1);
  assert.throws(()=>execute(contract,[]));assert.throws(()=>execute(contract,[Buffer.from('wrong\nvalue')]));assert.throws(()=>execute(contract,[data],()=>{throw Error('stopped');}),/stopped/);
  assert.equal(formula(' \u0085=1'),true);assert.equal(formula('\ufeff=1'),false);
});
test('proofs use independent values, rejection not blanket success, cooperative stop propagates',()=>{
  const packageItem=samplePackage();const bytes=new Map(packageItem.blobs.map(blob=>[blob.sha256,Buffer.from(blob.content)]));const proofs=verifyPackage(packageItem,bytes);assert.ok(proofs.every(proof=>proof.passed));
  const wrong=structuredClone(packageItem);wrong.contract.filters=[{field:'quantity',op:'gt',value:'0'}];assert.equal(verifyPackage(wrong,bytes)[0].passed,false);
  const reject=structuredClone(packageItem);reject.cases[0].expected={kind:'reject'};assert.equal(verifyPackage(reject,bytes)[0].passed,false);assert.throws(()=>verifyPackage(packageItem,bytes,()=>{throw Error('cancelled');}),/cancelled/);
});
test('filesystem and CLI require local authorization and new output, do not overwrite',()=>{
  const directory=temp();try{
    const packageItem=samplePackage();const packagePath=path.join(directory,'tool.cgtool.json');fs.writeFileSync(packagePath,JSON.stringify(packageItem));
    assert.equal(run(['inspect',packagePath]).status,'review_only');assert.throws(()=>run(['verify',packagePath]),/allow-local/);assert.equal(run(['verify',packagePath,'--allow-local']).status,'locally_verified');
    const out=path.join(directory,'out');fs.mkdirSync(out);const input=path.join(directory,'input.csv');fs.writeFileSync(input,'sku,warehouse,quantity\n0077,Z,0\n');
    const receipt=run(['run',packagePath,'--allow-local','--input',input,'--out',out]);assert.equal(receipt.modelRequests,0);assert.equal(receipt.artifact.sha256,sha(fs.readFileSync(receipt.artifact.path)));
    assert.throws(()=>run(['run',packagePath,'--allow-local','--input',input,'--out',out]),/empty/);assert.throws(()=>writeNew(out,'result.csv',Buffer.from('overwrite')));assert.match(fs.readFileSync(receipt.artifact.path,'utf8'),/0077,Z,0/);
    for(const args of [['unknown',packagePath],['inspect',packagePath,'--allow-local'],['verify',packagePath,'--allow-local','--unknown','a'],['verify',packagePath,'--allow-local','--allow-local'],['verify',packagePath,'--allow-local','--out',out]])assert.throws(()=>run(args));
    assert.throws(()=>safePath('relative'));assert.throws(()=>readSafe(packagePath,2));assert.throws(()=>writeNew(out,'../x',Buffer.from('x')));
    const cli=spawnSync(process.execPath,[runner,'verify',packagePath,'--allow-local'],{encoding:'utf8',timeout:10000,windowsHide:true});assert.equal(cli.status,0,cli.stderr);assert.equal(JSON.parse(cli.stdout).status,'locally_verified');
    const rejected=spawnSync(process.execPath,[runner,'verify',packagePath],{encoding:'utf8',timeout:10000,windowsHide:true});assert.equal(rejected.status,1);assert.equal(JSON.parse(rejected.stderr).status,'failed');
  }finally{cleanup(directory);}
});
test('omitted samples require explicit exact content rebinding and metadata cannot execute',()=>{
  const directory=temp();try{
    const packageItem=samplePackage();const original=structuredClone(packageItem);for(const blob of packageItem.blobs){fs.writeFileSync(path.join(directory,blob.name),blob.content);blob.content=null;}
    assert.throws(()=>resolveBlobs(packageItem,undefined,()=>{}),/Missing data/);assert.equal(resolveBlobs(packageItem,directory,()=>{}).size,packageItem.blobs.length);
    fs.writeFileSync(path.join(directory,original.blobs[0].name),'tampered');assert.throws(()=>resolveBlobs(packageItem,directory,()=>{}),/identity mismatch/);
    const hardlink=path.join(directory,'hardlink');fs.linkSync(path.join(directory,original.blobs[1].name),hardlink);assert.throws(()=>readSafe(hardlink,spec.fileBytes),/single-link/);
  }finally{cleanup(directory);}
});
