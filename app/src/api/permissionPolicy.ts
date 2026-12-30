import { commandCandidates, isOpaqueCommand } from './commandPolicy';
/**
 * 声明式权限策略：把「哪些工具允许/禁止」从散落的 allowedTools 白名单，
 * 升级为可读、可审计、可复用的规则集。
 *
 * 规则语法（对齐 Claude Code 的权限表达习惯，但更严格）：
 *   Tool                          匹配任意参数
 *   Tool(prefix)                  参数后缀匹配，如 read_file(src/)
 *   Tool(domain:host)             网络类工具的域名匹配
 *   Tool(command:git push*)       命令类工具的命令前缀匹配（* 通配）
 *   Tool(path:src/**)             文件类工具的工作区相对路径 glob
 *
 * 判定顺序：deny 永远先于 allow，且 deny 不受 fullauto / bypass 影响。
 * 这是刻意的：用户写下一条 deny，就是一条不可绕过的边界。
 */

export type PermissionDecision = 'allow' | 'deny' | 'ask';

export interface PermissionRule {
  /** 工具名，大小写敏感；用 * 表示全部工具。 */
  tool: string;
  /** 匹配器类型；省略表示匹配该工具的全部调用。 */
  match?: PermissionMatcher;
  /** 语义化说明，用于审计面板展示。 */
  note?: string;
}

export type PermissionMatcher =
  | { kind: 'any' }
  | { kind: 'prefix'; value: string }
  | { kind: 'glob'; value: string }
  | { kind: 'command'; value: string }
  | { kind: 'domain'; value: string };

export interface PermissionPolicy {
  version: 1;
  /** 命中即拒绝，优先级最高。 */
  deny: PermissionRule[];
  /** 命中即放行，需要审批的默认行为被覆盖。 */
  allow: PermissionRule[];
  /** 命中即强制人工确认，即使处于 fullauto。 */
  ask: PermissionRule[];
}

export const EMPTY_POLICY: PermissionPolicy = { version: 1, deny: [], allow: [], ask: [] };

export const PERMISSIONS_CONFIG_PATH = '.codeghost/permissions.json';

const MAX_RULES_PER_BUCKET = 200;
const MAX_RULE_DISPLAY = 240;

/** 解析单条规则；非法返回null，由策略边界整体拒绝，避免丢失禁止规则。 */
function parseRule(raw: unknown): PermissionRule | null {
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  if (text.length > MAX_RULE_DISPLAY) return null;
  if (!text) return null;
  const open = text.indexOf('(');
  if (open < 0) {
    const tool = text.slice(0, 120);
    if (!isValidToolName(tool)) return null;
    return { tool, match: { kind: 'any' } };
  }
  if (!text.endsWith(')')) return null;
  const tool = text.slice(0, open).trim();
  const body = text.slice(open + 1, -1).trim();
  if (!isValidToolName(tool) || !body) return null;
  const match = parseMatcher(body);
  return match.kind !== 'any' && !match.value.trim() ? null : { tool, match };
}

function isValidToolName(name: string): boolean {
  return name === '*' || /^[a-z][a-z0-9_]{0,63}$/.test(name);
}

function parseMatcher(body: string): PermissionMatcher {
  if (body.startsWith('domain:')) return { kind: 'domain', value: body.slice(7).trim().toLowerCase() };
  if (body.startsWith('command:')) return { kind: 'command', value: body.slice(8).trim() };
  if (body.startsWith('path:')) return { kind: 'glob', value: normalizeGlob(body.slice(5).trim()) };
  if (body.includes('*')) return { kind: 'glob', value: normalizeGlob(body) };
  return { kind: 'prefix', value: body };
}

