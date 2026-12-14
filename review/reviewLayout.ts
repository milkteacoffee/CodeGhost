// SPDX-License-Identifier: Apache-2.0
export interface ReviewLine {
  kind: 'add' | 'del' | 'hunk' | 'meta' | 'ctx';
  oldLine: number | null;
  newLine: number | null;
}
export type ReviewPair = {header: number} | {left?: number; right?: number};

/** Preserve indices so highlights, comments and original line numbers share one identity. */
export function splitReview(lines: readonly ReviewLine[]): ReviewPair[] {
  const output: ReviewPair[] = [];
  let i = 0;
  while (i < lines.length) {
    const kind = lines[i].kind;
    if (kind === 'meta' || kind === 'hunk') { output.push({header: i++}); continue; }
    if (kind === 'ctx') { output.push({left:i, right:i}); i++; continue; }
    if (kind !== 'add' && kind !== 'del') throw new TypeError('Unknown review line at ' + i);
    const start = i;
    while (lines[i]?.kind === 'del') i++;
    const mid = i;
    while (lines[i]?.kind === 'add') i++;
    for (let n = 0; n < Math.max(mid - start, i - mid); n++) {
      output.push({left: start + n < mid ? start + n : undefined, right: mid + n < i ? mid + n : undefined});
    }
  }
  return output;
}

export function reviewFeedback(path: string, staged: boolean | undefined, lines: readonly ReviewLine[], notes: ReadonlyMap<number,string>) {
  const entries = [...notes].sort(([a],[b]) => a-b).flatMap(([index, body]) => {
    const row = lines[index];
    if (!row || !body.trim() || (row.newLine == null && row.oldLine == null)) return [];
    const location = row.newLine == null ? '原行 ' + row.oldLine : '新行 ' + row.newLine;
    return ['- ' + location + ' · ' + body.trim().replace(/\r?\n/g, '\n  ')];
  });
  if (!entries.length) return '';
  return ['### ' + path.replace(/[\r\n]/g,' ') + (staged === undefined ? '（任务变更）' : staged ? '（已暂存）' : '（未暂存）'), ...entries].join('\n');
}
