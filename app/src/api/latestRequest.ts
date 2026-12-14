/** 每个独立数据源使用一个门闩：仅最后发起的请求能提交结果或结束 loading。 */
export function createLatestRequestGate() {
  let revision = 0;
  return {
    begin(): () => boolean {
      const current = ++revision;
      return () => current === revision;
    },
    invalidate(): void { revision += 1; },
  };
}
