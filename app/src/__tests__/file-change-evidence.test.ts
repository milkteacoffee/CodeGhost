import assert from 'node:assert/strict';
import { createActivityStore } from '../api/agentActivity';
import { restoreActivity } from '../api/activityPersistence';
import { collectTaskArtifacts } from '../api/artifacts';
import { createDeliveryTracker } from '../api/taskDelivery';
import { formatToolResults } from '../api/toolOutput';

for (const tool of ['write_file', 'write_binary_file', 'replace_text']) {
  for (const changed of [true, false, undefined]) {
    const store = createActivityStore(() => 1000);
    const activity = store.begin('change-evidence', 'D:/fixture');
    const call = { name: tool, arguments: { path: 'index.html' } };
    const result = { success: true, changed };
    const modelOutput = formatToolResults([result], [call]);
    assert.ok(modelOutput.includes(`"changed":${changed === undefined ? '"unknown"' : changed}`), '工具元数据必须把原样和未知告诉模型');
    activity.toolStarted(call);
    activity.toolFinished(call, result);
    activity.finish('attention', '检查文件变化');
    const recorded = store.get('change-evidence')!;
    const restored = restoreActivity(JSON.parse(JSON.stringify(recorded)))!;
    for (const evidence of [recorded, restored]) {
      const entry = evidence.entries.find(entry => entry.tool === tool)!;
      assert.equal(entry.changed, changed === undefined ? 'unknown' : changed);
      assert.equal(entry.status, 'completed', '原样或未知不会伪造执行失败');
      const artifacts = collectTaskArtifacts({ activity: evidence });
      assert.equal(artifacts.filter(artifact => artifact.kind === 'change').length, changed === true ? 1 : 0);
      if (changed === false) assert.equal(entry.summary, '文件内容未变化');
      if (changed === undefined) {
        assert.equal(entry.summary, '写入已执行，尚未确认内容变化');
        assert.equal(artifacts.find(artifact => artifact.kind === 'attempt')?.status, 'pending');
      }
    }
    const tracker = createDeliveryTracker({ required: true, changedPaths: ['index.html'] }, '修改页面');
    tracker.observe(call, result);
    assert.deepEqual(tracker.snapshot(true).revision, { changedPaths: changed === true ? ['index.html'] : [] });
  }
}
const store = createActivityStore(() => 1000);
const run = store.begin('retained', 'D:/fixture');
for (const changed of [true, false]) {
  const call = { name: 'write_file', arguments: { path: 'index.html' } };
  run.toolStarted(call);
  run.toolFinished(call, { success: true, changed });
}
assert.equal(collectTaskArtifacts({ activity: store.get('retained') }).filter(artifact => artifact.kind === 'change').length, 1, '后续原样写回保留已确认成果');
const pending = createActivityStore(() => 1000);
const pendingRun = pending.begin('pending', 'D:/fixture');
pendingRun.toolStarted({ name: 'write_file', arguments: { path: 'index.html' } });
const raw = JSON.parse(JSON.stringify(pending.get('pending')));
raw.entries.find((entry: any) => entry.tool === 'write_file').changed = false;
assert.equal(restoreActivity(raw)?.entries.find(entry => entry.tool === 'write_file')?.changed, undefined, '中断未返回的写入不能恢复为原样完成');
console.log('PASS 三类写入变化事实：运行记录、持久化恢复、成果去重、未知可见、旧成果保留与交付门');
