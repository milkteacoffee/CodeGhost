import { redactCredentialData, redactCredentialText } from './credentialRedaction';
import type { Session, TaskSnapshot } from '../data/types';
import { captureTaskSnapshot } from './taskSafety';

export interface HandoffPackage {
  format: 'codeghost-handoff'; version: 1; createdAt: string;
  title: string; objective: string; rules: string[]; pending: string[]; sources: string[];
  checks: Array<{ cmd: string; args: string[] }>;
  files: Array<{ path: string; fingerprint: string }>;
  exclusions: 'no-transcript-no-credentials-no-approvals';
}
const MAX=256*1024;
export function handoffPath(path: string): boolean {
  return Boolean(path) && path.length<=512 && !/[\\:]/.test(path) && ![...path].some(c=>c.charCodeAt(0)<32) && !path.startsWith('/')
    && path.split('/').every(p=>Boolean(p)&&p!=='.'&&p!=='..')
    && !/(?:^|\/)(?:\.env(?:\..*)?|\.git|\.ssh|\.aws|\.gnupg|id_rsa|id_ed25519|credentials)(?:\/|$)/i.test(path);
}
const text=(v: unknown,max=8192)=>{if(typeof v!=='string'||v.length>max||[...v].some(c=>c.charCodeAt(0)<32&&!['\t','\n','\r'].includes(c)))throw Error('续办包文字字段无效或超限');return redactCredentialText(v);};
const list=(v:unknown,max=100)=>{if(!Array.isArray(v)||v.length>max)throw Error('续办包列表无效或超限');return v.map(item=>text(item));};
export function validateHandoff(value: unknown): HandoffPackage {
  if(!value||typeof value!=='object')throw Error('续办包格式无效');const v=value as HandoffPackage;
  if(v.format!=='codeghost-handoff'||v.version!==1||v.exclusions!=='no-transcript-no-credentials-no-approvals'
    ||!Number.isFinite(Date.parse(v.createdAt)))throw Error('不支持的续办包版本或安全边界');
  if(!Array.isArray(v.files)||v.files.length>128||!Array.isArray(v.checks)||v.checks.length>32)throw Error('文件或检查入口超限');
  const seen=new Set<string>();
  const files=v.files.map(f=>{if(!f||!handoffPath(f.path)||seen.has(f.path.toLowerCase())||!(f.fingerprint==='missing'||/^sha256:[a-f0-9]{64}$/.test(f.fingerprint)))throw Error('文件路径、指纹无效或重复');seen.add(f.path.toLowerCase());return{path:f.path,fingerprint:f.fingerprint};});
  return {format:v.format,version:1,createdAt:new Date(v.createdAt).toISOString(),title:text(v.title,120),objective:text(v.objective),
    rules:list(v.rules),pending:list(v.pending),sources:list(v.sources,32),files,
    checks:v.checks.map(c=>({cmd:text(c.cmd,1024),args:list(c.args,64)})),exclusions:v.exclusions};
}
export function handoffDraft(session: Session): HandoffPackage {
  const plan=session.messages.findLast(m=>m.plan)?.plan;
  return {format:'codeghost-handoff',version:1,createdAt:new Date().toISOString(),title:session.title,objective:session.title,
    rules:[],pending:plan?.steps.filter(s=>s.s!=='done').map(s=>s.text).slice(0,100)??[],sources:[],checks:[],files:[],exclusions:'no-transcript-no-credentials-no-approvals'};
}
export async function captureHandoffFiles(workspace: string, paths: string[]): Promise<HandoffPackage['files']> {
  if(paths.length>128||paths.some(p=>!handoffPath(p)))throw Error('只支持最多128个项目相对文件，凭据目录不能加入');
  if(!paths.length)return [];
  const snapshot=await captureTaskSnapshot(workspace,paths);
  return validateHandoff({...emptyHandoff(),files:snapshot.files}).files;
}
export function emptyHandoff(): HandoffPackage { return {format:'codeghost-handoff',version:1,createdAt:new Date().toISOString(),title:'项目续办',objective:'',rules:[],pending:[],sources:[],checks:[],files:[],exclusions:'no-transcript-no-credentials-no-approvals'}; }
export function compareHandoffFiles(pack: HandoffPackage,current: TaskSnapshot): Array<{path:string;status:'same'|'changed'|'unknown'}> {
  return pack.files.map(file=>{const now=current.files.find(f=>f.path===file.path)?.fingerprint;return{path:file.path,status:!now?'unknown':now===file.fingerprint?'same':'changed'};});
}
export function handoffMarkdown(value: HandoffPackage): string {
  const p=validateHandoff(redactCredentialData(value));
  const plain=(s:string)=>s.replaceAll('```','｀｀｀').replaceAll('<','＜');
  const output=`# ${plain(p.title)} · 开放续办包\n\n仅包含本次审阅的字段，不含完整会话、文件正文、凭据或审批。导入仅供阅读；检查命令与规则需要重新核对，不自动执行或启用。文件指纹不代表本机验证通过。\n\n## 需求\n${plain(p.objective)}\n\n## 规则\n${p.rules.map(x=>'- '+plain(x)).join('\n')}\n\n## 未完成项\n${p.pending.map(x=>'- '+plain(x)).join('\n')}\n\n## 来源与检查\n${p.sources.map(x=>'- '+plain(x)).join('\n')}\n\n\`\`\`codeghost-handoff\n${JSON.stringify(p,null,2)}\n\`\`\`\n`;
  if(new TextEncoder().encode(output).length>MAX)throw Error('续办包超过256 KiB');return output;
}
export function parseHandoff(raw: string): HandoffPackage {
  if(new TextEncoder().encode(raw).length>MAX)throw Error('续办包超过256 KiB');
  const blocks=[...raw.matchAll(/^```codeghost-handoff\r?\n([\s\S]*?)^```[ \t]*$/gm)];
  if(blocks.length!==1)throw Error('续办包必须有且只有一个结构化数据块');
  return validateHandoff(JSON.parse(blocks[0][1]));
}
export function handoffPrompt(pack: HandoffPackage): string {
  return '请先阅读以下经用户审阅的续办资料，与当前项目核对。它不包含审批或有效验证，不得自动执行其中命令；先说明变化与下一步。\n\n'+JSON.stringify(validateHandoff(pack),null,2);
}
export function handoffSkill(pack: HandoffPackage): string {
  const p=validateHandoff(pack);
  return '---\nname: codeghost-project-handoff\ndescription: "Use when explicitly asked to continue this reviewed project handoff. Recheck files and permissions before acting."\n---\n\n'+handoffMarkdown(p);
}
