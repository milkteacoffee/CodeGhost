import type { DiffSegment } from '../lib/inlineDiff';
import './inline-diff.css';

/** React转义源代码，标记不添加字符，保持原文选择与复制。 */
export function InlineDiffText({ text, segments }: { text: string; segments?: DiffSegment[] }) {
  return segments ? segments.map((segment, index) => segment.changed
    ? <span className="cg-diff-changed" key={index}>{segment.text}</span> : segment.text) : text;
}
