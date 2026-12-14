import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, readFile, readdir, realpath } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { mapBuildFiles } from './portable-build-work.mjs';

const sourceDirectories = ['src', 'src-tauri', 'scripts', 'skills', 'public', 'portable-launcher', 'installer'];
const sourceFiles = [
  'index.html', 'vite.config.ts', 'tsconfig.json', 'tsconfig.app.json', 'tsconfig.node.json',
  'package.json', 'package-lock.json', 'version-policy.json', 'package-portable.ps1', 'package-single-file.ps1', 'publish-portable.ps1',
];
const repositoryFiles = ['rust-toolchain', 'rust-toolchain.toml', '.cargo/config', '.cargo/config.toml'];
const ignoredDirectories = new Set([
  '.cargo', '.dgb-local', '.git', '.idea', '.vscode', 'WixTools', 'dist', 'dist-ssr', 'gen', 'node_modules', 'target',
]);
const ignoredFileNames = new Set(['.npmrc']);
const sensitiveFileName = /^(?:\.env(?:\..*)?|credentials?\.(?:json|ya?ml|toml|txt)|secrets?\.(?:json|ya?ml|toml)|[^/]+\.(?:pem|p12|pfx|key))$/i;

function runGit(repositoryRoot, args) {
  return execFileSync('git', ['-C', resolve(repositoryRoot), ...args], {
    encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], timeout: 10000,
  }).trim();
}

export function verifyPortableBuildConfiguration(
  appRoot,
  repositoryRoot = resolve(appRoot, '..'),
  userHome = process.env.USERPROFILE ?? process.env.HOME,
) {
  const root = resolve(appRoot);
  const repository = resolve(repositoryRoot);
  const home = userHome ? resolve(userHome) : undefined;
  const npmConfig = [resolve(root, '.npmrc'), resolve(repository, '.npmrc')].find(existsSync);
  if (npmConfig) throw new Error('portable build refuses project-local npm configuration');
  for (const configRoot of [root, resolve(root, 'src-tauri'), resolve(root, 'portable-launcher')]) {
    for (const name of ['config', 'config.toml']) {
      if (existsSync(resolve(configRoot, '.cargo', name))) {
        throw new Error('portable build refuses project-local Cargo configuration');
      }
    }
  }
  let directory = repository;
  while (true) {
    for (const name of ['config', 'config.toml']) {
      if (existsSync(resolve(directory, '.cargo', name))) {
        throw new Error('portable build refuses ambient Cargo configuration');
      }
    }
    const parent = resolve(directory, '..');
    if (parent === directory || directory === home) break;
    directory = parent;
  }
  return true;
}

