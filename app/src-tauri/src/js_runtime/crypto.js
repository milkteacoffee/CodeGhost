(function createCrypto(randomBytes, sha256) {
  'use strict';
  const integerViews = new Set([
    'Int8Array', 'Uint8Array', 'Uint8ClampedArray',
    'Int16Array', 'Uint16Array', 'Int32Array',
    'Uint32Array', 'BigInt64Array', 'BigUint64Array',
  ]);
  const typedArrayName = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag).get;
  function namedError(name, message) {
    const error = new Error(message);
    error.name = name;
    return error;
  }
  function getRandomValues(view) {
    if (!ArrayBuffer.isView(view) || !integerViews.has(typedArrayName.call(view))) {
      throw namedError('TypeMismatchError', '安全随机数只接受整数 TypedArray');
    }
    if (view.byteLength > 65536) throw namedError('QuotaExceededError', '随机数请求超过 65536 字节');
    new Uint8Array(view.buffer, view.byteOffset, view.byteLength).set(randomBytes(view.byteLength));
    return view;
  }
  function randomUUID() {
    const bytes = getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
  }
  async function digest(algorithm, data) {
    const name = typeof algorithm === 'string' ? algorithm : algorithm?.name;
    if (typeof name !== 'string') throw new TypeError('摘要算法必须提供名称');
    if (name.toUpperCase() !== 'SHA-256') throw namedError('NotSupportedError', '当前仅支持 SHA-256');
    let bytes;
    if (ArrayBuffer.isView(data)) bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    else if (data instanceof ArrayBuffer) bytes = new Uint8Array(data);
    else throw new TypeError('摘要输入必须是 BufferSource');
    return sha256(bytes).buffer;
  }
  return Object.freeze({ getRandomValues, randomUUID, subtle: Object.freeze({ digest }) });
})
