// 兼容共享核心的同步缓存接口。权威数据由 persistentKv hydrate/flush 经 Rust 落盘。
class Storage {
  #values = new Map();
  #key(key) {
    key = String(key);
    if (!key.startsWith('codeghost.') || key.startsWith('codeghost.key.')) throw new Error('敏感凭据只能保存到系统凭据库');
    return key;
  }
  get length() { return this.#values.size; }
  key(index) { return [...this.#values.keys()][Number(index) >>> 0] ?? null; }
  getItem(key) { return this.#values.get(this.#key(key)) ?? null; }
  setItem(key, value) { this.#values.set(this.#key(key), String(value)); }
  removeItem(key) { this.#values.delete(this.#key(key)); }
  clear() { this.#values.clear(); }
}
class CustomEvent extends Event {
  #detail;
  constructor(type, init = {}) { super(type, init); this.#detail = init.detail ?? null; }
  get detail() { return this.#detail; }
}
const events = new EventTarget();
Object.assign(globalThis, {
  window: globalThis,
  Storage,
  localStorage: new Storage(),
  CustomEvent,
  addEventListener: events.addEventListener.bind(events),
  removeEventListener: events.removeEventListener.bind(events),
  dispatchEvent: events.dispatchEvent.bind(events),
  __CODEGHOST_HEADLESS__: true,
  __CODEGHOST_NATIVE_RUNTIME__: true,
  __TAURI__: { core: { invoke: (command, args) => globalThis.invoke(command, args) } },
  __TAURI_INTERNALS__: { invoke: (command, args) => globalThis.invoke(command, args) },
});
const diagnostics = [];
const record = (level, args) => {
  diagnostics.push({ level, message: args.map(value => String(value)).join(' ').slice(0, 2048) });
  if (diagnostics.length > 100) diagnostics.shift();
};
Object.assign(globalThis, {
  console: Object.fromEntries(['log', 'info', 'warn', 'error', 'debug'].map(level => [level, (...args) => record(level, args)])),
  __codeghostTakeDiagnostics: () => diagnostics.splice(0),
});
