export function shouldCloseSelectOnScroll(target: EventTarget | null, trigger: Node | null, list: Node | null): boolean {
  if (!trigger || !(target instanceof Node)) {
    return true;
  }
  if (list?.contains(target)) {
    return false;
  }
  return target.contains(trigger);
}
