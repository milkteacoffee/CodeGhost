import { isStandaloneCredentialCandidate } from './credentialPatterns';

// 本地索引只保留可复查的声明名。先跳过字符串、注释和文档示例，避免记录常量值或示例中的伪声明。
function declarations(content: string, ext: string): string {
  const python = ext === 'py';
  let result = '';
  for (let i = 0; i < content.length; i++) {
    const char = content[i];
    const pair = content.slice(i, i + 2);
    if (python ? char === '#' : pair === '//') {
      const end = content.indexOf('\n', i);
      if (end < 0) break;
      i = end - 1;
    } else if (!python && pair === '/*') {
      const end = content.indexOf('*/', i + 2);
      if (end < 0) break;
      i = end + 1;
      result += ' ';
    } else if (char === '"' || char === "'" || char === '`') {
      // Rust 生命周期不是字符常量。
      if (ext === 'rs' && char === "'" && /[A-Za-z_]/.test(content[i + 1]) && content[i + 2] !== "'") continue;
      const quote = content.startsWith(char.repeat(3), i) ? char.repeat(3) : char;
      i += quote.length;
      while (i < content.length && !content.startsWith(quote, i)) {
        if (quote.length === 1 && char !== '`' && content[i] === '\n') break;
        i += content[i] === '\\' ? 2 : 1;
      }
      i += content[i] === '\n' ? -1 : quote.length - 1;
      result += ' ';
    } else result += char;
  }
  return result;
}

