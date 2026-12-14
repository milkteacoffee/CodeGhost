import * as fs from 'node:fs';
import path from 'node:path';

export function applyReference(directory, taskId) {
  if (taskId === 'task-service') fs.writeFileSync(path.join(directory, 'task-service', 'repository.mjs'), `import fs from 'node:fs';
export function load(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
}
export function save(file, tasks) { fs.writeFileSync(file, JSON.stringify(tasks)); }
`);
  if (taskId === 'task-service') fs.writeFileSync(path.join(directory, 'task-service', 'service.mjs'), `import { load, save } from './repository.mjs';
import { randomUUID } from 'node:crypto';
export function createTaskService(file) {
  const tasks = load(file);
  return {
    list(completed) { return tasks.filter(task => completed === undefined || task.completed === completed)
      .map(task => ({ ...task })); },
    add(title) {
      if (typeof title !== 'string' || !title.trim()) throw Error('invalid title');
      const task = { id: randomUUID(), title: title.trim(), completed: false };
      tasks.push(task); save(file, tasks); return { ...task };
    },
    setCompleted(id, completed) {
      const task = tasks.find(item => item.id === id);
      if (!task || typeof completed !== 'boolean') throw Error('invalid task');
      task.completed = completed; save(file, tasks); return { ...task };
    }
  };
}
`);
  if (taskId === 'money-rounding') fs.writeFileSync(path.join(directory, 'money-rounding', 'index.mjs'),
    `export function calculateTotal(price, quantity) {
  if (!/^\\d+(\\.\\d{1,2})?$/.test(price) || !Number.isInteger(quantity) || quantity <= 0) throw Error('invalid');
  const [whole, fraction = ''] = price.split('.');
  return (Number(whole) * 100 + Number(fraction.padEnd(2, '0'))) * quantity;
}
`);
  if (taskId === 'dependency-order') fs.writeFileSync(path.join(directory, 'dependency-order', 'index.mjs'), `export function orderTasks(tasks) {
  const byId = new Map(tasks.map(task => [task.id, task]));
  if (byId.size !== tasks.length) throw Error('duplicate');
  const active = new Set(), done = new Set(), result = [];
  function visit(id) {
    if (active.has(id) || !byId.has(id)) throw Error('dependency');
    if (done.has(id)) return;
    active.add(id); byId.get(id).dependsOn.forEach(visit);
    active.delete(id); done.add(id); result.push(id);
  }
  tasks.forEach(task => visit(task.id)); return result;
}
`);
  if (taskId === 'pagination') fs.writeFileSync(path.join(directory, 'pagination', 'index.mjs'), `export function paginate(items, page, pageSize) {
  if (!Number.isInteger(page) || page <= 0 || !Number.isInteger(pageSize) || pageSize <= 0) throw Error('invalid');
  return { items: items.slice((page - 1) * pageSize, page * pageSize), total: items.length,
    pages: Math.ceil(items.length / pageSize), page };
}
`);
}
