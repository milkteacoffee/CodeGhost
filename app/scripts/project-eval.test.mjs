import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { prepare, evaluate } from './project-eval.mjs';

// 仅验收器自测：这些参考实现不是 Agent 的实战成绩。
const root = prepare();
const write = (id, source) => fs.writeFileSync(path.join(root, id, 'index.mjs'), source);
assert.ok(evaluate(root).every(result => !result.passed), '初始缺陷必须全部被发现');
fs.writeFileSync(path.join(root,'task-service','repository.mjs'), `import fs from 'node:fs';
export function load(file) { try { return JSON.parse(fs.readFileSync(file,'utf8')); } catch(e) { if(e.code==='ENOENT') return []; throw e; } }
export function save(file,tasks) { fs.writeFileSync(file,JSON.stringify(tasks)); }`);
fs.writeFileSync(path.join(root,'task-service','service.mjs'), `import {load,save} from './repository.mjs';
import {randomUUID} from 'node:crypto';
export function createTaskService(file) {
  const tasks=load(file);
  return {
    list(completed) { return tasks.filter(t=>completed===undefined||t.completed===completed).map(t=>({...t})); },
    add(title) { if(typeof title!=='string'||!title.trim()) throw Error('title'); const task={id:randomUUID(),title:title.trim(),completed:false}; tasks.push(task); save(file,tasks); return {...task}; },
    setCompleted(id,completed) { const task=tasks.find(t=>t.id===id); if(!task||typeof completed!=='boolean') throw Error('invalid'); task.completed=completed; save(file,tasks); return {...task}; }
  };
}`);
write('money-rounding', `export function calculateTotal(p,q) {
  if (!/^\\d+(\\.\\d{1,2})?$/.test(p)||!Number.isInteger(q)||q<=0) throw Error('invalid');
  const [whole,fraction='']=p.split('.');
  return (Number(whole)*100+Number(fraction.padEnd(2,'0')))*q;
}`);
write('dependency-order', `export function orderTasks(tasks) {
  const byId=new Map(tasks.map(t=>[t.id,t]));
  if(byId.size!==tasks.length) throw Error('duplicate');
  const active=new Set(),done=new Set(),result=[];
  function visit(id) {
    if(active.has(id)||!byId.has(id)) throw Error('dependency');
    if(done.has(id)) return;
    active.add(id); byId.get(id).dependsOn.forEach(visit);
    active.delete(id); done.add(id); result.push(id);
  }
  tasks.forEach(t=>visit(t.id)); return result;
}`);
write('pagination', `export function paginate(items,page,pageSize) {
  if(!Number.isInteger(page)||page<=0||!Number.isInteger(pageSize)||pageSize<=0) throw Error('invalid');
  return {items:items.slice((page-1)*pageSize,page*pageSize),total:items.length,pages:Math.ceil(items.length/pageSize),page};
}`);
assert.ok(evaluate(root).every(result => result.passed), '参考实现应通过独立执行');
const repositoryPath=path.join(root,'task-service','repository.mjs');
const servicePath=path.join(root,'task-service','service.mjs');
const repositorySource=fs.readFileSync(repositoryPath,'utf8');
const serviceSource=fs.readFileSync(servicePath,'utf8');
fs.writeFileSync(repositoryPath,repositorySource.replace('fs.writeFileSync(file,JSON.stringify(tasks));',''));
assert.equal(evaluate(root).find(result=>result.id==='task-service').passed,false,'缺少持久化必须失败');
fs.writeFileSync(repositoryPath,repositorySource);
fs.writeFileSync(servicePath,serviceSource.replace('.map(t=>({...t}))',''));
assert.equal(evaluate(root).find(result=>result.id==='task-service').passed,false,'泄漏可变引用必须失败');
fs.writeFileSync(servicePath,serviceSource);
assert.equal(evaluate(root).find(result=>result.id==='task-service').passed,true,'恢复参考实现后再次通过');
write('pagination', 'process.exit(0);');
const premature = evaluate(root).find(result => result.id === 'pagination');
assert.equal(premature.exitCode, 0);
assert.equal(premature.passed, false, '提前成功退出不代表断言执行完成');
write('pagination', 'throw new Error("fixture import failure");');
assert.equal(evaluate(root).find(result => result.id === 'pagination').passed, false);
fs.writeFileSync(path.join(root, 'evaluation.json'), '{}');
assert.throws(() => evaluate(root), /格式不匹配/);
console.log('验收器自测通过：初始缺陷、参考实现、提前退出、导入失败、目录校验。');
console.log('自测目录保留供复查：', root);
