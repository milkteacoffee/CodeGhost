import type { Message, Session } from '../data/types';
import { redactCredentialData } from './credentialRedaction';
import { restoreDesktopStopRecord } from './desktopFailure';

const MAX_IMPORT_TEXT = 4 * 1024 * 1024;
const MAX_IMPORT_MESSAGES = 500;
const MAX_IMPORTED_MESSAGE_TEXT = 128 * 1024;

export interface ImportedSessionMarkdown {
  title: string;
  model: string;
  sourceWorkspace: string;
  lastVerification?: import('../data/types').VerificationRecord;
  messages: Message[];
}

const ERROR_TEXT_LABEL = '原始错误（历史记录）：';
const STOP_HISTORY_LABEL = '停止观测（仅作历史展示，不恢复权限或运行状态）：';

function errorMarkdown(message: Message): string {
  const record = restoreDesktopStopRecord(message.stopRecord);
  if (message.stopRecord && !record) throw new Error('停止历史记录格式无效，无法完整导出');
  const text = (message.text ?? record?.primaryError ?? '').replace(/\r\n?/g, '\n');
  if (text.includes('\0')) throw new Error('错误正文包含不支持的二进制内容');
  // 每行引用，错误里的会话标题、分隔线和代码围栏不能变成新的消息边界。
  const quoted = text.split('\n').map(line => '> ' + line).join('\n');
  const stop = record ? `\n\n${STOP_HISTORY_LABEL}\n\n\`\`\`codeghost-stop-history\n${JSON.stringify({ format: 'codeghost-stop-history', version: 1, record }, null, 2)}\n\`\`\`` : '';
  const body = `${ERROR_TEXT_LABEL}\n\n${quoted}${stop}`;
  if (new TextEncoder().encode(body).byteLength > MAX_IMPORTED_MESSAGE_TEXT) {
    throw new Error('本条错误记录超过 128 KB Markdown 迁移上限，请使用便携 JSON 导出或减少记录');
  }
  return `## 执行错误\n\n${body}`;
}

function parseErrorMarkdown(body: string): Message {
  const prefix = ERROR_TEXT_LABEL + '\n\n';
  if (!body.startsWith(prefix)) return { t: 'error', text: body.trim() };
  const lines = body.slice(prefix.length).split('\n');
  let count = 0;
  const text: string[] = [];
  while (count < lines.length && /^>(?: |$)/.test(lines[count])) {
    text.push(lines[count] === '>' ? '' : lines[count].slice(2));
    count++;
  }
  if (!count) throw new Error('执行错误历史正文格式无效');
  const remaining = lines.slice(count).join('\n').trim();
  let stopRecord: Message['stopRecord'];
  if (remaining) {
    const marker = STOP_HISTORY_LABEL + '\n\n```codeghost-stop-history\n';
    if (!remaining.startsWith(marker) || !remaining.endsWith('\n```')) throw new Error('停止历史记录格式无效');
    let data: unknown;
    try { data = JSON.parse(remaining.slice(marker.length, -4)); }
    catch { throw new Error('停止历史记录不是有效 JSON'); }
    const row = data && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : undefined;
    if (row?.format !== 'codeghost-stop-history' || row.version !== 1) throw new Error('不支持此停止历史记录版本');
    stopRecord = restoreDesktopStopRecord(row.record);
    if (!stopRecord) throw new Error('停止历史事实无效，无法恢复展示');
  }
  // 只恢复消息数据；不将外部记录标记为当前执行失败，不恢复工作区或进程控制。
  return { t: 'error', text: text.join('\n'), ...(stopRecord ? { stopRecord } : {}) };
}

