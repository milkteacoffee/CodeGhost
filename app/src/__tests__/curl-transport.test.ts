import assert from 'node:assert/strict';

const invocations: Array<{ command: string; args?: Record<string, unknown> }> = [];

Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: { userAgent: 'Windows NT 10.0' },
});
(globalThis as any).window = {
  __TAURI__: {
    core: {
      invoke: async (command: string, args?: Record<string, unknown>) => {
        invocations.push({ command, args });
        if (command === 'curl_provider_fetch') {
          return { status: 401, statusText: 'Unauthorized', body: '{"error":"missing key"}' };
        }
        return null;
      },
    },
  },
};

const { curlProviderFetch, isCurlFallbackEligible, shouldPreferCurlTransport } = await import('../api/curlTransport');

assert.equal(isCurlFallbackEligible('https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/chat/completions'), true);
assert.equal(isCurlFallbackEligible('http://127.0.0.1:11434/v1/chat/completions'), true);
assert.equal(isCurlFallbackEligible('http://relay.example.test/v1/chat/completions'), false);
assert.equal(isCurlFallbackEligible('http://relay.example.test/v1/chat/completions', 'http://relay.example.test'), true);
assert.equal(shouldPreferCurlTransport('https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/chat/completions'), true);
assert.equal(shouldPreferCurlTransport('https://api.openai.com/v1/chat/completions'), false);

const response = await curlProviderFetch('https://example.com/v1/chat/completions', {
  method: 'POST',
  headers: { Authorization: 'Bearer test-key', 'Content-Type': 'application/json' },
  body: '{"stream":true}',
});

assert.equal(response.status, 401);
assert.equal(await response.text(), '{"error":"missing key"}');
const call = invocations.find(item => item.command === 'curl_provider_fetch');
const request = call?.args?.request as { method: string; headers: Array<[string, string]>; body: string } | undefined;
assert.equal(request?.method, 'POST');
assert.deepEqual(request?.headers, [['authorization', 'Bearer test-key'], ['content-type', 'application/json']]);
assert.equal(request?.body, '{"stream":true}');

console.log('Windows curl compatibility transport smoke: passed');

// Exercise the real Channel-based branch: data must arrive before the native call resolves.
let finishNative: (() => void) | undefined;
let streamChannel: any;
let cancelled = false;
(window as any).__TAURI_INTERNALS__ = { transformCallback: () => 1 };
(window as any).__TAURI__.core.invoke = async (command: string, args: any) => {
  if (command === 'abort_curl_provider_fetch') { cancelled = true; finishNative?.(); return; }
  streamChannel = args.onChunk;
  return new Promise(resolve => { finishNative = () => resolve({ status: 200, body: '' }); });
};
const pendingResponse = curlProviderFetch('https://example.com/v1/chat/completions', { method: 'POST', body: '{}' });
streamChannel.onmessage({ kind: 'headers', status: 200, headers: [['retry-after', '17'], ['content-type', 'text/event-stream']] });
const streamed = await pendingResponse;
assert.equal(streamed.headers.get('retry-after'), '17', '原生流式分支保留服务端退避时间');
const reader = streamed.body!.getReader();
streamChannel.onmessage({ kind: 'data', bytes: Array.from(new TextEncoder().encode('data: first\n\n')) });
assert.equal(new TextDecoder().decode((await reader.read()).value), 'data: first\n\n');
await reader.cancel();
assert.equal(cancelled, true, 'Cancel stops native process before the full response');
const abort = new AbortController();
const beforeHeaders = curlProviderFetch('https://example.com/v1/chat/completions', { signal: abort.signal });
abort.abort();
await assert.rejects(beforeHeaders, { name: 'AbortError' });
console.log('Native curl channel: early chunks and abort passed');

const httpCalls: any[] = [];
(window as any).__TAURI__.core.invoke = async (command: string, args: any) => {
  httpCalls.push({ command, args });
  if (command === 'http_provider_stream') {
    args.onChunk.onmessage({ kind: 'headers', status: 200, headers: [['content-type', 'application/octet-stream']] });
    args.onChunk.onmessage({ kind: 'data', bytes: [0, 255, 128, 65] });
    return { status: 200, body: '' };
  }
};
const multipart = new FormData();
multipart.append('model', 'synthetic-image');
multipart.append('image', new Blob([new Uint8Array([0, 255, 128, 65])], { type: 'image/png' }), 'fixture.png');
const media = await curlProviderFetch('http://relay.example.test/v1/images/edits', { method: 'POST', body: multipart }, 'http://relay.example.test', 601000);
assert.deepEqual(new Uint8Array(await media.arrayBuffer()), new Uint8Array([0, 255, 128, 65]));
const httpCall = httpCalls.find(item => item.command === 'http_provider_stream')!;
assert.equal(httpCall.args.request.insecureHttpOrigin, 'http://relay.example.test');
assert.equal(httpCall.args.request.timeoutMs, 601000);
assert.match(new Headers(httpCall.args.request.headers).get('content-type')!, /multipart\/form-data; boundary=/);
const upload = Buffer.from(httpCall.args.request.bodyBase64, 'base64');
assert.ok(upload.includes(Buffer.from([0, 255, 128, 65])));
assert.ok(upload.includes(Buffer.from('synthetic-image')));
await assert.rejects(curlProviderFetch('http://other.example.test/v1', {}, 'http://relay.example.test'), /unavailable/);
assert.equal(httpCalls.length, 1);
console.log('HTTP exact-origin consent, multipart bytes and binary response: passed');

let abortHttp = false;
(window as any).__TAURI__.core.invoke = async (command: string, args: any) => {
  if (command === 'abort_http_provider_fetch') { abortHttp = true; finishNative?.(); return; }
  streamChannel = args.onChunk;
  return new Promise(resolve => { finishNative = () => resolve({ status: 200, body: '' }); });
};
const httpAbort = new AbortController();
const beforeHttpHeaders = curlProviderFetch('http://relay.example.test/v1/chat/completions',
  { method: 'POST', body: '{}', signal: httpAbort.signal }, 'http://relay.example.test');
httpAbort.abort();
await assert.rejects(beforeHttpHeaders, { name: 'AbortError' });
assert.equal(abortHttp, true);
console.log('HTTP streaming abort cancels the native request: passed');
