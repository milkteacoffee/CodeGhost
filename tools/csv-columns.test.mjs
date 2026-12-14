import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { convert } from './csv-columns.mjs';
import { wizard, dialog, direction } from './csv-columns-window.mjs';

test('Windows 对话框中文标题无损传递', {skip:process.platform !== 'win32'}, () => {
  assert.equal(dialog({kind:'probe',title:'样本与列名',ext:'csv'}),'样本与列名');
  assert.equal(dialog({...direction,kind:'probe-form',probe:true}), '6');
  assert.equal(direction.choices.find(c=>c.result==='Ignore').value,'check');
  assert.equal(direction.choices.find(c=>c.result==='OK').value,'run');
});

test('修订保留旧预期、版本关系与历史回归，错误预期和重复输入不落盘',t=>{
  const {args,pkg,file}=fixture(t);
  convert(['import',...args,pkg]);
  const original=fs.readFileSync(pkg,'utf8');
  const paths=['id,item,qty\nid,qty\n','id,qty\n001,3\n','id,qty\n002,1\n','id,item,qty\n003,Juice,4\n','id,qty\n003,4\n']
    .map((s,i)=>{const p=file('new'+i+'.csv');fs.writeFileSync(p,s);return p;});
  const target=file('tool-v2.json');
  const changed=[pkg,...paths];
  assert.throws(()=>wizard('revise',item=>{
    assert.equal(item.kind,'open');
    if(changed.length===1)fs.writeFileSync(pkg,original+'\n');
    return changed.shift();
  }),/工具包已变化/);
  assert.equal(fs.existsSync(target),false);
  fs.writeFileSync(pkg,original);
  for(const i of [1,2,3,4]){
    const wrong=[...paths];
    wrong[i]=i===3 ? args[1] : args[2];
    assert.throws(()=>convert(['revise',pkg,...wrong,target]));
    assert.equal(fs.existsSync(target),false);
  }
  const answers=[pkg,...paths,target,'ok'];
  const result=wizard('revise',item=>{
    if(item.kind==='confirm')assert.match(item.text,/复验 3 组/);
    return answers.shift();
  });
  assert.equal(result.verifiedCases,3);
  const revised=JSON.parse(fs.readFileSync(target,'utf8'));
  assert.equal(revised.version,2);
  assert.equal(revised.lineage.at(-1).parentId,JSON.parse(original).sourceId);
  assert.deepEqual(revised.cases[0].revisions[0].previous,JSON.parse(original).cases[0].expected);
  assert.equal(fs.readFileSync(pkg,'utf8'),original);
  const out=file('new-output.csv');
  convert(['run',target,args[1],out]);
  assert.equal(fs.readFileSync(out,'utf8'),'\ufeffid,qty\r\n001,3\r\n');
  const rule=file('revised.csv');
  convert(['export',target,rule]);
  assert.equal(fs.readFileSync(rule,'utf8'),'\ufeffid,item,qty\r\nid,qty\r\n');
  if(process.env.CODEGHOST_CSV_TEST_EXE){
    const child=spawnSync(process.env.CODEGHOST_CSV_TEST_EXE,[args[1],'--columns',rule],{windowsHide:true,timeout:10000});
    assert.equal(child.status,0);
    assert.deepEqual(child.stdout,fs.readFileSync(out));
  }
});

