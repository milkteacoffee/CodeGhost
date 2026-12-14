import type { CommandIntent } from './terminal';

export type CommandBoundary = {
  kind: 'appContainer' | 'container' | 'node' | 'local' | 'unrestricted';
  root: string;
  timeoutSecs: number;
};

export interface ExecutionNotice {
  operation: string;
  rows: [string, string][];
}

const unverified = '目录权限、网络、凭据和进程限制均未核实';
const hostNetwork = 'CodeGhost 不限制出站，遵循系统网络策略';
const hostCredentials = '按清单继承环境，可读取当前用户有权访问的凭据文件';
const hostLimits = '无命令沙箱的进程、内存和 CPU 限额';

function oneLine(text: string) {
  return text.replace(/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g,
    char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'));
}

function notice(operation: string, rows: ExecutionNotice['rows']) {
  return { summary: [operation, ...rows.map(([key, value]) => key + '　' + value)].join('\n'),
    execution: { operation, rows } };
}

export function commandApproval(intent: CommandIntent, operation: string) {
  const rows: ExecutionNotice['rows'] = [['环境', oneLine(intent.environment)], ['工作目录', oneLine(intent.directory)]];
  const boundary = intent.boundary;
  const unknown = () => notice(operation, [...rows, ['边界', unverified]]);
  if (!boundary || typeof boundary.root !== 'string' || !boundary.root.trim() ||
      !Number.isInteger(boundary.timeoutSecs) || boundary.timeoutSecs < 1 || boundary.timeoutSecs > 600) return unknown();
  const root = oneLine(boundary.root);
  const timeout = boundary.timeoutSecs + ' 秒超时';
  const limited = timeout + '，最多 128 个进程、512 MiB、约 2 核';
  switch (boundary.kind) {
    case 'container':
      return notice(operation, [...rows, ['可写范围', root + ' 可写，容器根只读，临时目录可写'],
        ['网络', '禁止直接联网，启动失败不回退本机'],
        ['凭据', '不继承宿主环境，可读取项目内的密钥文件'], ['进程', '计划限制为 ' + limited]]);
    case 'appContainer':
      return notice(operation, [...rows, ['可写范围', root + ' 与专属临时目录可写，系统对应用开放的文件仍可读'],
        ['网络', '禁止直接联网'], ['凭据', '按清单继承环境，可读取授权范围内的密钥文件'], ['进程', limited]]);
    case 'unrestricted':
    case 'local':
    case 'node': {
      const reason = boundary.kind === 'unrestricted' ? '本轮授权允许本机执行'
        : boundary.kind === 'node' ? 'Node 兼容模式未启用沙箱' : '宿主未启用沙箱';
      return notice(operation, [...rows, ['目录', reason + '，可访问项目外文件'],
        ['网络', hostNetwork], ['凭据', hostCredentials], ['进程', timeout + '，' + hostLimits]]);
    }
    default: return unknown();
  }
}

export function processApproval(operation: string) {
  return notice(operation, [['环境', '本机托管进程，不经过命令沙箱'], ['目录', '可按当前用户权限访问项目外文件'],
    ['网络', hostNetwork], ['凭据', hostCredentials], ['进程', '可持续运行，' + hostLimits]]);
}
