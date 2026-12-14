import { copyFile, lstat, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const moduleExtensions = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.json'];
const sourceExtensions = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.json', '.jsonc', '.html', '.css', '.svg', '.xml', '.manifest', '.rs', '.toml', '.yaml', '.yml', '.md', '.txt', '.lock', '.ps1']);
const secretPathPattern = /(^|\/)(?:\.env(?:\..*)?|credentials?\.(?:json|ya?ml|toml|txt)|secrets?\.(?:json|ya?ml|toml)|[^/]+\.(?:pem|p12|pfx|key))$/i;
const disallowedRuntimePattern = /(^|\/)(?:__tests__|tests?|fixtures?|__fixtures__|memory-eval)(\/|$)|(?:^|[.-])(?:test|spec)\.[^.]+$/i;

const secretPatterns = [
  ['provider-key', /\bsk-(?:proj-|ant-api\d+-)?[A-Za-z0-9_-]{32,}\b/gi],
  ['google-api-key', /\bAIza[0-9A-Za-z_-]{30,}\b/g],
  ['huggingface-token', /\bhf_[A-Za-z0-9]{32,}\b/g],
  ['github-token', /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{50,})\b/g],
  ['slack-token', /\bxox[baprs]-[A-Za-z0-9-]{24,}\b/g],
  ['aws-access-key-id', /\bAKIA[A-Z0-9]{16}\b/g],
  ['private-key', /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g],
  ['authorization-value', /\bauthorization\s*[:=]\s*(?:basic|bearer)\s+[A-Za-z0-9._~+/-]{24,}={0,2}/gi],
];
const assignmentPattern = /\b(?:api[_-]?key|access[_-]?token|client[_-]?secret|secret[_-]?key|password|token)\b\s*["']?\s*[:=]\s*(?:"([^"\r\n]{24,})"|'([^'\r\n]{24,})'|([A-Za-z0-9._~+/-]{32,}={0,2})(?=\s*(?:[,;} ]|$)))/gim;
const placeholderPattern = /(?:example|placeholder|replace|your[_ -]?|dummy|redact|test[_ -]?only|not[_ -]?a[_ -]?secret|<|\bx{6,}\b)/i;

function normalizeRelative(root, file) {
  const value = relative(root, file).split(sep).join('/');
  if (!value || value === '..' || value.startsWith('../') || isAbsolute(value)) {
    throw new Error('portable runtime dependency escapes the application source roots');
  }
  return value;
}

function isExampleEnvironmentFile(value) {
  return /(^|\/)\.env\.(?:example|sample|template)$/i.test(value.split(sep).join('/'));
}

function isSensitiveFilePath(value) {
  const normalized = value.split(sep).join('/');
  const profilePath = /(?:^|\/)(?:persistent-kv|EBWebView|WebView2|Local Storage)(?:\/|$)|(?:^|\/)codeghost(?:\.|__)(?:provider-config|model-routing|prefs|sessions)(?:\.|__|$)/i;
  return !isExampleEnvironmentFile(normalized) && (secretPathPattern.test(normalized) || profilePath.test(normalized));
}

function isRuntimeSourcePath(value) {
  const normalized = value.split(sep).join('/');
  return /^(?:scripts|src)\//.test(normalized) && !normalized.split('/').some(part => part.startsWith('.'))
    && !disallowedRuntimePattern.test(normalized) && !isSensitiveFilePath(normalized);
}

async function resolveLocalImport(fromFile, specifier, allowedRoots) {
  if (typeof specifier !== 'string' || !specifier.startsWith('.')) return undefined;
  const base = resolve(dirname(fromFile), specifier);
  const appRoot = dirname(allowedRoots[0]);
  const baseRelative = normalizeRelative(appRoot, base);
  if (isSensitiveFilePath(baseRelative) || /(?:^|[.-])(?:test|spec)$/i.test(baseRelative)
    || disallowedRuntimePattern.test(baseRelative)) {
    throw new Error(`portable runtime dependency is excluded by policy: ${baseRelative}`);
  }
  const withinAllowedRoot = allowedRoots.some(root => {
    const rel = relative(root, base);
    return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel));
  });
  if (!withinAllowedRoot) throw new Error('portable runtime dependency escapes the application source roots');
  const baseExtension = extname(base);
  const candidates = moduleExtensions.includes(baseExtension)
    ? [base, ...(baseExtension === '.js' ? ['.ts', '.tsx', '.mts', '.cts'].map(extension => `${base.slice(0, -baseExtension.length)}${extension}`) : [])]
    : [base, ...moduleExtensions.map(extension => `${base}${extension}`), ...moduleExtensions.map(extension => resolve(base, `index${extension}`))];
  for (const candidate of candidates) {
    let info;
    try { info = await lstat(candidate); } catch { continue; }
    if (!info.isFile() || info.isSymbolicLink()) throw new Error(`portable runtime dependency is not a regular file: ${candidate}`);
    const allowedRoot = allowedRoots.find(root => {
      const rel = relative(root, candidate);
      return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel));
    });
    if (!allowedRoot) throw new Error('portable runtime dependency escapes the application source roots');
    let ancestor = candidate;
    while (true) {
      const ancestorInfo = await lstat(ancestor);
      if (ancestorInfo.isSymbolicLink()) throw new Error('portable runtime dependency contains a symbolic link');
      if (ancestor === allowedRoot) break;
      const parent = dirname(ancestor);
      if (parent === ancestor) throw new Error('portable runtime dependency escapes the application source roots');
      ancestor = parent;
    }
    const appRelative = normalizeRelative(allowedRoots[0].replace(/[\\/]scripts$/, '').replace(/[\\/]src$/, ''), candidate);
    if (!isRuntimeSourcePath(appRelative)) throw new Error(`portable runtime dependency is excluded by policy: ${appRelative}`);
    return candidate;
  }
  throw new Error(`portable runtime dependency could not be resolved: ${specifier}`);
}