test('输入换序复用历史预期，旧包不变，新旧运行器按各自表头执行',t=>{
  const {args,pkg,file}=fixture(t);
  convert(['import',...args,pkg]);
  const original=fs.readFileSync(pkg,'utf8');
  const rule=file('order.csv'),input=file('fresh.csv'),answer=file('answer.csv'),target=file('v2.json');
  fs.writeFileSync(rule,'qty,item,id\nitem,id\n');
  fs.writeFileSync(input,'qty,item,id\n5,"Red, tea",003\n');
  fs.writeFileSync(answer,'item,id\n"Red, tea",003\n');
  const choices=[pkg,rule,input,answer,target,'ok'];
  const result=wizard('revise',item=>{
    if(item.kind==='confirm') assert.match(item.text,/新输入列.*qty.*item.*id/);
    return choices.shift();
  });
  assert.equal(result.verifiedCases,3);
  assert.equal(result.changedOutput,false);
  assert.equal(fs.readFileSync(pkg,'utf8'),original);
  const v2=JSON.parse(fs.readFileSync(target,'utf8'));
  assert.deepEqual(v2.cases.slice(0,2).map(c=>c.expected),JSON.parse(original).cases.map(c=>c.expected));
  assert.throws(()=>convert(['run',pkg,input,file('wrong.csv')]),/Header mismatch/);
  const out=file('result.csv');
  convert(['run',target,input,out]);
  assert.equal(fs.readFileSync(out,'utf8'),'\ufeffitem,id\r\n"Red, tea",003\r\n');
  const exported=file('columns-v2.csv');
  convert(['export',target,exported]);
  if(process.env.CODEGHOST_CSV_TEST_EXE){
    const child=spawnSync(process.env.CODEGHOST_CSV_TEST_EXE,[input,'--columns',exported],{windowsHide:true,timeout:10000});
    assert.equal(child.status,0);
    assert.deepEqual(child.stdout,fs.readFileSync(out));
  }
});

test('拒绝新增、缺失、重复、改名、换序伪装的新批次以及选取期间规则变化',t=>{
  const {args,pkg,file}=fixture(t);
  convert(['import',...args,pkg]);
  const rule=file('order.csv'),input=file('fresh.csv'),target=file('v2.json');
  fs.writeFileSync(input,'qty,item,id\n3,Tea,001\n');
  for(const header of ['qty,item,id,extra','item,id','id,item,id','qty,item,ID']){
    fs.writeFileSync(rule,header+'\nitem,id\n');
    assert.throws(()=>convert(['revise',pkg,rule,input,args[2],target]),/只允许调整/);
  }
  fs.writeFileSync(rule,'qty,item,id\nitem,id\n');
  assert.throws(()=>convert(['revise',pkg,rule,input,args[2],target]),/重复/);
  const choices=[pkg,rule,input,args[2]];
  assert.throws(()=>wizard('revise',()=>{
    if(choices.length===1)fs.writeFileSync(rule,'item,qty,id\nitem,id\n');
    return choices.shift();
  }),/列规则已变化/);
  assert.equal(fs.existsSync(target),false);
});

test('输入换序并调整输出时，逐组核对新预期且保留旧预期',t=>{
  const {args,pkg,file}=fixture(t);
  convert(['import',...args,pkg]);
  const paths=['qty,id,item\nqty,id\n','qty,id\n3,001\n','qty,id\n1,002\n',
    'qty,id,item\n7,003,Coffee\n','qty,id\n7,003\n'].map((text,i)=>{
      const name=file('combined'+i+'.csv');
      fs.writeFileSync(name,text);
      return name;
    });
  const target=file('v2.json');
  assert.throws(()=>convert(['revise',pkg,paths[0],paths[3],paths[4],target]),/历史预期/);
  assert.throws(()=>convert(['revise',pkg,paths[0],args[2],...paths.slice(2),target]),/verification failed/);
  assert.equal(fs.existsSync(target),false);
  const result=convert(['revise',pkg,...paths,target]);
  assert.ok(result.changedOutput && result.reordered);
  assert.equal(result.verifiedCases,3);
  const saved=JSON.parse(fs.readFileSync(target,'utf8'));
  const original=JSON.parse(fs.readFileSync(pkg,'utf8'));
  assert.deepEqual(saved.cases[1].revisions[0].previous,original.cases[1].expected);
  const out=file('combined-result.csv');
  convert(['run',target,paths[3],out]);
  assert.equal(fs.readFileSync(out,'utf8'),'\ufeffqty,id\r\n7,003\r\n');
});

