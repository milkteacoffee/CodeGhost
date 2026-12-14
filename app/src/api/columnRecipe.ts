import type { LocalToolContract } from './localToolTypes';

function valid(names: string[]) {
  return names.length > 0 && names.length <= 64 && new Set(names).size === names.length
    && names.every(name => name.trim() && !/^[=+@-]/.test(name.trimStart())
      && !/[\p{Cc}]/u.test(name) && new TextEncoder().encode(name).length <= 160);
}

function record(line: string) {
  const fields: string[] = [];
  const cell = /(?:"((?:[^"]|"")*)"|([^",]*))(,|$)/y;
  do {
    const match = cell.exec(line);
    if (!match) throw Error('CSV 引号格式有误。');
    fields.push(match[1] === undefined ? match[2] : match[1].replaceAll('""','"'));
    if (!match[3]) break;
  } while (fields.length <= 64);
  if (!valid(fields)) throw Error('列名必须唯一、非空，最多 64 列。请检查长度、控制字符和公式前缀。');
  return fields;
}

export function readColumnRecipe(text: string) {
  if (new TextEncoder().encode(text).length > 65536) throw Error('列规则不能超过 64 KiB。');
  const lines = text.replace(/^\uFEFF/, '').replace(/\r?\n$/, '').split(/\r?\n/);
  if (lines.length !== 2) throw Error('请输入两行 CSV，第一行为输入表头，第二行为输出列。');
  const [input, output] = lines.map(record);
  if (!output.every(name => input.includes(name))) throw Error('输出列必须来自输入表头。');
  return { input, output };
}

export function applyColumnRecipe(contract: LocalToolContract, text: string): LocalToolContract {
  const { input, output } = readColumnRecipe(text);
  return { ...contract, delimiter:'comma', fields:input.map(name => ({name, kind:'string', required:false})),
    output:output.map(from => ({from,to:from})), filters:[], uniqueKey:[] };
}

export function exportColumnRecipe(contract: LocalToolContract) {
  const input = contract.fields.map(field => field.name);
  const output = contract.output.map(item => item.from);
  if (contract.delimiter !== 'comma' || contract.filters.length || contract.uniqueKey.length
    || !valid(input) || !valid(output) || contract.fields.some(field => field.kind !== 'string' || field.required)
    || contract.output.some(item => item.from !== item.to || !input.includes(item.from))) {
    throw Error('仅能复制逗号分隔、可空文本列的选择与排序规则。请检查列名、改名、过滤、类型和唯一键。');
  }
  return [input,output].map(row => row.map(name => /[",]/.test(name)
    ? '"' + name.replaceAll('"','""') + '"' : name).join(',')).join('\r\n') + '\r\n';
}
