import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(appRoot, '..');
const gitRoot = process.env.CODEGHOST_PORTABLE_REPOSITORY_ROOT
  ? resolve(process.env.CODEGHOST_PORTABLE_REPOSITORY_ROOT)
  : repoRoot;
let outputPath = resolve(appRoot, 'src/data/versionHistory.generated.ts');
let isolatedOutput = false;
if (process.argv[2] !== undefined) {
  if (process.argv[2] !== '--output' || !process.argv[3] || process.argv[4] !== undefined) {
    throw new Error('usage: generate-version-history.mjs [--output <isolated-candidate-file>]');
  }
  const candidateRepositoryRoot = process.env.CODEGHOST_PORTABLE_REPOSITORY_ROOT
    ? resolve(process.env.CODEGHOST_PORTABLE_REPOSITORY_ROOT)
    : repoRoot;
  const candidatesRoot = realpathSync(resolve(candidateRepositoryRoot, '.dgb-local/frontend-candidates'));
  outputPath = resolve(process.argv[3]);
  const outputParent = realpathSync(dirname(outputPath));
  const outputRelative = relative(candidatesRoot, outputParent);
  if (outputRelative === '..' || outputRelative.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`)
    || isAbsolute(outputRelative)) {
    throw new Error('version metadata output must stay inside the isolated candidate directory');
  }
  isolatedOutput = true;
}

const runGit = args => execFileSync('git', ['-C', gitRoot, ...args], {
  encoding: 'utf8',
  windowsHide: true,
  timeout: 10_000,
  stdio: ['ignore', 'pipe', 'ignore'],
}).trim();

// Public source archives and shallow clones have no private release history.
const policy = JSON.parse(readFileSync(resolve(appRoot, 'version-policy.json'), 'utf8'));
if (policy?.schemaVersion !== 1 || typeof policy.sourceVersion !== 'string'
  || !/^(?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,4})){3}$/.test(policy.sourceVersion)
  || policy.sourceVersion === '0.0.0.0' || policy.sourceVersion.split('.').some(part => Number(part) > 65535)
  || typeof policy.sourceDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(policy.sourceDate)
  || !Number.isFinite(Date.parse(policy.sourceDate)) || new Date(policy.sourceDate).toISOString().slice(0, 10) !== policy.sourceDate
  || typeof policy.sourceTitle !== 'string' || !/\p{Script=Han}/u.test(policy.sourceTitle)) {
  throw new Error('公开版本策略格式无效，请核对四段版本号、日期和中文说明');
}
const history = [{ version: 'v' + policy.sourceVersion, date: policy.sourceDate, commit: 'unknown',
  category: '体验', title: policy.sourceTitle }];

let buildCommit = history[0]?.commit ?? 'unknown';
let buildDate = new Date().toISOString();
let buildDirty = false;
try {
  buildCommit = runGit(['rev-parse', '--short=8', 'HEAD']);
  buildDate = runGit(['show', '-s', '--format=%cI', 'HEAD']) || buildDate;
  buildDirty = Boolean(runGit(['status', '--porcelain', '--untracked-files=no', '--', '.', ':(exclude)release/CodeGhost.exe']));
} catch {
  // Source archives may not contain .git. The generated history fallback remains usable.
}

history[0].commit = buildCommit;
const payload = `// 此文件由 scripts/generate-version-history.mjs 在构建前生成，请勿手工修改。\n`
  + `export interface VersionHistoryEntry { version: string; date: string; commit: string; category: string; title: string }\n`
  + `export const VERSION_HISTORY: VersionHistoryEntry[] = ${JSON.stringify(history, null, 2)};\n`
  + `export const CURRENT_VERSION = VERSION_HISTORY[0]?.version ?? 'v0.0.0.1';\n`
  + `export const RELEASE_COMMIT = ${JSON.stringify(history[0]?.commit ?? 'unknown')};\n`
  + `export const BUILD_COMMIT = ${JSON.stringify(buildCommit)};\n`
  + `export const BUILD_DATE = ${JSON.stringify(buildDate)};\n`
  + `export const BUILD_DIRTY = ${JSON.stringify(buildDirty)};\n`;

mkdirSync(dirname(outputPath), { recursive: true });
writeFileSync(outputPath, payload, isolatedOutput ? { encoding: 'utf8', flag: 'wx' } : 'utf8');
console.log(`CodeGhost version metadata: ${history[0].version} (${history.length} product updates)`);