test('本批独立预期按字段核对，保留多行和前导零，取消时不保存',t=>{
  const {args,pkg,file}=fixture(t);
  convert(['import',...args,pkg]);
  const input=file('fresh.csv'), expected=file('expected.csv'), out=file('out.csv');
  fs.writeFileSync(input,'id,item,qty\n007,"红\n茶",2\n008,,3\n');
  fs.writeFileSync(expected,'item,id\n"红\n茶",007\n,008\n');
  for(const choice of [undefined,'ok']){
    const answers=['check',pkg,input,expected,out,choice];
    const result=wizard(undefined,item=>{
      if(item.kind==='confirm') assert.ok(item.text.includes('本批预期一致  '+expected));
      return answers.shift();
    });
    if (!choice) assert.equal(fs.existsSync(out),false);
    else {
      assert.match(result.expectedSha256,/^[0-9a-f]{64}$/);
      assert.equal(result.modelRequests,0);
      assert.equal(fs.readFileSync(out,'utf8'),'\ufeffitem,id\r\n"红\n茶",007\r\n,008\r\n');
    }
  }
  assert.equal(convert(['run',pkg,input,file('normal.csv')]).expectedSha256,null);
});

test('预期列、字段或记录数量不符时不保存且不回显内容',t=>{
  const {args,pkg,file}=fixture(t);
  convert(['import',...args,pkg]);
  const input=file('fresh.csv'), expected=file('expected.csv'), out=file('out.csv');
  fs.writeFileSync(input,'id,item,qty\n007,"红\n茶",2\n008,PRIVATE,3\n');
  for(const [content,diagnostic] of [
    ['id,item\n007,A\n',/第 1 条记录，第 1 列/],
    ['item,id\n"红\n茶",7\n',/第 2 条记录，第 2 列/],
    ['item,id\n"红\n茶",007\nSECRET,008\n',/第 3 条记录，第 1 列/],
    ['item,id\n"红\n茶",007\nPRIVATE,008,\n',/第 3 条记录，第 3 列/],
    ['item,id\n"红\n茶",007\n',/记录数不符/],
    ['item,id\n"红\n茶",007\nPRIVATE,008\nEXTRA,009\n',/记录数不符/],
  ]){
    fs.writeFileSync(expected,content);
    const answers=[pkg,input,expected];
    assert.throws(()=>wizard('check',item=>{
      assert.equal(item.kind,'open');
      return answers.shift();
    }),error=>diagnostic.test(error.message) && !/PRIVATE|SECRET/.test(error.message));
    assert.equal(fs.existsSync(out),false);
  }
});

test('命令行和公开 Rust 对同一独立预期作出一致判断',{skip:!process.env.CODEGHOST_CSV_TEST_EXE},t=>{
  const {args,pkg,file}=fixture(t);
  convert(['import',...args,pkg]);
  const input=file('third.csv'),expected=file('third-expected.csv');
  fs.writeFileSync(input,'id,item,qty\n009,Tea,1\n');
  for(const match of [true,false]){
    fs.writeFileSync(expected,'item,id\nTea,'+(match?'009':'SECRET')+'\n');
    const out=file(match?'passed.csv':'failed.csv');
    const rust=spawnSync(process.env.CODEGHOST_CSV_TEST_EXE,[input,'--columns',args[0],'--expect',expected],
      {windowsHide:true,timeout:10000,encoding:'utf8'});
    const local=spawnSync(process.execPath,[path.join(import.meta.dirname,'csv-columns.mjs'),'check',pkg,input,expected,out],
      {windowsHide:true,timeout:10000,encoding:'utf8'});
    assert.equal(rust.status,match?0:1,rust.stderr);
    assert.equal(local.status,rust.status,local.stderr);
    assert.equal(fs.existsSync(out),match);
    assert.equal(rust.stdout,'');
    assert.doesNotMatch(local.stdout+local.stderr+rust.stderr,/SECRET/);
    if(match) {
      assert.equal(JSON.parse(local.stdout).modelRequests,0);
      assert.equal(fs.readFileSync(out,'utf8'),'\ufeffitem,id\r\nTea,009\r\n');
    } else assert.match(local.stderr,/第 2 条记录，第 2 列/);
  }
});

