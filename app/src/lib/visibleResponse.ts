/** Hide protocol blocks without altering the history sent to the model. */
export function visibleResponse(text: string): string {
  // Ordinary streamed prose needs only trailing-whitespace normalization.
  // Avoid running every protocol regex over each accumulated text snapshot.
  // Any new filter marker below must also be included in this guard.
  if (!text.includes('```') && !text.includes('已请求执行工具')) return text.trimEnd();
  let visible = text.replace(/```(?:tool|plan)\b[^\n]*\n[\s\S]*?```/gi, '');
  const pending = visible.search(/```(?:tool|plan)\b/i);
  if (pending >= 0) visible = visible.slice(0, pending);
  visible = visible.replace(/(?:^|\n)```(?:t(?:o(?:o(?:l)?)?)?|p(?:l(?:a(?:n)?)?)?)$/i, '');
  return visible.replace(/^已请求执行工具[：:][^\n]*(?:\n|$)/gm, '').trimEnd();
}
