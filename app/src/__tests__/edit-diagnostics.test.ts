/**
 * 编辑后自动诊断测试：目标路径提取、诊断渲染。
 * collectEditDiagnostics 依赖 Tauri invoke，这里只覆盖无副作用的纯逻辑。
 */
import { editTargetPath, formatEditDiagnostics } from '../api/editDiagnostics';
import type { LanguageDiagnostic } from '../api/lsp';

let failures = 0;
const check = (name: string, condition: boolean, detail = '') => {
  if (condition) {
    console.log(`  PASS  ${name}`);
    return;
  }
  failures += 1;
  console.log(`  FAIL  ${name}${detail ? ` → ${detail}` : ''}`);
};

const item = (patch: Partial<LanguageDiagnostic> = {}): LanguageDiagnostic => ({
  file: 'src/a.ts', line: 12, column: 5, severity: 'error', message: '类型不匹配', server_name: 'ts', ...patch,
});

console.log('== 1. 目标路径提取 ==');
check('取 path', editTargetPath('write_file', { path: 'a.ts' }) === 'a.ts');
check('回退 file_path', editTargetPath('replace_text', { file_path: 'b.ts' }) === 'b.ts');
check('回退 file', editTargetPath('write_file', { file: 'c.ts' }) === 'c.ts');
check('缺少参数返回空', editTargetPath('write_file', {}) === '');
check('空参数返回空', editTargetPath('write_file', undefined) === '');
check('非字符串参数返回空', editTargetPath('write_file', { path: 42 }) === '');

console.log('== 2. 诊断渲染 ==');
check('无诊断返回空串（不注入）', formatEditDiagnostics([]) === '');
const single = formatEditDiagnostics([item()]);
check('包含 edit_diagnostics 标签', single.startsWith('<edit_diagnostics>') && single.endsWith('</edit_diagnostics>'));
check('包含文件与行列', single.includes('src/a.ts:12:5'));
check('包含错误计数', single.includes('1 个错误'));
check('包含错误级别中文', single.includes('错误'));
check('包含服务器名', single.includes('（ts）'));

const mixed = formatEditDiagnostics([item({ severity: 'warning', message: '未使用变量' }), item({ severity: 'error' })]);
check('错误排在警告之前', mixed.indexOf('类型不匹配') < mixed.indexOf('未使用变量'));
check('混合统计正确', mixed.includes('1 个错误、1 个警告'));

check('带 code 时输出诊断码', formatEditDiagnostics([item({ code: 'TS2322' })], ).includes('[TS2322]'));
check('多空格消息被压缩', formatEditDiagnostics([item({ message: 'a    b' })]).includes('a b'));

const many = Array.from({ length: 45 }, (_, index) => item({ line: index + 1 }));
const capped = formatEditDiagnostics(many);
check('超出上限时截断', !capped.includes('src/a.ts:45:5'));
check('截断时说明省略数量', capped.includes('另有 15 条诊断已省略'));

const long = formatEditDiagnostics([item({ message: 'x'.repeat(400) })]);
check('超长消息被截断', long.includes('…') && long.length < 1_200);

if (failures) {
  console.error(`\n编辑诊断测试失败 ${failures} 项`);
  process.exit(1);
}
console.log('\n编辑诊断测试通过：路径提取、渲染、排序、截断');
