export interface CompanionPosition { x: number; y: number }
export interface CompanionViewport { width: number; height: number }

export function clampCompanionPosition(position: CompanionPosition, size: CompanionViewport, viewport: CompanionViewport): CompanionPosition {
  const minX = 8;
  const minY = Math.min(48, Math.max(0, viewport.height - size.height));
  const maxX = Math.max(minX, viewport.width - size.width - 8);
  const maxY = Math.max(minY, viewport.height - size.height - 8);
  return {
    x: Math.round(Math.min(maxX, Math.max(minX, Number.isFinite(position.x) ? position.x : maxX))),
    y: Math.round(Math.min(maxY, Math.max(minY, Number.isFinite(position.y) ? position.y : maxY))),
  };
}

export function companionSnapEdge(position: CompanionPosition, width: number, viewportWidth: number): 'left' | 'right' | null {
  if (position.x <= 12) return 'left';
  if (position.x + width >= viewportWidth - 12) return 'right';
  return null;
}

export function readCompanionPosition(value: unknown): CompanionPosition | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { x, y } = value as CompanionPosition;
  return typeof x === 'number' && typeof y === 'number' && Number.isFinite(x) && Number.isFinite(y) ? { x, y } : undefined;
}