test('仅二次确认后移动本次输出，备份内容与输入保持完整',t=>{
  const {args,pkg,file}=fixture(t);
  convert(['import',...args,pkg]);
  const original=fs.readFileSync(args[1]);
  for (const confirmed of [false,true]) {
    const out=file(confirmed?'move.csv':'keep.csv');
    const choices=[pkg,args[1],out,'ok','undo',confirmed?'move':undefined];
    const result=wizard('run',()=>choices.shift());
    assert.equal(fs.existsSync(out),!confirmed);
    assert.equal(result.undoStatus,confirmed?'moved':undefined);
    if(confirmed) {
      assert.equal(path.dirname(path.dirname(result.backup)),path.dirname(out));
      assert.equal(path.basename(result.backup),path.basename(out));
      assert.equal(fs.readFileSync(result.backup,'utf8'),'\ufeffitem,id\r\nTea,001\r\n');
    }
    assert.deepEqual(fs.readFileSync(args[1]),original);
  }
});

test('撤销时保留用户修改、同内容替换和新增硬链接',t=>{
  const {args,pkg,file}=fixture(t);
  convert(['import',...args,pkg]);
  for (const kind of ['edited','replaced','linked']) {
    const out=file(kind+'.csv');
    const choices=[pkg,args[1],out,'ok','undo','move'];
    let latest;
    const result=wizard('run',item=>{
      if(item.kind==='undo'){
        if(kind==='edited') fs.writeFileSync(out,'changed');
        if(kind==='replaced'){
          fs.renameSync(out,file('original.csv'));
          fs.copyFileSync(file('original.csv'),out);
        }
        if(kind==='linked')fs.linkSync(out,file('other.csv'));
        latest=fs.readFileSync(out);
      }
      return choices.shift();
    });
    assert.equal(result.undoStatus,'blocked');
    assert.deepEqual(fs.readFileSync(out),latest);
  }
});

test('原目录改名后不移动替代目录中的文件',t=>{
  const {args,pkg,file}=fixture(t);
  convert(['import',...args,pkg]);
  const dir=file('outputs'), previous=file('previous');
  fs.mkdirSync(dir);
  const out=path.join(dir,'result.csv');
  const choices=[pkg,args[1],out,'ok','undo','move'];
  const result=wizard('run',item=>{
    if(item.kind==='undo'){
      fs.renameSync(dir,previous);
      fs.mkdirSync(dir);
      fs.writeFileSync(out,'replacement');
    }
    return choices.shift();
  });
  assert.equal(result.undoStatus,'blocked');
  assert.equal(fs.readFileSync(out,'utf8'),'replacement');
  assert.equal(fs.readFileSync(path.join(previous,'result.csv'),'utf8'),'\ufeffitem,id\r\nTea,001\r\n');
});

