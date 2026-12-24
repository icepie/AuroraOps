/* Adapted from rdev/web/ui/components/agent/right-panel.tsx (get-bb/bb SecondaryPanel). */
import { Suspense, lazy, type PointerEvent as ReactPointerEvent } from 'react';
import type { Device, DeviceRow } from '../../../api/contracts';
import { TabPill } from '../../../components/bb/tab-pill';
import { Tooltip, TooltipContent, TooltipTrigger } from '../../../components/bb/tooltip';
import {
  Button,
  Feedback,
  Icon,
  type IconName,
  PanelLoadingSkeleton,
} from '../../../components/ui';
import { cn } from './compat';

const DesktopWorkspace = lazy(() =>
  import('../../devices/DesktopWorkspace').then((m) => ({ default: m.DesktopWorkspace })),
);
const TerminalWorkspace = lazy(() =>
  import('../../devices/TerminalWorkspace').then((m) => ({ default: m.TerminalWorkspace })),
);
const FilesWorkspace = lazy(() =>
  import('../../devices/FilesWorkspace').then((m) => ({ default: m.FilesWorkspace })),
);
const DeviceTelemetryMonitor = lazy(() =>
  import('../../devices/DeviceTelemetryMonitor').then((m) => ({
    default: m.DeviceTelemetryMonitor,
  })),
);

export type AgentRightPanelTab = 'desktop' | 'terminal' | 'files' | 'telemetry';

const PANEL_TABS: ReadonlyArray<{
  id: AgentRightPanelTab;
  label: string;
  icon: IconName;
  statusLabel: string;
}> = [
  { id: 'files', label: '文件', icon: 'folder', statusLabel: '文件浏览' },
  { id: 'terminal', label: '终端', icon: 'terminal', statusLabel: '远程终端' },
  { id: 'desktop', label: '桌面', icon: 'monitor', statusLabel: '实时桌面' },
  { id: 'telemetry', label: '监控', icon: 'activity', statusLabel: '实时遥测' },
];

export interface AgentRightPanelProps {
  tab: AgentRightPanelTab;
  onTabChange: (tab: AgentRightPanelTab) => void;
  widthPct: number;
  expanded: boolean;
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

export function AgentRightPanel({
  tab,
  onTabChange,
  widthPct,
  expanded,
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
}: AgentRightPanelProps) {
  const currentTabMeta = PANEL_TABS.find((t) => t.id === tab) ?? PANEL_TABS[0];

  return (
    <>
      {!expanded && (
        <div
          role="separator"
          aria-orientation="vertical"
          title="拖拽调整右侧面板宽度"
          onPointerDown={onStartResize}
          className="group relative z-10 w-0 shrink-0 cursor-col-resize"
        >
          <span className="absolute inset-y-0 -left-2 w-4 cursor-col-resize touch-none" />
          <span
            aria-hidden
            className="pointer-events-none absolute inset-y-0 left-0 z-10 w-px bg-border-seam transition-colors group-hover:bg-border"
          />
        </div>
      )}

      <aside
        style={expanded ? undefined : { width: `${widthPct}%` }}
        className={
          expanded
            ? 'flex min-h-0 min-w-0 flex-1 flex-col bg-sidebar'
            : 'flex min-h-0 min-w-[360px] max-w-[75%] shrink-0 flex-col bg-sidebar'
        }
      >
        {/* bb SecondaryPanelTabStrip */}
        <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border-seam bg-sidebar px-3 select-none">
          <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto no-scrollbar">
            {PANEL_TABS.map((item) => (
              <TabPill
                key={item.id}
                label={item.label}
                leadingVisual={<Icon name={item.icon} className="size-3.5" />}
                isActive={tab === item.id}
                onSelect={() => onTabChange(item.id)}
              />
            ))}
          </div>

          <div className="flex min-w-0 shrink-0 items-center gap-1">
            <Button
              kind="quiet"
              className="h-7 max-w-36 gap-1 px-2 text-xs"
              onClick={onOpenDevicePicker}
              aria-label="切换面板设备"
            >
              <span className="truncate">{deviceRow?.name ?? '选择设备'}</span>
              <Icon name="chevronDown" className="size-3 shrink-0" />
            </Button>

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
                  <span className="text-sm leading-none">{full ? '⤡' : '⤢'}</span>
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

        {/* Panel content */}
        <div className="min-h-0 flex-1 overflow-auto px-4 py-3">
          {!effectiveDeviceId ? (
            <Feedback title="暂无可用设备">请先接入至少一台设备。</Feedback>
          ) : deviceDetailLoading ? (
            <PanelLoadingSkeleton variant={tab} compact label="正在加载设备工作区…" />
          ) : deviceDetail ? (
            <Suspense
              fallback={<PanelLoadingSkeleton variant={tab} compact label="正在加载模块…" />}
            >
              {tab === 'desktop' ? (
                <DesktopWorkspace
                  device={deviceDetail}
                  online={Boolean(deviceRow?.online)}
                  immersive={false}
                  onToggleImmersive={() => {}}
                />
              ) : tab === 'terminal' ? (
                <TerminalWorkspace
                  device={deviceDetail}
                  online={Boolean(deviceRow?.online)}
                  devices={devices}
                />
              ) : tab === 'files' ? (
                <FilesWorkspace device={deviceDetail} online={Boolean(deviceRow?.online)} compact />
              ) : (
                <DeviceTelemetryMonitor
                  device={deviceDetail}
                  online={Boolean(deviceRow?.online)}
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
    </>
  );
}
