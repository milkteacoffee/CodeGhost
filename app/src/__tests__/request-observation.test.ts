import assert from 'node:assert/strict';
import { createRequestReporter, type RequestObservation } from '../api/requestObservation';

const events: RequestObservation[] = [];
const report = createRequestReporter(event => events.push(event));
const usage = { inputTokens: 4, outputTokens: 2, estimated: true };
report({ providerId: 'actual', model: 'actual-model', probe: false, outcome: 'success', durationMs: 3, usage });
usage.inputTokens = 100;
report({ providerId: 'wrong', model: 'wrong', probe: false, outcome: 'failure', durationMs: 5 });
assert.equal(events.length, 1);
assert.equal(events[0].providerId, 'actual');
assert.equal(events[0].usage?.inputTokens, 4);
assert.equal(events[0].usage?.estimated, true);
assert.doesNotThrow(() => createRequestReporter(() => { throw new Error('fixture'); })(events[0]));
console.log('请求观察器：单次报告、用量快照与回调失败隔离通过');
