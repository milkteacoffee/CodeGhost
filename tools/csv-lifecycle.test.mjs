import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { prepareConversion } from './csv-columns.mjs';

// Each worker opens the package independently. The parent controls the save boundary.
if (process.argv[2] === '--worker' && process.send) {
  try {
    const prepared = prepareConversion(process.argv.slice(3,-1));
    process.send('ready');
    process.once('message', () => {
      try { process.send(prepared.save(process.argv.at(-1))); }
      catch (error) { process.send({ error: error.code || error.message }); }
    });
  } catch (error) { process.send({ error: error.code || error.message }); }
} else {
  for (const scenario of ['编码','依赖','并发','中断','错误完成']) {
    test('独立进程 CSV 全周期 / '+scenario, { timeout:30000 }, async t => {
      const base = path.resolve(import.meta.dirname,'../.dgb-local');
      fs.mkdirSync(base,{recursive:true});
      const dir = fs.mkdtempSync(path.join(base,'csv-lifecycle-'));
      const file = name => path.join(dir,name);
      const put = (name,data) => fs.writeFileSync(file(name),data,{flag:'wx'});
      const metrics = [];
      async function worker(args) {
        const child = fork(fileURLToPath(import.meta.url),['--worker',...args],{
          cwd:dir, env:{}, execArgv:[], windowsHide:true, timeout:10000
        });
        const exited = once(child,'exit');
        t.after(() => { if (child.exitCode === null && !child.signalCode) child.kill(); });
        const receive = () => Promise.race([once(child,'message').then(([data]) => data),
          exited.then(status => { throw Error('worker exited early '+status); })]);
        const first = await receive();
        if (first !== 'ready') { await exited; return { failure:first }; }
        return {
          async save() {
            const result = receive();
            child.send('save');
            const receipt = await result;
            await exited;
            return receipt;
          },
          async interrupt() { assert.ok(child.kill()); await exited; }
        };
      }
      async function run(args) {
        const w = await worker(args);
        assert.ok(!w.failure,JSON.stringify(w.failure));
        const result = await w.save();
        assert.ok(!result.error,result.error);
        return result;
      }
      async function phase(name,action) {
        const start = performance.now();
        await action();
        metrics.push({ name, elapsedMs:Math.ceil(performance.now()-start) });
      }
      const old = ['a.csv','a-ok.csv','b.csv','b-ok.csv'];
      const check = ['check','v1.json','c.csv','c-ok.csv'];
      const output = Buffer.from('\ufeffitem,id\r\n"绿,茶",003\r\n');
      put('rules.csv','id,item\nitem,id\n');
      put('a.csv','id,item\n001,Tea\n'); put('a-ok.csv','item,id\nTea,001\n');
      put('b.csv','id,item\n002,Coffee\n'); put('b-ok.csv','item,id\nCoffee,002\n');
      put('c.csv','\ufeffid,item\r\n003,"绿,茶"\r\n'); put('c-ok.csv','item,id\n"绿,茶",003\n');
      await phase('首次制作',()=>run(['import','rules.csv',...old,'v1.json']));
      const snapshot = fs.readFileSync(file('v1.json'));
      await phase('正常复跑',async()=>{
        const receipt = await run([...check,'normal.csv']);
        assert.equal(receipt.modelRequests,0);
        assert.equal(receipt.verifiedCases,2);
        assert.deepEqual(fs.readFileSync(file('normal.csv')),output);
      });
      await phase('条件变化',async()=>{
        const args = [...check,'challenge.csv'];
        if (scenario === '并发') {
          const pair = await Promise.all([worker(args),worker(args)]);
          const results = await Promise.all(pair.map(w=>w.save()));
          assert.equal(results.filter(r=>r.error==='EEXIST').length,1);
          assert.equal(results.filter(r=>r.verifiedCases===2).length,1);
        } else {
          if (scenario === '中断') await (await worker(args)).interrupt();
          else {
            const changed = [...args];
            if (scenario === '编码') { put('bad.csv',Buffer.from([0x69,0x64,10,0xff])); changed[2]='bad.csv'; }
            if (scenario === '依赖') changed[1]='absent.json';
            if (scenario === '错误完成') { put('wrong.csv','item,id\nTea,003\n'); changed[3]='wrong.csv'; }
            const result = await worker(changed);
            assert.match(result.failure.error,({'编码':/UTF|encoded/i,'依赖':/ENOENT|exist/i,'错误完成':/预期不符/})[scenario]);
          }
          assert.equal(fs.existsSync(file('challenge.csv')),false);
          await run(args);
        }
        assert.deepEqual(fs.readFileSync(file('challenge.csv')),output);
      });
      put('next.csv','item,id\nitem,id\n'); put('fresh.csv','item,id\nMilk,004\n');
      put('fresh-ok.csv','item,id\nMilk,004\n');
      await phase('修订',async()=>{
        const result = await run(['revise','v1.json','next.csv','fresh.csv','fresh-ok.csv','v2.json']);
        assert.equal(result.verifiedCases,3);
      });
      await phase('旧例回归',async()=>{
        put('reordered.csv','item,id\n"绿,茶",003\n');
        const receipt = await run(['check','v2.json','reordered.csv','c-ok.csv','after.csv']);
        assert.equal(receipt.verifiedCases,3);
        assert.equal(receipt.modelRequests,0);
        assert.deepEqual(fs.readFileSync(file('after.csv')),output);
        assert.deepEqual(fs.readFileSync(file('v1.json')),snapshot);
      });
      put('timing.json',JSON.stringify({scenario,metrics,synthetic:true},null,2));
      t.diagnostic(JSON.stringify(metrics));
    });
  }
}
