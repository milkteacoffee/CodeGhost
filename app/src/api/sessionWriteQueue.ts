export function createSessionWriteQueue<T>(write: (value: T) => void, onFailure: (error: unknown) => void, delayMs = 160) {
  let latest: { value: T } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    const snapshot = latest;
    if (!snapshot) return;
    try { write(snapshot.value); if (latest === snapshot) latest = undefined; }
    catch (error) { onFailure(error); throw error; }
  };
  return { flush,
    enqueue(value: T) {
      latest = { value };
      if (timer !== undefined) return;
      timer = setTimeout(() => { try { flush(); } catch { return; } }, delayMs);
    },
    writeNow(value: T) { latest = { value }; flush(); },
  };
}