test('新批次复验后预览、取消和另存，保留前导零与多行字段',t=>{
  const {args,pkg,file}=fixture(t);
  convert(['import',...args,pkg]);
  const input=file('new.csv'), out=file('result.csv');
  const raw='id,item,qty\n004,"红\n茶",2\n005,,1\n';
  fs.writeFileSync(input,raw);
  function attempt(confirm){
    const sources=[pkg,input];
    return wizard(undefined,item=>{
      if(item.kind==='mode') return 'run';
      if(item.kind==='open'){
        const source=sources.shift();
        assert.equal(item.ext,path.extname(source).slice(1));
        return source;
      }
      if(item.kind==='save') { assert.equal(item.name,'result.csv'); return out; }
      if(item.kind==='confirm'){
        assert.ok(item.text.includes(input));
        assert.match(item.text,/复验样本 2 组，输出 2 行/);
        assert.ok(!item.text.includes('004'));
        return confirm;
      }
    });
  }
  assert.equal(attempt(undefined),undefined);
  assert.equal(fs.existsSync(out),false);
  const receipt=attempt('ok');
  assert.equal(receipt.modelRequests,0);
  assert.equal(receipt.counts.accepted,2);
  assert.equal(fs.readFileSync(input,'utf8'),raw);
  assert.equal(fs.readFileSync(out,'utf8'),'\ufeffitem,id\r\n"红\n茶",004\r\n,005\r\n');
  assert.throws(()=>convert(['run',pkg,input,out]),/EEXIST/);
});

test('表头变化、空批次、坏行、公式和样本篡改均不写入',t=>{
  const {args,pkg,file}=fixture(t);
  convert(['import',...args,pkg]);
  const input=file('new.csv'), out=file('result.csv');
  for(const value of ['item,id,qty\nTea,1,1\n','id,item,qty\n',
    'id,item,qty\n001,Tea,2\n002,Milk\n','id,item,qty\n001,Tea,=1\n']){
    fs.writeFileSync(input,value);
    assert.throws(()=>convert(['run',pkg,input,out]));
    assert.equal(fs.existsSync(out),false);
  }
  const bad=JSON.parse(fs.readFileSync(pkg,'utf8'));
  bad.blobs[0].content+='!';
  fs.writeFileSync(pkg,JSON.stringify(bad));
  assert.throws(()=>convert(['run',pkg,args[1],out]),/Blob digest/);
  assert.equal(fs.existsSync(out),false);
});

test('选择方向、预览映射、重名另存与取消',t=>{
  const {args,pkg,file}=fixture(t);
  assert.equal(wizard(undefined,()=>undefined),undefined);
  const existing=file('existing.json');
  fs.writeFileSync(existing,'previous');
  const paths=[...args,existing,pkg];
  let opens=0, warnings=0, confirmations=0;
  const result=wizard(undefined,item=>{
    if(item.kind==='mode') return 'import';
    if(item.kind==='open') opens++;
    if(item.kind==='open'||item.kind==='save') return paths.shift();
    if(item.kind==='confirm'){
      assert.match(item.text,/输出第 1 列 ← 输入第 2 列/);
      assert.match(item.text,/未选列  \["qty"\]/);
      confirmations++;
      return 'ok';
    }
    if(item.icon==='Warning') warnings++;
  });
  assert.equal(result.containsSamples,true);
  assert.deepEqual([opens,warnings,confirmations],[5,1,2]);
  assert.equal(fs.readFileSync(existing,'utf8'),'previous');
});

test('样本不匹配时不显示保存窗口',t=>{
  const {args}=fixture(t);
  fs.writeFileSync(args[4],'item,id\nWrong,002\n');
  assert.throws(()=>wizard('import',item=>{
    assert.equal(item.kind,'open');
    return args.shift();
  }),/Sample verification failed/);
});

test('窗口取消无输出，确认只写入预览时验证过的内容',t=>{
  const {args,pkg,rule}=fixture(t);
  for(let stop=0;stop<7;stop++){
    const answers=[...args,pkg,'ok'].slice(0,stop);
    assert.equal(wizard('import',()=>answers.shift()),undefined);
    assert.equal(fs.existsSync(pkg),false);
  }
  const answers=[...args,pkg];
  const result=wizard('import',item=>{
    if(item.kind==='confirm'){
      assert.ok(item.text.includes('["item","id"]'));
      assert.ok(!item.text.includes('Milk'));
      fs.writeFileSync(args[0],'invalid');
      return 'ok';
    }
    return answers.shift();
  });
  assert.equal(result.containsSamples,true);
  const output=[pkg,rule,'ok'];
  assert.equal(wizard('export',()=>output.shift()).containsSamples,false);
  assert.equal(fs.readFileSync(rule,'utf8'),'\ufeffid,item,qty\r\nitem,id\r\n');
});
import { run } from '../app/src-tauri/src/local_tools/library/portable/runtime/runner.mjs';

