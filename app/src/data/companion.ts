import type { ActivityPhase } from '../api/agentActivity';

export const COMPANION_STATES: Record<ActivityPhase, { label: string; lines: readonly string[] }> = {
  idle: { label: '待命', lines: ['灵感就位，随时开工。', '你写需求，我来搭把手。', '吃饭叫我，写代码也叫我。'] },
  thinking: { label: '思考中', lines: ['让我把线索连起来。', '给灵感一点加载时间。', '脑内开个小会，马上回来。'] },
  reading: { label: '读代码', lines: ['先认识代码，再动手。', '翻翻文件，找找线索。'] },
  coding: { label: '编码中', lines: ['键盘已热身，正在认真敲。', '正在疯狂输出中，灵感别跑！', '把你的想法，一行行写出来。'] },
  running: { label: '执行中', lines: ['工具开工，我在旁边盯着。', '让程序跑一会儿。'] },
  verifying: { label: '验证中', lines: ['写完还要查，细节不放假。', '正在过检查，先别急着庆祝。'] },
  responding: { label: '回复中', lines: ['整理一下，把重点交给你。', '正在输出，马上见分晓。'] },
  waiting: { label: '等你确认', lines: ['这一步，等你点头。', '先歇一小会，决定权在你。'] },
  stopping: { label: '正在停止', lines: ['收到，正在收尾。'] },
  done: { label: '本轮完成', lines: ['这一轮收工，成果请查收。', '击个掌？记得看看变更。'] },
  attention: { label: '待继续', lines: ['还有一道坎，我们接着来。', '先看验证记录，再走下一步。'] },
  error: { label: '遇到问题', lines: ['遇到一点阻力，一起看看原因。', '别着急，错误信息里有线索。'] },
  stopped: { label: '已停止', lines: ['已停下，等你安排下一步。'] },
};

export const COMPANION_PREVIEW_PHASES: ActivityPhase[] = ['idle', 'thinking', 'reading', 'coding', 'running', 'verifying', 'responding', 'waiting', 'done', 'attention', 'error', 'stopped'];

export function companionLine(phase: ActivityPhase, index: number): string {
  const lines = COMPANION_STATES[phase].lines;
  return lines[Math.abs(Math.trunc(Number.isFinite(index) ? index : 0)) % lines.length];
}
