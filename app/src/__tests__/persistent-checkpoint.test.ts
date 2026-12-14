import assert from 'node:assert/strict';
import fs from 'node:fs';

const types = fs.readFileSync('src/data/types.ts', 'utf8');
const review = fs.readFileSync('src/components/Review.tsx', 'utf8');
const agent = fs.readFileSync('src/api/agent.ts', 'utf8');
const native = fs.readFileSync('src-tauri/src/lib.rs', 'utf8');

assert(!types.includes('checkpointHistory') && !types.includes('lastCheckpointId'), '会话类型不再保存检查点状态');
assert(!review.includes('检查点') && !review.includes('restoreCheckpoint'), '审查区不再展示无法解释的检查点功能');
assert(!agent.includes('captureCheckpoint') && !native.includes('checkpoint_capture'), 'Agent 与原生端不再注册检查点命令');
assert(review.includes('全部接受') && review.includes('全部拒绝'), '审查区提供批量接受与拒绝');
assert(review.includes('gitDiscardUnstagedFile'), '全部拒绝只丢弃尚未接受的工作区改动');

console.log('检查点移除与批量审查 smoke: passed');
