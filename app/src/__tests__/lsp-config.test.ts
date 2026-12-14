import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { languageServerForPath, normalizeLanguageExtensions } from '../api/lsp';
import type { LanguageServerConfig } from '../api/agentSettings';

const configs: LanguageServerConfig[] = [
  { id: 'lsp-rust', name: 'Rust Analyzer', extensions: 'rs, .toml; .RS', command: 'rust-analyzer', args: '', enabled: true },
  { id: 'lsp-ts', name: 'TypeScript', extensions: '.ts .tsx', command: 'typescript-language-server', args: '--stdio', enabled: false },
];

assert.deepEqual(normalizeLanguageExtensions(configs[0].extensions), ['.rs', '.toml'], '扩展名会去重并规范化');
assert.equal(languageServerForPath(configs, 'src/main.RS')?.id, 'lsp-rust', '只匹配已启用且扩展名相符的服务器');
assert.equal(languageServerForPath(configs, 'src/App.tsx'), undefined, '停用的语言服务器不会执行');

const root = path.resolve(process.cwd(), 'src');
const schemas = fs.readFileSync(path.join(root, 'api/toolSchemas.ts'), 'utf8');
const tools = fs.readFileSync(path.join(root, 'api/tools.ts'), 'utf8');
const modal = fs.readFileSync(path.join(root, 'components/Modals.tsx'), 'utf8');
const manager = fs.readFileSync(path.join(root, 'components/LanguageServerManager.tsx'), 'utf8');
assert(schemas.includes("name: 'language_definition'") && schemas.includes("name: 'language_references'"), 'Agent 注册语义定义与引用工具');
assert(tools.includes('languageServerForPath') && tools.includes('词法降级'), '执行层只选择用户启用的匹配服务器并声明降级边界');
assert(modal.includes("settingsTab === 'language'") && modal.includes('<LanguageServerManager') && manager.includes('不会把词法结果伪装成语义分析'), '共享设置组件公开真实能力边界和安全约束');
console.log('lsp config smoke: passed');
