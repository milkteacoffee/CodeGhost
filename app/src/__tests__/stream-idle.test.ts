import assert from 'node:assert/strict';
import { readStreamChunk } from '../api/streamRead';
import { consumeSse } from '../api/chat';

const stuck = new ReadableStream<Uint8Array>({ cancel: () => new Promise(() => {}) }).getReader();
await assert.rejects(readStreamChunk(stuck, undefined, 15), /STREAM_IDLE_TIMEOUT/);
void stuck.cancel(); stuck.releaseLock();

const abort = new AbortController();
const pending = new ReadableStream<Uint8Array>({ cancel: () => new Promise(() => {}) });
const consumed = consumeSse(new Response(pending), () => {}, abort.signal);
abort.abort();
await assert.rejects(Promise.race([consumed, new Promise((_, reject) => setTimeout(() => reject(Error('cancel hung')), 250))]), { name: 'AbortError' });

let canceled = false;
const completed = new ReadableStream<Uint8Array>({
  start(controller) { controller.enqueue(new TextEncoder().encode('data: [DONE]\n\n')); },
  cancel() { canceled = true; return new Promise(() => {}); },
});
await Promise.race([consumeSse(new Response(completed), () => {}), new Promise((_, reject) => setTimeout(() => reject(Error('completion hung')), 250))]);
assert.equal(canceled, true);

let controller!: ReadableStreamDefaultController<number>;
const stream = new ReadableStream<number>({ start(value) { controller = value; } }).getReader();
for (let i = 0; i < 3; i++) {
  setTimeout(() => controller.enqueue(i), 10);
  assert.deepEqual(await readStreamChunk(stream, undefined, 50), { value: i, done: false });
}
await stream.cancel(); stream.releaseLock();
console.log('全供应商流式保护通过：空闲超时、停止、结束后取消卡住和逐块重置等待');
