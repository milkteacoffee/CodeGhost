export function getEffectiveCSSZoom(element: Element): number {
  const currentZoom = (element as Element & { currentCSSZoom?: number }).currentCSSZoom;
  if (typeof currentZoom === 'number' && Number.isFinite(currentZoom) && currentZoom > 0) return currentZoom;

  // Top layer 保留 DOM 祖先的 CSS zoom；这里的比例与设备像素比无关。
  let scale = 1;
  for (let ancestor: Element | null = element; ancestor; ancestor = ancestor.parentElement) {
    const zoom = getComputedStyle(ancestor).zoom;
    const value = zoom.endsWith('%') ? Number.parseFloat(zoom) / 100 : Number(zoom);
    if (Number.isFinite(value) && value > 0) scale *= value;
  }
  return scale;
}
