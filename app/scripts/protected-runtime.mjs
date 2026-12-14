import { rolldown } from 'rolldown';
import ts from 'typescript';
import { isBuiltin } from 'node:module';
import { lstat, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createPortableRuntimeManifest, scanDirectory } from './portable-security.mjs';
import { assertProtectedAssets } from './protected-assets.mjs';

export function bundleHeadlessLoader(text) {
  const source = ts.createSourceFile('headless-run.mjs', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const loaders = source.statements.filter(node => ts.isFunctionDeclaration(node) && node.name?.text === 'loadTsModule');
  if (loaders.length !== 1 || !loaders[0].body) throw new Error('受保护运行时必须具有唯一模块加载器');
  const entries = new Set();
  const visit = node => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'loadTsModule') {
      if (node.arguments.length !== 1 || !ts.isStringLiteralLike(node.arguments[0])) throw new Error('受保护运行时只允许静态模块入口');
      const name = node.arguments[0].text;
      if (!/^src\/[a-zA-Z0-9_/-]+\.ts$/.test(name) || name.split('/').includes('..')) throw new Error('受保护运行时模块入口越界');
      entries.add(name);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  if (!entries.size) throw new Error('受保护运行时缺少模块入口');
  const body = '{ switch (relativePath) { ' + [...entries].sort().map(name => 'case ' + JSON.stringify(name) + ': return import(' + JSON.stringify('../' + name) + ');').join(' ') + ' default: throw new Error("未知的内置模块"); } }';
  return text.slice(0, loaders[0].body.getStart(source)) + body + text.slice(loaders[0].body.end);
}

async function dependencyNotices(moduleIds) {
  const roots = new Set();
  for (const id of moduleIds) {
    if (!id.replaceAll('\\', '/').includes('/node_modules/')) continue;
    for (let directory = dirname(id); directory !== dirname(directory); directory = dirname(directory)) {
      try { await readFile(join(directory, 'package.json')); roots.add(directory); break; }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
  }
  const notices = [];
  for (const directory of [...roots].sort()) {
    const metadata = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'));
    const names = (await readdir(directory)).filter(name => /^(?:licen[cs]e|copying|notice)(?:[._-]|$)/i.test(name)).sort();
    if (!names.length) throw new Error('缺少第三方许可声明：' + metadata.name);
    notices.push(metadata.name + ' ' + metadata.version + '\n' + (await Promise.all(names.map(name => readFile(join(directory, name), 'utf8')))).join('\n'));
  }
  return notices.join('\n\n');
}

export async function stageProtectedRuntime(appRoot, targetRoot) {
  const root = resolve(appRoot);
  await createPortableRuntimeManifest(root);
  const target = resolve(targetRoot);
  for (let ancestor = target; ; ancestor = dirname(ancestor)) {
    try {
      const info = await lstat(ancestor);
      if (ancestor === target || info.isSymbolicLink() || !info.isDirectory()) throw new Error('受保护运行时输出必须为全新且不含链接的目录');
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (ancestor === dirname(ancestor)) break;
  }
  await mkdir(join(target, 'scripts'), { recursive: true });
  const entry = join(root, 'scripts/headless-run.mjs');
  const bundle = await rolldown({ input: entry, platform: 'node', external: isBuiltin, plugins: [{
    name: 'protected-static-headless-loader',
    load(id) { if (id === entry || resolve(id) === entry) return readFile(entry, 'utf8').then(bundleHeadlessLoader); },
  }] });
  try {
    const output = await bundle.generate({ format: 'esm', codeSplitting: false, minify: true, sourcemap: false });
    const chunks = output.output.filter(item => item.type === 'chunk');
    if (chunks.length !== 1 || output.output.length !== 1 || chunks.some(chunk => chunk.imports.some(name => !isBuiltin(name)) || chunk.dynamicImports.some(name => name !== chunk.fileName && !isBuiltin(name)))) throw new Error('受保护运行时必须独立打包，不依赖外部应用源码');
    await writeFile(join(target, 'scripts/headless-run.mjs'), chunks[0].code, { flag: 'wx' });
    await writeFile(join(target, 'scripts/THIRD-PARTY-NOTICES.txt'), await dependencyNotices(chunks[0].moduleIds), { flag: 'wx' });
  } finally { await bundle.close(); }
  const protection = await assertProtectedAssets(target);
  if ((await scanDirectory(target)).length) throw new Error('受保护运行时凭据扫描未通过');
  const manifest = { schemaVersion: 1, files: protection.files, protection: 'minified-bundle-no-source-map' };
  await writeFile(join(target, 'portable-runtime-manifest.json'), JSON.stringify(manifest) + '\n', { flag: 'wx' });
  return manifest;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [appRoot, targetRoot, ...extra] = process.argv.slice(2);
  if (!appRoot || !targetRoot || extra.length) throw new Error('必须指定源码根目录与全新输出目录');
  stageProtectedRuntime(appRoot, targetRoot).then(report => console.log(JSON.stringify(report))).catch(error => { console.error(error.message); process.exitCode = 1; });
}
