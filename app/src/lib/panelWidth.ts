export type PanelSide = 'left' | 'right';
export const PANEL_WIDTHS = { left: { min: 180, max: 420, initial: 248 }, right: { min: 260, max: 520, initial: 320 } };
export const MIN_WORKSPACE_WIDTH = 480;
export const PANEL_SEPARATOR_WIDTH = 5;
export const MAX_SAVED_PANEL_WIDTH = 3840;
export interface PanelLimits { min: number; max: number }
export function panelLimits(side: PanelSide, available: number, opposite: number, workspaceMinimum = MIN_WORKSPACE_WIDTH): PanelLimits {
  const min = PANEL_WIDTHS[side].min;
  return { min, max: Math.max(min, Math.floor(available - opposite - workspaceMinimum - PANEL_SEPARATOR_WIDTH * 2)) };
}
export function fitPanelWidths(available: number, left: number, right: number, workspaceMinimum = MIN_WORKSPACE_WIDTH) {
  const budget = Math.max(0, available - workspaceMinimum - PANEL_SEPARATOR_WIDTH * 2);
  const minimum = (left ? PANEL_WIDTHS.left.min : 0) + (right ? PANEL_WIDTHS.right.min : 0);
  const flexible = Math.max(0, budget - minimum);
  const leftExtra = Math.max(0, left - PANEL_WIDTHS.left.min);
  const rightExtra = Math.max(0, right - PANEL_WIDTHS.right.min);
  const ratio = Math.min(1, flexible / (leftExtra + rightExtra || 1));
  return { left: left ? Math.floor(PANEL_WIDTHS.left.min + leftExtra * ratio) : 0,
    right: right ? Math.floor(PANEL_WIDTHS.right.min + rightExtra * ratio) : 0 };
}
export function normalizePanelWidth(side: PanelSide, value: number, limits?: PanelLimits) {
  const range = limits ?? PANEL_WIDTHS[side];
  const requested = Number.isFinite(value) && value > 0 ? value : PANEL_WIDTHS[side].initial;
  return Math.round(Math.max(range.min, Math.min(range.max, requested)));
}
export function keyboardPanelWidth(side: PanelSide, width: number, key: string, limits?: PanelLimits): number | null {
  const range = limits ?? PANEL_WIDTHS[side];
  if (key === 'Home') return range.min;
  if (key === 'End') return range.max;
  if (key !== 'ArrowLeft' && key !== 'ArrowRight') return null;
  const direction = (key === 'ArrowRight' ? 1 : -1) * (side === 'left' ? 1 : -1);
  return normalizePanelWidth(side, normalizePanelWidth(side, width, limits) + direction * 10, limits);
}
