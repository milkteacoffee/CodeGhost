import { redactCredentialText } from './credentialRedaction';

export type DiagnosticSeverity = 'error' | 'warning' | 'info';

export interface CommandDiagnostic {
  file: string;
  line: number;
  column?: number;
  severity: DiagnosticSeverity;
  message: string;
  code?: string;
  source: 'typescript' | 'rust' | 'eslint' | 'python' | 'compiler';
}

export interface CommandTestFailure {
  framework: 'vitest' | 'jest' | 'pytest' | 'cargo' | 'go' | 'test';
  testName: string;
  file?: string;
  message?: string;
}

const MAX_DIAGNOSTICS = 100;

export function parseCommandDiagnostics(stdout: string, stderr: string): CommandDiagnostic[] {
  const lines = stripAnsi(`${stdout}\n${stderr}`).split(/\r?\n/);
  const diagnostics: CommandDiagnostic[] = [];
  const seen = new Set<string>();
  let rustMessage: { severity: DiagnosticSeverity; message: string; code?: string } | undefined;
  let eslintFile = '';

  const add = (diagnostic: CommandDiagnostic) => {
    if (!diagnostic.file || !Number.isFinite(diagnostic.line) || diagnostic.line < 1) return;
    diagnostic.file = diagnostic.file.trim().replace(/^['"]|['"]$/g, '');
    diagnostic.file = redactCredentialText(diagnostic.file);
    diagnostic.message = redactCredentialText(diagnostic.message.trim()).slice(0, 1000);
    const key = `${diagnostic.file}:${diagnostic.line}:${diagnostic.column || 0}:${diagnostic.severity}:${diagnostic.message}`;
    if (!seen.has(key) && diagnostics.length < MAX_DIAGNOSTICS) {
      seen.add(key);
      diagnostics.push(diagnostic);
    }
  };

  for (const raw of lines) {
    const line = raw.slice(0, 4000);
    let match = line.match(/^(.+?)\((\d+),(\d+)\):\s*(error|warning)\s+([A-Za-z]+\d+):\s*(.+)$/i);
    if (match) {
      add({ file: match[1], line: Number(match[2]), column: Number(match[3]), severity: severity(match[4]), code: match[5], message: match[6], source: match[5].toUpperCase().startsWith('TS') ? 'typescript' : 'compiler' });
      continue;
    }

    match = line.match(/^(error|warning)(?:\[([^\]]+)\])?:\s*(.+)$/i);
    if (match) {
      rustMessage = { severity: severity(match[1]), code: match[2], message: match[3] };
      continue;
    }
    match = line.match(/^\s*-->\s+(.+?):(\d+):(\d+)\s*$/);
    if (match && rustMessage) {
      add({ file: match[1], line: Number(match[2]), column: Number(match[3]), ...rustMessage, source: 'rust' });
      rustMessage = undefined;
      continue;
    }

    match = line.match(/^\s*File\s+"([^"]+)",\s+line\s+(\d+)/);
    if (match) {
      add({ file: match[1], line: Number(match[2]), severity: 'error', message: 'Python traceback 指向此位置', source: 'python' });
      continue;
    }

    if (/^(?:[A-Za-z]:[\\/]|\.?\.?[\\/]|\/).+\.[A-Za-z0-9]+\s*$/.test(line.trim())) {
      eslintFile = line.trim();
      continue;
    }
    match = line.match(/^\s*(\d+):(\d+)\s+(error|warning)\s+(.+?)(?:\s{2,}([\w@/.-]+))?\s*$/i);
    if (match && eslintFile) {
      add({ file: eslintFile, line: Number(match[1]), column: Number(match[2]), severity: severity(match[3]), message: match[4], code: match[5], source: 'eslint' });
      continue;
    }

    match = line.match(/^(.+?\.[A-Za-z0-9]+):(\d+)(?::(\d+))?:\s*(?:(error|warning|note|info)(?:\[([^\]]+)\])?:?\s*)?(.+)$/i);
    if (match) {
      add({ file: match[1], line: Number(match[2]), column: match[3] ? Number(match[3]) : undefined, severity: severity(match[4]), code: match[5], message: match[6], source: inferSource(match[1], match[5]) });
    }
  }
  return diagnostics;
}

