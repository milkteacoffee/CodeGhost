/** 仅用于迁移既有场景数据：线上的模拟响应必须是标准 tool_calls，产品不导入此文件。 */
export function nativeToolDelta(content: string) {
  const calls: Array<{ index: number; id: string; type: string; function: { name: string; arguments: string } }> = [];
  const text = content.replace(/```tool\s*\n([\s\S]*?)\n```/g, (_block, json: string) => {
    const call = JSON.parse(json);
    const index = calls.length;
    calls.push({ index, id: `fixture_${index}`, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.arguments || {}) } });
    return '';
  });
  return calls.length ? { content: text, tool_calls: calls } : { content };
}
