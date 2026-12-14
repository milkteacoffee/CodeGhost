/** 仅允许原栈顶弹窗向关闭时的目标层恢复焦点，不能抢占后来打开的弹窗。 */
export function canRestoreDialogFocus(wasTop: boolean, expectedTop: symbol | undefined, currentTop: symbol | undefined, connected: boolean): boolean {
  return wasTop && connected && expectedTop === currentTop;
}
