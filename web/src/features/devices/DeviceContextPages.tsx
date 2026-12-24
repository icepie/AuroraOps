import { Suspense, lazy, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { getDevice, getDevices, getLocationOptions } from '../../api/operations';
import { PageContent, PageHeader, PageShell } from '../../components/patterns';
import {
  Badge,
  Button,
  Card,
  CardContent,
  DescriptionGrid,
  DescriptionItem,
  Feedback,
  Icon,
  PanelLoadingSkeleton,
} from '../../components/ui';
import { OsIcon } from '../../components/bb/os-icon';
import { useAccess } from '../../state/access';
import { useSession } from '../../state/session';
import { useDeviceDepartments } from './DeviceDepartment';
import { DeviceRail } from './DeviceRail';
import { overlayDeviceStatuses } from './status-stream';
import { useDeviceStatus } from './use-device-status';

const DeviceTelemetryMonitor = lazy(() =>
  import('./DeviceTelemetryMonitor').then((m) => ({ default: m.DeviceTelemetryMonitor })),
);
const DesktopWorkspace = lazy(() =>
  import('./DesktopWorkspace').then((m) => ({ default: m.DesktopWorkspace })),
);
const FilesWorkspace = lazy(() =>
  import('./FilesWorkspace').then((m) => ({ default: m.FilesWorkspace })),
);
const TerminalWorkspace = lazy(() =>
  import('./TerminalWorkspace').then((m) => ({ default: m.TerminalWorkspace })),
);

export type DeviceContextKind = 'desktop' | 'terminal' | 'files' | 'telemetry';

const KIND_META: Record<
  DeviceContextKind,
  { title: string; subtitle: string; notice: string }
> = {
  desktop: {
    title: '桌面控制',
    subtitle: '选择受管设备发起远程桌面协助，会话经终端确认并记录审计日志。',
    notice: '当前设备远程桌面会话就绪后可直接在此接管屏幕；如客户端尚未接入实时画面通道，请确认终端服务运行正常。',
  },
  terminal: {
    title: '终端控制',
    subtitle: '选择受管设备建立受控远程终端会话，全程留存操作审计。',
    notice: '客户端接入远程终端通道后，可在此打开交互式命令行并记录会话审计。',
  },
  files: {
    title: '文件管理',
    subtitle: '选择受管设备浏览与传输文件，所有操作均受权限范围与审计约束。',
    notice: '客户端启用远程文件服务后，可在此浏览目录、上传下载与在线查看文件。',
  },
  telemetry: {
    title: '设备性能监控',
    subtitle: '查看受管终端的 CPU、内存、磁盘、网络与硬件观测状态。',
    notice: '当前设备暂未上报实时性能数据，待客户端建立监控连接后将自动展示趋势。',
  },
};

const WORKSPACE_LINKS: { kind: DeviceContextKind; path: string; label: string; icon: 'device' | 'terminal' | 'folder' | 'activity' }[] = [
  { kind: 'desktop', path: '/ops/desktop', label: '桌面控制', icon: 'device' },
  { kind: 'terminal', path: '/ops/terminal', label: '终端控制', icon: 'terminal' },
  { kind: 'files', path: '/ops/files', label: '文件管理', icon: 'folder' },
  { kind: 'telemetry', path: '/ops/telemetry', label: '性能监控', icon: 'activity' },
];

export function DeviceContextWorkspacePage({ kind }: { kind: DeviceContextKind }) {
  const { session } = useSession();
  const { can } = useAccess();
  const token = session?.token ?? '';
  const canLocation = can('/opsLocation/option');
  const canDepartment = can('/dept/option');
  const [searchParams, setSearchParams] = useSearchParams();
  const selectedId = searchParams.get('deviceId') ?? '';
  const validId = /^[1-9][0-9]*$/.test(selectedId) ? selectedId : '';

  const devicesQ = useQuery({
    queryKey: ['device-selector-list', session?.id],
    queryFn: ({ signal }) =>
      getDevices(token, { name: '', status: '', groupId: '', page: 1, pageSize: 500 }, signal),
    enabled: Boolean(token),
  });

  const locationsQ = useQuery({
    queryKey: ['ops-location-options', session?.id],
    queryFn: ({ signal }) => getLocationOptions(token, signal),
    enabled: Boolean(token && canLocation),
    staleTime: 90_000,
  });

  const departmentsQ = useDeviceDepartments(Boolean(token && canDepartment));

  const baselineDevices = devicesQ.data?.list ?? [];
  const liveStatuses = useDeviceStatus(
    devicesQ.isError ? undefined : token || undefined,
    `ctx-${kind}`,
    baselineDevices.map((d) => d.id),
  );
  const deviceList = overlayDeviceStatuses(baselineDevices, liveStatuses);

  const detailQ = useQuery({
    queryKey: ['device-context-detail', validId],
    queryFn: ({ signal }) => getDevice(token, validId, signal),
    enabled: Boolean(token && validId),
  });

  const selectedDeviceRow = deviceList.find((d) => String(d.id) === validId);
  const selectedOnline = Boolean(selectedDeviceRow?.online);
  const meta = KIND_META[kind];
  const [railCollapsed, setRailCollapsed] = useState(false);
  const [immersive, setImmersive] = useState(false);
  const desktopSession = kind === 'desktop' && Boolean(validId);
  const effectiveImmersive = kind === 'desktop' && immersive && Boolean(validId);

  const quickDevices = [...deviceList]
    .sort((a, b) => Number(Boolean(b.online)) - Number(Boolean(a.online)))
    .slice(0, 8);

  function selectDevice(next: string) {
    if (next) {
      setSearchParams({ deviceId: next });
    } else {
      setSearchParams({});
    }
  }

  return (
    <PageShell>
      {desktopSession ? <h1 className="sr-only">{meta.title}</h1> : (
        <PageHeader title={meta.title} subtitle={meta.subtitle} />
      )}
      <PageContent size="wide" className={desktopSession ? "space-y-3 sm:p-4" : "space-y-4"}>
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
          {/* Desktop RDev-style collapsible/searchable DeviceRail */}
          {!effectiveImmersive && !railCollapsed && (
            <div className={desktopSession ? "hidden lg:block lg:h-[calc(100dvh-8rem)]" : "hidden lg:block lg:h-[calc(100vh-13rem)] lg:sticky lg:top-4"}>
              <DeviceRail
                devices={deviceList}
                selectedId={validId}
                onSelect={selectDevice}
                loading={devicesQ.isPending}
                error={devicesQ.error instanceof Error ? devicesQ.error.message : null}
                onRefresh={() => {
                  void devicesQ.refetch();
                  if (canLocation) void locationsQ.refetch();
                  if (canDepartment) void departmentsQ.query.refetch();
                }}
                locations={locationsQ.data?.list ?? []}
                departments={departmentsQ.query.data?.list ?? []}
                canLocation={canLocation}
                canDepartment={canDepartment}
              />
            </div>
          )}

          <div className="min-w-0 flex-1 space-y-3">
            {!effectiveImmersive && (
            <div className={desktopSession ? '' : 'rounded-xl border border-border-seam bg-card p-3'}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-3">
                  {!effectiveImmersive && (
                    <Button
                      kind="quiet"
                      className="hidden lg:inline-flex"
                      onClick={() => setRailCollapsed((v) => !v)}
                      title={railCollapsed ? '展开左侧设备列表' : '收起左侧设备列表'}
                    >
                      <Icon name="menu" size={14} />
                      <span>{railCollapsed ? '展开设备栏' : '收起设备栏'}</span>
                    </Button>
                  )}
                  {validId && (
                    <button type="button" className="rounded-md border border-border-seam bg-card px-3 py-2 text-xs lg:hidden" onClick={() => selectDevice('')}>
                      切换设备
                    </button>
                  )}
                  {validId && selectedDeviceRow && (
                    <div className="flex items-center gap-2 text-sm font-medium text-foreground">
                      <OsIcon osName={selectedDeviceRow.osName} className="size-4 shrink-0" />
                      <span className="max-w-48 truncate" title={selectedDeviceRow.name}>{selectedDeviceRow.name}</span>
                      <Badge dot tone={selectedOnline ? 'positive' : 'neutral'}>
                        {selectedOnline ? '在线' : '离线'}
                      </Badge>
                    </div>
                  )}
                </div>

                {validId && (
                  <div className="inline-flex items-center gap-0.5 rounded-lg border border-border-seam bg-surface-recessed/70 p-0.5">
                    {WORKSPACE_LINKS.map((item) => {
                      const active = item.kind === kind;
                      return (
                        <Link
                          key={item.kind}
                          to={`${item.path}?deviceId=${validId}`}
                          className={`inline-flex h-6 items-center gap-1.5 rounded-md px-2 text-xs no-underline transition-colors ${
                            active
                              ? 'bg-card font-medium text-foreground shadow-xs'
                              : 'text-muted-foreground hover:text-foreground'
                          }`}
                        >
                          <Icon name={item.icon} size={12} />
                          <span>{item.label}</span>
                        </Link>
                      );
                    })}
                    <Link
                      to={`/devices/${validId}`}
                      className="inline-flex h-6 items-center rounded-md px-2 text-xs text-muted-foreground no-underline transition-colors hover:text-foreground"
                    >
                      详情
                    </Link>
                  </div>
                )}
              </div>
            </div>
            )}

            {!validId ? (
              <div className="space-y-4">
                <Feedback tone="info" title="请先选择一台设备">
                  可从左侧设备栏或下方在线设备卡片一键进入{meta.title}。
                </Feedback>
                {quickDevices.length > 0 && (
                  <Card>
                    <CardContent className="space-y-3 p-4">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-medium text-muted-foreground">
                          快速接入设备（在线优先）
                        </span>
                        <span className="text-xs text-subtle-foreground">
                          共 {deviceList.length} 台
                        </span>
                      </div>
                      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
                        {quickDevices.map((d) => (
                          <button
                            key={d.id}
                            type="button"
                            onClick={() => selectDevice(String(d.id))}
                            className="flex items-center justify-between gap-3 rounded-lg border border-border-seam bg-surface-raised-solid/60 px-3.5 py-2.5 text-left transition-colors hover:border-ring hover:bg-state-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          >
                            <div className="flex min-w-0 items-center gap-2.5">
                              <span className="flex size-8 shrink-0 items-center justify-center rounded-md border border-border-seam bg-card text-muted-foreground">
                                <OsIcon osName={d.osName} className="size-4" />
                              </span>
                              <div className="min-w-0">
                                <div className="truncate text-sm font-medium text-foreground">
                                  {d.name || `#${d.id}`}
                                </div>
                                <div className="truncate font-mono text-xs text-muted-foreground">
                                  {d.ip || d.hostname || `#${d.id}`}
                                </div>
                              </div>
                            </div>
                            <Badge dot tone={d.online ? 'positive' : 'neutral'}>
                              {d.online ? '在线' : '离线'}
                            </Badge>
                          </button>
                        ))}
                      </div>
                    </CardContent>
                  </Card>
                )}
              </div>
            ) : detailQ.isPending ? (
              <Card className="overflow-hidden">
                <PanelLoadingSkeleton
                  variant={
                    kind === 'desktop'
                      ? 'desktop'
                      : kind === 'terminal'
                        ? 'terminal'
                        : kind === 'files'
                          ? 'files'
                          : kind === 'telemetry'
                            ? 'telemetry'
                            : 'cards'
                  }
                  label="正在加载设备信息…"
                />
              </Card>
            ) : detailQ.error ? (
              <Feedback title="无法加载该设备">当前账号可能无权访问该设备或设备不存在。</Feedback>
            ) : detailQ.data ? (
              <Suspense
                fallback={
                  <Card className="overflow-hidden">
                    <PanelLoadingSkeleton
                      variant={
                        kind === 'desktop'
                          ? 'desktop'
                          : kind === 'terminal'
                            ? 'terminal'
                            : kind === 'files'
                              ? 'files'
                              : kind === 'telemetry'
                                ? 'telemetry'
                                : 'cards'
                      }
                      label="正在加载工作区…"
                    />
                  </Card>
                }
              >
                {kind === 'telemetry' ? (
                  <DeviceTelemetryMonitor
                    device={detailQ.data}
                    online={selectedOnline}
                    onRefresh={() => void detailQ.refetch()}
                    refreshing={detailQ.isFetching}
                  />
                ) : kind === 'terminal' ? (
                  <TerminalWorkspace device={detailQ.data} online={selectedOnline} devices={deviceList} />
                ) : kind === 'files' ? (
                  <FilesWorkspace device={detailQ.data} online={selectedOnline} />
                ) : kind === 'desktop' ? (
                  <DesktopWorkspace
                    device={detailQ.data}
                    online={selectedOnline}
                    immersive={effectiveImmersive}
                    onToggleImmersive={() => setImmersive((v) => !v)}
                  />
                ) : (
                  <div className="space-y-4">
                    <Card className="overflow-hidden">
                      <DescriptionGrid columns={3}>
                        <DescriptionItem
                          label="设备名称"
                          value={`#${detailQ.data.id} · ${detailQ.data.name}`}
                        />
                        <DescriptionItem
                          label="系统 / 架构"
                          value={`${detailQ.data.osName || '未知'} / ${detailQ.data.architecture || '未知'}`}
                        />
                        <DescriptionItem
                          label="位置 / 客户端版本"
                          value={`${detailQ.data.locationPath || detailQ.data.locationName || detailQ.data.location || '未填写'} · ${detailQ.data.clientVersion || '—'}`}
                        />
                      </DescriptionGrid>
                    </Card>
                    <Feedback tone="info" title="连接状态">
                      {meta.notice}
                    </Feedback>
                  </div>
                )}
              </Suspense>
            ) : null}
          </div>
        </div>
      </PageContent>
    </PageShell>
  );
}

export { DeviceScanPage } from './DeviceScanPage';
