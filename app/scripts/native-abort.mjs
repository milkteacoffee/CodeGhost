import { Event, EventTarget, defineEventAttribute, setErrorHandler } from 'event-target-shim';

// 事件监听器异常交由宿主定时器错误通道处理，不吞掉，也不阻断其他监听器。
setErrorHandler(error => setTimeout(() => { throw error; }, 0));
const codes = ['IndexSizeError', null, 'HierarchyRequestError', 'WrongDocumentError', 'InvalidCharacterError', null, 'NoModificationAllowedError', 'NotFoundError', 'NotSupportedError', 'InUseAttributeError', 'InvalidStateError', 'SyntaxError', 'InvalidModificationError', 'NamespaceError', 'InvalidAccessError', null, 'TypeMismatchError', 'SecurityError', 'NetworkError', 'AbortError', 'URLMismatchError', 'QuotaExceededError', 'TimeoutError', 'InvalidNodeTypeError', 'DataCloneError'];
class DOMException extends Error {
  constructor(message = '', name = 'Error') { super(String(message)); this.name = String(name); }
  get code() { return Math.max(0, codes.indexOf(this.name) + 1); }
}
const states = new WeakMap();
const token = {};
function state(signal) {
  const result = states.get(signal);
  if (!result) throw new TypeError('不是原生 AbortSignal');
  return result;
}
function abort(signal, reason = new DOMException('操作已取消', 'AbortError')) {
  if (state(signal).aborted) return;
  const pending = [];
  function mark(current) {
    const value = state(current);
    if (value.aborted) return;
    value.aborted = true; value.reason = reason; pending.push(current);
    for (const dependent of value.dependents) mark(dependent);
  }
  mark(signal);
  for (const current of pending) {
    const value = state(current);
    for (const cleanup of value.cleanup) cleanup();
    value.cleanup.length = 0;
    value.dependents.clear();
  }
  for (const current of pending) current.dispatchEvent(new Event('abort'));
}
class AbortSignal extends EventTarget {
  constructor(key) {
    if (key !== token) throw new TypeError('AbortSignal 不能直接构造');
    super(); states.set(this, { aborted: false, reason: undefined, dependents: new Set(), cleanup: [] });
  }
  get aborted() { return state(this).aborted; }
  get reason() { return state(this).reason; }
  throwIfAborted() { if (this.aborted) throw this.reason; }
  static abort(reason) { const signal = new AbortSignal(token); abort(signal, reason); return signal; }
  static timeout(milliseconds) {
    if (typeof milliseconds !== 'number' || !Number.isSafeInteger(milliseconds) || milliseconds < 0 || milliseconds > 2147483647) {
      throw new RangeError('超时必须是 0 至 2147483647 毫秒的整数');
    }
    const signal = new AbortSignal(token);
    const timer = setTimeout(() => abort(signal, new DOMException('操作超时', 'TimeoutError')), milliseconds);
    state(signal).cleanup.push(() => clearTimeout(timer));
    return signal;
  }
  static any(signals) {
    const sources = [...signals];
    sources.forEach(state);
    const signal = new AbortSignal(token);
    const existing = sources.find(source => source.aborted);
    if (existing) { abort(signal, existing.reason); return signal; }
    for (const source of new Set(sources)) {
      state(source).dependents.add(signal);
      state(signal).cleanup.push(() => state(source).dependents.delete(signal));
    }
    return signal;
  }
}
defineEventAttribute(AbortSignal.prototype, 'abort');
const controllers = new WeakMap();
class AbortController {
  constructor() { controllers.set(this, new AbortSignal(token)); }
  get signal() {
    const signal = controllers.get(this);
    if (!signal) throw new TypeError('不是原生 AbortController');
    return signal;
  }
  abort(reason) { abort(this.signal, reason); }
}
Object.assign(globalThis, { Event, EventTarget, DOMException, AbortController, AbortSignal });