function messageMarkdown(message: Message): string {
  if (message.t === 'error') return errorMarkdown(message);
  if (message.t === 'activity' && message.activity) {
    const activity = message.activity;
    const rows = activity.entries.map(entry => `- ${entry.label}${entry.file ? `：${entry.file}` : ''} [${entry.status}]${entry.finishedAt !== undefined ? ` · ${Math.max(0, entry.finishedAt - entry.startedAt)} ms` : ''}${entry.exitCode !== undefined ? ` · 退出码 ${entry.exitCode}` : ''}${entry.summary ? ` · ${entry.summary}` : ''}`).join('\n');
    return `## 开发过程\n\n${activity.detail}\n\n${rows}${activity.omittedEntries ? `\n\n较早的 ${activity.omittedEntries} 条记录已精简。` : ''}`;
  }
  if (message.t === 'user') return `## 用户\n\n${message.text || ''}`;
  if (message.t === 'agent' || message.t === 'text' || message.t === 'done') {
    const thinking = message.thinking?.trim()
      ? `> 模型返回的思考过程\n>\n${message.thinking.trim().split('\n').map(line => `> ${line}`).join('\n')}\n\n`
      : '';
    const metrics = message.usage || message.durationMs !== undefined
      ? `\n\n---\n\n本轮统计：输入 ${message.usage?.inputTokens ?? 0} tokens · 输出 ${message.usage?.outputTokens ?? 0} tokens${message.durationMs !== undefined ? ` · 耗时 ${message.durationMs} ms` : ''}`
      : '';
    const routes = message.usageByRoute?.map(route => `\n- ${route.phase === 'architect' ? '规划' : '执行'} · ${route.providerId} / ${route.model}：输入 ${route.inputTokens}，输出 ${route.outputTokens} tokens`).join('') || '';
    return `## CodeGhost\n\n${thinking}${message.text || ''}${metrics}${routes ? `\n\n模型用量明细：\n${routes}` : ''}`;
  }
  if (message.t === 'plan' && message.plan) {
    const steps = message.plan.steps.map(step => `- [${step.s === 'done' ? 'x' : ' '}] ${step.text}${step.evidence ? `\n  模型报告（非独立验收）：${step.evidence.replace(/\n/g, '\n  ')}` : ''}`).join('\n');
    return `## 执行计划\n\n${message.plan.summary}\n\n${steps}`;
  }
  if (message.t === 'tools') {
    if (message.actionPrompt) {
      const prompt = message.actionPrompt;
      const selected = prompt.actions.find(action => action.value === prompt.selected)?.label;
      return `## 工具活动\n\nAgent提问：${prompt.question}\n\n${selected ? '用户选择了：' + selected : '提问未回答或已取消'}\n\n该选择仅为回答，不授予工具执行权限。`;
    }
    const tools = (message.rows || []).map(row => `- ${row.text || '工具调用'}${row.path ? `：\`${row.path}\`` : ''}`).join('\n');
    return tools ? `## 工具活动\n\n${tools}` : '';
  }
  return '';
}

const MARKDOWN_FORMAT = 'codeghost-markdown-v2';
const SECTION_SEPARATOR = '\n\n---\n\n';
const FRAME_END = '\n<!-- codeghost-message:end -->';
const SECTION_TYPES = { 用户: 'user', CodeGhost: 'text', 执行计划: 'plan', 工具活动: 'tools', 开发过程: 'activity', 执行错误: 'error' } as const;

