import { ReadableStream } from 'web-streams-polyfill';

const headerData = new WeakMap();
const immutable = new WeakSet();
function headerName(name) {
  name = String(name);
  if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name)) throw new TypeError('请求头名称无效');
  return name.toLowerCase();
}
function headerValue(value) {
  value = String(value);
  if (/[^\x00-\xff]|[\r\n\0]/.test(value)) throw new TypeError('请求头值无效');
  return value.replace(/^[\t ]+|[\t ]+$/g, '');
}
class Headers {
  constructor(init = undefined) {
    headerData.set(this, new Map());
    if (init == null) return;
    if (typeof init[Symbol.iterator] === 'function') {
      for (const pair of init) {
        const values = [...pair];
        if (values.length !== 2) throw new TypeError('请求头必须是键值对');
        this.append(values[0], values[1]);
      }
    } else if (typeof init === 'object') {
      for (const [key, value] of Object.entries(init)) this.append(key, value);
    } else throw new TypeError('请求头参数无效');
  }
  append(name, value) { this.#write(); name = headerName(name); value = headerValue(value); const map = headerData.get(this); map.set(name, [...(map.get(name) || []), value]); }
  set(name, value) { this.#write(); headerData.get(this).set(headerName(name), [headerValue(value)]); }
  delete(name) { this.#write(); headerData.get(this).delete(headerName(name)); }
  get(name) { return headerData.get(this).get(headerName(name))?.join(', ') ?? null; }
  has(name) { return headerData.get(this).has(headerName(name)); }
  getSetCookie() { return [...(headerData.get(this).get('set-cookie') || [])]; }
  #write() { if (immutable.has(this)) throw new TypeError('网络响应头不可修改'); }
  *entries() { for (const name of [...headerData.get(this).keys()].sort()) { const values = headerData.get(this).get(name); if (!values) continue; if (name === 'set-cookie') { for (const value of values) yield [name, value]; } else yield [name, values.join(', ')]; } }
  *keys() { for (const [name] of this.entries()) yield name; }
  *values() { for (const [, value] of this.entries()) yield value; }
  forEach(callback, thisArg) { for (const [name, value] of this.entries()) callback.call(thisArg, value, name, this); }
  [Symbol.iterator]() { return this.entries(); }
}

const responses = new WeakMap();
function bytes(body) {
  if (body instanceof ArrayBuffer) return new Uint8Array(body.slice(0));
  if (ArrayBuffer.isView(body)) return new Uint8Array(body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength));
  if (typeof body === 'string') return new TextEncoder().encode(body);
  throw new TypeError('暂不支持该响应体类型');
}
class Response {
  constructor(body = null, init = {}) {
    const status = Number(init.status ?? 200);
    if (!Number.isInteger(status) || status < 200 || status > 599) throw new RangeError('响应状态无效');
    if ([204, 205, 304].includes(status) && body != null) throw new TypeError('该状态不允许响应体');
    const headers = new Headers(init.headers);
    if (typeof body === 'string' && !headers.has('content-type')) headers.set('content-type', 'text/plain;charset=UTF-8');
    const statusText = String(init.statusText ?? '');
    if (/[^\x09\x20-\xff]/.test(statusText)) throw new TypeError('响应状态文本无效');
    let stream = body;
    if (body != null && !(body instanceof ReadableStream)) { const data = bytes(body); stream = new ReadableStream({ start(c) { c.enqueue(data); c.close(); } }); }
    responses.set(this, { body: stream, headers, status, statusText, url: '', type: 'default' });
  }
  get body() { return responses.get(this).body; }
  // 固定版本 4.3.0 的流实现维护 disturbed；读取/pipe/迭代/cancel 全走同一语义。
  get bodyUsed() { return this.body ? this.body._disturbed === true : false; }
  get headers() { return responses.get(this).headers; }
  get status() { return responses.get(this).status; }
  get statusText() { return responses.get(this).statusText; }
  get url() { return responses.get(this).url; }
  get type() { return responses.get(this).type; }
  get redirected() { return false; }
  get ok() { return this.status >= 200 && this.status < 300; }
  async arrayBuffer() {
    if (this.bodyUsed || this.body?.locked) throw new TypeError('响应体已被使用或锁定');
    if (!this.body) return new ArrayBuffer(0);
    const reader = this.body.getReader(); const chunks = []; let size = 0;
    try {
      for (;;) { const { value, done } = await reader.read(); if (done) break; if (!(value instanceof Uint8Array)) throw new TypeError('响应体必须是字节流'); size += value.byteLength; if (size > 32 * 1024 * 1024) throw new RangeError('响应体超过 32 MiB'); chunks.push(value); }
    } catch (error) { await reader.cancel(error).catch(() => {}); throw error; }
    finally { reader.releaseLock(); }
    const result = new Uint8Array(size); let offset = 0; for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.byteLength; } return result.buffer;
  }
  async text() { return new TextDecoder().decode(await this.arrayBuffer()); }
  async json() { return JSON.parse(await this.text()); }
  clone() {
    if (this.bodyUsed || this.body?.locked) throw new TypeError('响应体已被使用或锁定');
    const own = responses.get(this); let branch = null;
    if (own.body) { const branches = own.body.tee(); own.body = branches[0]; branch = branches[1]; }
    const result = new Response(branch, own); Object.assign(responses.get(result), { url: own.url, type: own.type });
    if (immutable.has(own.headers)) immutable.add(result.headers);
    return result;
  }
}

async function fetch(input, init = {}) {
  if (typeof input !== 'string') throw new TypeError('原生 fetch 当前要求字符串 URL');
  const signal = init.signal;
  signal?.throwIfAborted();
  const method = String(init.method ?? 'GET').toUpperCase();
  let body = null, bodyBase64 = null;
  if (typeof init.body === 'string') body = init.body;
  else if (init.body instanceof ArrayBuffer) bodyBase64 = __codeghostBodyBase64(new Uint8Array(init.body));
  else if (ArrayBuffer.isView(init.body)) bodyBase64 = __codeghostBodyBase64(new Uint8Array(init.body.buffer, init.body.byteOffset, init.body.byteLength));
  else if (init.body != null) throw new TypeError('暂不支持该请求体类型');
  if (['GET', 'HEAD'].includes(method) && init.body != null) throw new TypeError('GET/HEAD 不允许请求体');
  const headers = new Headers(init.headers);
  if (body != null && !headers.has('content-type')) headers.set('content-type', 'text/plain;charset=UTF-8');
  if (init.redirect && !['manual', 'error', 'follow'].includes(init.redirect)) throw new TypeError('重定向策略无效');
  const id = __codeghostNewFetch();
  return new Promise((resolve, reject) => {
    let controller, wake, settled = false, ended = false;
    const release = () => { const pending = wake; wake = undefined; pending?.(); };
    const cleanup = () => { signal?.removeEventListener('abort', onAbort); release(); };
    const fail = error => { if (ended) return; ended = true; cleanup(); __codeghostAbortFetch(id); controller.error(error); if (!settled) reject(error); };
    const onAbort = () => fail(signal.reason);
    const stream = new ReadableStream({ start(c) { controller = c; }, pull() { release(); }, cancel(reason) { ended = true; cleanup(); __codeghostAbortFetch(id); } }, { highWaterMark: 1 });
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) { onAbort(); return; }
    __codeghostFetchControlled(id, JSON.stringify({ url: input, method, headers: [...headers], body, bodyBase64, insecureHttpOrigin: init.insecureHttpOrigin }), async raw => {
      if (ended) return;
      const event = JSON.parse(raw);
      if (event.kind === 'headers') {
        if ([301, 302, 303, 307, 308].includes(event.status) && init.redirect !== 'manual') throw new TypeError('原生运行时尚不自动跟随重定向');
        const response = new Response(method === 'HEAD' || [204, 205, 304].includes(event.status) ? null : stream, { status: event.status, headers: event.headers });
        Object.assign(responses.get(response), { url: input, type: 'basic' }); immutable.add(response.headers);
        settled = true; resolve(response);
      } else if (event.kind === 'data') {
        controller.enqueue(Uint8Array.from(event.bytes));
        if (controller.desiredSize <= 0) await new Promise(resolve => { wake = resolve; });
      } else if (event.kind === 'done') { ended = true; cleanup(); controller.close(); }
    }).catch(fail);
  });
}
Object.assign(globalThis, { Headers, Response, fetch });