function hasRuntimeImport(node) {
  if (ts.isImportDeclaration(node)) {
    const clause = node.importClause;
    return !clause?.isTypeOnly && !(clause?.namedBindings && ts.isNamedImports(clause.namedBindings)
      && clause.namedBindings.elements.length > 0 && clause.namedBindings.elements.every(item => item.isTypeOnly)
      && !clause.name);
  }
  if (ts.isExportDeclaration(node)) {
    if (node.isTypeOnly) return false;
    return !(node.exportClause && ts.isNamedExports(node.exportClause)
      && node.exportClause.elements.length > 0 && node.exportClause.elements.every(item => item.isTypeOnly));
  }
  return true;
}

function sourceModuleSpecifiers(sourceFile) {
  const result = [];
  const visit = node => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier
      && ts.isStringLiteralLike(node.moduleSpecifier) && hasRuntimeImport(node)) {
      result.push(node.moduleSpecifier.text);
    } else if (ts.isCallExpression(node)
      && (node.expression.kind === ts.SyntaxKind.ImportKeyword
        || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) {
      const first = node.arguments[0];
      if (!first || !ts.isStringLiteralLike(first)) {
        let current = node.parent;
        while (current && !ts.isFunctionLike(current)) current = current.parent;
        const isKnownHeadlessLoader = node.expression.kind === ts.SyntaxKind.ImportKeyword
          && ts.isIdentifier(first) && first.text === 'target'
          && current && ts.isFunctionDeclaration(current)
          && current.name?.text === 'loadTsModule';
        if (!isKnownHeadlessLoader) {
          const position = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
          throw new Error(`portable runtime contains a non-literal module import at ${sourceFile.fileName}:${position.line + 1}`);
        }
      } else result.push(first.text);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)
      && ts.isStringLiteralLike(node.argument.literal)) {
      // Import types are erased and are not part of the portable runtime closure.
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return result;
}

function scriptKindFor(file) {
  if (file.endsWith('.tsx') || file.endsWith('.jsx')) return ts.ScriptKind.TSX;
  if (file.endsWith('.json') || file.endsWith('.jsonc')) return ts.ScriptKind.JSON;
  return ts.ScriptKind.TS;
}