function checkedSection(section: string) {
  const heading = section.match(/^## (用户|CodeGhost|执行计划|工具活动|开发过程|执行错误)\n\n/);
  if (!heading) throw new Error('Markdown 消息节标题无效');
  const body = section.slice(heading[0].length);
  if (section.includes('\0')) throw new Error('会话正文包含不支持的二进制内容');
  if (new TextEncoder().encode(body).byteLength > MAX_IMPORTED_MESSAGE_TEXT) throw new Error('本条消息超过 128 KB Markdown 迁移上限');
  const label = heading[1] as keyof typeof SECTION_TYPES;
  return { label, type: SECTION_TYPES[label], body };
}

function frameSection(section: string): string {
  const normalized = section.replace(/\r\n?/g, '\n');
  const { type } = checkedSection(normalized);
  // 长度单位为UTF-16码元；只读取明确范围，正文可包含任意标题和同名标记。
  return `<!-- codeghost-message:v2 type=${type} chars=${normalized.length} -->\n${normalized}${FRAME_END}`;
}

function parseFramedMessages(value: string): Message[] {
  const messages: Message[] = [];
  let offset = 0;
  while (offset < value.length) {
    const frame = value.slice(offset).match(/^<!-- codeghost-message:v2 type=(user|text|plan|tools|activity|error) chars=([1-9]\d{0,6}) -->\n/);
    if (!frame) throw new Error('Markdown 消息边界记录无效或不完整');
    if (messages.length >= MAX_IMPORT_MESSAGES) throw new Error(`会话消息超过 ${MAX_IMPORT_MESSAGES} 条导入上限`);
    const length = Number(frame[2]);
    if (length > MAX_IMPORTED_MESSAGE_TEXT + 64) throw new Error('本条消息超过 128 KB Markdown 迁移上限');
    const start = offset + frame[0].length;
    const end = start + length;
    if (end > value.length || value.slice(end, end + FRAME_END.length) !== FRAME_END) throw new Error('Markdown 消息长度或结束边界不一致');
    const { label, type, body } = checkedSection(value.slice(start, end));
    if (type !== frame[1]) throw new Error('Markdown 消息类型与节标题不一致');
    messages.push(label === '执行错误' ? parseErrorMarkdown(body) : label === '用户' ? { t: 'user', text: body }
      : { t: 'text', text: `${['执行计划', '工具活动', '开发过程'].includes(label) ? `【导入的${label}】\n\n` : ''}${body}` });
    offset = end + FRAME_END.length;
    if (value.slice(offset) === '\n' || offset === value.length) break;
    if (value.slice(offset, offset + SECTION_SEPARATOR.length) !== SECTION_SEPARATOR) throw new Error('Markdown 消息间隔无效，存在额外或丢失内容');
    offset += SECTION_SEPARATOR.length;
    if (offset === value.length) throw new Error('Markdown 最后一条消息边界不完整');
  }
  if (!messages.length) throw new Error('没有找到可导入的 CodeGhost 会话消息');
  return messages;
}

export function sessionToMarkdown(session: Session): string {
  if (session.messages.some(message => message.historyRef)) throw new Error('请先按页读取完整历史，再导出会话');
  session = redactCredentialData(session);
  // 元数据只占一行，避免标题/模型/路径中换行伪造消息框架或版本声明。
  const headerText = (value: string) => value.replace(/[\r\n\u2028\u2029]/g, ' ').replace(/\0/g, '');
  const metadata = [
    `# ${headerText(session.title)}`,
    '',
    `- 导出时间：${new Date().toLocaleString('zh-CN', { hour12: false })}`,
    `- 迁移格式：${MARKDOWN_FORMAT}`,
    `- 模型：${headerText(session.model || '未记录')}`,
    `- 工作区：${headerText(session.workspacePath || '未记录')}`,
    `- 状态：${headerText(session.badge?.[1] || session.status)}`,
    ...(session.lastVerification ? [`- 最近验证：${session.lastVerification.status === 'passed' ? '通过' : session.lastVerification.status === 'failed' ? '失败' : '未运行'}${session.lastVerification.command ? ` · ${headerText(session.lastVerification.command)}` : ''}`] : []),
    ...(session.parentSessionId ? [`- 来源会话：${headerText(session.parentSessionId)}`] : []),
  ];
  const sections = session.messages.map(messageMarkdown).filter(Boolean);
  if (sections.length > MAX_IMPORT_MESSAGES) throw new Error(`会话消息超过 ${MAX_IMPORT_MESSAGES} 条 Markdown 迁移上限`);
  if (!sections.length) throw new Error('没有找到可导出的 CodeGhost 会话消息');
  const content = `${metadata.join('\n')}${SECTION_SEPARATOR}${sections.map(frameSection).join(SECTION_SEPARATOR)}\n`;
  if (new TextEncoder().encode(content).byteLength > MAX_IMPORT_TEXT) throw new Error('会话正文超过 4 MB Markdown 迁移上限');
  return content;
}

export function safeSessionFileName(title: string): string {
  const value = title.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim().slice(0, 80);
  return `${value || 'CodeGhost-会话'}.md`;
}

export function exportSessionMarkdown(path: string, content: string): Promise<void> {
  const invoke = window.__TAURI__?.core?.invoke ?? window.__TAURI_INTERNALS__?.invoke;
  if (!invoke) throw new Error('会话导出仅在 CodeGhost 桌面版中可用');
  return invoke('export_session_markdown', { path, content }) as Promise<void>;
}

export function readSessionMarkdown(path: string): Promise<string> {
  const invoke = window.__TAURI__?.core?.invoke ?? window.__TAURI_INTERNALS__?.invoke;
  if (!invoke) throw new Error('会话导入仅在 CodeGhost 桌面版中可用');
  return invoke('read_session_markdown', { path }) as Promise<string>;
}

export function readSessionFile(path: string): Promise<string> {
  const invoke = window.__TAURI__?.core?.invoke ?? window.__TAURI_INTERNALS__?.invoke;
  if (!invoke) throw new Error('会话导入仅在 CodeGhost 桌面版中可用');
  return invoke('read_session_file', { path }) as Promise<string>;
}

function metadataValue(header: string, label: string): string {
  const match = header.match(new RegExp(`^- ${label}：(.+)$`, 'm'));
  const value = match?.[1]?.trim() || '';
  return value === '未记录' ? '' : value;
}

/**
 * 只解析 CodeGhost 自己导出的可读 Markdown。导入内容只恢复为消息记录，
 * 文件、工具状态和原工作区授权都不会从外部文档恢复。
 */
export function parseSessionMarkdown(content: string): ImportedSessionMarkdown {
  if (new TextEncoder().encode(content).byteLength > MAX_IMPORT_TEXT) {
    throw new Error('会话正文超过 4 MB 本地持久化上限');
  }
  const normalized = content.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (normalized.includes('\0')) throw new Error('会话文件包含不支持的二进制内容');
  const title = normalized.match(/^# ([^\n]+)(?:\n|$)/)?.[1]?.trim().slice(0, 120) || '';
  if (!title) throw new Error('无法识别 CodeGhost 会话标题');

  const headerEnd = normalized.indexOf(SECTION_SEPARATOR);
  const declaredHeader = normalized.slice(0, headerEnd >= 0 ? headerEnd : normalized.indexOf('\n<!-- codeghost-message:') >= 0
    ? normalized.indexOf('\n<!-- codeghost-message:') : normalized.length);
  const formats = declaredHeader.split('\n').filter(line => line.startsWith('- 迁移格式：'));
  if (formats.length) {
    if (formats.length !== 1 || formats[0] !== `- 迁移格式：${MARKDOWN_FORMAT}`) throw new Error('不支持此 Markdown 会话迁移格式版本');
    if (headerEnd < 0 || !declaredHeader.includes('- 导出时间：') || !declaredHeader.includes('- 状态：')) throw new Error('Markdown 会话头部边界无效');
    return { title, model: metadataValue(declaredHeader, '模型'), sourceWorkspace: metadataValue(declaredHeader, '工作区'),
      lastVerification: parseVerificationMetadata(declaredHeader), messages: parseFramedMessages(normalized.slice(headerEnd + SECTION_SEPARATOR.length)) };
  }
  if (headerEnd >= 0 && normalized.slice(headerEnd + SECTION_SEPARATOR.length).startsWith('<!-- codeghost-message:v2 ')) {
    throw new Error('Markdown 消息边界缺少迁移格式声明');
  }

  const marker = /^## (用户|CodeGhost|执行计划|工具活动|开发过程|执行错误)[ \t]*$/gm;
  // Markdown消息标题必须在真实LF行首；JSON/引用正文中的Unicode分隔符不是消息边界。
  const sections = [...normalized.matchAll(marker)].filter(section => section.index === 0 || normalized[section.index! - 1] === '\n');
  const firstSection = sections[0]?.index ?? -1;
  if (firstSection < 0) throw new Error('没有找到可导入的 CodeGhost 会话消息');
  const header = normalized.slice(0, firstSection);
  if (!header.includes('- 导出时间：') || !header.includes('- 状态：')) {
    throw new Error('文件不是 CodeGhost 导出的会话记录');
  }
  if (sections.length > MAX_IMPORT_MESSAGES) throw new Error(`会话消息超过 ${MAX_IMPORT_MESSAGES} 条导入上限`);

  const messages = sections.map((section, index): Message | null => {
    const start = (section.index || 0) + section[0].length;
    const end = sections[index + 1]?.index ?? normalized.length;
    const body = normalized.slice(start, end)
      .replace(/^\n+/, '')
      .replace(/\n+---\s*$/, '')
      .replace(/\n+$/, '');
    const text = section[1] === '执行错误' ? body.trim() : normalized.slice(start, end)
      .replace(/^\s*---\s*/, '').replace(/\s*---\s*$/, '').trim();
    if (!text) return null;
    if (new TextEncoder().encode(section[1] === '执行错误' ? body : text).byteLength > MAX_IMPORTED_MESSAGE_TEXT) {
      throw new Error(`第 ${index + 1} 条消息超过 128 KB 导入上限`);
    }
    if (section[1] === '执行错误') return parseErrorMarkdown(body);
    if (section[1] === '用户') return { t: 'user', text };
    const prefix = ['执行计划', '工具活动', '开发过程'].includes(section[1]) ? `【导入的${section[1]}】\n\n` : '';
    return { t: 'text', text: `${prefix}${text}` };
  }).filter((message): message is Message => Boolean(message));
  if (!messages.length) throw new Error('没有找到非空的 CodeGhost 会话消息');

  return {
    title,
    model: metadataValue(header, '模型'),
    sourceWorkspace: metadataValue(header, '工作区'),
    lastVerification: parseVerificationMetadata(header),
    messages,
  };
}

function parseVerificationMetadata(header: string): import('../data/types').VerificationRecord | undefined {
  const value = metadataValue(header, '最近验证');
  if (!value) return undefined;
  const status = value.startsWith('通过') ? 'passed' : value.startsWith('失败') ? 'failed' : 'not-run';
  const command = value.split('·').slice(1).join('·').trim();
  return { status, command: command || undefined };
}
