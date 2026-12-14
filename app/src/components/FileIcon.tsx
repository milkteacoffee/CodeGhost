import { Atom, Braces, Coffee, CodeXml, File, FileCode, FileCog, FileImage, FileJson, FileText, Folder, FolderOpen, GitBranch, Settings, Terminal } from 'lucide-react';

/** 按文件名离线映射语义图标，不请求外部图标服务。 */
export function fileIconKind(filename: string): string {
  const name = filename.split(/[\\/]/).at(-1)?.toLowerCase() ?? '';
  const extension = name.includes('.') ? name.split('.').at(-1) ?? '' : '';
  if (/^\.(?:gitignore|gitattributes|gitmodules)$/.test(name)) return 'git';
  if (name === '.dockerignore') return 'ignore';
  if (name.includes('.env') || name === '.constant' || name === '.version' || extension === 'properties') return 'settings';
  if (/^(sh|bash|zsh|bat|cmd|ps1|psm1|psd1)$/.test(extension)) return 'terminal';
  if (/^(init|setup|gii|yii|artisan|gradlew|mvnw)$/.test(name)) return 'launcher';
  if (/^(license|copying|notice)(?:\..*)?$/.test(name)) return 'text';
  if (/^(dockerfile|makefile)(?:\..*)?$/.test(name) || name === 'gnumakefile') return 'build';
  if (extension === 'java') return 'java';
  if (extension === 'php' || extension === 'phtml') return 'php';
  if (extension === 'go') return 'go';
  if (extension === 'rs') return 'rust';
  if (/^(\.gitignore|\.gitattributes|\.env(?:\..*)?|.*\.lock|dockerfile|makefile)$/.test(name)) return 'settings';
  if (/^(tsx|jsx)$/.test(extension)) return 'react';
  if (extension === 'ts') return 'typescript';
  if (/^(js|mjs|cjs)$/.test(extension)) return 'javascript';
  if (/^(py|pyi|pyw)$/.test(extension)) return 'python';
  if (/^(json|jsonc)$/.test(extension)) return 'config';
  if (/^(md|mdx|txt|rst)$/.test(extension)) return 'text';
  if (/^(html|htm|vue|svelte)$/.test(extension)) return 'html';
  if (/^(css|scss|sass|less)$/.test(extension)) return 'css';
  if (/^(png|jpg|jpeg|gif|webp|svg|ico|avif|bmp)$/.test(extension)) return 'image';
  if (/^(yaml|yml|toml|xml|ini)$/.test(extension)) return 'config';
  if (extension === 'conf' || /^config\./.test(name)) return 'settings';
  if (/^(rs|go|java|c|cpp|h|cs|rb|php|swift|sh|ps1|kt|sql)$/.test(extension)) return 'code';
  return 'file';
}

const TYPES = {
  terminal: [Terminal, '#6ee7b7'], launcher: [Settings, '#e5c07b'], build: [Settings, '#79c0ff'],
  java: [Coffee, '#f28b82'], php: [FileCode, '#c4b5fd'], go: [FileCode, '#67d6ed'], rust: [Settings, '#eda26b'],
  react: [Atom, '#58b7df'], typescript: [FileCode, '#519fe8'], javascript: [FileCode, '#d8bd50'],
  python: [FileCode, '#6aadd5'], config: [FileJson, '#d4a85c'], text: [FileText, '#7faac6'],
  html: [CodeXml, '#dd8867'], css: [Braces, '#ba8bdb'], image: [FileImage, '#72b98b'],
  git: [GitBranch, '#f97316'], ignore: [FileCog, 'var(--ink-3)'], settings: [Settings, '#d4a85c'], code: [FileCode, '#8da7c4'], file: [File, 'var(--ink-3)'],
} as const;

/** 文件名和图标共用同一类型配色，未知类型继承中性前景色。 */
export function fileIconColor(filename: string): string {
  const name = filename.split(/[\\/]/).at(-1)?.toLowerCase() ?? '';
  if (name.includes('.env')) return '#72b98b';
  if (name === '.constant' || name === '.version') return '#8da7c4';
  return /\.jsx$/i.test(filename) ? '#d8bd50' : TYPES[fileIconKind(filename) as keyof typeof TYPES][1];
}

/** 文件树和审查共用图标；展开文件夹有独立形状，未知文件保留中性兜底。 */
export function FileIcon({ filename, isFolder = false, expanded = false, size = 16, bytes }: {
  filename: string; isFolder?: boolean; expanded?: boolean; size?: number; bytes?: number;
}) {
  const kind = fileIconKind(filename);
  const [FileType] = TYPES[kind as keyof typeof TYPES];
  const Icon = isFolder ? expanded ? FolderOpen : Folder : /(?:^|[\\/])\.(?:constant|version)$/i.test(filename) ? FileCog : FileType;
  if (!isFolder && (kind === 'typescript' || kind === 'javascript')) return <svg
    className={'review-file-icon review-file-icon--' + kind} data-file-type={kind}
    width={size} height={size} viewBox="0 0 24 24" fill="none" strokeWidth={1.5}
    style={{ color: fileIconColor(filename), flexShrink: 0 }} aria-hidden="true">
    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6" stroke="currentColor" />
    <text x="12" y="18" textAnchor="middle" fill="currentColor" fontSize="8" fontWeight="600">{kind === 'typescript' ? 'TS' : 'JS'}</text>
  </svg>;
  if (!isFolder && kind === 'python') return <svg className="review-file-icon review-file-icon--python"
    data-file-type="python" width={size} height={size} viewBox="0 0 24 24" fill="none" strokeWidth={1.5}
    aria-hidden="true" style={{ flexShrink: 0 }}>
    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6" stroke="#6aadd5" />
    <path d="m10 12-3 3 3 3m4-6 3 3-3 3" stroke="#d8bd50" strokeLinecap="round" strokeLinejoin="round" />
  </svg>;
  return <Icon className={'review-file-icon review-file-icon--' + (isFolder ? 'folder' : kind)}
    data-file-type={isFolder ? 'folder' : kind} size={size} strokeWidth={1.5} aria-hidden="true"
    style={{ color: isFolder ? '#a6a0b8' : fileIconColor(filename), flexShrink: 0,
      opacity: !isFolder && kind === 'file' && bytes === 0 ? 0 : undefined }} />;
}
