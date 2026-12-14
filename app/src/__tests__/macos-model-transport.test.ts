import assert from 'node:assert/strict';
import test from 'node:test';

Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' } });
const calls: Array<{ command: string; args: any }> = [];
let handle: (command: string, args: any) => any;
(globalThis as any).window = {
  __TAURI_INTERNALS__: { transformCallback: () => 1 },
  __TAURI__: { core: { invoke: async (command: string, args: any) => { calls.push({ command, args }); return handle(command, args); } } },
};
const { providerFetch, normalizeProviderTransportError, formatProviderFailureMessage } = await import('../api/chat');
const { nativeProviderFetch, shouldUseNativeProviderTransport, isCurlFallbackEligible } = await import('../api/curlTransport');
const { presentFailure } = await import('../api/failurePresentation');
const encoder = new TextEncoder();
function respond(status = 200, text = 'fixture') {
  calls.length = 0;
  handle = (command, args) => {
    assert.equal(command, 'http_provider_stream');
    args.onChunk.onmessage({ kind: 'headers', status, headers: [['content-type', 'application/json'], ['retry-after', '17']] });
    if (text) args.onChunk.onmessage({ kind: 'data', bytes: [...encoder.encode(text)] });
    return { status, body: '' };
  };
}

test('Mac HTTP/HTTPS use the same native IPC without Windows curl eligibility', async () => {
  assert.equal(isCurlFallbackEligible('https://relay.example.test/v1'), false);
  assert.equal(shouldUseNativeProviderTransport('https://relay.example.test/v1'), true);
  assert.equal(shouldUseNativeProviderTransport('http://relay.example.test/v1'), true);
  for (const endpoint of ['/v1/chat/completions', '/v1/responses', '/v1/messages', '/v1beta/models/synthetic:streamGenerateContent']) {
    respond();
    const body = JSON.stringify({ model: 'cn.synthetic-model', messages: [{ role: 'user', content: 'fixture' }], thinking: { type: 'enabled' }, tools: [{ name: 'synthetic' }] });
    const result = await providerFetch('https://relay.example.test' + endpoint, { method: 'POST', headers: { authorization: 'Bearer synthetic-key', 'anthropic-version': '2023-06-01', 'x-fixture': 'retained' }, body });
    assert.equal(await result.text(), 'fixture');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].args.request.body, body);
    assert.equal(new Headers(calls[0].args.request.headers).get('authorization'), 'Bearer synthetic-key');
    assert.equal(new Headers(calls[0].args.request.headers).get('x-fixture'), 'retained');
  }
});

test('HTTP requires exact origin consent and HTTPS rejects embedded credentials', async () => {
  respond();
  await assert.rejects(nativeProviderFetch('http://relay.example.test/v1', {}), /exact HTTP origin approval/);
  await assert.rejects(nativeProviderFetch('http://relay.example.test/v1', {}, { insecureHttpOrigin: 'http://other.example.test' }), /approval/);
  await assert.rejects(nativeProviderFetch('https://user:secret@relay.example.test/v1', {}), /approval/);
  assert.equal(calls.length, 0);
  const result = await providerFetch('http://relay.example.test/v1', { method: 'POST', body: '{}' }, { insecureHttpOrigin: 'http://relay.example.test' });
  assert.equal(await result.text(), 'fixture');
  assert.equal(calls[0].args.request.insecureHttpOrigin, 'http://relay.example.test');
});

test('Mac multimodal HTTPS retains binary payloads, deadlines and no-replay option', async () => {
  respond();
  const form = new FormData();
  form.append('model', 'synthetic-image');
  form.append('image', new Blob([new Uint8Array([0, 255, 128, 65])], { type: 'image/png' }), 'fixture.png');
  const result = await providerFetch('https://relay.example.test/v1/images/edits', { method: 'POST', body: form }, { binary: true, replay: false, timeoutMs: 601000, connectTimeoutMs: 19000 });
  await result.text();
  assert.equal(calls.length, 1);
  const request = calls[0].args.request;
  assert.equal(request.timeoutMs, 601000);
  assert.equal(request.connectTimeoutMs, 19000);
  assert.match(new Headers(request.headers).get('content-type')!, /multipart\/form-data; boundary=/);
  assert.ok(Buffer.from(request.bodyBase64, 'base64').includes(Buffer.from([0, 255, 128, 65])));
});