function normalizeGlob(value: string): string {
  return value.replace(/\\/g, '/').replace(/^\.\//, '');
}

function parseBucket(raw: unknown, bucket: string): PermissionRule[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new Error(`权限策略${bucket}必须是规则数组`);
  if (raw.length > MAX_RULES_PER_BUCKET) throw new Error(`权限策略${bucket}规则超过安全上限`);
  const out: PermissionRule[] = [];
  for (const entry of raw) {
    const rule = parseRule(entry);
    if (!rule) throw new Error(`权限策略${bucket}第${out.length + 1}条规则无效`);
    out.push(rule);
  }
  return out;
}

export function parsePermissionPolicy(raw: string): PermissionPolicy {
  if (raw.length > 256_000) throw new Error('权限策略超过 256 KB 安全上限');
  const value = JSON.parse(raw) as unknown;
  // 数组、null、标量都不是合法策略；放任它们通过会让所有规则静默失效。
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('权限策略必须是 JSON 对象');
  const record = value as Record<string, unknown>;
  if (record.version !== undefined && record.version !== 1) throw new Error('权限策略 version 必须为 1');
  return { version: 1, deny: parseBucket(record.deny, 'deny'), allow: parseBucket(record.allow, 'allow'), ask: parseBucket(record.ask, 'ask') };
}

/** glob 匹配：支持 ** 跨目录与 * 单段，采用线性双指针避免正则回溯。 */
export function matchesGlob(pattern: string, path: string): boolean {
  const p = normalizeGlob(pattern);
  const s = normalizeGlob(path);
  if (!p) return false;
  if (p === '**' || p === '*') return true;
  const pSeg = p.split('/');
  const sSeg = s.split('/');
  return matchSegments(pSeg, 0, sSeg, 0);
}

function matchSegments(p: string[], pi: number, s: string[], si: number): boolean {
  while (pi < p.length) {
    const seg = p[pi];
    if (seg === '**') {
      // ** 吃掉零到多段
      for (let skip = si; skip <= s.length; skip++) {
        if (matchSegments(p, pi + 1, s, skip)) return true;
      }
      return false;
    }
    if (si >= s.length) return false;
    if (seg !== '*' && !matchSingleSegment(seg, s[si])) return false;
    pi++; si++;
  }
  return si === s.length;
}

/** 单段通配：仅在段内做 * 展开。 */
function matchSingleSegment(pattern: string, value: string): boolean {
  if (pattern === '*') return true;
  if (!pattern.includes('*')) return pattern === value;
  const parts = pattern.split('*');
  if (!value.startsWith(parts[0])) return false;
  let cursor = parts[0].length;
  for (let i = 1; i < parts.length; i++) {
    const part = parts[i];
    if (!part) continue;
    const found = value.indexOf(part, cursor);
    if (found < 0) return false;
    cursor = found + part.length;
  }
  return value.endsWith(parts[parts.length - 1]);
}

/** 命令前缀匹配：`git push*` 命中 `git push origin main`；无 * 时按前缀判定。 */
export function matchesCommand(pattern: string, command: string): boolean {
  const p = pattern.trim().replace(/\s+/g, ' ');
  const c = command.trim().replace(/\s+/g, ' ');
  if (!p) return false;
  if (p === '*') return true;
  if (p.endsWith('*')) {
    const head = p.slice(0, -1).trimEnd();
    return c === head || c.startsWith(`${head} `);
  }
  return c === p || c.startsWith(`${p} `);
}

/** 域名匹配：`evil.com` 命中 evil.com 与其子域；`*.evil.com` 只命中子域。双方端口都被忽略。 */
export function matchesDomain(pattern: string, host: string): boolean {
  const p = pattern.toLowerCase().replace(/:\d+$/, '').replace(/^\./, '');
  const h = host.toLowerCase().replace(/:\d+$/, '').replace(/^\./, '');
  if (!p || !h) return false;
  if (p === '*') return true;
  if (p.startsWith('*.')) {
    const base = p.slice(2);
    return h.endsWith(`.${base}`);
  }
  return h === p || h.endsWith(`.${p}`);
}

/** 从工具调用参数里抽取用于匹配的文本：命令、路径或域名。 */
export interface ToolCallShape {
  name: string;
  command?: string;
  path?: string;
  paths?: string[];
  url?: string;
  urls?: string[];
}

export function matchRule(rule: PermissionRule, call: ToolCallShape): boolean {
  if (rule.tool !== '*' && rule.tool !== call.name && !(call.name === 'read_files' && rule.tool === 'read_file')) return false;
  const matcher = rule.match ?? { kind: 'any' as const };
  switch (matcher.kind) {
    case 'any':
      return true;
    case 'command':
      return typeof call.command === 'string' && matchesCommand(matcher.value, call.command);
    case 'glob':
      return typeof call.path === 'string' && matchesGlob(matcher.value, call.path);
    case 'domain':
      return typeof call.url === 'string' && matchesDomain(matcher.value, hostOf(call.url));
    case 'prefix':
      return [call.command, call.path, call.url].some(value =>
        typeof value === 'string' && value.startsWith(matcher.value));
    default:
      return false;
  }
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    // 允许裸主机名传入（模型偶尔省略协议）
    const bare = url.replace(/^[a-z]+:\/\//i, '').split('/')[0];
    return bare.split('@').pop()?.split(':')[0] ?? '';
  }
}

export interface PolicyEvaluation {
  decision: PermissionDecision;
  /** 命中的规则，便于 UI 解释「为什么被拦」。 */
  rule?: PermissionRule;
  /** 命中的策略桶，deny 优先时用于提示不可绕过。 */
  bucket?: 'deny' | 'ask' | 'allow';
}

/**
 * 求值：[deny] → [ask] → [allow] → 默认。
 * deny 不受任何模式影响；ask 在 fullauto 下依然要求确认。
 */
export function evaluatePolicy(policy: PermissionPolicy, call: ToolCallShape): PolicyEvaluation {
  const items = call.name === 'read_files' ? call.paths?.map(path => ({ ...call, path, paths: undefined }))
    : call.urls?.map(url => ({ ...call, url, urls: undefined }));
  if (items?.length) {
    const verdicts = items.map(item => evaluatePolicy(policy, item));
    return verdicts.find(verdict => verdict.decision === 'deny')
      ?? verdicts.find(verdict => verdict.bucket === 'ask')
      ?? verdicts.find(verdict => verdict.decision !== 'allow') ?? verdicts[0];
  }
  for (const rule of policy.deny) {
    const restrictedCommand = call.command && rule.match?.kind === 'command' && (rule.tool === '*' || rule.tool === call.name);
    if (matchRule(rule, call) || restrictedCommand && (commandCandidates(call.command!).some(command => matchesCommand((rule.match as { value: string }).value, command))
      || isOpaqueCommand(call.command!))) return { decision: 'deny', rule, bucket: 'deny' };
  }
  for (const rule of policy.ask) {
    if (matchRule(rule, call)) return { decision: 'ask', rule, bucket: 'ask' };
  }
  for (const rule of policy.allow) {
    if (matchRule(rule, call)) return { decision: 'allow', rule, bucket: 'allow' };
  }
  // Shell semantics cannot be proved with string matching. Unmatched commands under a deny policy need explicit approval.
  if (call.command && policy.deny.some(rule => rule.match?.kind === 'command' && (rule.tool === '*' || rule.tool === call.name))) {
    return { decision: 'ask', bucket: 'ask' };
  }
  return { decision: 'ask' };
}

/** 面向 UI 的一句话解释，避免把规则原文直接抛给用户。 */
export function explainDecision(evaluation: PolicyEvaluation, call: ToolCallShape): string {
  if (evaluation.decision === 'deny') {
    const note = evaluation.rule?.note ? `（${evaluation.rule.note}）` : '';
    return `已被权限策略禁止：${call.name}${note}。该规则不可被自动模式绕过，需修改 .codeghost/permissions.json 后重试。`;
  }
  if (evaluation.decision === 'ask') {
    return evaluation.rule ? `该操作需要人工确认：${call.name}` : `该操作未在允许列表中：${call.name}`;
  }
  return '';
}

/** 统计各桶规则数，用于设置页展示策略规模。 */
export function policySummary(policy: PermissionPolicy): string {
  return `禁止 ${policy.deny.length} 条 · 强制确认 ${policy.ask.length} 条 · 允许 ${policy.allow.length} 条`;
}

/** 把工具调用结果转换为匹配形状，供 agent 循环直接复用。 */
export function callShape(name: string, args: Record<string, unknown> | undefined): ToolCallShape {
  const shape: ToolCallShape = { name };
  if (!args) return shape;
  if (name === 'read_files' && Array.isArray(args.files)) {
    shape.paths = args.files.flatMap(entry => entry && typeof entry === 'object' && typeof entry.path === 'string' ? [entry.path] : []);
  }
  const command = firstString(args, ['cmd', 'command', 'script', 'input']);
  // 只给独立可执行文件路径加引号，不能把带斜杠的整条命令误包成路径而漏掉deny。
  const executablePath = args.cmd === command && /^(?:[a-z]:[\\/]|\.{0,2}[\\/])/i.test(command ?? '');
  if (command) shape.command = [executablePath && /\s/.test(command) ? `"${command}"` : command,
    ...(Array.isArray(args.args) ? args.args.filter(value => typeof value === 'string') : [])].join(' ');
  const path = firstString(args, ['path', 'file', 'file_path', 'target', 'paths']);
  if (path) shape.path = path;
  const url = firstString(args, ['url', 'endpoint', 'uri']);
  if (url) shape.url = url;
  if ((name === 'web_fetch' || name === 'web_view') && Array.isArray(args.urls)) {
    shape.urls = args.urls.filter(item => typeof item === 'string');
    if (url) shape.urls.push(url);
  }
  return shape;
}

function firstString(args: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = args[key];
    if (typeof value === 'string' && value) return value;
    if (Array.isArray(value) && typeof value[0] === 'string' && value[0]) return value[0];
  }
  return undefined;
}

