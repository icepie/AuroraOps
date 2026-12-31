/* Primary single-row control bar for DesktopWorkspace (status, protocol switcher, audio, clipboard, zoom, fullscreen). */
import { Badge, Button, Icon, Tooltip, cn } from '../../../components/ui';
import type { AirhandAudioStatus } from '../airhand/AirhandCanvas';
import type { DesktopFrameMeta } from '../desktop-frame';
import {
  DesktopProtocolBar,
  type AirhandStats,
  type DesktopProtocolKind,
} from '../protocols';
import {
  DesktopScaleControl,
  DesktopSvgIcon,
  type DesktopScaleMode,
} from '../protocols/DesktopZoomControl';
import type { DesktopState } from './desktop-helpers';

export interface DesktopToolbarProps {
  deviceName: string;
  immersive: boolean;
  /** Compact single-row mode when embedded inside a secondary side panel. */
  compact?: boolean;
  online: boolean;
  isOfflineIdle: boolean;
  state: DesktopState;
  statusLabel: string;
  statusTone: 'positive' | 'warning' | 'destructive' | 'neutral' | 'info';
  protocol: DesktopProtocolKind;
  airhandTransport?: AirhandStats['transport'];
  allowSessionSwitch: boolean;
  supportedProtocols: DesktopProtocolKind[];
  onSelectProtocol: (protocol: DesktopProtocolKind) => void;
  frameLine: string;
  streamInfo: string;
  frameParts: Array<{ text: string; ch: number }>;
  gpuEnableVideo: boolean;
  meta: DesktopFrameMeta | null;
  controlling: boolean;
  onReleaseControl: () => void;
  audioStatus: AirhandAudioStatus;
  audioAllowed: boolean;
  onToggleAudio: () => void;
  onClipboardPush: () => void;
  onClipboardPull: () => void;
  hasFrame: boolean;
  onScreenshot: () => void;
  scaleMode: DesktopScaleMode;
  onScaleModeChange: (mode: DesktopScaleMode) => void;
  settingsOpen: boolean;
  onToggleSettings: () => void;
  onToggleImmersive?: () => void;
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
  onDisconnect: () => void;
  onReconnect: () => void;
}

