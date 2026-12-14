import type { Turn } from './protocol';

export interface SearchOptions { matchCase: boolean; wholeWord: boolean; regex: boolean }
/** 查询长度和正则结构有界，拒绝嵌套重复等可能阻塞 Webview 的表达式。 */
export function searchConversation(turns: Turn[], query: string, options: SearchOptions): { ids: number[]; error: string } {
  if (!query) return {ids:[],error:''};
  if (query.length > 160) return {ids:[],error:'搜索内容最多160字。'};
  let pattern = query.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  if (options.regex) {
    // 安全子集支持字符集、锚点、边界及单层重复，不运行回溯爆炸结构。
    if (/[()|]|\\[1-9]/.test(query) || (query.match(/(?<!\\)[*+{]/g)??[]).length > 1
      || /(?<!\\)[*+{]/.test(query) && !query.startsWith('^')) {
      return {ids:[],error:'此正则结构较复杂，请拆分查询或使用普通文本搜索。'};
    }
    pattern=query;
  }
  try {
    new RegExp(pattern,options.matchCase?'u':'iu');
    const expression=new RegExp(options.wholeWord?'(?<![\\p{L}\\p{N}_])(?:'+pattern+')(?![\\p{L}\\p{N}_])':pattern,options.matchCase?'u':'iu');
    return {ids:turns.filter(turn=>[turn.text,turn.reply,turn.thinking,...turn.tools.map(tool=>tool.name+' '+tool.preview+' '+tool.summary)]
      .some(value=>expression.test(value))).map(turn=>turn.id),error:''};
  } catch { return {ids:[],error:'正则表达式无效。'}; }
}