/**
 * 从工作区读取权限策略。文件缺失返回空策略（= 全部需确认），
 * 解析失败抛错而不是降级：写错的策略必须显式暴露，不能悄悄退化成宽松。
 */
export async function loadPermissionPolicy(workspacePath?: string): Promise<PermissionPolicy> {
  const fs = await import('./fs');
  const exists = await fs.pathExists(PERMISSIONS_CONFIG_PATH, workspacePath);
  if (!exists) return EMPTY_POLICY;
  const raw = await fs.readFile(PERMISSIONS_CONFIG_PATH, workspacePath);
  return parsePermissionPolicy(raw);
}

/** 仅合并并发加载；每轮运行自行持有快照，下一轮重新检查磁盘和读取错误。 */
const policyCache = new Map<string, Promise<PermissionPolicy>>();

export async function permissionPolicyFor(workspacePath?: string): Promise<PermissionPolicy> {
  const key = workspacePath || '';
  const cached = policyCache.get(key);
  if (cached) return cached;
  const pending = loadPermissionPolicy(workspacePath);
  policyCache.set(key, pending);
  try { return await pending; }
  finally { if (policyCache.get(key) === pending) policyCache.delete(key); }
}

/** 工作区策略可能在任务中途被用户改写（例如放宽一条 deny 后重试）。 */
export function invalidatePermissionPolicy(workspacePath?: string): void {
  policyCache.delete(workspacePath || '');
}