export function DesktopToolbar({
  deviceName,
  immersive,
  compact = false,
  online,
  isOfflineIdle,
  state,
  statusLabel,
  statusTone,
  protocol,
  airhandTransport,
  allowSessionSwitch,
  supportedProtocols,
  onSelectProtocol,
  frameLine,
  streamInfo,
  frameParts,
  gpuEnableVideo,
  meta,
  controlling,
  onReleaseControl,
  audioStatus,
  audioAllowed,
  onToggleAudio,
  onClipboardPush,
  onClipboardPull,
  hasFrame,
  onScreenshot,
  scaleMode,
  onScaleModeChange,
  settingsOpen,
  onToggleSettings,
  onToggleImmersive,
  isFullscreen,
  onToggleFullscreen,
  onDisconnect,
  onReconnect,
}: DesktopToolbarProps) {
  return (
    <div
      className={cn(
        'flex items-center justify-between gap-2 border-b border-border-seam bg-sidebar/95 px-3 py-1.5',
        compact ? 'min-h-[38px] flex-nowrap overflow-x-auto no-scrollbar' : 'min-h-[42px] flex-wrap gap-x-2.5 gap-y-1.5',
      )}
    >
      <div className={cn('flex items-center gap-2 text-xs', compact ? 'min-w-0 shrink-0 flex-nowrap' : 'flex-wrap')}>
        <Badge dot tone={statusTone}>
          {statusLabel}
        </Badge>
        {immersive && <span className="max-w-44 truncate font-semibold">{deviceName}</span>}
        {!isOfflineIdle && (
          <DesktopProtocolBar
            protocol={protocol}
            connected={state === 'connected'}
            airhandTransport={airhandTransport}
            allowSessionSwitch={allowSessionSwitch}
            supportedProtocols={supportedProtocols}
            onSelectProtocol={onSelectProtocol}
          />
        )}
        {frameLine && (
          <Tooltip label={[streamInfo, frameLine].filter(Boolean).join(' · ')}>
            <span className="hidden cursor-help items-center rounded-md bg-timeline-accent/10 px-2 py-0.5 font-mono text-2xs text-timeline-accent tabular-nums xl:inline-flex">
              {frameParts.map((x, i) => (
                <span key={i} className="inline-flex items-center">
                  {i > 0 && <span className="px-1 opacity-50">·</span>}
                  <span className="inline-block text-right" style={{ minWidth: `${x.ch}ch` }}>
                    {x.text}
                  </span>
                </span>
              ))}
            </span>
          </Tooltip>
        )}
        {protocol === 'weylus' && !gpuEnableVideo && state === 'connected' && (
          <Badge pill tone="warning">
            视频已暂停
          </Badge>
        )}
        {protocol === 'mjpeg' && meta?.viewOnly && (
          <Badge pill tone="warning">
            仅查看
          </Badge>
        )}
        {controlling && (
          <span className="inline-flex items-center gap-1.5 rounded-md bg-success/10 px-2 py-0.5 text-2xs text-success-foreground">
            <span aria-hidden="true" className="size-1.5 rounded-full bg-success" />
            <span>正在控制中</span>
            <button
              type="button"
              onClick={onReleaseControl}
              className="cursor-pointer rounded text-muted-foreground underline-offset-2 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              释放控制
            </button>
          </span>
        )}
        {!online && !isOfflineIdle && (
          <Badge pill tone="warning">
            设备离线
          </Badge>
        )}
      </div>

      <div className="session-actions" role="group" aria-label="远程桌面操作">
        {protocol === 'airhand' && (
          <Button
            kind={audioStatus.enabled ? 'secondary' : 'quiet'}
            disabled={state !== 'connected' || !audioAllowed || !audioStatus.available}
            aria-pressed={audioStatus.enabled}
            title={
              !audioAllowed
                ? '请在远程桌面设置中启用系统声音'
                : !audioStatus.available
                  ? '当前客户端未提供音频能力'
                  : audioStatus.message || '播放远程设备的系统声音'
            }
            onClick={onToggleAudio}
            className="h-7 gap-1.5 px-2 text-xs"
          >
            <DesktopSvgIcon
              name={audioStatus.enabled ? 'volumeOn' : 'volumeOff'}
              size={14}
              className={cn(
                audioStatus.enabled
                  ? audioStatus.state === 'error'
                    ? 'text-destructive'
                    : 'text-success'
                  : 'text-muted-foreground',
              )}
            />
            <span>
              {audioStatus.enabled
                ? audioStatus.state === 'starting'
                  ? '声音连接中…'
                  : audioStatus.state === 'error'
                    ? '声音异常 · 关闭'
                    : '声音已开启'
                : '开启声音'}
            </span>
          </Button>
        )}
        {!compact && (
          <>
            <Tooltip label="将本地剪贴板文本发送到远程设备">
              <Button
                kind="quiet"
                size="icon"
                aria-label="发送剪贴板"
                disabled={state !== 'connected'}
                onClick={onClipboardPush}
                className="size-7"
              >
                <Icon name="export" size={14} />
              </Button>
            </Tooltip>
            <Tooltip label="读取远程设备剪贴板文本到本地">
              <Button
                kind="quiet"
                size="icon"
                aria-label="读取剪贴板"
                disabled={state !== 'connected'}
                onClick={onClipboardPull}
                className="size-7"
              >
                <Icon name="copy" size={14} />
              </Button>
            </Tooltip>
          </>
        )}
        <Tooltip label="保存当前画面截图">
          <Button
            kind="quiet"
            size="icon"
            aria-label="截图"
            disabled={!hasFrame}
            onClick={onScreenshot}
            className="size-7"
          >
            <DesktopSvgIcon name="camera" size={14} />
          </Button>
        </Tooltip>
        {!compact && (
          <>
            <span className="session-separator" aria-hidden="true" />
            <DesktopScaleControl mode={scaleMode} onChange={onScaleModeChange} />
          </>
        )}
        <Tooltip label="显示与控制设置">
          <Button
            kind={settingsOpen ? 'secondary' : 'quiet'}
            size={compact ? 'icon' : 'standard'}
            aria-label="显示与控制"
            aria-expanded={settingsOpen}
            onClick={onToggleSettings}
            className={compact ? 'size-7' : 'h-7 px-2 text-xs'}
          >
            <Icon name="settings" size={13} />
            {!compact && <span>显示与控制</span>}
          </Button>
        </Tooltip>
        {!compact && onToggleImmersive && (
          <Tooltip label={immersive ? '退出沉浸视图，恢复设备列表' : '沉浸模式：扩大远程画面'}>
            <Button
              kind={immersive ? 'secondary' : 'quiet'}
              onClick={onToggleImmersive}
              className="h-7 px-2 text-xs"
            >
              <span>{immersive ? '退出沉浸' : '沉浸'}</span>
            </Button>
          </Tooltip>
        )}
        <Tooltip label={isFullscreen ? '退出全屏' : '全屏显示'}>
          <Button
            kind="quiet"
            size="icon"
            aria-label="全屏"
            onClick={onToggleFullscreen}
            className="size-7"
          >
            <DesktopSvgIcon name={isFullscreen ? 'minimize' : 'maximize'} size={14} />
          </Button>
        </Tooltip>
        {state === 'connected' || state === 'connecting' ? (
          <Button
            kind="quiet"
            className="h-7 px-2 text-xs text-destructive-text hover:bg-surface-destructive"
            onClick={onDisconnect}
          >
            断开
          </Button>
        ) : (
          <Button onClick={onReconnect} className="h-7 px-2 text-xs">
            <Icon name="refresh" size={13} />
            <span>连接</span>
          </Button>
        )}
      </div>
    </div>
  );
}
