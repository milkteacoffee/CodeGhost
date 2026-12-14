import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { batchSummary, categoryIcon, categoryLabel, groupToolEntries, toolCategory, type ToolBatch } from '../lib/toolBatches';
import type { ActivityEntry } from '../api/agentActivity';

let sequence = 0;
const entry = (tool: string | undefined, status: ActivityEntry['status'] = 'completed', kind: ActivityEntry['kind'] = 'tool'): ActivityEntry => ({
  id: ++sequence, kind, phase: 'running', label: tool || '阶段', tool, status, startedAt: 0, finishedAt: 1,
});

// 分类映射
assert.equal(toolCategory(entry('read_file')), 'read');
assert.equal(toolCategory(entry('write_file')), 'edit');
assert.equal(toolCategory(entry('exec_command')), 'run');
assert.equal(toolCategory(entry('search_content')), 'search');
assert.equal(toolCategory(entry('git_status')), 'git');
assert.equal(toolCategory(entry('start_process')), 'process');
assert.equal(toolCategory(entry('unknown_tool')), 'other', '未知工具归入 other');
assert.equal(toolCategory(entry(undefined)), 'other', '缺失 tool 字段不崩溃');
assert.equal(categoryLabel('run'), '运行命令');
assert.equal(categoryLabel('other'), '操作');
assert.equal(categoryIcon('run'), 'i-terminal');
assert.equal(categoryIcon('read'), 'i-doc');
assert.equal(categoryIcon('edit'), 'i-edit');
assert.equal(categoryIcon('invalid' as any), 'i-more');

// 空输入
assert.deepEqual(groupToolEntries([]), []);

// 单条不合批
const single = groupToolEntries([entry('read_file')]);
assert.equal(single.length, 1);
assert.equal(single[0].kind, 'single', '单条工具保持单行');

// 连续同类合批
const batched = groupToolEntries([entry('exec_command'), entry('exec_command'), entry('exec_command')]);
assert.equal(batched.length, 1);
assert.equal(batched[0].kind, 'batch', '3 条连续命令合并为批次');
assert.equal((batched[0] as ToolBatch).entries.length, 3);
assert.equal((batched[0] as ToolBatch).category, 'run');

// 不同类之间断开
const mixed = groupToolEntries([entry('read_file'), entry('read_file'), entry('exec_command'), entry('write_file'), entry('write_file')]);
assert.equal(mixed.length, 3, '读取批 / 单条命令 / 编辑批');
assert.deepEqual(mixed.map(group => group.kind), ['batch', 'single', 'batch']);

// 非 tool 记录独立且打断合批
const withPhase = groupToolEntries([entry('read_file'), entry(undefined, 'completed', 'phase'), entry('read_file')]);
assert.equal(withPhase.length, 3, '阶段记录打断相邻同类工具');
assert.deepEqual(withPhase.map(group => group.kind), ['single', 'single', 'single']);
const hookOnly = groupToolEntries([entry(undefined, 'completed', 'hook'), entry(undefined, 'failed', 'hook')]);
assert.deepEqual(hookOnly.map(group => group.kind), ['single', 'single'], 'Hook 不参与合批');

// 不丢弃、不重排
const source = [entry('read_file'), entry('read_file'), entry('exec_command')];
const flattened = groupToolEntries(source).flatMap(group => group.kind === 'batch' ? group.entries : [group.entry]);
assert.deepEqual(flattened.map(item => item.id), source.map(item => item.id), '分组不丢弃也不重排记录');
const before = structuredClone(source);
groupToolEntries(source);
assert.deepEqual(source, before, '分组不修改输入');

// 失败聚合与默认展开
const failing = groupToolEntries([entry('exec_command', 'completed'), entry('exec_command', 'failed'), entry('exec_command', 'failed')])[0] as ToolBatch;
assert.equal(failing.failed, 2);
assert.equal(failing.defaultOpen, false, '失败结束后默认收起原始详情，失败数量始终保留');
assert.equal(batchSummary(failing), '2 失败');

const allPassed = groupToolEntries([entry('read_file'), entry('read_file')])[0] as ToolBatch;
assert.equal(allPassed.defaultOpen, false, '全部成功时收起');
assert.equal(batchSummary(allPassed), '2 已结束', '全部结束显示数量，但不把工具执行等同项目验证通过');

const running = groupToolEntries([entry('exec_command', 'completed'), entry('exec_command', 'running')])[0] as ToolBatch;
assert.equal(running.defaultOpen, true, '进行中默认展开跟随');
assert.equal(batchSummary(running), '1 进行中');

const blocked = groupToolEntries([entry('write_file', 'blocked'), entry('write_file', 'blocked')])[0] as ToolBatch;
assert.equal(blocked.blocked, 2);
assert.equal(blocked.defaultOpen, false, '未执行的数量可见，原始详情默认收起');
assert.equal(batchSummary(blocked), '2 未执行');

const interrupted = groupToolEntries([entry('exec_command', 'interrupted'), entry('exec_command', 'completed')])[0] as ToolBatch;
assert.equal(interrupted.failed, 1, '中断计入失败范围');

// 稳定 key
const keyed = groupToolEntries([entry('read_file'), entry('read_file')])[0];
assert.equal(keyed.key, (keyed as ToolBatch).entries[0].id, '批次 key 取首条 id');

// 组件与样式接入
const activity = readFileSync('src/components/DevelopmentActivity.tsx', 'utf8');
assert(activity.includes('groupToolEntries'), '时间线使用批次分组');
assert(activity.includes('development-batch'), '包含批次组结构');
assert(activity.includes('development-strip'), '包含单行细条结构');
const css = readFileSync('src/components/development-activity.css', 'utf8');
assert(css.includes('.development-strip'), '细条样式存在');
assert(css.includes('.development-batch'), '批次样式存在');
assert(css.includes('.development-status-dot'), '状态点样式存在');

console.log('工具批次分组、失败聚合与单行细条测试通过 ✓');
