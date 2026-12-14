// ══════════════════════════════════════════════════
// 自绘窗口控制：最小化 / 最大化 / 关闭
// ══════════════════════════════════════════════════
// 窗口已关闭系统装饰（decorations: false），这三个按钮就是用户唯一的窗口控制入口，
// 因此必须实时反映最大化状态：最大化后显示"还原"图标，否则用户无法退出最大化。
import { useEffect, useRef, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { isTauri } from '../api/keyring';
import { I } from './Icons';
import { Tooltip } from './Tooltip';

export function WindowControls() {
  const [maximized, setMaximized] = useState(false);
  const desktop = isTauri();
  // 供点击失败时回查真实状态；用 ref 避免回调闭包过期。
  const syncRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!desktop) return;
    const win = getCurrentWindow();
    let disposed = false;
    let unlisten: (() => void) | undefined;

    const sync = () => {
      win.isMaximized().then(value => {
        if (!disposed) setMaximized(value);
      }).catch(() => undefined);
    };
    syncRef.current = sync;

    sync();
    // 双击标题栏、拖动到屏幕顶端、Win+方向键都会改变最大化状态，
    // 只靠点击时更新会漏掉这些路径，所以监听 resize 事件回查。
    win.onResized(() => sync()).then(value => {
      if (disposed) value();
      else unlisten = value;
    }).catch(() => undefined);

    return () => {
      disposed = true;
      syncRef.current = null;
      unlisten?.();
    };
  }, []);

  const act = (action: 'minimize' | 'toggleMaximize' | 'close') => () => {
    if (!desktop) return;
    const win = getCurrentWindow();
    // 乐观更新：IPC 加窗口动画的回程可能拖到 1.5 秒以上（构建参数里关了 GPU 合成），
    // 等回调才换图标会让用户以为按钮坏了。先翻转图标，完成后再用真实状态校准。
    if (action === 'toggleMaximize') setMaximized(value => !value);
    const run = action === 'minimize'
      ? win.minimize()
      : action === 'toggleMaximize'
        ? win.toggleMaximize()
        : win.close();
    run.catch((error: unknown) => {
      console.error(`窗口操作 ${action} 失败`, error);
      if (action === 'toggleMaximize') syncRef.current?.();
    });
  };

  if (!desktop) return null;

  return (
    <div className="window-controls" role="group" aria-label="窗口控制">
      <Tooltip label="最小化" description="把窗口收起到任务栏，应用继续在后台运行。" shortcut="Win+↓" placement="bottom">
        <button className="win-btn" aria-label="最小化窗口" onClick={act('minimize')}>
          <I name="i-win-minimize" size={14} />
        </button>
      </Tooltip>
      <Tooltip label={maximized ? '向下还原' : '最大化'} description={maximized ? '把窗口还原到最大化之前的尺寸。' : '把窗口放大到填满整个屏幕。双击标题栏空白处同样可以切换。'} shortcut="Win+↑" placement="bottom">
        <button className="win-btn" aria-label={maximized ? '还原窗口' : '最大化窗口'} aria-pressed={maximized} onClick={act('toggleMaximize')}>
          <I name={maximized ? 'i-win-restore' : 'i-win-maximize'} size={14} />
        </button>
      </Tooltip>
      <Tooltip label="关闭" description="退出 CodeGhost。未保存的输入会随会话保留，下次启动可继续。" shortcut="Alt+F4" placement="bottom">
        <button className="win-btn win-btn--close" aria-label="关闭窗口" onClick={act('close')}>
          <I name="i-win-close" size={14} />
        </button>
      </Tooltip>
    </div>
  );
}
