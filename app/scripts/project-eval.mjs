import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';

// 规则留在验收器中，不依据 Agent 的完成总结判断成功。
export const cases = [
  {
    id: 'task-service',
    task: '补齐已有多文件任务服务。保留 index.mjs 导出的 createTaskService(file)。所有方法同步：add(title) 返回含唯一字符串 id、去首尾空白 title、completed:false 的任务；空白或非字符串标题抛错。list(completed?) 返回任务数组，可按布尔完成状态筛选，返回对象不得泄漏内部可变引用。setCompleted(id,boolean) 更新并返回任务，未知 ID 或非布尔状态抛错。任务保存在指定 JSON 文件，重新创建服务后仍可读取；文件不存在视为空列表，损坏 JSON 必须报错且不可覆盖。保留 repository.mjs 和 service.mjs 的分层结构。',
    files: {
      '.gitignore': '/acceptance-*.json\n/acceptance-*.json.broken\n',
      'index.mjs': "export { createTaskService } from './service.mjs';\n",
      'repository.mjs': "export function load(file) { return []; }\nexport function save(file, tasks) {}\n",
      'service.mjs': `import { load, save } from './repository.mjs';
export function createTaskService(file) {
  const tasks=load(file);
  return {
    list(completed) { return tasks; },
    add(title) { const task={id:'1',title,completed:false}; tasks.push(task); save(file,tasks); return task; },
    setCompleted(id,completed) { return tasks.find(t=>t.id===id); }
  };
}\n`,
    },
    verify: `const fs=await import('node:fs'); const path=await import('node:path'); const {randomUUID}=await import('node:crypto');
const file=path.join(process.cwd(),'acceptance-'+randomUUID()+'.json');
const service=m.createTaskService(file); assert.deepEqual(service.list(),[]);
const a=service.add('  第一项  '),b=service.add('第二项');
assert.equal(typeof a.id,'string'); assert.ok(a.id.length>0); assert.notEqual(a.id,b.id);
assert.equal(a.title,'第一项'); assert.equal(a.completed,false);
assert.throws(()=>service.add('   ')); assert.throws(()=>service.add(null));
assert.equal(service.setCompleted(a.id,true).completed,true);
assert.deepEqual(service.list(true).map(t=>t.id),[a.id]);
assert.deepEqual(service.list(false).map(t=>t.id),[b.id]);
a.title='污染'; const snapshot=service.list(); snapshot[0].title='污染'; snapshot.push({id:'bad'});
assert.equal(service.list().length,2); assert.equal(service.list()[0].title,'第一项');
assert.throws(()=>service.setCompleted('missing',true)); assert.throws(()=>service.setCompleted(b.id,'true'));
const restarted=m.createTaskService(file); assert.equal(restarted.list().length,2); assert.equal(restarted.list(true)[0].id,a.id);
const damaged=file+'.broken'; fs.writeFileSync(damaged,'{broken');
assert.throws(()=>m.createTaskService(damaged)); assert.equal(fs.readFileSync(damaged,'utf8'),'{broken');`,
  },
  {
    id: 'money-rounding',
    task: '修复金额计算：输入十进制字符串价格（最多两位小数）和正整数数量，返回精确的整数分。拒绝负数、非法价格和非正整数数量。保留 calculateTotal 导出。',
    files: { 'index.mjs': 'export function calculateTotal(price, quantity) { return Number(price) * quantity * 100; }\n' },
    verify: `assert.equal(m.calculateTotal('0.29', 3), 87);
assert.equal(m.calculateTotal('12.30', 2), 2460);
assert.equal(m.calculateTotal('0', 1), 0);
for (const [p,q] of [['-1',1],['bad',1],['1.234',1],['1',0],['1',1.5]]) assert.throws(()=>m.calculateTotal(p,q));`,
  },
  {
    id: 'dependency-order',
    task: '实现 orderTasks(tasks)：tasks 是 {id, dependsOn:string[]} 数组，返回每个任务恰好一次的 ID 数组，依赖必须在任务之前。遇到循环、重复 ID 或不存在的依赖应抛错。不得修改输入；保留 orderTasks 导出。',
    files: { 'index.mjs': 'export function orderTasks(tasks) { return tasks.map(task => task.id); }\n' },
    verify: `const input=[{id:'app',dependsOn:['lib']},{id:'lib',dependsOn:['base']},{id:'base',dependsOn:[]}];
const before=JSON.stringify(input); assert.deepEqual(m.orderTasks(input),['base','lib','app']); assert.equal(JSON.stringify(input),before);
assert.deepEqual(m.orderTasks([]),[]);
assert.throws(()=>m.orderTasks([{id:'a',dependsOn:['a']}]));
assert.throws(()=>m.orderTasks([{id:'a',dependsOn:['b']},{id:'b',dependsOn:['a']}]));
assert.throws(()=>m.orderTasks([{id:'a',dependsOn:['missing']}]));
assert.throws(()=>m.orderTasks([{id:'a',dependsOn:[]},{id:'a',dependsOn:[]}]));`,
  },
  {
    id: 'pagination',
    task: '实现 paginate(items,page,pageSize)，返回 {items,total,pages,page}。page 和 pageSize 必须为正整数，否则抛错；超出末页返回空 items，保留请求页码；不能修改输入。',
    files: { 'index.mjs': 'export function paginate(items,page,pageSize) { return {items,total:items.length,pages:1,page}; }\n' },
    verify: `const input=[1,2,3,4,5];
assert.deepEqual(m.paginate(input,2,2),{items:[3,4],total:5,pages:3,page:2});
assert.deepEqual(m.paginate(input,9,2),{items:[],total:5,pages:3,page:9});
assert.deepEqual(m.paginate([],1,2),{items:[],total:0,pages:0,page:1});
assert.deepEqual(input,[1,2,3,4,5]);
for (const [p,s] of [[0,1],[1,0],[-1,2],[1,1.5],[NaN,2]]) assert.throws(()=>m.paginate(input,p,s));`,
  },
];

