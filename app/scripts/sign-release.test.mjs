// 先在 app 内运行 cargo build --locked --manifest-path portable-launcher/Cargo.toml --examples
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, verify } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const binary = name => resolve('portable-launcher/target/debug/examples', name + (process.platform === 'win32' ? '.exe' : ''));
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const exe = binary('update-fixture');
const version = 'v0.0.6.3';
const commit = 'c'.repeat(40);
const expiry = String(Math.floor(Date.now() / 1000) + 600);
const sign = (args, input) => spawnSync(binary('sign-release'), args, { input, encoding: 'utf8', windowsHide: true });
const args = [exe, version, commit, 'fixture', expiry];
const key = privateKey.export({ type: 'pkcs8', format: 'der' });
const proc = sign(args, key);
assert.equal(proc.status, 0, proc.stderr);
const release = JSON.parse(proc.stdout);
const proof = release.manifest_signature;
assert.equal(release.sha256, createHash('sha256').update(readFileSync(exe)).digest('hex'));
const message = Buffer.from(['codeghost-update-ed25519-v1', 'codeghost', 'preview', 'portable-exe', 'published',
  'unsigned-pe', 'windows-x86_64', 'https://modelghost.cn/downloads/CodeGhost.exe', version, release.sha256,
  commit, 'fixture', proof.issued_at, expiry, ''].join('\n'));
assert.ok(verify(null, message, publicKey, Buffer.from(proof.signature, 'hex')));
for (const invalid of [sign(args, Buffer.from('invalid')), sign([...args.slice(0, 4), '1'], key),
  sign([exe, version, commit.slice(0, 8), 'fixture', expiry], key)]) {
  assert.notEqual(invalid.status, 0);
  assert.equal(invalid.stdout, '');
}
console.log('离线签发与 Node Ed25519 独立验签通过');
