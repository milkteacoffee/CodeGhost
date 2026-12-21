// 只在当前 WebView 的 User Timing 时间线保留各阶段最近一次采样。
// 不记录用户输入、模型、路径、任务标识或凭据，不写磁盘。
type Phase = 'queue' | 'preflight' | 'context' | 'first-output' | 'approval' | 'result-dispatched';

export function measureTurnPhase(phase: Phase, start: number, end = performance.now()) {
  const name = 'codeghost:turn:' + phase;
  try {
    performance.clearMeasures(name);
    performance.measure(name, { start, end });
  } catch { /* 旧版 WebView 缺少 User Timing 时仍可正常执行任务。 */ }
}
