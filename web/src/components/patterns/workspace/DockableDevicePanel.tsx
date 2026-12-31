/* Shared dockable secondary device panel (desktop / terminal / files / telemetry / file preview).
 * Adapted from rdev/web/ui/components/agent/right-panel.tsx (get-bb/bb SecondaryPanel). */
import { Suspense, lazy, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import type { Device, DeviceRow } from '../../../api/contracts';
import { OsIcon } from '../../bb/os-icon';
import { TabPill } from '../../bb/tab-pill';
import { Tooltip, TooltipContent, TooltipTrigger } from '../../bb/tooltip';
import {
  Button,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Feedback,
  Icon,
  PanelLoadingSkeleton,
  StatusDot,
  cn,
  type IconName,
} from '../../ui';
import { resolveFileIconName } from '../../rich/file-visuals';

const DesktopWorkspace = lazy(() =>
  import('../../../features/devices/DesktopWorkspace').then((m) => ({ default: m.DesktopWorkspace })),
);
const TerminalWorkspace = lazy(() =>
  import('../../../features/devices/TerminalWorkspace').then((m) => ({ default: m.TerminalWorkspace })),
);
const FilesWorkspace = lazy(() =>
  import('../../../features/devices/FilesWorkspace').then((m) => ({ default: m.FilesWorkspace })),
);
const DeviceTelemetryMonitor = lazy(() =>
  import('../../../features/devices/DeviceTelemetryMonitor').then((m) => ({
    default: m.DeviceTelemetryMonitor,
  })),
);

export type DevicePanelTab = 'desktop' | 'terminal' | 'files' | 'telemetry' | 'file';
export type PanelDock = 'left' | 'right' | 'top' | 'bottom';

const DOCK_LABELS: Record<PanelDock, string> = {
  right: '停靠右侧',
  left: '停靠左侧',
  top: '停靠顶部',
  bottom: '停靠底部',
};

const ARRANGEMENT_REGION_CLASS: Record<PanelDock, string> = {
  left: 'inset-y-[3px] left-[3px] w-2.5',
  right: 'inset-y-[3px] right-[3px] w-2.5',
  top: 'inset-x-[3px] top-[3px] h-1.5',
  bottom: 'inset-x-[3px] bottom-[3px] h-1.5',
};

export function ArrangementGlyph({
  side,
  className,
}: {
  side: PanelDock;
  className?: string;
}) {
  return (
    <span
      data-pane-arrangement-glyph={side}
      aria-hidden
      className={cn('relative block h-5 w-8 rounded-[5px] border-2 border-current', className)}
    >
      <span
        className={cn('absolute rounded-[2px] bg-current', ARRANGEMENT_REGION_CLASS[side])}
      />
    </span>
  );
}

const PANEL_TABS: ReadonlyArray<{
  id: DevicePanelTab;
  label: string;
  icon: IconName;
  statusLabel: string;
}> = [
  { id: 'files', label: '文件', icon: 'folder', statusLabel: '文件浏览' },
  { id: 'terminal', label: '终端', icon: 'terminal', statusLabel: '远程终端' },
  { id: 'desktop', label: '桌面', icon: 'device', statusLabel: '实时桌面' },
  { id: 'telemetry', label: '监控', icon: 'activity', statusLabel: '实时遥测' },
];

export interface DockableDevicePanelProps {
  tab: DevicePanelTab;
  onTabChange: (tab: DevicePanelTab) => void;
  widthPct: number;
  expanded: boolean;
  /** Dock side: horizontal (left/right) or vertical (top/bottom). */
  dock?: PanelDock;
  onDockChange?: (dock: PanelDock) => void;
  /** Open file-preview tabs (paths on the effective panel device). */
  fileTabs?: string[];
  filePath?: string | null;
  onSelectFile?: (path: string) => void;
  onCloseFile?: (path: string) => void;
  /** Reorder file tabs by dragging one tab onto another. */
  onReorderFiles?: (fromPath: string, toPath: string) => void;
  /** Optional slot to render the active file-preview tab. */
  renderFilePreview?: (path: string) => ReactNode;
  /** Optional slot to render the remote path browser dialog content. */
  renderPathBrowser?: (close: () => void) => ReactNode;
  /** Optional Auto-Follow linkage toggle placed inside the panel actions menu. */
  autoFollowStatus?: 'following' | 'paused' | 'disabled';
  onToggleAutoFollow?: () => void;
  /** Put the embedded DesktopWorkspace into read-only observe mode (e.g. during Agent CUA). */
  desktopObserveOnly?: boolean;
  desktopObserveReason?: string;
  onExitDesktopObserveOnly?: () => void;
  full: boolean;
  onToggleFull: () => void;
  onClose: () => void;
  onStartResize: (e: ReactPointerEvent<HTMLDivElement>) => void;

  devices: DeviceRow[];
  effectiveDeviceId: number | null;
  deviceRow: DeviceRow | null;
  deviceDetail: Device | undefined;
  deviceDetailLoading: boolean;
  deviceDetailFetching: boolean;
  onRefreshDeviceDetail: () => void;
  onOpenDevicePicker: () => void;
}

export function DockableDevicePanel({
  tab,
  onTabChange,
  widthPct,
  expanded,
  dock = 'right',
  onDockChange,
  fileTabs,
  filePath,
  onSelectFile,
  onCloseFile,
  onReorderFiles,
  renderFilePreview,
  renderPathBrowser,
  autoFollowStatus,
  onToggleAutoFollow,
  desktopObserveOnly,
  desktopObserveReason,
  onExitDesktopObserveOnly,
  full,
  onToggleFull,
  onClose,
  onStartResize,
  devices,
  effectiveDeviceId,
  deviceRow,
  deviceDetail,
  deviceDetailLoading,
  deviceDetailFetching,
  onRefreshDeviceDetail,
  onOpenDevicePicker,
}: DockableDevicePanelProps) {
  const openFiles = fileTabs ?? (filePath ? [filePath] : []);
  const baseNameOf = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() || path;
  const currentTabMeta =
    tab === 'file'
      ? { label: filePath ? baseNameOf(filePath) : '文件预览', statusLabel: '文件预览' }
      : (PANEL_TABS.find((t) => t.id === tab) ?? PANEL_TABS[0]);
  const skeletonVariant = tab === 'file' ? 'files' : tab;
  const [browserOpen, setBrowserOpen] = useState(false);

  const vertical = dock === 'top' || dock === 'bottom';
  const resizerBefore = dock === 'right' || dock === 'bottom';
  const resizer = !expanded ? (
    <div
      role="separator"
      aria-orientation={vertical ? 'horizontal' : 'vertical'}
      title={vertical ? '拖拽调整面板高度' : '拖拽调整面板宽度'}
      onPointerDown={onStartResize}
      className={cn(
        'group relative z-10 shrink-0',
        vertical ? 'h-0 cursor-row-resize' : 'w-0 cursor-col-resize',
      )}
    >
      <span
        className={cn(
          'absolute touch-none',
          vertical
            ? 'inset-x-0 -top-2 h-4 cursor-row-resize'
            : 'inset-y-0 -left-2 w-4 cursor-col-resize',
        )}
      />
      <span
        aria-hidden
        className={cn(
          'pointer-events-none absolute z-10 bg-border-seam transition-colors group-hover:bg-border',
          vertical ? 'inset-x-0 top-0 h-px' : 'inset-y-0 left-0 w-px',
        )}
      />
    </div>
  ) : null;

  return (
    <>
      {resizerBefore && resizer}

      <aside
        style={expanded ? undefined : vertical ? { height: `${widthPct}%` } : { width: `${widthPct}%` }}
        className={
          expanded
            ? 'flex min-h-0 min-w-0 flex-1 flex-col bg-sidebar'
            : vertical
              ? 'flex max-h-[75%] min-h-[220px] w-full min-w-0 shrink-0 flex-col bg-sidebar'
              : 'flex min-h-0 min-w-[360px] max-w-[75%] shrink-0 flex-col bg-sidebar'
        }
      >
        {/* SecondaryPanelTabStrip: exact h-12 to align flush with thread sidebar & chat header */}
        <div className="flex h-12 shrink-0 items-center justify-between gap-1.5 border-b border-border-seam bg-sidebar px-2.5 select-none">
          <div className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto pr-1 no-scrollbar">
            {PANEL_TABS.map((item) => (
              <TabPill
                key={item.id}
                label={item.label}
                title={item.label}
                leadingVisual={<Icon name={item.icon} className="size-3.5" />}
                isActive={tab === item.id}
                onSelect={() => onTabChange(item.id)}
              />
            ))}
            {openFiles.map((path) => (
              <span
                key={path}
                draggable
                onDragStart={(event) => {
                  if (!onReorderFiles) return;
                  event.dataTransfer.effectAllowed = 'move';
                  event.dataTransfer.setData('text/plain', path);
                }}
                onDragOver={(event) => {
                  if (onReorderFiles) event.preventDefault();
                }}
                onDrop={(event) => {
                  if (!onReorderFiles) return;
                  event.preventDefault();
                  const from = event.dataTransfer.getData('text/plain');
                  if (from && from !== path) onReorderFiles(from, path);
                }}
                className="inline-flex shrink-0 items-center"
              >
                <TabPill
                  label={baseNameOf(path)}
                  title={path}
                  leadingVisual={<Icon name={resolveFileIconName(path)} className="size-3.5" />}
                  isActive={tab === 'file' && filePath === path}
                  onSelect={() => onSelectFile?.(path)}
                />
                <button
                  type="button"
                  aria-label={`关闭 ${baseNameOf(path)}`}
                  title="关闭文件标签"
                  onClick={() => onCloseFile?.(path)}
                  className="ml-0.5 inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-sm text-subtle-foreground transition-colors hover:bg-state-hover hover:text-foreground"
                >
                  <Icon name="close" size={12} />
                </button>
              </span>
            ))}
          </div>

          <div className="flex min-w-0 shrink-0 items-center gap-0.5">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  kind="quiet"
                  className="h-7 shrink-0 gap-1 px-1.5 text-xs"
                  onClick={onOpenDevicePicker}
                  aria-label="切换面板设备"
                >
                  {deviceRow ? (
                    <OsIcon osName={deviceRow.osName} className="size-3.5 shrink-0" />
                  ) : (
                    <Icon name="device" className="size-3.5 shrink-0" />
                  )}
                  {deviceRow && (
                    <StatusDot online={Boolean(deviceRow.online)} className="size-1.5 shrink-0" />
                  )}
                  <Icon name="down" className="size-3 shrink-0 text-muted-foreground" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                {deviceRow
                  ? `切换面板设备：${deviceRow.name}（${deviceRow.online ? '在线' : '离线'}）`
                  : '选择面板设备'}
              </TooltipContent>
            </Tooltip>

            {(renderPathBrowser || onDockChange || onToggleAutoFollow) && (
              <DropdownMenu modal={false}>
                <DropdownMenuTrigger asChild>
                  <Button
                    kind="quiet"
                    size="icon"
                    data-agent-auto-follow={autoFollowStatus}
                    aria-label="面板操作"
                    title={`面板操作（当前${DOCK_LABELS[dock]}）`}
                  >
                    <Icon name="more" size={15} />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="min-w-48">
                  {onToggleAutoFollow && (
                    <>
                      <DropdownMenuItem onSelect={onToggleAutoFollow}>
                        <Icon
                          name={autoFollowStatus === 'disabled' ? 'eyeOff' : 'eye'}
                          className={cn(
                            'size-4',
                            autoFollowStatus === 'following'
                              ? 'text-primary'
                              : autoFollowStatus === 'paused'
                                ? 'text-warning-text'
                                : 'text-muted-foreground',
                          )}
                        />
                        <span className="flex-1">
                          {autoFollowStatus === 'paused'
                            ? '恢复跟随智能体'
                            : '跟随智能体自动切换'}
                        </span>
                        {autoFollowStatus === 'following' && (
                          <Icon name="check" className="size-3.5 shrink-0 text-primary" />
                        )}
                      </DropdownMenuItem>
                      {(renderPathBrowser || onDockChange) && <DropdownMenuSeparator />}
                    </>
                  )}
                  {renderPathBrowser && (
                    <DropdownMenuItem
                      disabled={!effectiveDeviceId}
                      onSelect={() => setBrowserOpen(true)}
                    >
                      <Icon name="folderOpen" className="size-4" />
                      <span>浏览远程文件…</span>
                    </DropdownMenuItem>
                  )}
                  {renderPathBrowser && onDockChange && <DropdownMenuSeparator />}
                  {onDockChange && (
                    <>
                      <DropdownMenuLabel className="px-2 py-1 text-[11px] font-medium text-subtle-foreground">
                        面板停靠
                      </DropdownMenuLabel>
                      {(['right', 'left', 'top', 'bottom'] as const).map((side) => (
                        <DropdownMenuItem key={side} onSelect={() => onDockChange(side)}>
                          <ArrangementGlyph
                            side={side}
                            className={cn(
                              'h-4 w-6 shrink-0',
                              dock === side ? 'text-foreground' : 'text-muted-foreground',
                            )}
                          />
                          <span className="flex-1">{DOCK_LABELS[side]}</span>
                          {dock === side && <Icon name="check" className="size-3.5 shrink-0" />}
                        </DropdownMenuItem>
                      ))}
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  kind="quiet"
                  size="icon"
                  onClick={onToggleFull}
                  className="max-md:hidden"
                  aria-label={full ? '退出全屏' : '最大化右侧面板'}
                  aria-pressed={full}
                >
                  <Icon name={full ? 'minimize' : 'maximize'} size={14} />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{full ? '退出全屏' : '最大化右侧面板'}</TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger asChild>
                <Button kind="quiet" size="icon" onClick={onClose} aria-label="关闭右侧面板">
                  <Icon name="close" size={14} />
                </Button>
              </TooltipTrigger>
              <TooltipContent>关闭右侧面板</TooltipContent>
            </Tooltip>
          </div>
        </div>

        {renderPathBrowser && (
          <Dialog open={browserOpen} onOpenChange={setBrowserOpen}>
            <DialogContent className="max-w-[min(36rem,calc(100vw-2rem))]">
              <DialogHeader>
                <DialogTitle>浏览远程文件</DialogTitle>
              </DialogHeader>
              {renderPathBrowser(() => setBrowserOpen(false))}
            </DialogContent>
          </Dialog>
        )}

        {/* Panel content */}
        <div
          className={
            tab === 'desktop' || tab === 'terminal'
              ? 'flex min-h-0 flex-1 flex-col overflow-hidden'
              : tab === 'file'
                ? 'flex min-h-0 flex-1 flex-col px-4 py-3'
                : 'min-h-0 flex-1 overflow-auto px-4 py-3'
          }
        >
          {tab === 'file' && filePath && renderFilePreview ? (
            renderFilePreview(filePath)
          ) : !effectiveDeviceId ? (
            <div className="p-4">
              <Feedback title="暂无可用设备">请先接入至少一台设备。</Feedback>
            </div>
          ) : deviceDetailLoading ? (
            <div className="p-4">
              <PanelLoadingSkeleton variant={skeletonVariant} compact label="正在加载设备工作区…" />
            </div>
          ) : deviceDetail ? (
            <Suspense
              fallback={
                <div className="p-4">
                  <PanelLoadingSkeleton variant={skeletonVariant} compact label="正在加载模块…" />
                </div>
              }
            >
              {tab === 'desktop' ? (
                <DesktopWorkspace
                  device={deviceDetail}
                  online={Boolean(deviceRow?.online)}
                  embedded
                  observeOnly={desktopObserveOnly}
                  observeReason={desktopObserveReason}
                  onExitObserveOnly={onExitDesktopObserveOnly}
                />
              ) : tab === 'terminal' ? (
                <TerminalWorkspace
                  device={deviceDetail}
                  online={Boolean(deviceRow?.online)}
                  devices={devices}
                  embedded
                />
              ) : tab === 'files' ? (
                <FilesWorkspace device={deviceDetail} online={Boolean(deviceRow?.online)} compact />
              ) : (
                <DeviceTelemetryMonitor
                  device={deviceDetail}
                  online={Boolean(deviceRow?.online)}
                  embedded
                  onRefresh={onRefreshDeviceDetail}
                  refreshing={deviceDetailFetching}
                />
              )}
            </Suspense>
          ) : (
            <Feedback title="无法加载设备详情">请确认对该设备拥有访问权限。</Feedback>
          )}
        </div>

        {deviceRow && (
          <div className="flex h-8 shrink-0 items-center justify-between border-t border-border-seam bg-sidebar/80 px-3.5 text-2xs text-muted-foreground">
            <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
              <span
                aria-hidden="true"
                className={cn(
                  'size-1.5 shrink-0 rounded-full',
                  deviceRow.online ? 'bg-success' : 'bg-muted-foreground/40',
                )}
              />
              <span className="truncate font-medium text-foreground/90">{deviceRow.name}</span>
              {deviceRow.ip && (
                <span className="font-mono text-subtle-foreground tabular-nums">
                  · {deviceRow.ip}
                </span>
              )}
            </span>
            <span className="shrink-0 font-mono text-subtle-foreground">
              {currentTabMeta.statusLabel}
            </span>
          </div>
        )}
      </aside>
      {!resizerBefore && resizer}
    </>
  );
}
