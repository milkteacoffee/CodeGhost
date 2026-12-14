import { realpath, writeFile } from 'node:fs/promises';
import { relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { scanDirectory } from './portable-security.mjs';
import { assertProtectedAssets } from './protected-assets.mjs';

export async function verifyPortableBuildEnvironment(environment = process.env, appRoot = resolve('.')) {
  if (environment.CODEGHOST_PORTABLE_BUILD_CONTEXT !== '1') return { ok: false, reason: 'missing build authorization marker' };
  if (!environment.CODEGHOST_PORTABLE_FRONTEND_DIST) return { ok: false, reason: 'missing isolated frontend candidate' };
  const root = await realpath(appRoot);
  const repositoryRoot = environment.CODEGHOST_PORTABLE_REPOSITORY_ROOT
    ? await realpath(environment.CODEGHOST_PORTABLE_REPOSITORY_ROOT)
    : resolve(root, '..');
  const expectedCandidates = resolve(repositoryRoot, '.dgb-local', 'frontend-candidates');
  let candidates;
  try {
    candidates = await realpath(expectedCandidates);
  } catch {
    return { ok: false, reason: 'frontend candidates directory is unavailable' };
  }
  if (process.platform === 'win32'
    ? candidates.toLowerCase() !== expectedCandidates.toLowerCase()
    : candidates !== expectedCandidates) {
    return { ok: false, reason: 'frontend candidates directory resolves through a symbolic link' };
  }
  const frontend = await realpath(environment.CODEGHOST_PORTABLE_FRONTEND_DIST);
  const relativeFrontend = relative(candidates, frontend);
  if (relativeFrontend.startsWith(`..${sep}`) || relativeFrontend === '..' || relativeFrontend === '' || relativeFrontend.startsWith(sep)) {
    return { ok: false, reason: 'frontend candidate is outside the isolated candidate directory' };
  }
  if (relativeFrontend.split(sep).at(-1) !== 'frontend') return { ok: false, reason: 'frontend candidate path is invalid' };
  try { await assertProtectedAssets(frontend); }
  catch { return { ok: false, reason: 'frontend candidate source protection check failed' }; }
  const findings = await scanDirectory(frontend);
  if (findings.length) return { ok: false, reason: 'frontend candidate credential scan failed', findings };
  const markerPath = resolve(frontend, '..', 'portable-build-verified');
  await writeFile(markerPath, 'verified', { flag: 'wx' });
  return { ok: true };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  verifyPortableBuildEnvironment().then(result => {
    if (result.ok) {
      process.stdout.write('isolated frontend security check passed\n');
      return;
    }
    for (const finding of result.findings ?? []) process.stderr.write(`SECURITY_SCAN_BLOCKED ${finding.path}:${finding.line} category=${finding.category}\n`);
    process.stderr.write(`portable release build blocked: ${result.reason}\n`);
    process.exitCode = 1;
  }).catch(() => {
    process.stderr.write('portable release build blocked: candidate verification failed\n');
    process.exitCode = 1;
  });
}