async function visitDependency(file, root, allowedRoots, visited) {
  const absolute = resolve(file);
  const rel = normalizeRelative(root, absolute);
  if (!isRuntimeSourcePath(rel)) throw new Error(`portable runtime dependency is excluded by policy: ${rel}`);
  const allowedRoot = allowedRoots.find(candidateRoot => {
    const rootRelative = relative(candidateRoot, absolute);
    return rootRelative === '' || (!rootRelative.startsWith(`..${sep}`) && rootRelative !== '..' && !isAbsolute(rootRelative));
  });
  if (!allowedRoot) throw new Error('portable runtime dependency escapes the application source roots');
  let ancestor = absolute;
  while (true) {
    const info = await lstat(ancestor);
    if (info.isSymbolicLink()) throw new Error('portable runtime dependency contains a symbolic link');
    if (ancestor === allowedRoot) break;
    const parent = dirname(ancestor);
    if (parent === ancestor) throw new Error('portable runtime dependency escapes the application source roots');
    ancestor = parent;
  }
  if (!(await lstat(absolute)).isFile()) throw new Error('portable runtime dependency is not a regular file');
  if (visited.has(absolute)) return;
  visited.add(absolute);
  if (extname(absolute) === '.json' || extname(absolute) === '.jsonc') return;
  const text = await readFile(absolute, 'utf8');
  const source = ts.createSourceFile(absolute, text, ts.ScriptTarget.Latest, true, scriptKindFor(absolute));
  let specifiers;
  try {
    specifiers = sourceModuleSpecifiers(source);
  } catch (error) {
    const line = / at .+:(\d+)$/.exec(error?.message ?? '')?.[1];
    if (line) throw new Error(`portable runtime contains a non-literal module import at ${rel}:${line}`);
    throw error;
  }
  for (const specifier of specifiers) {
    const dependency = await resolveLocalImport(absolute, specifier, allowedRoots);
    if (dependency) await visitDependency(dependency, root, allowedRoots, visited);
  }
}

export async function createPortableRuntimeManifest(appRoot) {
  const root = resolve(appRoot);
  const scriptsRoot = resolve(root, 'scripts');
  const sourceRoot = resolve(root, 'src');
  const allowedRoots = [scriptsRoot, sourceRoot];
  const visited = new Set();
  const launcher = resolve(scriptsRoot, 'headless-run.mjs');
  await visitDependency(launcher, root, allowedRoots, visited);

  const launcherText = await readFile(launcher, 'utf8');
  const launcherAst = ts.createSourceFile(launcher, launcherText, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const sourceRoots = [];
  const findLoadedModules = node => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'loadTsModule'
      && node.arguments.length === 1 && ts.isStringLiteralLike(node.arguments[0])) {
      sourceRoots.push(node.arguments[0].text);
    }
    ts.forEachChild(node, findLoadedModules);
  };
  findLoadedModules(launcherAst);
  if (sourceRoots.length === 0) throw new Error('portable headless runtime entry points were not found');
  for (const entry of sourceRoots) {
    if (!entry.startsWith('src/')) throw new Error('portable headless runtime entry point is outside src');
    await visitDependency(resolve(root, entry), root, allowedRoots, visited);
  }

  const files = [...visited].map(file => normalizeRelative(root, file)).sort();
  if (!files.includes('scripts/headless-run.mjs')) throw new Error('portable headless launcher is missing');
  return { schemaVersion: 1, files };
}

function entropy(value) {
  const frequencies = new Map();
  for (const character of value) frequencies.set(character, (frequencies.get(character) ?? 0) + 1);
  let result = 0;
  for (const count of frequencies.values()) {
    const probability = count / value.length;
    result -= probability * Math.log2(probability);
  }
  return result;
}

function lineAt(text, index) {
  let line = 1;
  for (let cursor = 0; cursor < Math.min(index, text.length); cursor += 1) if (text.charCodeAt(cursor) === 10) line += 1;
  return line;
}

