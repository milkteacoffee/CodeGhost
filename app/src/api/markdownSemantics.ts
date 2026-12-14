import type { Root, RootContent } from 'mdast';

const explicitError = /(?:\b(?:SANDBOX_PREPARATION_TIMEOUT|CHECKPOINT_PATH_IS_DIRECTORY|WINDOWS_SHELL_ARGUMENTS_REQUIRED|EACCES|EPERM|ENOENT|ECONNRESET|ETIMEDOUT)\b|project could not be found(?: or you don['’]t have permission)?|permission denied|fatal: [^\n。]{1,180})/i;
const pathValue = /^(?:[a-z]:[\\/]|\.{1,2}[\\/]|\/[^/\s])[^\n]*$|^(?:[\w.@-]+[\\/])+[\w.@-]+$|^[\w@.-]+\.(?:tsx?|jsx?|json|ya?ml|java|php|py|rs|go|bat|cmd|ps1|sh|md|toml|xml|sql|css|html|log)$/i;
const bareDomain = /(?<![\w@.\x2f-])(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:com|cn|net|org|io|dev|ai|app|tech|co|me|gov|edu)\b(?:\/[\w@./?=&#%+~-]*)?/i;

export function inlineCodeKind(text: string): 'error' | 'path' | 'command' {
  if (explicitError.test(text)) return 'error';
  if (!/\s|:\/\//.test(text) && !/^\d+\/\d+$/.test(text) && pathValue.test(text)) return 'path';
  return 'command';
}

/** 只增强Markdown文字节点；不触碰链接、HTML、代码块及其安全处理。 */
export function remarkSemanticText() {
  return (tree: Root) => {
    const walk = (node: { type: string; children?: RootContent[] }) => {
      if (!node.children || ['link', 'linkReference', 'code', 'inlineCode', 'html', 'image', 'imageReference'].includes(node.type)) return;
      node.children = node.children.flatMap(child => {
        if (child.type !== 'text') { walk(child as typeof node); return [child]; }
        const pieces: RootContent[] = [];
        // 限定长度、无嵌套回溯；普通“失败”不被误判为系统错误。
        const pattern = new RegExp(explicitError.source + '|' + bareDomain.source + '|(?:[A-Za-z]:[\\\\/]|\\.{1,2}/)[\\w@./\\\\-]{1,240}|(?:[\\w@.-]+/)+[\\w@.-]+\\.(?:tsx?|jsx?|json|ya?ml|java|php|py|rs|go|bat|cmd|ps1|sh|md|xml|sql)\\b', 'gi');
        let cursor = 0;
        for (const match of child.value.matchAll(pattern)) {
          if (match.index! > cursor) pieces.push({ type: 'text', value: child.value.slice(cursor, match.index) });
          if (bareDomain.test(match[0]) && !explicitError.test(match[0])) pieces.push({ type: 'link', url: 'https://' + match[0], children: [{ type: 'text', value: match[0] }] });
          else pieces.push({ type: 'emphasis', children: [{ type: 'text', value: match[0] }],
            data: { hName: 'span', hProperties: { className: [explicitError.test(match[0]) ? 'md-semantic-error' : 'md-semantic-path'] } } });
          cursor = match.index! + match[0].length;
        }
        if (!pieces.length) return [child];
        if (cursor < child.value.length) pieces.push({ type: 'text', value: child.value.slice(cursor) });
        return pieces;
      });
    };
    walk(tree);
  };
}
