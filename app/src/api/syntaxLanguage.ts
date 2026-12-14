const LABELS: Record<string, string> = {
  javascript: 'JavaScript', typescript: 'TypeScript', java: 'Java', kotlin: 'Kotlin', csharp: 'C#', cpp: 'C/C++',
  python: 'Python', rust: 'Rust', go: 'Go', php: 'PHP', ruby: 'Ruby', swift: 'Swift', dart: 'Dart',
  json: 'JSON', yaml: 'YAML', properties: 'Properties', ini: 'INI / TOML', css: 'CSS', scss: 'SCSS', xml: 'HTML / XML',
  markdown: 'Markdown', sql: 'SQL', bash: 'Shell', powershell: 'PowerShell', dockerfile: 'Dockerfile', diff: 'Diff', makefile: 'Makefile',
  dos: 'Batch', dotenv: '环境配置', gitignore: 'Git Ignore', gitattributes: 'Git Attributes',
};
const ALIASES: Record<string, string> = {
  js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript', ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',
  kt: 'kotlin', kts: 'kotlin', cs: 'csharp', 'c#': 'csharp', c: 'cpp', h: 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp', 'c++': 'cpp',
  py: 'python', pyw: 'python', rs: 'rust', rb: 'ruby', yml: 'yaml', toml: 'ini', conf: 'ini', cfg: 'ini',
  html: 'xml', htm: 'xml', svg: 'xml', vue: 'xml', svelte: 'xml', md: 'markdown', mdown: 'markdown', mkd: 'markdown',
  sh: 'bash', shell: 'bash', zsh: 'bash', ps1: 'powershell', psm1: 'powershell', psd1: 'powershell', patch: 'diff',
  bat: 'dos', cmd: 'dos', batch: 'dos', ignore: 'gitignore', 'git-ignore': 'gitignore',
};

/** 显式语言使用注册白名单，不授予文件读取或执行权限。 */
export function resolveSyntaxLanguage(language: string): string | undefined {
  const value = language.trim().toLowerCase();
  const resolved = Object.hasOwn(ALIASES, value) ? ALIASES[value] : value;
  return Object.hasOwn(LABELS, resolved) ? resolved : undefined;
}

export const MAX_LANGUAGE_SAMPLE_CHARACTERS = 1024;
export const SYNTAX_LANGUAGE_OPTIONS = Object.entries(LABELS).map(([value, label]) => ({ value, label }));

/** 已解码首段最多检查1024字符、5行；后缀优先，不额外读取文件、不运行自动语言遍历。 */
export function detectLanguage(path: string, text = ''): string | undefined {
  const name = path.split(/[\\/]/).pop()?.toLowerCase() ?? '';
  const dot = name.lastIndexOf('.');
  const standard = dot > 0 ? resolveSyntaxLanguage(name.slice(dot + 1)) : undefined;
  if (standard) return standard;
  if (/^dockerfile(?:\.|$)/.test(name)) return 'dockerfile';
  if (['makefile', 'gnumakefile'].includes(name)) return 'makefile';
  if (name === '.gitignore') return 'gitignore';
  if (name === '.gitattributes') return 'gitattributes';
  if (name === '.gitmodules' || name === '.editorconfig') return 'ini';
  if (/\.(?:exe|dll|bin|zip|gz|7z|png|jpe?g|gif|webp|ico|pdf|docx?|xlsx?|pptx?)$/.test(name)) return undefined;
  if (name.includes('.env')) return 'dotenv';
  const sample = text.slice(0, MAX_LANGUAGE_SAMPLE_CHARACTERS).replace(/^\uFEFF/, '').split(/\r\n?|\n/, 5).join('\n');
  const first = sample.split('\n', 1)[0];
  if (/<\?php\b/i.test(sample)) return 'php';
  if (/^#!/.test(first)) {
    if (/\bphp[\d.]*(?:\s|$)/i.test(first)) return 'php';
    if (/\bpython[\d.]*(?:\s|$)/.test(first)) return 'python';
    if (/\bnode(?:\s|$)/.test(first)) return 'javascript';
    if (/\bruby(?:\s|$)/.test(first)) return 'ruby';
    return 'bash';
  }
  if (/^\s*\{/.test(sample) && /"\s*:/.test(sample)) return 'json';
  if (/^[\t ]*(?:export[\t ]+)?[\w.-]+[\t ]*=[^\r\n]*$/m.test(sample)) return 'properties';
  return name === '.constant' || /^config\./.test(name) ? 'dotenv' : undefined;
}

/** 兼容所有已有代码预览入口，统一使用有界的文件名与内容识别。 */
export const fileSyntaxLanguage = detectLanguage;

/** 标签与高亮器共用语言注册表，避免显示已支持但实际回退的语言名。 */
export function syntaxLanguageLabel(language?: string): string {
  return language && Object.hasOwn(LABELS, language) ? LABELS[language] : '纯文本';
}
