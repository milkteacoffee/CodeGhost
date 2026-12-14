import type { Session } from '../data/types';
import { redactCredentialText } from './credentialRedaction';

const keyPattern = /\bsk-[A-Za-z0-9_-]{8,}/g;
const passwordPattern = /\b(?:password|passwd|pwd)["']?\s*[:=]\s*(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;]+)/gi;
const privateIpPattern = /\b(?:10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2})\b/g;
const line = (text: string) => text.replace(/[\r\n\u2028\u2029]/g, ' ').replace(/\0/g, '');

/** 分享摘要不包含思考、原始工具输出、配置和会话控制数据；不读取磁盘补造 Diff。 */
export function generateShareContent(session: Session, now = new Date()): string {
  if (session.messages.some(message => message.historyRef)) throw new Error('会话历史尚未读全，不能生成不完整的分享摘要');
  const initial = session.messages.find(message => message.t === 'user');
  const last = session.messages.findLast(message => ['agent', 'text', 'done'].includes(message.t) && message.text?.trim());
  const pending = session.status === 'run' || Boolean(last?.partialResponse || last?.taskInterruption) || session.messages.findLastIndex(message => message.t === 'user') > (last ? session.messages.indexOf(last) : -1);
  const paths = [...new Set(session.messages.flatMap(message => message.artifacts ?? [])
    .filter(item => ['change', 'deletion'].includes(item.kind) && item.status === 'ok' && item.path).map(item => item.path!))];
  const verification = !pending ? last?.verification : undefined;
  const checks = verification?.checks?.length ? verification.checks : verification ? [verification] : [];
  const verified = verification?.status === 'passed' && checks.every(check => check.status === 'passed' && check.exitCode === 0)
    && (verification.exitCode == null || verification.exitCode === 0);
  const state = pending ? '本轮尚未完成，不能视为验证通过' : !verification || verification.status === 'not-run' ? '未验证'
    : verified
      ? '已通过（会话记录的命令退出码为 0；不代表导出时重新验证）' : verification.status === 'failed' ? '验证失败' : '缺少成功退出码，未确认通过';
  const content = '# 会话分享：' + line(session.title) + '\n> 导出自 CodeGhost · ' + now.toLocaleString('zh-CN', { hour12: false })
    + '\n\n## 👤 用户需求\n\n' + (initial?.text || '未记录初始需求')
    + '\n\n## 🤖 Agent 结论\n\n' + (pending ? '> 本轮尚未完成；以下是最近一条已保存回复，不代表本轮最终结论。\n\n' : '')
    + (last?.text || '尚无已保存的 Agent 结论')
    + '\n\n## 🛠️ 执行记录与代码变更\n\n- **变更文件**：会话中有明确成功变更记录的文件共 ' + paths.length + ' 个\n- **验证状态**：' + state
    + (paths.length ? '\n\n' + paths.slice(0, 64).map(path => '- ' + line(path).replace(/[\u0060<>]/g, '_')).join('\n') : '')
    + (paths.length > 64 ? '\n\n仅列出前 64 个文件，另有 ' + (paths.length - 64) + ' 个未展开。' : '') + '\n';
  if (new TextEncoder().encode(content).length > 1024 * 1024) throw new Error('分享摘要超过 1 MiB，请使用会话菜单导出完整记录；没有截断正文');
  return content;
}

/** 检测仅返回类别，确认框、日志和通知中不回显命中的敏感值。 */
export function inspectSharePrivacy(content: string): string[] {
  const categories: string[] = [];
  if (content.match(keyPattern)) categories.push('API Key');
  if (content.match(passwordPattern)) categories.push('密码字段');
  if (content.match(privateIpPattern)) categories.push('内网 IP');
  if (redactCredentialText(content) !== content && !categories.includes('API Key')) categories.push('凭据或认证字段');
  return categories;
}

export function redactShareContent(content: string): string {
  return redactCredentialText(content).replace(keyPattern, '[API Key 已脱敏]').replace(passwordPattern, '[密码字段已脱敏]').replace(privateIpPattern, '[内网 IP 已脱敏]');
}
