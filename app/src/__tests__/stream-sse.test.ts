// SSE 回归：服务端可在任意字节边界拆分事件，客户端不能丢弃半截 JSON。
import { consumeSse } from '../api/chat';

interface Check { name: string; pass: boolean; detail?: string; }
const checks: Check[] = [];

function check(name: string, pass: boolean, detail?: string) {
  checks.push({ name, pass, detail });
}

async function run() {
  const encoder = new TextEncoder();
  const chunks = [
    'data: {"choices":[{"delta":{"content":"你"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"好"}}]}\n\n',
    'data: [DONE]\n\n',
  ];
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        // 有意把每条 SSE 事件从 JSON 中间拆开。
        const midpoint = Math.max(1, Math.floor(chunk.length / 2));
        controller.enqueue(encoder.encode(chunk.slice(0, midpoint)));
        controller.enqueue(encoder.encode(chunk.slice(midpoint)));
      }
      controller.close();
    },
  });
  const received: string[] = [];
  await consumeSse(new Response(stream), (payload) => {
    const text = payload.choices?.[0]?.delta?.content;
    if (typeof text === 'string') received.push(text);
  });
  check('跨分片 SSE 事件完整解析', received.join('') === '你好', received.join(''));

  const failed = checks.filter((item) => !item.pass);
  for (const item of checks) console.log(`${item.pass ? '✓' : '✗'} ${item.name}${item.detail ? `: ${item.detail}` : ''}`);
  if (failed.length) process.exit(1);
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
