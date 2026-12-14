import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const binary = resolve(process.argv[2] || 'release/CodeGhost.exe');
const legacyBinary = process.argv[3] ? resolve(process.argv[3]) : undefined;
const evidence = resolve('.dgb-local/provider-isolation-20261028');
await mkdir(evidence, { recursive: true });
const fixture = await mkdtemp(join(evidence, '独立主机 '));
const legacyRoot = join(fixture, 'com.codeghost.dev', 'persistent-kv');
const releaseRoot = join(fixture, 'com.codeghost.app', 'persistent-kv');
await mkdir(legacyRoot, { recursive: true });
const legacyPrefs = JSON.stringify({ providerId: 'fixture-unconfigured', model: 'fixture-model' });
const prefsFile = join(legacyRoot, 'codeghost__prefs__v1.json');
await writeFile(prefsFile, legacyPrefs);
await writeFile(join(legacyRoot, 'codeghost__provider-config__v1.json'), JSON.stringify({ providers: {
  'oneapi-fixture-isolation': { displayName: 'DO_NOT_IMPORT_FIXTURE', baseUrl: 'http://127.0.0.1:9/v1', enabled: true, models: ['fixture-model'] },
} }));
const environment = { ...process.env };
for (const name of Object.keys(environment)) {
  if (/API.?KEY|TOKEN|SECRET|PASSWORD|AUTH|CREDENTIAL|^CODEGHOST_|^TAURI_|^WEBVIEW2_/i.test(name)) delete environment[name];
}
Object.assign(environment, { LOCALAPPDATA: fixture, APPDATA: join(fixture, 'roaming'), HOME: fixture,
  USERPROFILE: fixture, PATH: '', CODEGHOST_NODE: join(fixture, 'no-node.exe') });
const run = (executable, args, code = 0) => {
  const result = spawnSync(executable, args, { env: environment, encoding: 'utf8', windowsHide: true,
    timeout: 45000, maxBuffer: 1048576, cwd: fixture });
  assert.equal(result.status, code, result.stderr || result.stdout);
  return JSON.parse(result.stdout.trim());
};
const checks = [];
if (legacyBinary) {
  const previous = run(legacyBinary, ['config', 'get', 'providerId']);
  assert.ok(JSON.stringify(previous).includes('fixture-unconfigured'));
  checks.push('previous executable demonstrably reads development profile');
}
const first = run(binary, ['provider', 'list']);
assert.deepEqual(first.providers, []);
checks.push('first launch reports zero configured providers, with no inherited credentials');
const unset = run(binary, ['config', 'get', 'providerId'], 3);
assert.equal(unset.success, false);
checks.push('release does not load legacy development provider preference');
assert.equal(await readFile(prefsFile, 'utf8'), legacyPrefs);
const save = run(binary, ['config', 'set', 'providerId', 'fixture-release-own']);
assert.equal(save.success, true);
assert.ok(JSON.stringify(run(binary, ['config', 'get', 'providerId'])).includes('fixture-release-own'));
checks.push('release-owned preferences survive a separate process restart');
assert.ok((await readdir(releaseRoot)).includes('codeghost__prefs__v1.json'));
assert.equal(await readFile(prefsFile, 'utf8'), legacyPrefs);
checks.push('development profile remains byte-for-byte unchanged');
const result = { status: 'passed', binary, sha256: createHash('sha256').update(await readFile(binary)).digest('hex'),
  fixture, checks, scope: 'actual EXE; isolated synthetic profiles; empty PATH; no model requests; no GUI claim' };
await writeFile(join(evidence, 'provider-isolation-verification.json'), JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));