async function collectBuildFiles(appRoot) {
  const root = resolve(appRoot);
  const files = [];
  const visit = async relativeDirectory => {
    const absoluteDirectory = join(root, relativeDirectory);
    for (const entry of await readdir(absoluteDirectory, { withFileTypes: true })) {
      if (ignoredDirectories.has(entry.name) || entry.name.startsWith('.env')) continue;
      if (sensitiveFileName.test(entry.name) || ignoredFileNames.has(entry.name)) continue;
      const relativePath = join(relativeDirectory, entry.name).split(sep).join('/');
      if (relativePath === 'src/data/versionHistory.generated.ts') continue;
      if (relativePath.startsWith('src-tauri/icons/') && relativePath !== 'src-tauri/icons/icon.svg') continue;
      const absolute = join(root, relativePath);
      const info = await lstat(absolute);
      if (info.isSymbolicLink()) throw new Error('portable build input contains a symbolic link');
      if (info.isDirectory()) await visit(relativePath);
      else if (info.isFile()) files.push({ relativePath, absolute });
    }
  };
  for (const directory of sourceDirectories) {
    try {
      const info = await lstat(join(root, directory));
      if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('portable build source directory is invalid');
      await visit(directory);
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
  }
  for (const relativePath of sourceFiles) {
    const absolute = join(root, relativePath);
    try {
      const info = await lstat(absolute);
      if (info.isSymbolicLink()) throw new Error('portable build input contains a symbolic link');
      if (info.isFile()) files.push({ relativePath, absolute });
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
  }
  const repositoryRoot = resolve(root, '..');
  for (const relativePath of repositoryFiles) {
    const absolute = resolve(repositoryRoot, relativePath);
    try {
      const info = await lstat(absolute);
      if (info.isSymbolicLink()) throw new Error('portable build input contains a symbolic link');
      if (info.isFile()) files.push({ relativePath: `repository/${relativePath.replaceAll('\\', '/')}`, absolute });
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
  }
  files.sort((left, right) => left.relativePath.localeCompare(right.relativePath));
  return files;
}

async function hashFiles(files) {
  const hash = createHash('sha256');
  for (const file of files) {
    hash.update(file.relativePath.split(sep).join('/'));
    hash.update('\0');
    hash.update(await readFile(file.absolute));
    hash.update('\0');
  }
  return { sha256: hash.digest('hex').toUpperCase(), files: files.length };
}

export async function getPortableBuildSourceState(repositoryRoot, appRoot) {
  const [commit, source] = await Promise.all([
    Promise.resolve(runGit(repositoryRoot, ['rev-parse', 'HEAD'])),
    hashFiles(await collectBuildFiles(appRoot)),
  ]);
  return { commit, ...source };
}

export async function createPortableBuildCandidate(repositoryRoot) {
  const root = await realpath(repositoryRoot);
  const candidates = resolve(root, '.dgb-local', 'frontend-candidates');
  await mkdir(candidates, { recursive: true });
  const actualCandidates = await realpath(candidates);
  if (process.platform === 'win32'
    ? actualCandidates.toLowerCase() !== candidates.toLowerCase()
    : actualCandidates !== candidates) {
    throw new Error('candidate root resolves through a symbolic link');
  }
  const directory = await mkdtemp(join(actualCandidates, 'build-'));
  return { directory, sourceDirectory: join(directory, 'source') };
}

export async function createPortableBuildSnapshot(appRoot, sourceDirectory) {
  const sourceRoot = resolve(sourceDirectory);
  if (existsSync(sourceRoot)) throw new Error('portable source snapshot already exists');
  const files = await collectBuildFiles(appRoot);
  const before = await hashFiles(files);
  await mkdir(sourceRoot);
  await mkdir(join(sourceRoot, 'app'));
  await mapBuildFiles(files, async file => {
    const destination = file.relativePath.startsWith('repository/')
      ? join(sourceRoot, file.relativePath.slice('repository/'.length))
      : join(sourceRoot, 'app', file.relativePath);
    await mkdir(dirname(destination), { recursive: true });
    await copyFile(file.absolute, destination);
  });
  const copiedFiles = files.map(file => ({
    ...file,
    absolute: file.relativePath.startsWith('repository/')
      ? join(sourceRoot, file.relativePath.slice('repository/'.length))
      : join(sourceRoot, 'app', file.relativePath),
  }));
  const copied = await hashFiles(copiedFiles);
  const after = await hashFiles(await collectBuildFiles(appRoot));
  if (before.sha256 !== copied.sha256 || before.sha256 !== after.sha256 || before.files !== after.files) {
    throw new Error('portable build source changed while the isolated snapshot was prepared');
  }
  return copied;
}

export async function verifyPortableBuildSnapshot(repositoryRoot, appRoot, snapshotAppRoot, expectedCommit, expectedHash, expectedFiles) {
  const actualCommit = runGit(repositoryRoot, ['rev-parse', 'HEAD']);
  const [source, snapshot] = await Promise.all([
    hashFiles(await collectBuildFiles(appRoot)),
    hashFiles(await collectBuildFiles(snapshotAppRoot)),
  ]);
  return actualCommit === expectedCommit
    && source.sha256 === expectedHash && source.files === expectedFiles
    && snapshot.sha256 === expectedHash && snapshot.files === expectedFiles;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [command, ...args] = process.argv.slice(2);
  try {
    if (command === 'state' && args.length === 2) {
      process.stdout.write(`${JSON.stringify(await getPortableBuildSourceState(args[0], args[1]))}\n`);
    } else if (command === 'candidate' && args.length === 1) {
      process.stdout.write(`${JSON.stringify(await createPortableBuildCandidate(args[0]))}\n`);
    } else if (command === 'snapshot' && args.length === 2) {
      process.stdout.write(`${JSON.stringify(await createPortableBuildSnapshot(args[0], args[1]))}\n`);
    } else if (command === 'verify' && args.length === 6) {
      const ok = await verifyPortableBuildSnapshot(args[0], args[1], args[2], args[3], args[4], Number(args[5]));
      process.stdout.write(`${JSON.stringify({ ok })}\n`);
      if (!ok) process.exitCode = 1;
    } else if (command === 'config-check' && args.length >= 1 && args.length <= 2) {
      verifyPortableBuildConfiguration(args[0], args[1] ?? resolve(args[0], '..'));
      process.stdout.write('{"ok":true}\n');
    } else {
      throw new Error('unsupported portable build source operation');
    }
  } catch (error) {
    process.stderr.write(`portable build source verification failed: ${error?.message ?? 'unknown error'}\n`);
    process.exitCode = 1;
  }
}
