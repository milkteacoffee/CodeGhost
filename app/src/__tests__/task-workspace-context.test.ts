import assert from 'node:assert/strict';
import fs from 'node:fs';

const tools = fs.readFileSync('src/api/tools.ts', 'utf8');
const nativeWorkspace = fs.readFileSync('src-tauri/src/workspace.rs', 'utf8');
const nativeIndex = fs.readFileSync('src-tauri/src/indexer.rs', 'utf8');
const agent = fs.readFileSync('src/api/agent.ts', 'utf8');
const references = fs.readFileSync('src/lib/references.ts', 'utf8');

assert(tools.includes('workspacePath?: string'));
assert(!tools.includes('captureCheckpoint('), '文件工具不再依赖无意义检查点');
assert(tools.includes('tool.arguments.cwd || workspacePath'));
assert(tools.includes('tool.arguments.repo_path || workspacePath'));
assert(agent.includes('workspacePath: args.workspacePath'));
assert(references.includes('readFile(fileInfo.path, workspacePath)'));
assert(references.includes('searchSymbols(symbol, 20, workspacePath)'));
assert(nativeWorkspace.includes('resolve_existing_for'));
assert(nativeWorkspace.includes('resolve_for_write_for'));
assert(nativeIndex.includes('Mutex<HashMap<PathBuf, WorkspaceIndex>>'));

console.log('task workspace context smoke: passed');
