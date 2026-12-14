const REQUIRED_CAPABILITIES = ['inspect', 'configuration', 'history', 'model-route'];

/** 仅携带实际核心公开身份，不把构建路径、配置或凭据放进启动器。 */
export function portableRuntimeIdentity(value) {
  if (!value || value.productId !== 'cn.modelghost.codeghost' || value.engine !== 'CodeGhost'
    || value.protocolVersion !== 1 || !/^\d+\.\d+\.\d+\.\d+$/.test(value.version ?? '')
    || !Array.isArray(value.capabilities) || value.capabilities.length > 64
    || value.capabilities.some(item => typeof item !== 'string' || !/^[a-z][a-z-]{0,63}$/.test(item))
    || !REQUIRED_CAPABILITIES.every(item => value.capabilities.includes(item))
    || value.networkRequests !== 0 || !Number.isSafeInteger(value.maxRunSeconds)
    || value.maxRunSeconds < 1 || value.maxRunSeconds > 86400) throw new Error('portable CLI identity is invalid');
  return { productId: value.productId, engine: value.engine, version: value.version,
    protocolVersion: value.protocolVersion, capabilities: [...new Set(value.capabilities)],
    maxRunSeconds: value.maxRunSeconds, networkRequests: 0 };
}
