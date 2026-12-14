// From app: node --import tsx --test ../tools/csv-interoperability.test.mjs
// Requires the reviewed public repository beside this checkout and offline Cargo.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { convert } from './csv-columns.mjs';
import { initialLocalToolContract } from '../app/src/api/localToolTypes.ts';
import { applyColumnRecipe, exportColumnRecipe } from '../app/src/api/columnRecipe.ts';

test('公开样例经桌面草稿往返后，Rust 与本地迁移包按独立预期逐字节核对', t => {
  const root = path.resolve(import.meta.dirname,'..');
  const cwd = path.resolve(root,'../CodeGhost-public');
  const sample = name => path.join(cwd,'examples',name+'.csv');
  const options = {cwd,windowsHide:true,timeout:60000};
  const git = (...args) => execFileSync('git',args,options).toString().trim();
  assert.equal(git('status','--porcelain'),'');
  const commit = git('rev-parse','HEAD');
  const local = path.join(root,'.dgb-local');
  fs.mkdirSync(local,{recursive:true});
  const dir = fs.mkdtempSync(path.join(local,'csv-interop-'));
  const file = name => path.join(dir,name);
  const build = execFileSync('cargo',['build','--locked','--offline','--target-dir',file('cargo'),
    '--bin','codeghost-csv','--message-format=json'],options);
  const exe = build.toString().trim().split(/\r?\n/).map(s=>JSON.parse(s)).find(v=>v.executable)?.executable;
  assert.ok(exe);
  const draft = applyColumnRecipe(initialLocalToolContract(),fs.readFileSync(sample('columns'),'utf8'));
  const rules = file('draft.csv');
  fs.writeFileSync(rules,exportColumnRecipe(draft),{flag:'wx'});
  const pkg = file('v1.json');
  convert(['import',rules,...['orders','expected','next','next-expected'].map(sample),pkg]);
  convert(['export',pkg,file('export.csv')]);
  assert.equal(exportColumnRecipe(applyColumnRecipe(initialLocalToolContract(),
    fs.readFileSync(file('export.csv'),'utf8'))),exportColumnRecipe(draft));
  for (const [input,answer,expected] of [
    ['orders','expected','\ufeffitem,id\r\n"Tea, green",001\r\nMilk,002\r\n'],
    ['next','next-expected','\ufeffitem,id\r\nCoffee,003\r\n,004\r\n']
  ]) {
    const args = [sample(input),'--columns',rules];
    assert.equal(execFileSync(exe,[...args,'--expect',sample(answer)],options).length,0);
    const rust = execFileSync(exe,args,options);
    const out = file(input+'.csv');
    const receipt = convert(['check',pkg,sample(input),sample(answer),out]);
    assert.equal(receipt.modelRequests,0);
    assert.deepEqual(rust,Buffer.from(expected));
    assert.deepEqual(fs.readFileSync(out),Buffer.from(expected));
  }
  const bad = spawnSync(exe,[sample('next'),'--columns',rules,'--expect',sample('expected')],options);
  assert.ifError(bad.error);
  assert.ok(bad.status>0);
  assert.equal(bad.stdout.length,0);
  assert.throws(()=>convert(['check',pkg,sample('next'),sample('expected'),file('wrong.csv')]),/预期不符/);
  assert.equal(fs.existsSync(file('wrong.csv')),false);
  assert.equal(git('rev-parse','HEAD'),commit);
  assert.equal(git('status','--porcelain'),'');
  t.diagnostic('public '+commit);
});
