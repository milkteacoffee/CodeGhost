((wait, cancel, report) => {
  const active = new Map();
  let next = 0;
  function clear(id) {
    id = Number(id) >>> 0;
    active.delete(id);
    cancel(id);
  }
  function schedule(callback, delay, repeat, args) {
    if (typeof callback !== 'function') throw new TypeError('原生定时器只接受函数，不执行字符串代码');
    delay = Math.max(0, Number(delay) | 0);
    do { next = (next + 1) >>> 0; } while (next === 0 || active.has(next));
    const id = next;
    const timer = { callback, args };
    active.set(id, timer);
    function arm() {
      let pending;
      try { pending = wait(id, delay); }
      catch (error) { active.delete(id); throw error; }
      pending.then(fired => {
        if (!fired || active.get(id) !== timer) return;
        if (!repeat) active.delete(id);
        try {
          const result = callback(...args);
          if (result && typeof result.then === 'function') Promise.resolve(result).catch(fail);
        } catch (error) { fail(error); }
        if (repeat && active.get(id) === timer) arm();
      }).catch(fail);
    }
    function fail(error) { clear(id); report(`${String(error)}\n${error?.stack || ''}`); }
    arm();
    return id;
  }
  Object.assign(globalThis, {
    setTimeout: (callback, delay = 0, ...args) => schedule(callback, delay, false, args),
    setInterval: (callback, delay = 0, ...args) => schedule(callback, delay, true, args),
    clearTimeout: clear,
    clearInterval: clear,
  });
})