export function scanSecretContent(text, relativePath) {
  const findings = [];
  const seen = new Set();
  const add = (index, category) => {
    const line = lineAt(text, index);
    const key = `${relativePath}:${line}:${category}`;
    if (!seen.has(key)) {
      seen.add(key);
      findings.push({ path: relativePath, line, category });
    }
  };
  for (const [category, pattern] of secretPatterns) {
    pattern.lastIndex = 0;
    let match;
    while ((match = pattern.exec(text)) !== null) add(match.index, category);
  }
  assignmentPattern.lastIndex = 0;
  let assignment;
  while ((assignment = assignmentPattern.exec(text)) !== null) {
    const value = assignment[1] ?? assignment[2] ?? assignment[3];
    if (!placeholderPattern.test(value) && value.length >= 32 && entropy(value) >= 3.5) add(assignment.index, 'high-entropy-assignment');
  }
  return findings;
}

function isTextFile(path) {
  return sourceExtensions.has(extname(path).toLowerCase());
}

function skipRustTriviaOrLiteral(text, index) {
  if (text.startsWith('//', index)) {
    const end = text.indexOf('\n', index + 2);
    return end < 0 ? text.length : end;
  }
  if (text.startsWith('/*', index)) {
    let depth = 1;
    let cursor = index + 2;
    while (cursor < text.length && depth > 0) {
      if (text.startsWith('/*', cursor)) { depth += 1; cursor += 2; }
      else if (text.startsWith('*/', cursor)) { depth -= 1; cursor += 2; }
      else cursor += 1;
    }
    return cursor;
  }
  let prefix = index;
  if (text[prefix] === 'b' && (text[prefix + 1] === '"' || text[prefix + 1] === '\'' || text[prefix + 1] === 'r')) prefix += 1;
  if (text[prefix] === 'r') {
    let cursor = prefix + 1;
    while (text[cursor] === '#') cursor += 1;
    if (text[cursor] === '"') {
      const closing = `"${'#'.repeat(cursor - prefix - 1)}`;
      const end = text.indexOf(closing, cursor + 1);
      return end < 0 ? text.length : end + closing.length;
    }
  }
  if (text[prefix] === '"') {
    let cursor = prefix + 1;
    while (cursor < text.length) {
      if (text[cursor] === '\\') cursor += 2;
      else if (text[cursor++] === '"') break;
    }
    return cursor;
  }
  if (text[prefix] === '\'') {
    let cursor = prefix + 1;
    if (text[cursor] === '\\') cursor += 2;
    else cursor += 1;
    if (text[cursor] === '\'') return cursor + 1;
  }
  return index;
}

export function maskRustTestItems(text) {
  const masked = text.split('');
  const attributes = new RegExp('^[\\t ]*#\\[cfg\\s*\\(\\s*test\\s*\\)\\][^\\S\\r\\n]*(?:\\r?\\n)?', 'gm');
  let attribute;
  let consumedThrough = -1;
  while ((attribute = attributes.exec(text)) !== null) {
    if (attribute.index < consumedThrough) continue;
    let cursor = attribute.index + attribute[0].length;
    let open = -1;
    while (cursor < text.length) {
      const skipped = skipRustTriviaOrLiteral(text, cursor);
      if (skipped !== cursor) { cursor = skipped; continue; }
      if (text[cursor] === '{') { open = cursor; break; }
      cursor += 1;
    }
    if (open < 0) continue;
    let depth = 0;
    let end = open;
    for (; end < text.length; end += 1) {
      const skipped = skipRustTriviaOrLiteral(text, end);
      if (skipped !== end) { end = skipped - 1; continue; }
      if (text[end] === '{') depth += 1;
      else if (text[end] === '}' && --depth === 0) break;
    }
    if (depth !== 0) continue;
    consumedThrough = end + 1;
    for (let index = attribute.index; index <= end; index += 1) {
      if (masked[index] !== '\n' && masked[index] !== '\r') masked[index] = ' ';
    }
  }
  return masked.join('');
}

