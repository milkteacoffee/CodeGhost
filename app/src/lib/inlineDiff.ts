export interface DiffSegment { text: string; changed: boolean }
interface DiffRow { kind: string; text: string }
const MAX_LINE_CHARACTERS = 2_048;
const MAX_PAIR_WORK = 65_536;
const MAX_REVIEW_WORK = 1_000_000;

function segments(points: string[], changed: Set<number>): DiffSegment[] {
  const result: DiffSegment[] = [];
  points.forEach((text, index) => {
    const marked = changed.has(index), last = result.at(-1);
    if (last && last.changed === marked) last.text += text;
    else result.push({ text, changed: marked });
  });
  return result;
}

/** 按Unicode码点比较，先剥离公共首尾；超限保留整行背景，不拆坏emoji或截断原文。 */
export function compareInlineText(before: string, after: string, budget = MAX_PAIR_WORK): {
  before?: DiffSegment[]; after?: DiffSegment[]; work: number;
} {
  if (before === after || before.length > MAX_LINE_CHARACTERS || after.length > MAX_LINE_CHARACTERS) return { work: 0 };
  const left = Array.from(before), right = Array.from(after);
  let start = 0, oldEnd = left.length, newEnd = right.length;
  while (start < Math.min(oldEnd, newEnd) && left[start] === right[start]) start++;
  while (oldEnd > start && newEnd > start && left[oldEnd - 1] === right[newEnd - 1]) { oldEnd--; newEnd--; }
  const oldSize = oldEnd - start, newSize = newEnd - start, work = oldSize * newSize;
  if (work > Math.min(budget, MAX_PAIR_WORK)) return { work: 0 };
  const width = newSize + 1, table = new Uint16Array((oldSize + 1) * width);
  for (let i = oldSize - 1; i >= 0; i--) {
    for (let j = newSize - 1; j >= 0; j--) {
      table[i * width + j] = left[start + i] === right[start + j]
        ? table[(i + 1) * width + j + 1] + 1
        : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
    }
  }
  const deleted = new Set<number>(), inserted = new Set<number>();
  let i = 0, j = 0;
  while (i < oldSize || j < newSize) {
    if (i < oldSize && j < newSize && left[start + i] === right[start + j]) { i++; j++; }
    else if (i < oldSize && (j === newSize || table[(i + 1) * width + j] >= table[i * width + j + 1])) {
      deleted.add(start + i++);
    } else inserted.add(start + j++);
  }
  return { before: segments(left, deleted), after: segments(right, inserted), work };
}

/** 仅在连续替换块的两侧行数相等时逐行比较，避免将独立新增行冒充对应修改。 */
export function inlineDiffRows(rows: readonly DiffRow[]): Array<DiffSegment[] | undefined> {
  const result: Array<DiffSegment[] | undefined> = new Array(rows.length);
  let budget = MAX_REVIEW_WORK, cursor = 0;
  while (cursor < rows.length) {
    if (!['add', 'del'].includes(rows[cursor].kind)) { cursor++; continue; }
    const removed: number[] = [], added: number[] = [];
    while (cursor < rows.length && ['add', 'del'].includes(rows[cursor].kind)) {
      (rows[cursor].kind === 'del' ? removed : added).push(cursor++);
    }
    if (removed.length !== added.length) continue;
    for (let index = 0; index < removed.length; index++) {
      const oldIndex = removed[index], newIndex = added[index];
      const pair = compareInlineText(rows[oldIndex].text, rows[newIndex].text, budget);
      budget -= pair.work;
      result[oldIndex] = pair.before; result[newIndex] = pair.after;
    }
  }
  return result;
}