function fixture(t) {
  const parent = fs.realpathSync.native(os.tmpdir());
  const dir = fs.mkdtempSync(path.join(parent,'cg-columns-'));
  t.after(() => {
    assert.equal(fs.realpathSync.native(dir),dir);
    assert.equal(path.dirname(dir),parent);
    fs.rmSync(dir,{recursive:true});
  });
  const file = name => path.join(dir,name);
  const data = ['id,item,qty\nitem,id\n', 'id,item,qty\n001,Tea,3\n', 'item,id\nTea,001\n',
    'id,item,qty\n002,"Milk, cold",1\n', 'item,id\n"Milk, cold",002\n'];
  const args = data.map((text,i) => { const name=file(i+'.csv'); fs.writeFileSync(name,text); return name; });
  return { file, args, pkg:file('tool.json'), rule:file('columns.csv') };
}

test('round trip verifies samples and emits only the two header rows',t=>{
  const {file,args,pkg,rule}=fixture(t);
  assert.equal(convert(['import',...args,pkg]).containsSamples,true);
  assert.equal(convert(['export',pkg,rule]).containsSamples,false);
  assert.equal(fs.readFileSync(rule,'utf8'),'\ufeffid,item,qty\r\nitem,id\r\n');
  assert.throws(()=>convert(['export',pkg,rule]), /EEXIST/);
  const input=file('next.csv'),out=file('out');
  fs.mkdirSync(out);
  fs.writeFileSync(input,'id,item,qty\n003,"红\n茶",2\n');
  const result=run(['run',pkg,'--allow-local','--input',input,'--out',out]);
  assert.equal(result.modelRequests,0);
  assert.equal(result.proofs.length,2);
  const oracle=Buffer.from('\ufeffitem,id\r\n"红\n茶",003\r\n');
  assert.deepEqual(fs.readFileSync(path.join(out,'result.csv')),oracle);
  if(process.env.CODEGHOST_CSV_TEST_EXE){
    const child=spawnSync(process.env.CODEGHOST_CSV_TEST_EXE,[input,'--columns',rule],{windowsHide:true,timeout:10000});
    assert.equal(child.status,0);
    assert.deepEqual(child.stdout,oracle);
  }
});

test('no output on incorrect sample, repeated sample or unknown column',t=>{
  const {args,pkg}=fixture(t);
  for(const [index,value] of [[4,'item,id\nWrong,002\n'],[3,'\ufeffid,item,qty\r\n001,Tea,3\r\n'],[0,'id,item,qty\nmissing\n']]){
    const original=fs.readFileSync(args[index]);
    fs.writeFileSync(args[index],value);
    assert.throws(()=>convert(['import',...args,pkg]));
    assert.equal(fs.existsSync(pkg),false);
    fs.writeFileSync(args[index],original);
  }
});

test('reject lossy conversions and tampered embedded samples',t=>{
  const {args,pkg,rule}=fixture(t);
  convert(['import',...args,pkg]);
  const original=fs.readFileSync(pkg,'utf8');
  for(const change of [p=>p.contract.output[0].to='renamed',p=>p.contract.fields[0].required=true,
    p=>p.contract.uniqueKey=['id'],p=>p.contract.filters=[{field:'id',op:'eq',value:'001'}],
    p=>p.blobs[0].content+='!']){
    const data=JSON.parse(original);
    change(data);
    fs.writeFileSync(pkg,JSON.stringify(data));
    assert.throws(()=>convert(['export',pkg,rule]));
    assert.equal(fs.existsSync(rule),false);
  }
});
