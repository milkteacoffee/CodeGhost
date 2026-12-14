import { createContext, useState, type ReactNode } from 'react';

export const DialogReturnFocus = createContext<HTMLElement | null>(null);

/** 在异步加载前捕获入口，替换加载界面时不改变关闭后的返回位置。 */
export function DialogReturnFocusProvider({ children }: { children: ReactNode }) {
  const [origin] = useState(() => document.activeElement instanceof HTMLElement ? document.activeElement : null);
  return <DialogReturnFocus.Provider value={origin}>{children}</DialogReturnFocus.Provider>;
}