test('SSE arrives before native completion and split UTF-8 survives intact', async () => {
  calls.length = 0;
  let channel: any;
  let finish!: () => void;
  handle = (command, args) => {
    assert.equal(command, 'http_provider_stream');
    channel = args.onChunk;
    return new Promise(resolve => { finish = () => resolve({ status: 200 }); });
  };
  const pending = providerFetch('https://relay.example.test/v1/chat/completions', { method: 'POST', body: '{}' });
  for (let spin = 0; !channel && spin < 20; spin++) await new Promise(resolve => setImmediate(resolve));
  assert.ok(channel, 'native transport must start after the asynchronous local audit policy check');
  channel.onmessage({ kind: 'headers', status: 200, headers: [['content-type', 'text/event-stream']] });
  const response = await pending;
  const reader = response.body!.getReader();
  const bytes = encoder.encode('data: 思考中\n\n');
  channel.onmessage({ kind: 'data', bytes: [...bytes.subarray(0, 7)] });
  const first = (await reader.read()).value!;
  channel.onmessage({ kind: 'data', bytes: [...bytes.subarray(7)] });
  const second = (await reader.read()).value!;
  assert.equal(new TextDecoder().decode(new Uint8Array([...first, ...second])), 'data: 思考中\n\n');
  finish();
  assert.equal((await reader.read()).done, true);
  assert.equal(calls.length, 1);
});

for (const status of [302, 401, 429, 503]) {
  test('Mac retains provider HTTP ' + status + ' and Retry-After, without automatic replay', async () => {
    respond(status, '{"error":"fixture"}');
    const response = await providerFetch('https://relay.example.test/v1/responses', { method: 'POST', body: '{}' });
    assert.equal(response.status, status);
    assert.equal(response.headers.get('retry-after'), '17');
    assert.equal(await response.text(), '{"error":"fixture"}');
    assert.equal(calls.length, 1);
  });
}

test('native failures keep safe classification and never replay a POST through another transport', async () => {
  for (const code of ['TLS', 'PROXY', 'TIMEOUT', 'NETWORK']) {
    calls.length = 0;
    handle = () => Promise.reject('TRANSPORT_' + code + ': synthetic safe detail');
    await assert.rejects(providerFetch('https://relay.example.test/v1/chat/completions', { method: 'POST', body: '{}' }), new RegExp('^Error: TRANSPORT_' + code));
    assert.equal(calls.filter(call => call.command === 'http_provider_stream').length, 1);
    assert.ok(calls.every(call => !call.command.includes('curl')));
    const normalized = normalizeProviderTransportError(new Error('TRANSPORT_' + code + ': synthetic safe detail'));
    assert.equal(normalized.message, 'TRANSPORT_' + code + ': synthetic safe detail');
    assert.equal(presentFailure(formatProviderFailureMessage(normalized, 'Fixture')).action, 'review');
  }
});

test('abort before headers and cancelling a response stop the original native request', async () => {
  for (const phase of ['before', 'after']) {
    calls.length = 0;
    let channel: any;
    let finish!: () => void;
    handle = (command, args) => {
      if (command === 'abort_http_provider_fetch') { finish(); return; }
      channel = args.onChunk;
      return new Promise(resolve => { finish = () => resolve({ status: 200 }); });
    };
    const controller = new AbortController();
    const pending = providerFetch('https://relay.example.test/v1/messages', { method: 'POST', body: '{}', signal: controller.signal });
    for (let spin = 0; !channel && spin < 20; spin++) await new Promise(resolve => setImmediate(resolve));
    assert.ok(channel, 'native transport must start before testing in-flight cancellation');
    if (phase === 'before') { controller.abort(); await assert.rejects(pending, { name: 'AbortError' }); }
    else { channel.onmessage({ kind: 'headers', status: 200 }); await (await pending).body!.cancel(); }
    assert.equal(calls.filter(call => call.command === 'abort_http_provider_fetch').length, 1);
    assert.equal(calls[0].args.request.requestId, calls[1].args.requestId);
  }
});

