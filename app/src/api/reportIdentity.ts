/** 每份报告独立编号；不导出反查表，避免自定义名称携带地址或凭据。 */
export function reportIdentity() {
  const identities = new Map<string, number>();
  return (identity: string): number => {
    if (!identities.has(identity)) identities.set(identity, identities.size + 1);
    return identities.get(identity)!;
  };
}