export function parseCommandTestFailures(stdout: string, stderr: string): CommandTestFailure[] {
  const lines = stripAnsi(`${stdout}\n${stderr}`).split(/\r?\n/);
  const failures: CommandTestFailure[] = [];
  const seen = new Set<string>();
  const pendingFiles = new Map<string, CommandTestFailure['framework']>();
  const detailedFiles = new Set<string>();
  let currentFile = '';
  let currentFramework: CommandTestFailure['framework'] = 'test';
  const add = (failure: CommandTestFailure) => {
    failure.testName = redactCredentialText(failure.testName.trim()).slice(0, 500);
    if (failure.file) failure.file = redactCredentialText(failure.file);
    if (failure.message) failure.message = redactCredentialText(failure.message);
    if (!failure.testName) return;
    const key = `${failure.framework}:${failure.file || ''}:${failure.testName}`;
    if (!seen.has(key) && failures.length < 50) {
      seen.add(key);
      failures.push(failure);
    }
  };
  for (const raw of lines) {
    const line = raw.trim().slice(0, 2000);
    let match = line.match(/^FAILED\s+(.+?\.py)::([^\s]+)(?:\s+-\s+(.+))?$/);
    if (match) { add({ framework: 'pytest', file: match[1], testName: match[2].replace(/::/g, ' › '), message: match[3] }); continue; }
    match = line.match(/^FAIL\s+([^\s]+\.(?:test|spec)\.[cm]?[jt]sx?)(?:\s+>\s+(.+))?$/i);
    if (match) {
      currentFile = match[1]; currentFramework = 'jest'; pendingFiles.set(currentFile, currentFramework);
      if (match[2]) { detailedFiles.add(currentFile); add({ framework: 'jest', file: currentFile, testName: match[2] }); }
      continue;
    }
    match = line.match(/^❯\s+([^\s]+\.(?:test|spec)\.[cm]?[jt]sx?)\s+\(.*failed.*\).*$/i);
    if (match) { currentFile = match[1]; currentFramework = 'vitest'; pendingFiles.set(currentFile, currentFramework); continue; }
    match = line.match(/^[❯×✕]\s+(.+?\.(?:test|spec)\.[cm]?[jt]sx?)\s*>\s*(.+?)(?:\s+\d+ms)?$/i);
    if (match) { detailedFiles.add(match[1]); add({ framework: 'vitest', file: match[1], testName: match[2] }); continue; }
    match = line.match(/^[×✕]\s+(.+?)(?:\s+\d+ms)?$/);
    if (match && currentFile) { detailedFiles.add(currentFile); add({ framework: currentFramework, file: currentFile, testName: match[1] }); continue; }
    match = line.match(/^●\s+(.+)$/);
    if (match && currentFile) { detailedFiles.add(currentFile); add({ framework: 'jest', file: currentFile, testName: match[1].replace(/\s+›\s+/g, ' > ') }); continue; }
    match = line.match(/^test\s+(.+?)\s+\.\.\.\s+FAILED$/);
    if (match) { add({ framework: 'cargo', testName: match[1] }); continue; }
    match = line.match(/^---\s+FAIL:\s+([^\s(]+)(?:\s+\([^)]+\))?/);
    if (match) { add({ framework: 'go', testName: match[1] }); }
  }
  for (const [file, framework] of pendingFiles) {
    if (!detailedFiles.has(file)) add({ framework, file, testName: file });
  }
  return failures;
}

function stripAnsi(value: string): string {
  return value.replace(/[\u001b\u009b][[\]()#;?]*(?:(?:(?:[a-zA-Z\d]*(?:;[-a-zA-Z\d/#&.:=?%@~_]+)*)?\u0007)|(?:(?:\d{1,4}(?:[;:]\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~]))/g, '');
}

function severity(value?: string): DiagnosticSeverity {
  if (value?.toLowerCase() === 'warning') return 'warning';
  if (value?.toLowerCase() === 'note' || value?.toLowerCase() === 'info') return 'info';
  return 'error';
}

function inferSource(file: string, code?: string): CommandDiagnostic['source'] {
  if (code?.toUpperCase().startsWith('TS') || /\.[cm]?[jt]sx?$/i.test(file)) return 'typescript';
  if (/\.rs$/i.test(file)) return 'rust';
  if (/\.py$/i.test(file)) return 'python';
  return 'compiler';
}
