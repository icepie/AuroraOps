/* TailRemote-style auto-hiding frosted-glass floating HUD for fullscreen remote desktop. */
import { useEffect, useRef, useState } from 'react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Icon,
  cn,
} from '../../../components/ui';
import { DesktopZoomControl, type DesktopZoom } from './DesktopZoomControl';

export interface FullscreenShortcutItem {
  label: string;
  onTrigger: () => void;
}

export interface DesktopFullscreenBarProps {
  visible: boolean;
  deviceName: string;
  frameLine: string;
  controlling: boolean;
  onToggleControl: () => void;
  zoom: DesktopZoom;
  onZoomChange: (next: DesktopZoom) => void;
  showAudio?: boolean;
  audioEnabled?: boolean;
  audioDisabled?: boolean;
  onToggleAudio?: () => void;
  showKeyframe?: boolean;
  onRequestKeyframe?: () => void;
  shortcuts: readonly FullscreenShortcutItem[];
  onPushClipboard: () => void;
  onPullClipboard: () => void;
  onScreenshot: () => void;
  hasFrame: boolean;
  connected: boolean;
  onExitFullscreen: () => void;
  onDisconnect: () => void;
}

export function DesktopFullscreenBar({
  visible,
  deviceName,
  frameLine,
  controlling,
  onToggleControl,
  zoom,
  onZoomChange,
  showAudio,
  audioEnabled,
  audioDisabled,
  onToggleAudio,
  showKeyframe,
  onRequestKeyframe,
  shortcuts,
  onPushClipboard,
  onPullClipboard,
  onScreenshot,
  hasFrame,
  connected,
  onExitFullscreen,
  onDisconnect,
}: DesktopFullscreenBarProps) {
  const [expanded, setExpanded] = useState(true);
  const [pinned, setPinned] = useState(false);
  const hideTimerRef = useRef<number | null>(null);

  const clearHideTimer = () => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  };

  const scheduleHide = (delay = 2400) => {
    clearHideTimer();
    if (pinned) return;
    hideTimerRef.current = window.setTimeout(() => {
      setExpanded(false);
    }, delay);
  };

  useEffect(() => {
    if (!visible) {
      clearHideTimer();
      return;
    }
    setExpanded(true);
    scheduleHide(3000);
    return clearHideTimer;
  }, [visible, pinned]);

  if (!visible) return null;

  const hudBtn =
    'inline-flex h-7 cursor-pointer items-center gap-1 rounded-full px-2 text-xs text-zinc-200 transition-colors hover:bg-white/15 hover:text-white disabled:cursor-not-allowed disabled:opacity-40';

  return (
    <div
      data-fullscreen-hud=""
      className="pointer-events-none fixed inset-x-0 top-0 z-50 flex flex-col items-center select-none"
    >
      {/* Top-edge hover reveal zone + subtle pull handle (TailRemote style) */}
      <div
        onMouseEnter={() => {
          clearHideTimer();
          setExpanded(true);
        }}
        onClick={() => {
          clearHideTimer();
          setExpanded((v) => !v);
        }}
        title="移至顶部或点击展开控制栏"
        className="pointer-events-auto flex h-4 w-56 cursor-pointer items-start justify-center pt-1.5"
      >
        <span
          className={cn(
            'h-1.5 rounded-full bg-white/40 transition-all duration-200',
            expanded ? 'w-10 opacity-0' : 'w-14 opacity-80 hover:w-20 hover:bg-white/75',
          )}
        />
      </div>

      {/* Floating frosted-glass pill toolbar */}
      <div
        onMouseEnter={clearHideTimer}
        onMouseLeave={() => scheduleHide(1800)}
        className={cn(
          'pointer-events-auto mx-3 flex max-w-[calc(100vw-24px)] flex-wrap items-center justify-center gap-1.5 rounded-full border border-white/15 bg-zinc-950/88 px-3 py-1.5 text-zinc-100 shadow-2xl backdrop-blur-md transition-all duration-200',
          expanded
            ? 'translate-y-0 opacity-100'
            : 'pointer-events-none -translate-y-12 opacity-0',
        )}
      >
        <button
          type="button"
          aria-label={pinned ? '取消固定控制栏' : '固定控制栏'}
          aria-pressed={pinned}
          title={pinned ? '取消固定（鼠标移开后自动隐藏）' : '固定控制栏'}
          onClick={() => setPinned((p) => !p)}
          className={cn(hudBtn, 'px-1.5', pinned && 'bg-white/20 text-white')}
        >
          <Icon name="pin" size={13} />
        </button>

        <span className="max-w-36 truncate text-xs font-medium text-white" title={deviceName}>
          {deviceName}
        </span>

        {frameLine && (
          <span className="hidden rounded-full bg-white/10 px-2 py-0.5 font-mono text-[11px] text-zinc-300 tabular-nums lg:inline-flex">
            {frameLine}
          </span>
        )}

        <span aria-hidden="true" className="h-3.5 w-px bg-white/15" />

        <button
          type="button"
          onClick={onToggleControl}
          className={cn(hudBtn, controlling && 'bg-emerald-500/20 text-emerald-300 hover:bg-emerald-500/30')}
        >
          <span
            aria-hidden="true"
            className={cn('size-1.5 rounded-full', controlling ? 'bg-emerald-400' : 'bg-zinc-500')}
          />
          <span>{controlling ? '控制中' : '仅查看'}</span>
        </button>

        {showAudio && onToggleAudio && (
          <button
            type="button"
            disabled={audioDisabled}
            onClick={onToggleAudio}
            className={cn(hudBtn, audioEnabled && 'bg-emerald-500/20 text-emerald-300')}
          >
            <span
              aria-hidden="true"
              className={cn('size-1.5 rounded-full', audioEnabled ? 'bg-emerald-400' : 'bg-zinc-500')}
            />
            <span>{audioEnabled ? '声音开' : '声音'}</span>
          </button>
        )}

        <DesktopZoomControl zoom={zoom} onChange={onZoomChange} variant="hud" />

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" disabled={!connected} className={hudBtn}>
              <Icon name="keyboard" size={13} />
              <span>快捷键</span>
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="center" sideOffset={8}>
            {shortcuts.map((item) => (
              <DropdownMenuItem key={item.label} onSelect={item.onTrigger}>
                {item.label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>

        <button
          type="button"
          disabled={!connected}
          title="发送本地剪贴板到远程"
          aria-label="发送剪贴板"
          onClick={onPushClipboard}
          className={cn(hudBtn, 'px-1.5')}
        >
          <Icon name="export" size={13} />
        </button>
        <button
          type="button"
          disabled={!connected}
          title="读取远程剪贴板到本地"
          aria-label="读取剪贴板"
          onClick={onPullClipboard}
          className={cn(hudBtn, 'px-1.5')}
        >
          <Icon name="copy" size={13} />
        </button>
        <button
          type="button"
          disabled={!hasFrame}
          title="保存截图"
          aria-label="截图"
          onClick={onScreenshot}
          className={cn(hudBtn, 'px-1.5')}
        >
          <Icon name="download" size={13} />
        </button>

        {showKeyframe && onRequestKeyframe && (
          <button
            type="button"
            disabled={!connected}
            title="刷新关键帧"
            aria-label="刷新关键帧"
            onClick={onRequestKeyframe}
            className={cn(hudBtn, 'px-1.5')}
          >
            <Icon name="refresh" size={13} />
          </button>
        )}

        <span aria-hidden="true" className="h-3.5 w-px bg-white/15" />

        <button type="button" onClick={onExitFullscreen} className={hudBtn}>
          <Icon name="close" size={13} />
          <span>退出全屏</span>
        </button>

        <button
          type="button"
          onClick={onDisconnect}
          className="inline-flex h-7 cursor-pointer items-center rounded-full px-2.5 text-xs text-rose-300 transition-colors hover:bg-rose-500/20 hover:text-rose-200"
        >
          断开
        </button>
      </div>
    </div>
  );
}