async function scanFile(root, file, findings) {
  const relativePath = normalizeRelative(root, file);
  if (isSensitiveFilePath(relativePath)) {
    findings.push({ path: relativePath, line: 1, category: 'sensitive-filename' });
    return;
  }
  const info = await lstat(file);
  if (info.isSymbolicLink()) {
    findings.push({ path: relativePath, line: 1, category: 'symbolic-link' });
    return;
  }
  if (!info.isFile()) return;
  if (info.size > 128 * 1024 * 1024) {
    findings.push({ path: relativePath, line: 1, category: 'oversized-file' });
    return;
  }
  const bytes = await readFile(file);
  let text = isTextFile(file) ? bytes.toString('utf8') : bytes.toString('latin1');
  if (extname(file).toLowerCase() === '.rs') text = maskRustTestItems(text);
  findings.push(...scanSecretContent(text, relativePath));
  if (!isTextFile(file)) {
    const isUtf16Bom = bytes[0] === 0xff && bytes[1] === 0xfe || bytes[0] === 0xfe && bytes[1] === 0xff;
    const utf16le = bytes.toString('utf16le');
    findings.push(...scanSecretContent(utf16le, relativePath));
    if (isUtf16Bom && bytes[0] === 0xfe) {
      const swapped = Buffer.from(bytes);
      for (let index = 0; index + 1 < swapped.length; index += 2) [swapped[index], swapped[index + 1]] = [swapped[index + 1], swapped[index]];
      findings.push(...scanSecretContent(swapped.toString('utf16le'), relativePath));
    }
  }
}

export async function scanFileList(rootPath, relativePaths) {
  const root = resolve(rootPath);
  const findings = [];
  for (const relPath of relativePaths) {
    const absolute = resolve(root, relPath);
    const normalized = normalizeRelative(root, absolute);
    await scanFile(root, absolute, findings);
  }
  return findings;
}

async function collectFiles(root, directory, findings) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const full = resolve(directory, entry.name);
    const rel = normalizeRelative(root, full);
    if (entry.isSymbolicLink()) {
      findings.push({ path: rel, line: 1, category: 'symbolic-link' });
    } else if (entry.isDirectory()) {
      if (entry.name.startsWith('.')) findings.push({ path: rel, line: 1, category: 'hidden-path' });
      else await collectFiles(root, full, findings);
    } else if (entry.isFile()) {
      if (isSensitiveFilePath(rel)) findings.push({ path: rel, line: 1, category: 'sensitive-filename' });
      else if (entry.name.startsWith('.') && !isExampleEnvironmentFile(rel)) findings.push({ path: rel, line: 1, category: 'hidden-path' });
      else await scanFile(root, full, findings);
    }
  }
}

export async function scanDirectory(rootPath) {
  const root = resolve(rootPath);
  const findings = [];
  await collectFiles(root, root, findings);
  return findings;
}

export async function stagePortableRuntime(appRoot, targetRoot) {
  const root = resolve(appRoot);
  const target = resolve(targetRoot);
  const manifest = await createPortableRuntimeManifest(root);
  for (const relativePath of manifest.files) {
    const source = resolve(root, relativePath);
    const destination = resolve(target, relativePath);
    const targetRelative = relative(target, destination);
    if (targetRelative.startsWith(`..${sep}`) || targetRelative === '..' || isAbsolute(targetRelative)) {
      throw new Error('portable runtime destination escapes its target root');
    }
    await mkdir(dirname(destination), { recursive: true });
    await copyFile(source, destination, fsConstants.COPYFILE_EXCL);
  }
  const stagedManifest = { schemaVersion: manifest.schemaVersion, files: manifest.files };
  await writeFile(resolve(target, 'portable-runtime-manifest.json'), `${JSON.stringify(stagedManifest, null, 2)}\n`, { flag: 'wx' });
  return stagedManifest;
}

function reportFindings(findings) {
  if (findings.length === 0) return 0;
  for (const finding of findings) process.stderr.write(`SECURITY_SCAN_BLOCKED ${finding.path}:${finding.line} category=${finding.category}\n`);
  return 1;
}