test('partial streams fail without silently replaying paid generation', async () => {
  calls.length = 0;
  let reject!: (reason: string) => void;
  handle = (command, args) => {
    if (command === 'abort_http_provider_fetch') return;
    args.onChunk.onmessage({ kind: 'headers', status: 200 });
    args.onChunk.onmessage({ kind: 'data', bytes: [...encoder.encode('partial')] });
    return new Promise((resolve, fail) => { reject = fail; });
  };
  const response = await providerFetch('https://relay.example.test/v1/images/generations', { method: 'POST', body: '{}' }, { replay: false });
  const reader = response.body!.getReader();
  assert.equal(new TextDecoder().decode((await reader.read()).value), 'partial');
  reject('STREAM_INTERRUPTED: synthetic safe detail');
  await assert.rejects(reader.read(), /STREAM_INTERRUPTED/);
  assert.equal(calls.filter(call => call.command === 'http_provider_stream').length, 1);
  assert.equal(normalizeProviderTransportError(new Error('STREAM_INTERRUPTED: fixture')).message, 'STREAM_INTERRUPTED: fixture');
});

test('empty HTTP responses are represented without an invalid stream body', async () => {
  respond(204, '');
  const response = await providerFetch('https://relay.example.test/v1/empty', {});
  assert.equal(response.status, 204);
  assert.equal(response.body, null);
});


test('transport guards reject malformed addresses and cancelled requests before IPC', async () => {
  const { approvedHttpTransportOrigin } = await import('../api/curlTransport');
  assert.equal(shouldUseNativeProviderTransport('not-a-url'), false);
  assert.equal(approvedHttpTransportOrigin('not-a-url'), '');
  assert.equal(approvedHttpTransportOrigin('https://relay.example.test'), '');
  assert.equal(approvedHttpTransportOrigin('http://user:password@relay.example.test'), '');
  assert.equal(approvedHttpTransportOrigin('http://localhost:8080/v1'), 'http://localhost:8080');
  respond();
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(nativeProviderFetch('https://relay.example.test/v1', { signal: controller.signal }), { name: 'AbortError' });
  assert.equal(calls.length, 0);
  const saved = (globalThis as any).window;
  try {
    (globalThis as any).window = {};
    assert.equal(shouldUseNativeProviderTransport('https://relay.example.test'), false);
    await assert.rejects(nativeProviderFetch('https://relay.example.test/v1', {}), /unavailable/);
  } finally { (globalThis as any).window = saved; }
});

test('missing headers, invalid status and native idle timeout fail closed', async () => {
  for (const phase of ['missing', 'invalid', 'connect', 'idle']) {
    calls.length = 0;
    let finish: (() => void) | undefined;
    handle = (command, args) => {
      if (command === 'abort_http_provider_fetch') { finish?.(); return; }
      if (phase === 'missing') return {};
      if (phase === 'invalid') { args.onChunk.onmessage({ kind: 'headers', status: 999 }); return {}; }
      if (phase === 'idle') args.onChunk.onmessage({ kind: 'headers', status: 200 });
      return new Promise(resolve => { finish = () => resolve({ status: 200 }); });
    };
    const pending = nativeProviderFetch('https://relay.example.test/v1', {}, { timeoutMs: 5, connectTimeoutMs: 5 });
    if (phase === 'idle') await assert.rejects((await pending).text(), /STREAM_IDLE_TIMEOUT/);
    else await assert.rejects(pending, phase === 'missing' ? /missing response headers/ : phase === 'connect' ? /TRANSPORT_TIMEOUT/ : /status/);
    assert.equal(calls.filter(call => call.command === 'http_provider_stream').length, 1);
  }
});
