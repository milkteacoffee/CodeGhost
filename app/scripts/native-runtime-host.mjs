// 与浏览器相同的流语义，避免另造一个只能通过窄测试的 reader。
import { ReadableStream, WritableStream, TransformStream, ByteLengthQueuingStrategy, CountQueuingStrategy } from 'web-streams-polyfill';
import './native-abort.mjs';
import './native-fetch.mjs';
import './native-environment.mjs';
import { serialize, deserialize } from '@ungap/structured-clone';
import URL from 'core-js-pure/features/url/index.js';
import URLSearchParams from 'core-js-pure/features/url-search-params/index.js';
Object.assign(globalThis, { URL, URLSearchParams });
Object.assign(globalThis, { ReadableStream, WritableStream, TransformStream, ByteLengthQueuingStrategy, CountQueuingStrategy });
globalThis.structuredClone = (value, options = {}) => {
  // 该宿主尚不支持转移所有权，不能像依赖默认行为那样悄悄忽略 transfer。
  if (options?.transfer != null && [...options.transfer].length) throw new DOMException('原生宿主尚不支持可转移对象', 'NotSupportedError');
  try { return deserialize(serialize(value)); }
  catch (error) {
    if (error instanceof TypeError && error.message.startsWith('unable to serialize')) throw new DOMException(error.message, 'DataCloneError');
    throw error;
  }
};
