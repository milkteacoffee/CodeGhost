export interface NumberedDiffLine {
  text: string;
  kind: 'add' | 'del' | 'hunk' | 'ctx' | 'meta';
  oldLine: number | null;
  newLine: number | null;
}

/** 行号来自每个 unified diff hunk，文件头和无换行标记不推进计数。 */
export function numberDiffLines(lines: string[]): NumberedDiffLine[] {
  let oldLine = 0, newLine = 0, inHunk = false;
  return lines.map(text => {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (header) {
      oldLine = Number(header[1]); newLine = Number(header[2]); inHunk = true;
      return { text, kind: 'hunk', oldLine: null, newLine: null };
    }
    if (/^(diff |index )/.test(text)) inHunk = false;
    if (!inHunk || text.startsWith('\\') || !/^[ +-]/.test(text)) return { text, kind: 'meta', oldLine: null, newLine: null };
    if (text.startsWith('+')) return { text, kind: 'add', oldLine: null, newLine: newLine++ };
    if (text.startsWith('-')) return { text, kind: 'del', oldLine: oldLine++, newLine: null };
    return { text, kind: 'ctx', oldLine: oldLine++, newLine: newLine++ };
  });
}
