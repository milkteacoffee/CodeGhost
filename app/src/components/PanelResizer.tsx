import { useCallback, useEffect, useRef, useState } from 'react';
import { persistentStorage } from '../api/persistentKv';
import { keyboardPanelWidth, MAX_SAVED_PANEL_WIDTH, normalizePanelWidth, PANEL_WIDTHS, type PanelLimits, type PanelSide } from '../lib/panelWidth';
import { Tooltip } from './Tooltip';

export function usePanelWidth(side: PanelSide) {
  const key = side === 'left' ? 'codeghost.leftWidth' : 'codeghost.rightWidth';
  const [width, setWidth] = useState(() => normalizePanelWidth(side, Number(persistentStorage.getItem(key)), { min: PANEL_WIDTHS[side].min, max: MAX_SAVED_PANEL_WIDTH }));
  const committed = useRef(width);
  const commitWidth = useCallback((value: number) => {
    const next = normalizePanelWidth(side, value, { min: PANEL_WIDTHS[side].min, max: MAX_SAVED_PANEL_WIDTH });
    setWidth(next);
    if (committed.current === next) { return; }
    persistentStorage.setItem(key, String(next));
    committed.current = next;
  }, [key, side]);
  return { width, setWidth, commitWidth };
}

export function PanelResizer({ side, width, limits, onWidth, onCommit }: {
  side: PanelSide; width: number; limits: PanelLimits; onWidth: (width: number) => void; onCommit: (width: number) => void;
}) {
  const dragging = useRef(false);
  const origin = useRef({ x: 0, width });
  const bounds = useRef(limits);
  bounds.current = limits;
  const latest = useRef(width);
  const [active, setActive] = useState(false);
  useEffect(() => { if (!dragging.current) { latest.current = width; } }, [width]);
  useEffect(() => {
    let frame: number | undefined;
    const flush = () => {
      if (frame === undefined) { return; }
      window.cancelAnimationFrame(frame);
      frame = undefined;
      onWidth(latest.current);
    };
    const move = (event: MouseEvent) => {
      if (!dragging.current) { return; }
      const delta = (event.clientX - origin.current.x) * (side === 'left' ? 1 : -1);
      latest.current = normalizePanelWidth(side, origin.current.width + delta, bounds.current);
      if (frame !== undefined) { return; }
      frame = window.requestAnimationFrame(() => { frame = undefined; onWidth(latest.current); });
    };
    const finish = () => {
      if (!dragging.current) { return; }
      dragging.current = false;
      flush();
      onCommit(latest.current);
      setActive(false);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', finish);
    window.addEventListener('blur', finish);
    return () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', finish);
      window.removeEventListener('blur', finish);
      finish();
    };
  }, [onWidth, onCommit, side]);
  const label = side === 'left' ? '调整会话侧栏宽度' : '调整审查侧栏宽度';
  return <Tooltip label={label} description="拖动或用方向键调整，双击恢复默认；Home 最窄，End 最宽。"
    placement={side === 'left' ? 'right' : 'left'}>
    <div className={'panel-resizer ' + (active ? 'dragging' : '')} role="separator" aria-orientation="vertical"
      aria-label={label} aria-valuemin={limits.min} aria-valuemax={limits.max}
      aria-valuenow={width} aria-valuetext={width + ' 像素'} tabIndex={0}
      onDoubleClick={() => onCommit(normalizePanelWidth(side, PANEL_WIDTHS[side].initial, bounds.current))}
      onMouseDown={event => { event.preventDefault(); origin.current = { x: event.clientX, width }; latest.current = width; dragging.current = true; setActive(true); }}
      onKeyDown={event => {
        const next = keyboardPanelWidth(side, latest.current, event.key, bounds.current);
        if (next === null) { return; }
        event.preventDefault(); latest.current = next; onWidth(next); onCommit(next);
      }} />
  </Tooltip>;
}
