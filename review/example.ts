// SPDX-License-Identifier: Apache-2.0
import { splitReview, reviewFeedback, type ReviewLine } from './reviewLayout.ts';

const rows: ReviewLine[] = [
  { kind: 'del', oldLine: 12, newLine: null },
  { kind: 'add', oldLine: null, newLine: 12 },
  { kind: 'add', oldLine: null, newLine: 13 },
];
console.log(splitReview(rows));
console.log(reviewFeedback('example.ts', false, rows, new Map([[2, '请补充空值测试。']])));