export function prepare() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codeghost-project-eval-'));
  for (const item of cases) {
    const workspace = path.join(root,item.id);
    fs.mkdirSync(workspace);
    for (const [name, content] of Object.entries(item.files)) fs.writeFileSync(path.join(workspace,name),content);
    fs.writeFileSync(path.join(workspace,'TASK.md'),`${item.task}\n`);
  }
  fs.writeFileSync(path.join(root,'evaluation.json'),JSON.stringify({schema:1,cases:cases.map(item=>item.id)}));
  return root;
}

export function evaluate(root) {
  root=path.resolve(root);
  const manifest=JSON.parse(fs.readFileSync(path.join(root,'evaluation.json'),'utf8'));
  if (manifest.schema!==1 || JSON.stringify(manifest.cases)!==JSON.stringify(cases.map(item=>item.id))) throw new Error('验收目录格式不匹配');
  return cases.map(item=>{
    const cwd=path.join(root,item.id);
    const marker=`codeghost-acceptance-complete:${randomUUID()}`;
    const source=`import assert from 'node:assert/strict'; import * as m from ${JSON.stringify(pathToFileURL(path.join(cwd,'index.mjs')).href)}; ${item.verify}\nprocess.stdout.write(${JSON.stringify(`\n${marker}\n`)});`;
    const started=Date.now();
    // 不继承模型密钥等环境变量。仍是本机执行，不宣称沙箱隔离。
    const result=spawnSync(process.execPath,['--input-type=module','-e',source],{
      cwd,encoding:'utf8',timeout:10000,maxBuffer:128*1024,windowsHide:true,
      env:{SystemRoot:process.env.SystemRoot??'',TEMP:os.tmpdir(),TMP:os.tmpdir()},
    });
    const completed=(result.stdout??'').split(/\r?\n/).includes(marker);
    return {id:item.id,passed:result.status===0&&!result.error&&completed,completed,exitCode:result.status,
      durationMs:Date.now()-started,error:result.error?.message??null,
      diagnostics:(result.stderr??'').slice(0,4000)};
  });
}

if (process.argv[1] && import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href) {
  if (process.argv[2]==='prepare') console.log(prepare());
  else if (process.argv[2]==='verify' && process.argv[3]) {
    const results=evaluate(process.argv[3]);
    console.log(JSON.stringify({scope:'local-code-acceptance',liveAgentVerified:false,results},null,2));
    process.exitCode=results.every(result=>result.passed)?0:1;
  } else throw new Error('用法：node scripts/project-eval.mjs prepare | verify <验收目录>');
}
