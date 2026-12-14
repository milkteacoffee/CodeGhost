import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

/** Lexical hints only; invalid code and template expressions still require review. */
function lexicalHints(language: string, code: string) {
  const spans: Array<{ start: number; end: number; context: 'string' | 'comment' }> = [];
  if (/^(js|javascript|ts|typescript|json)$/i.test(language.trim())) {
    const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.Standard, code);
    for (let kind = scanner.scan(); kind !== ts.SyntaxKind.EndOfFileToken; kind = scanner.scan()) {
      const context = kind === ts.SyntaxKind.SingleLineCommentTrivia || kind === ts.SyntaxKind.MultiLineCommentTrivia ? 'comment' :
        [ts.SyntaxKind.StringLiteral, ts.SyntaxKind.NoSubstitutionTemplateLiteral, ts.SyntaxKind.TemplateHead,
          ts.SyntaxKind.TemplateMiddle, ts.SyntaxKind.TemplateTail].includes(kind) ? 'string' : undefined;
      if (context) spans.push({ start: scanner.getTokenPos(), end: scanner.getTextPos(), context });
    }
  } else if (/^(py|python)$/i.test(language.trim())) {
    // Conservative lexical hints, not Python validation (ast.parse does that separately).
    const tokens = /#[^\n]*|"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$)|"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*'/g;
    for (const match of code.matchAll(tokens)) spans.push({ start: match.index!, end: match.index! + match[0].length,
      context: match[0].startsWith('#') ? 'comment' : 'string' });
  }
  return spans;
}

export const VIOLATION_MAP = Object.freeze({
  '“': '中文左双引号',
  '”': '中文右双引号',
  '‘': '中文左单引号',
  '’': '中文右单引号',
  '＂': '全角双引号',
  '＇': '全角单引号',
  '（': '全角左括号',
  '）': '全角右括号',
  '［': '全角左方括号',
  '］': '全角右方括号',
  '｛': '全角左花括号',
  '｝': '全角右花括号',
  '，': '全角逗号',
  '；': '全角分号',
  '：': '全角冒号',
} as const);

export type CodeFence = { language: string; line: number; code: string };
export type CodeFenceScan = {
  blocks: CodeFence[];
  violations: Array<{ line: number; column: number; character: string; name: string;
    context: 'code-or-unknown' | 'string' | 'comment'; possibleFalsePositive: boolean; requiresHumanReview: true }>;
  unclosedLine?: number;
  unsupportedFenceLines: number[];
  passed: boolean;
};

type OpenFence = { marker: '`' | '~'; length: number; language: string; line: number; lines: string[] };

export function parseCodeBlocks(text: string): { blocks: CodeFence[]; unclosedLine?: number; unsupportedFenceLines: number[] } {
  const blocks: CodeFence[] = [];
  const unsupportedFenceLines: number[] = [];
  let open: OpenFence | undefined;
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (!open) {
      const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
      if (match && !(match[1][0] === '`' && match[2].includes('`'))) {
        open = { marker: match[1][0] as '`' | '~', length: match[1].length, language: match[2].trim(), line: index + 1, lines: [] };
      }
      if (!match && /^\s*(?:(?:>\s*|[-+*]\s+|\d+[.)]\s+))*(`{3,}|~{3,})/.test(line)) {
        unsupportedFenceLines.push(index + 1);
      }
      continue;
    }
    const close = /^ {0,3}(`+|~+)\s*$/.exec(line);
    if (close && close[1][0] === open.marker && close[1].length >= open.length) {
      blocks.push({ language: open.language, line: open.line, code: open.lines.join('\n') });
      open = undefined;
      continue;
    }
    open.lines.push(line);
  }
  return { blocks, unclosedLine: open?.line, unsupportedFenceLines };
}

export function scanText(text: string): CodeFenceScan {
  const parsed = parseCodeBlocks(text);
  const violations: CodeFenceScan['violations'] = [];
  const lines = text.split(/\r?\n/);
  let open: OpenFence | undefined;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (!open) {
      const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
      if (match && !(match[1][0] === '`' && match[2].includes('`'))) {
        open = { marker: match[1][0] as '`' | '~', length: match[1].length, language: match[2].trim(), line: index + 1, lines: [] };
      }
      continue;
    }
    const close = /^ {0,3}(`+|~+)\s*$/.exec(line);
    if (close && close[1][0] === open.marker && close[1].length >= open.length) {
      open = undefined;
      continue;
    }
    for (const match of line.matchAll(/[“”‘’＂＇（）［］｛｝，；：]/gu)) {
      const character = match[0];
      violations.push({ line: index + 1, column: (match.index ?? 0) + 1, character, name: VIOLATION_MAP[character as keyof typeof VIOLATION_MAP],
        context: 'code-or-unknown', possibleFalsePositive: false, requiresHumanReview: true });
    }
  }
  const contextBlocks = [...parsed.blocks];
  if (open) contextBlocks.push({ language: open.language, line: open.line, code: lines.slice(open.line).join('\n') });
  for (const block of contextBlocks) {
    const spans = lexicalHints(block.language, block.code);
    const codeLines = block.code.split('\n');
    const offsets = [0];
    for (const line of codeLines) offsets.push(offsets[offsets.length - 1] + line.length + 1);
    for (const violation of violations) {
      const relative = violation.line - block.line - 1;
      if (relative < 0 || relative >= codeLines.length) continue;
      const offset = offsets[relative] + violation.column - 1;
      const hint = spans.find(span => span.start <= offset && offset < span.end);
      if (hint) { violation.context = hint.context; violation.possibleFalsePositive = true; }
    }
  }
  return { ...parsed, violations, passed: parsed.blocks.length > 0 && violations.length === 0 && !parsed.unclosedLine && parsed.unsupportedFenceLines.length === 0 };
}

export const inspectCodeFences = scanText;

const currentFile = fileURLToPath(import.meta.url);
if (process.argv[1] && resolve(process.argv[1]) === currentFile) {
  const input = process.argv[2];
  if (!input) {
    console.error('用法：tsx scripts/locale-output-check.ts <file>');
    process.exitCode = 2;
  } else {
    try {
      const result = scanText(readFileSync(resolve(input), 'utf8'));
      console.log(JSON.stringify(result, null, 2));
      if (!result.passed) process.exitCode = 1;
    } catch (error) {
      console.error(String(error));
      process.exitCode = 2;
    }
  }
}