/** 只提供可复用入口的线索，参数、可见范围和实际调用仍需查看源文件。 */
export function extractHelperNames(path: string, content: string): string[] {
  const ext = path.toLowerCase().match(/\.(?:[cm]?[jt]sx?|java|cs|py|go|rs|kt|php)$/)?.[0].slice(1);
  if (!ext || /\.d\.[cm]?ts$/i.test(path)) return [];
  const names = new Set<string>();
  const add = (name?: string, owner?: string) => {
    if (!name || name === 'constructor' || name === owner || names.size >= 16) return;
    const parts = owner ? [owner, name] : [name];
    if (parts.every(part => /^[A-Za-z][$\w]{0,63}$/.test(part) && !isStandaloneCredentialCandidate(part))) names.add(parts.join('.'));
  };
  const source = declarations(content.slice(0, 64_000), ext);
  if (ext === 'py') {
    let owner: string | undefined;
    let methodIndent = 0;
    for (const line of source.split('\n')) {
      if (!line.trim()) continue;
      const indent = line.length - line.trimStart().length;
      if (!indent) {
        owner = line.match(/^class\s+(\w+)\s*[:(]/)?.[1];
        methodIndent = 0;
      } else if (owner && !methodIndent) methodIndent = indent;
      if (!indent || owner && indent === methodIndent) add(line.trimStart().match(/^(?:async\s+)?def\s+(\w+)\s*\(/)?.[1], owner);
    }
    return [...names];
  }

  // 只在模块或目标类的直接作用域识别方法，排除局部函数和调用表达式。
  let depth = 0;
  let owner: string | undefined;
  let ownerDepth = 0;
  for (const [, fragment, end] of source.matchAll(/([^{};\n]*)([{};\n]|$)/g)) {
    if (names.size === 16) break;
    const code = fragment.trim().slice(0, 512).replace(/\s+/g, ' ');
    if (/^[cm]?[jt]sx?$/.test(ext)) {
      if (!depth) {
        const match = code.match(/^export\s+(?:default\s+)?(?:abstract\s+)?class\s+([\w$]+)(?=\s|<|$)/)
          ?? (end === '{' && code.match(/^export\s+const\s+([\w$]+)\s*=\s*$/));
        if (match) owner = match[1];
        add(code.match(/^export\s+(?:default\s+)?(?:async\s+)?function\b(?:\s*\*)?\s*([\w$]+)\s*[(<]/)?.[1]);
        add(code.match(/^export\s+(?:const|let|var)\s+([\w$]+)\s*(?::[^=]+)?=\s*(?:async\s+)?(?:function\b|(?:<[^>]+>\s*)?(?:\([^)]*\)(?:\s*:[^=]+)?|[\w$]+)\s*=>)/)?.[1]);
        add(code.match(/^(?:module\.)?exports\.([\w$]+)\s*=\s*(?:async\s+)?(?:function\b|(?:\([^)]*\)|[\w$]+)\s*=>)/)?.[1]);
      } else if (owner && depth === ownerDepth) {
        add(code.match(/^(?:public\s+)?(?:static\s+)?(?:async\s+)?([\w$]+)\s*(?:<[^>]+>)?\s*\(/)?.[1], owner);
        add(code.match(/^(?:public\s+)?(?:static\s+)?([\w$]+)\s*[:=]\s*(?:async\s+)?(?:function\b|(?:\([^)]*\)|[\w$]+)\s*=>)/)?.[1], owner);
      }
    } else if (ext === 'go') {
      const method = code.match(/^func\s+(?:\((?:\w+\s+)?\*?(\w+)\)\s*)?([A-Z]\w*)\s*(?:\(|\[)/);
      if (!depth && method) add(method[2], method[1]);
    } else if (ext === 'rs') {
      if (!depth && /^impl\b/.test(code)) owner = code.match(/^impl(?:<[^>]+>)?\s+(\w+)(?=\s|<|$)/)?.[1];
      if (!depth || owner && depth === ownerDepth) add(code.match(/^pub(?:\(crate\))?\s+(?:(?:async|const)\s+)?fn\s+(\w+)\s*[(<]/)?.[1], owner);
    } else {
      const type = code.match(/^(?:(?:public|final|static|abstract|sealed|partial)\s+)*(?:class|object|struct)\s+(\w+)(?=\s|[:(<]|$)/);
      if (type && !owner) owner = type[1];
      else if (!owner || depth === ownerDepth) {
        if (ext === 'kt') add(code.match(/^(?:public\s+)?(?:suspend\s+)?fun\s+(\w+)\s*\(/)?.[1], owner);
        else if (ext === 'php') add(code.match(/^(?:public\s+)?(?:static\s+)?function\s+(\w+)\s*\(/)?.[1], owner);
        else add(code.match(/^public\s+[^=()]+?\s+(\w+)\s*(?:<[^>]+>)?\s*\(/)?.[1], owner);
      }
    }
    if (end === '{') {
      depth++;
      if (owner && !ownerDepth) ownerDepth = depth;
    } else if (end === '}') {
      depth = Math.max(0, depth - 1);
      if (depth < ownerDepth) { owner = undefined; ownerDepth = 0; }
    }
  }
  return [...names];
}

const topics: [RegExp, RegExp][] = [
  [/请求|接口|网络|远程调用/, /\b(http|https|request|api|fetch|axios|rpc|client)\b/],
  [/校验|验证|检查/, /\b(valid|validate|validation|validator|verify|check|assert)\b/],
  [/日期|时间|时区/, /\b(date|time|timestamp|datetime|day)\b/],
  [/金额|货币|价格|费用|元转分/, /\b(amount|price|money|currency|cost|cents?|yuan)\b/],
  [/格式化|格式转换/, /\b(format|formatter|fmt)\b/],
  [/登录|鉴权|认证|权限/, /\b(auth|authentication|login|permission|session)\b/],
  [/日志|埋点/, /\b(log|logger|logging|track)\b/],
  [/异常|报错|错误/, /\b(error|exception|failure)\b/],
  [/缓存|存储/, /\b(cache|storage|persist)\b/],
  [/上传|下载/, /\b(upload|download)\b/],
];

const words = (text: string) => text.replace(/([A-Z])([A-Z][a-z])/g, '$1 $2').replace(/([a-z\d])([A-Z])/g, '$1 $2')
  .toLowerCase().replace(/[^a-z\d]+/g, ' ');

/** 直指符号时优先，路径只作弱信号。无匹配返回 0，便于调用方跳过不相关入口。 */
export function helperRelevance(query: string, path: string, name: string): number {
  const text = query.slice(0, 2048);
  const symbol = words(name);
  const file = words(path.slice(-240).replace(/\.\w+$/, ''));
  const direct: string[] = text.toLowerCase().match(/[a-z_$][\w$]*/g) ?? [];
  const method = name.split('.').at(-1)!.toLowerCase();
  const symbolWords = symbol.split(' ');
  const fileWords = file.split(' ');
  let score = method.length > 2 && direct.includes(method) ? 32 : 0;
  const queryWords = new Set(words(text).split(' '));
  for (const term of queryWords) {
    if (term.length < 3 || /^(src|lib|common|shared|utils?|helpers?|the|and|for|from|with|get|set|use|add|new)$/.test(term)) continue;
    score += symbolWords.includes(term) ? 4 : fileWords.includes(term) ? 1 : 0;
  }
  for (const [intent, candidate] of topics) {
    if (intent.test(text)) score += candidate.test(symbol) ? 4 : candidate.test(file) ? 1 : 0;
  }
  return score;
}
