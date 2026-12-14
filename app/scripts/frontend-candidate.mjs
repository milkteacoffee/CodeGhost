import { lstat, mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export async function createFrontendCandidate(repositoryRoot, candidateRoot = repositoryRoot, candidateDirectory) {
  const root = await realpath(repositoryRoot);
  const outputRoot = await realpath(candidateRoot);
  const candidates = join(outputRoot, '.dgb-local', 'frontend-candidates');
  await mkdir(candidates, { recursive: true });
  const actualCandidates = await realpath(candidates);
  if (process.platform === 'win32'
    ? actualCandidates.toLowerCase() !== resolve(candidates).toLowerCase()
    : actualCandidates !== resolve(candidates)) {
    throw new Error('frontend candidates directory must not resolve through a symbolic link');
  }

  let directory;
  if (candidateDirectory) {
    directory = resolve(candidateDirectory);
    const relativeDirectory = relative(actualCandidates, directory);
    if (relativeDirectory === '..' || relativeDirectory.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`)
      || !relativeDirectory || relativeDirectory.startsWith(process.platform === 'win32' ? '\\' : '/')) {
      throw new Error('candidate directory must stay inside the isolated candidates root');
    }
    const actualDirectory = await realpath(directory);
    if (process.platform === 'win32'
      ? actualDirectory.toLowerCase() !== directory.toLowerCase()
      : actualDirectory !== directory) {
      throw new Error('candidate directory must not resolve through a symbolic link');
    }
    const source = await lstat(join(directory, 'source'));
    if (!source.isDirectory() || source.isSymbolicLink()) throw new Error('candidate source must be a regular isolated snapshot directory');
    const icons = await lstat(join(directory, 'icons'));
    if (!icons.isDirectory() || icons.isSymbolicLink()) throw new Error('candidate icons must be a regular directory');
  } else {
    directory = await mkdtemp(join(actualCandidates, 'build-'));
  }

  const frontendDist = join(directory, 'frontend');
  const packageRoot = join(directory, 'package');
  const cargoTargetDir = join(directory, 'cargo-target');
  const iconDirectory = join(directory, 'icons');
  const config = join(directory, 'tauri.config.json');
  const tauriRoot = join(root, 'app', 'src-tauri');
  const embeddedDirectory = relative(tauriRoot, frontendDist).replaceAll('\\', '/');
  const iconPaths = ['icon.png', 'icon.ico'].map(name => relative(tauriRoot, join(iconDirectory, name)).replaceAll('\\', '/'));
  await writeFile(config, JSON.stringify({
    identifier: 'com.codeghost.app',
    build: { frontendDist: embeddedDirectory },
    bundle: { icon: iconPaths },
  }, null, 2), { flag: 'wx' });
  return { directory, frontendDist, config, packageRoot, cargoTargetDir, iconDirectory, appRoot: root };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (!process.argv[2]) throw new Error('必须指定已校验的仓库目录');
  console.log(JSON.stringify(await createFrontendCandidate(process.argv[2], process.argv[3] ?? process.argv[2], process.argv[4])));
}
