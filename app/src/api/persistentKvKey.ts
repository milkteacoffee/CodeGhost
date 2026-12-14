import { verificationDigest } from './verificationIdentity';

/** 与原生 KV 的 160 字节 ASCII 键合同一致；短键保持已有迁移布局。 */
export function persistentMigrationMarker(key: string): string {
  const legacy = 'codeghost.kv-migrated.' + key.slice('codeghost.'.length);
  return legacy.length <= 160 ? legacy : 'codeghost.kv-migrated-sha256.' + verificationDigest(key);
}

export function isPersistentMigrationMarker(key: string): boolean {
  return key.startsWith('codeghost.kv-migrated.') || key.startsWith('codeghost.kv-migrated-sha256.');
}