async function main(args) {
  const [command, root] = args;
  if (!command || !root) throw new Error('usage: portable-security.mjs manifest|stage-runtime|scan-runtime|scan-production|scan-directory <path>');
  const appRoot = resolve(root);
  if (command === 'manifest') {
    process.stdout.write(`${JSON.stringify(await createPortableRuntimeManifest(appRoot))}\n`);
    return 0;
  }
  if (command === 'stage-runtime') {
    const target = args[2];
    if (!target) throw new Error('stage-runtime requires an isolated destination');
    const manifest = await stagePortableRuntime(appRoot, target);
    process.stdout.write(`staged runtime file count=${manifest.files.length}\n`);
    return 0;
  }
  if (command === 'scan-runtime') {
    const manifest = await createPortableRuntimeManifest(appRoot);
    return reportFindings(await scanFileList(appRoot, manifest.files));
  }
  if (command === 'scan-production') {
    const roots = [
      'src', 'public', 'src-tauri/src', 'src-tauri/vendor', 'src-tauri/icons', 'scripts', 'index.html', 'package.json', 'package-lock.json', 'vite.config.ts',
      'tsconfig.json', 'tsconfig.app.json', 'tsconfig.node.json',
      'package-portable.ps1', 'publish-portable.ps1', 'scripts/portable-security.mjs',
      'scripts/portable-build-env.ps1', 'scripts/portable-build-source.mjs', 'scripts/frontend-candidate.mjs',
      'src-tauri/build.rs', 'src-tauri/Cargo.toml', 'src-tauri/Cargo.lock', 'src-tauri/tauri.conf.json',
      'portable-launcher', 'package-single-file.ps1',
    ];
    const files = [];
    const findings = [];
    for (const entry of await readdir(appRoot, { withFileTypes: true })) {
      if (isSensitiveFilePath(entry.name)) findings.push({ path: entry.name, line: 1, category: 'sensitive-filename' });
    }
    for (const rootName of roots) {
      const rootDir = resolve(appRoot, rootName);
      let rootInfo;
      try { rootInfo = await lstat(rootDir); } catch { continue; }
      if (rootInfo.isFile()) {
        if (!isSensitiveFilePath(rootName)) files.push(rootName);
        continue;
      }
      const pending = [rootDir];
      while (pending.length) {
        const directory = pending.pop();
        for (const entry of await readdir(directory, { withFileTypes: true })) {
          const full = resolve(directory, entry.name);
          const rel = normalizeRelative(appRoot, full);
          if (rel.toLowerCase() === 'src/data/versionhistory.generated.ts') continue;
          if (isSensitiveFilePath(rel)) findings.push({ path: rel, line: 1, category: 'sensitive-filename' });
          else if (entry.isSymbolicLink()) findings.push({ path: rel, line: 1, category: 'symbolic-link' });
          else if (entry.isDirectory()) {
            if (entry.name.startsWith('.')) findings.push({ path: rel, line: 1, category: 'hidden-path' });
            else if (!/(^|\/)(?:__tests__|tests?|fixtures?|__fixtures__|memory-eval)(\/|$)/i.test(rel)) pending.push(full);
          } else if (entry.isFile() && !disallowedRuntimePattern.test(rel)) files.push(rel);
        }
      }
    }
    findings.push(...await scanFileList(appRoot, files.sort()));
    return reportFindings(findings);
  }
  if (command === 'scan-directory') return reportFindings(await scanDirectory(appRoot));
  throw new Error('unsupported portable security command');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; }).catch(error => {
    const location = /^portable runtime contains a non-literal module import at ([A-Za-z0-9_./-]+):(\d+)$/.exec(error?.message ?? '');
    const code = error?.message === 'portable runtime contains a non-literal module import' ? 'non-literal-module-import'
      : error?.message === 'portable runtime dependency could not be resolved' ? 'unresolved-module-import' : undefined;
    if (location) process.stderr.write(`SECURITY_SCAN_BLOCKED ${location[1]}:${location[2]} category=non-literal-module-import\n`);
    else if (code) process.stderr.write(`SECURITY_SCAN_BLOCKED category=${code}\\n`);
    else process.stderr.write('portable security check failed; no file contents were emitted\\n');
    process.exitCode = 2;
  });
}
