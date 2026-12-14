import { invoke } from '@tauri-apps/api/core';
import type { NativeExecutionMode } from '../data/types';
import type { ToolResult } from './tools';

export interface ComputerWindow { id: string; title: string; processId: number }
export interface ComputerCapabilities { supported: boolean; platform: string; windows: ComputerWindow[] }
export interface ComputerSelection { id: string; title: string }
interface Observation { observationId: string; title: string; width: number; height: number; controls: unknown[]; imageBase64: string; note: string }

/** 只有用户打开目标选择时列举窗口，窗口描述本身不提供执行权限。 */
export const computerWindows = () => invoke<ComputerCapabilities>('computer_capabilities');

/** 截图通过多模态通道回传，不进入日志、工具正文或输出文件。 */
export async function operateComputer(request: Record<string, unknown>, executionMode?: NativeExecutionMode, signal?: AbortSignal): Promise<ToolResult> {
  signal?.throwIfAborted();
  if (!executionMode || typeof executionMode === 'string' || executionMode.readOnly) throw new Error('本轮未授权电脑控制，请在设置的能力设置中启用后重新执行');
  const observed = await invoke<Observation>('computer_operation', { request, executionMode });
  signal?.throwIfAborted();
  if (typeof observed.observationId !== 'string' || !observed.observationId
    || !Number.isInteger(observed.width) || observed.width <= 0 || !Number.isInteger(observed.height) || observed.height <= 0
    || typeof observed.imageBase64 !== 'string' || observed.imageBase64.length > 17_000_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(observed.imageBase64)) {
    throw new Error('目标窗口观察回执无效，没有继续输入');
  }
  const { imageBase64, ...metadata } = observed;
  return { success: true, changed: false, result: { ...metadata, screenshot: '已通过图像通道附加；坐标使用图像像素',
    externalSideEffect: request.action !== 'observe' }, images: [`data:image/png;base64,${imageBase64}`] };
}
