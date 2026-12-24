import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import type { DeviceRow } from '../../api/contracts';
import { getDevices } from '../../api/operations';
import {
  Badge,
  Button,
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Icon,
  Skeleton,
  Tooltip,
  type IconName,
} from '../../components/ui';
import { OsIcon } from '../../components/bb/os-icon';
import { DataTable, PageContent, PageShell, type DataTableColumn } from '../../components/patterns';
import { useAccess } from '../../state/access';
import { useSession } from '../../state/session';
import { deviceId, timeLabel } from '../devices/device-model';
import { overlayDeviceStatuses } from '../devices/status-stream';
import { useDeviceStatus } from '../devices/use-device-status';
import * as monitor from '../monitor/data';

const routeIcons: Record<string, IconName> = {
  '/devices': 'device',
  '/ops/desktop': 'monitor',
  '/ops/terminal': 'terminal',
  '/ops/files': 'folder',
  '/ops/telemetry': 'activity',
  '/ops/hardware': 'cpu',
  '/ops/schedule': 'clock',
  '/ops/wallpaper': 'monitor',
  '/ops/chat': 'bell',
  '/ops/software': 'download',
  '/ops/server-files': 'folder',
  '/ops/control-settings': 'settings',
  '/ops/scan': 'search',
  '/ops/location': 'globe',
  '/ops/agent': 'cpu',
  '/assets/overview': 'overview',
  '/assets/ledger': 'server',
  '/assets/peripherals': 'cpu',
  '/assets/changes': 'activity',
  '/org/user': 'users',
  '/org/dept': 'folder',
  '/org/post': 'file',
  '/permission/role': 'shield',
  '/permission/menu': 'menu',
  '/monitor/online': 'users',
  '/monitor/service': 'activity',
  '/monitor/logs': 'file',
  '/settings/enrollment': 'shield',
  '/settings/branding': 'globe',
  '/settings/access': 'settings',
  '/settings/releases': 'download',
  '/settings/login-appearance': 'device',
};

const routeDescriptions: Record<string, string> = {
  '/devices': '查看与管理已登记运维终端',
  '/ops/desktop': 'Airhand QUIC / Weylus 实时远程桌面',
  '/ops/terminal': '多标签分屏 PTY 远程终端会话',
  '/ops/files': '远程浏览、上传、下载终端文件',
  '/ops/telemetry': '实时观测终端 CPU、内存与网络',
  '/ops/agent': 'AI 运维智能体与 CUA 自动化控制',
  '/ops/schedule': '定时开关机、重启与批量命令调度',
  '/ops/wallpaper': '实时预览、动态水印与统一下发壁纸',
  '/ops/software': '软件商店分类管理与批量静默下发',
  '/ops/chat': '远程协助申请与实时消息文件传输',
  '/assets/overview': '盘点建档率、架构分布与维保预警',
  '/assets/ledger': '一机一档统一资产台账与模板导出',
  '/monitor/service': '实时观测服务端 CPU、内存与磁盘',
  '/monitor/logs': '设备日志、用户日志与系统日志检索',
};

export function DashboardPage() {
  const { navigation, can, canRoute, canDeviceDetail } = useAccess();
  const { session } = useSession();
  const token = session?.token;

  const canSeeDevices = canRoute('devices');
  const canSeeService = can(monitor.servicePath);
  const canSeeOnline = can(monitor.onlinePath);

  const filters = { name: '', status: '' as const, groupId: '', page: 1, pageSize: 200 };
  const devices = useQuery({
    queryKey: ['devices', session?.id, filters],
    queryFn: ({ signal }) => getDevices(token!, filters, signal),
    enabled: Boolean(token && canSeeDevices),
  });

  const service = useQuery({
    queryKey: ['dashboard-service-metrics', session?.id],
    queryFn: ({ signal }) => monitor.readService({ token: token!, signal }),
    enabled: Boolean(token && canSeeService),
    refetchInterval: 15_000,
  });

  const online = useQuery({
    queryKey: ['dashboard-online-users', session?.id],
    queryFn: ({ signal }) => monitor.readOnline({ token: token!, signal }, 1, 1),
    enabled: Boolean(token && canSeeOnline),
    refetchInterval: 20_000,
  });

  const rawDevices = devices.data?.list ?? [];
  const rawIds = useMemo(() => rawDevices.map((d) => Number(d.id)).filter((id) => id > 0), [rawDevices]);
  const liveStatuses = useDeviceStatus(token, 'dashboard', rawIds);

  const priority = ['/ops/desktop', '/ops/agent', '/devices', '/ops/terminal', '/ops/files', '/assets/ledger', '/ops/software', '/monitor/logs'];
  const links = navigation
    .filter((item) => item.path !== '/dashboard')
    .sort((a, b) => {
      const rank = (path: string) => (priority.includes(path) ? priority.indexOf(path) : priority.length);
      return rank(a.path) - rank(b.path);
    });

  const [onlyOnline, setOnlyOnline] = useState(false);
  const deviceList = useMemo(
    () => overlayDeviceStatuses(rawDevices, liveStatuses),
    [rawDevices, liveStatuses],
  );
  const recentDevices = useMemo(
    () => (onlyOnline ? deviceList.filter((d) => d.online) : deviceList).slice(0, 10),
    [deviceList, onlyOnline],
  );

  const osBreakdown = useMemo(() => {
    let win = 0;
    let winOnline = 0;
    let kylin = 0;
    let kylinOnline = 0;
    let linux = 0;
    let linuxOnline = 0;
    for (const d of deviceList) {
      const os = `${d.osName ?? ''}`.toLowerCase();
      if (os.includes('win')) {
        win++;
        if (d.online) winOnline++;
      } else if (os.includes('kylin') || os.includes('麒麟') || os.includes('uos')) {
        kylin++;
        if (d.online) kylinOnline++;
      } else {
        linux++;
        if (d.online) linuxOnline++;
      }
    }
    const total = deviceList.length || 1;
    return [
      { key: 'win', label: 'Windows', count: win, online: winOnline, pct: Math.round((win / total) * 100), color: 'bg-timeline-accent' },
      { key: 'kylin', label: '银河麒麟 / 国产桌面', count: kylin, online: kylinOnline, pct: Math.round((kylin / total) * 100), color: 'bg-success' },
      { key: 'linux', label: 'Linux / 其他', count: linux, online: linuxOnline, pct: Math.round((linux / total) * 100), color: 'bg-muted-foreground/50' },
    ];
  }, [deviceList]);

  const totalDevices = devices.data?.totalCount;
  const sampleOnlineCount = deviceList.filter((d) => d.online).length;
  const sampleOnlineRate =
    deviceList.length > 0 ? Math.round((sampleOnlineCount / deviceList.length) * 100) : null;

  const svc = service.data;
  const svcCpu = svc ? (svc.system.cpuPercent ?? svc.cpu.usagePercent) : null;
  const svcMem = svc ? svc.system.memoryUsedPercent : null;
  const canDetail = canDeviceDetail();

  const recentColumns = useMemo<DataTableColumn<DeviceRow>[]>(
    () => [
      {
        id: 'name',
        accessorFn: (row) => row.name || row.hostname || '',
        header: '设备名称 & 系统',
        meta: { label: '设备名称 & 系统', cellClassName: 'text-foreground' },
        cell: ({ row }) => {
          const device = row.original;
          const id = deviceId(String(device.id));
          return (
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="flex size-7 shrink-0 items-center justify-center rounded-md border border-border-seam bg-surface-recessed/70 text-muted-foreground">
                <OsIcon osName={device.osName} className="size-3.5" />
              </span>
              <div className="min-w-0">
                <div className="truncate font-medium">
                  {id && canDetail ? (
                    <Link to={`/devices/${id}`} className="hover:underline">
                      {device.name || '未命名设备'}
                    </Link>
                  ) : (
                    device.name || '未命名设备'
                  )}
                </div>
                {device.osName && (
                  <div className="truncate text-[11px] text-subtle-foreground">{device.osName}</div>
                )}
              </div>
            </div>
          );
        },
      },
      {
        id: 'online',
        accessorFn: (row) => (row.online ? 1 : 0),
        header: '状态',
        meta: { label: '状态' },
        cell: ({ row }) => (
          <div className="flex items-center gap-1.5 whitespace-nowrap">
            <Badge dot tone={row.original.online ? 'positive' : 'neutral'}>
              {row.original.online ? '在线' : '离线'}
            </Badge>
            {row.original.online && (
              <span className="rounded bg-timeline-accent/10 px-1.5 py-0.5 font-mono text-[10px] text-timeline-accent">
                Airhand
              </span>
            )}
          </div>
        ),
      },
      {
        id: 'ip',
        accessorFn: (row) => row.ip || '',
        header: 'IP 地址',
        meta: { label: 'IP 地址', cellClassName: 'font-mono text-xs text-muted-foreground tabular-nums' },
        cell: ({ row }) => row.original.ip || '—',
      },
      {
        id: 'seen',
        accessorFn: (row) => row.updatedAt || '',
        header: '最近心跳',
        meta: { label: '最近心跳', cellClassName: 'text-muted-foreground text-xs tabular-nums whitespace-nowrap' },
        cell: ({ row }) => timeLabel(row.original.updatedAt),
      },
      {
        id: 'actions',
        header: '快捷操作',
        meta: { label: '快捷操作', align: 'right' },
        cell: ({ row }) => {
          const id = deviceId(String(row.original.id));
          if (!id) return null;
          return (
            <div className="flex items-center justify-end gap-0.5">
              <Tooltip label="远程桌面">
                <Link
                  to={`/ops/desktop?deviceId=${id}`}
                  className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground"
                >
                  <Icon name="monitor" size={14} />
                </Link>
              </Tooltip>
              <Tooltip label="远程终端">
                <Link
                  to={`/ops/terminal?deviceId=${id}`}
                  className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground"
                >
                  <Icon name="terminal" size={14} />
                </Link>
              </Tooltip>
              <Tooltip label="文件管理">
                <Link
                  to={`/ops/files?deviceId=${id}`}
                  className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground"
                >
                  <Icon name="folder" size={14} />
                </Link>
              </Tooltip>
              <Tooltip label="性能监控">
                <Link
                  to={`/ops/telemetry?deviceId=${id}`}
                  className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground"
                >
                  <Icon name="activity" size={14} />
                </Link>
              </Tooltip>
            </div>
          );
        },
      },
    ],
    [canDetail],
  );

  return (
    <PageShell>
      <PageContent size="wide" className="space-y-4 pt-4">
        {/* Compact Stitch v2 Top KPI Strip (4 sleek ~92px cards, zero bulky footers) */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {canSeeDevices && (
            <Link
              to="/devices"
              className="group flex flex-col justify-between rounded-xl border border-border-seam bg-card px-4 py-3.5 transition-colors hover:border-border"
            >
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span>受管终端</span>
                <Icon name="device" size={14} className="text-subtle-foreground group-hover:text-foreground" />
              </div>
              <div className="mt-2 flex items-end justify-between gap-2">
                <div className="flex items-baseline gap-2">
                  {devices.isPending ? (
                    <Skeleton className="h-7 w-16 rounded" />
                  ) : (
                    <span className="font-mono text-2xl font-semibold tracking-tight text-foreground tabular-nums">
                      {devices.isError
                        ? '—'
                        : typeof totalDevices === 'number'
                          ? totalDevices.toLocaleString('zh-CN')
                          : deviceList.length}
                    </span>
                  )}
                  <span className="text-2xs text-muted-foreground tabular-nums">
                    在线 {sampleOnlineCount} · {sampleOnlineRate ?? 0}%
                  </span>
                </div>
                <svg width="56" height="22" viewBox="0 0 56 22" className="shrink-0 text-success" aria-hidden="true">
                  <path
                    d="M2 18 L14 14 L24 16 L36 8 L46 10 L54 4"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.75"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </div>
            </Link>
          )}

          {canSeeOnline && (
            <Link
              to="/monitor/online"
              className="group flex flex-col justify-between rounded-xl border border-border-seam bg-card px-4 py-3.5 transition-colors hover:border-border"
            >
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span>活跃会话</span>
                <span className="rounded bg-timeline-accent/12 px-1.5 py-0.5 font-mono text-[10px] font-medium text-timeline-accent">
                  QUIC
                </span>
              </div>
              <div className="mt-2 flex items-end justify-between gap-2">
                <div className="flex items-baseline gap-2">
                  {online.isPending ? (
                    <Skeleton delayMs={70} className="h-7 w-12 rounded" />
                  ) : (
                    <span className="font-mono text-2xl font-semibold tracking-tight text-foreground tabular-nums">
                      {online.isError ? '—' : String(online.data?.totalCount ?? 0)}
                    </span>
                  )}
                  <span className="text-2xs text-muted-foreground">15 分钟内活跃</span>
                </div>
                <div className="flex h-5 items-end gap-1" aria-hidden="true">
                  <span className="h-2.5 w-1 rounded-full bg-timeline-accent/55" />
                  <span className="h-4 w-1 rounded-full bg-timeline-accent" />
                  <span className="h-3 w-1 rounded-full bg-timeline-accent/70" />
                  <span className="h-4.5 w-1 rounded-full bg-timeline-accent" />
                </div>
              </div>
            </Link>
          )}

          {canSeeService && (
            <Link
              to="/monitor/service"
              className="group flex flex-col justify-between rounded-xl border border-border-seam bg-card px-4 py-3.5 transition-colors hover:border-border"
            >
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span>服务端负载</span>
                <span className="font-mono text-2xs text-subtle-foreground tabular-nums">
                  {svc ? monitor.formatUptime(svc.uptimeSeconds) : 'live'}
                </span>
              </div>
              <div className="mt-2.5 space-y-2">
                {service.isPending ? (
                  <Skeleton delayMs={140} className="h-7 w-full rounded" />
                ) : (
                  <div className="grid grid-cols-2 gap-3 text-2xs tabular-nums">
                    <div>
                      <div className="flex items-center justify-between text-muted-foreground">
                        <span>CPU</span>
                        <span className="font-mono text-foreground">
                          {svcCpu !== null ? `${monitor.formatNumber(svcCpu)}%` : '—'}
                        </span>
                      </div>
                      <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-surface-recessed">
                        <div
                          className="h-full rounded-full bg-success"
                          style={{ width: `${Math.min(100, Math.max(4, svcCpu ?? 0))}%` }}
                        />
                      </div>
                    </div>
                    <div>
                      <div className="flex items-center justify-between text-muted-foreground">
                        <span>内存</span>
                        <span className="font-mono text-foreground">
                          {svcMem !== null
                            ? `${monitor.formatNumber(svcMem)}%`
                            : monitor.formatBytes(svc?.memory.processBytes ?? null)}
                        </span>
                      </div>
                      <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-surface-recessed">
                        <div
                          className="h-full rounded-full bg-timeline-accent"
                          style={{ width: `${Math.min(100, Math.max(6, svcMem ?? 20))}%` }}
                        />
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </Link>
          )}

          {canSeeService && (
            <div className="flex flex-col justify-between rounded-xl border border-border-seam bg-card px-4 py-3.5">
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span>应用磁盘空间</span>
                <span className="size-2 rounded-full bg-warning" aria-hidden="true" />
              </div>
              <div className="mt-2 flex items-end justify-between gap-2">
                <div className="flex items-baseline gap-2">
                  {service.isPending ? (
                    <Skeleton delayMs={210} className="h-7 w-16 rounded" />
                  ) : (
                    <span className="font-mono text-2xl font-semibold tracking-tight text-foreground tabular-nums">
                      {svc?.disk.usedPercent != null ? `${monitor.formatNumber(svc.disk.usedPercent)}%` : '—'}
                    </span>
                  )}
                  <span className="truncate text-2xs text-muted-foreground tabular-nums">
                    可用 {svc ? monitor.formatBytes(svc.disk.freeBytes) : '—'}
                  </span>
                </div>
                <Link
                  to="/monitor/service"
                  className="shrink-0 rounded-md border border-border-seam bg-surface-recessed/70 px-2 py-1 text-2xs text-foreground transition-colors hover:bg-state-hover"
                >
                  服务监控
                </Link>
              </div>
            </div>
          )}
        </div>

        {/* Row 2: Stitch v2 Asymmetric 7:5 Bento Grid */}
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
          {canSeeDevices && (
            <Card className="lg:col-span-7">
              <CardHeader className="pb-2">
                <div>
                  <CardTitle>终端系统与在线分布</CardTitle>
                  <CardDescription>
                    全网 {deviceList.length} 台受管终端操作系统分布与实时在线率
                  </CardDescription>
                </div>
                <CardAction>
                  <span className="font-mono text-2xs text-success-foreground tabular-nums">
                    在线率 {sampleOnlineRate ?? 0}%
                  </span>
                </CardAction>
              </CardHeader>
              <CardContent className="space-y-4 pt-1">
                <div
                  className="flex h-2 w-full overflow-hidden rounded-full bg-surface-recessed"
                  aria-label="终端系统分布条"
                >
                  {osBreakdown.map(
                    (item) =>
                      item.count > 0 && (
                        <div
                          key={item.key}
                          className={`${item.color} h-full transition-all duration-300`}
                          style={{ width: `${Math.max(4, item.pct)}%` }}
                          title={`${item.label}: ${item.count} 台 (${item.pct}%)`}
                        />
                      ),
                  )}
                </div>
                <div className="grid grid-cols-1 divide-y divide-border-seam sm:grid-cols-3 sm:divide-x sm:divide-y-0">
                  {osBreakdown.map((item, idx) => (
                    <div
                      key={item.key}
                      className={
                        idx === 0
                          ? 'py-1.5 sm:py-0 sm:pr-4'
                          : idx === 1
                            ? 'py-1.5 sm:px-4 sm:py-0'
                            : 'py-1.5 sm:py-0 sm:pl-4'
                      }
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="inline-flex items-center gap-2 font-medium text-foreground">
                          <span aria-hidden="true" className={`size-2 rounded-full ${item.color}`} />
                          {item.label}
                        </span>
                        <span className="font-mono font-semibold text-foreground tabular-nums">
                          {item.count}
                        </span>
                      </div>
                      <div className="mt-1 flex items-center gap-2 text-2xs text-muted-foreground tabular-nums">
                        <span>占比 {item.pct}%</span>
                        <span>·</span>
                        <span>在线 {item.online}</span>
                      </div>
                    </div>
                  ))}
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border-seam pt-2.5 text-2xs text-muted-foreground">
                  <span>远程协议：Airhand QUIC (UDP 4433) · Weylus · MJPEG</span>
                  <Link to="/ops/desktop" className="text-foreground hover:underline">
                    进入远程桌面 →
                  </Link>
                </div>
              </CardContent>
            </Card>
          )}

          <Card className={canSeeDevices ? 'lg:col-span-5' : 'lg:col-span-12'}>
            <CardHeader className="pb-2">
              <div>
                <CardTitle>高频运维入口</CardTitle>
                <CardDescription>直达核心远程运维与资产治理模块</CardDescription>
              </div>
              <CardAction>
                <span className="font-mono text-2xs text-subtle-foreground">⌘K 检索</span>
              </CardAction>
            </CardHeader>
            <CardContent className="pt-1">
              {links.length === 0 ? (
                <p className="py-4 text-xs text-muted-foreground">当前账号没有其他可访问的管理模块。</p>
              ) : (
                <ul className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                  {links.slice(0, 6).map((item) => (
                    <li key={item.path}>
                      <Link
                        to={item.path}
                        className="group flex items-center gap-2.5 rounded-lg px-2 py-2 transition-colors hover:bg-state-hover"
                      >
                        <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-surface-recessed text-muted-foreground group-hover:text-foreground">
                          <Icon name={routeIcons[item.path] ?? 'overview'} size={14} />
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-xs font-medium text-foreground">{item.title}</div>
                          {routeDescriptions[item.path] && (
                            <div className="truncate text-[11px] text-subtle-foreground">
                              {routeDescriptions[item.path]}
                            </div>
                          )}
                        </div>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </div>

        {/* Row 3: Full-width High-Density Active Managed Devices Table */}
        {canSeeDevices && (
          <Card className="overflow-hidden">
            <CardHeader className="border-b border-border-seam py-3">
              <div>
                <CardTitle className="flex items-center gap-2">
                  <span>最近活跃受管终端</span>
                  <span className="rounded bg-surface-recessed px-1.5 py-0.5 font-mono text-2xs font-normal text-muted-foreground tabular-nums">
                    {recentDevices.length} / {deviceList.length}
                  </span>
                </CardTitle>
              </div>
              <CardAction>
                <div className="flex items-center gap-1.5">
                  <Button
                    kind={onlyOnline ? 'secondary' : 'quiet'}
                    onClick={() => setOnlyOnline((v) => !v)}
                    className="h-7 px-2.5 text-xs"
                  >
                    仅看在线
                  </Button>
                  <Link to="/devices">
                    <Button kind="primary" className="h-7 px-2.5 text-xs">
                      全部设备
                      <Icon name="next" size={12} />
                    </Button>
                  </Link>
                </div>
              </CardAction>
            </CardHeader>
            <DataTable
              data={recentDevices}
              columns={recentColumns}
              getRowId={(row) => String(row.id)}
              ariaLabel="近期设备状态表"
              bordered={false}
              hideToolbar
              defaultDensity="compact"
              minWidthClassName="min-w-[600px]"
              loading={devices.isPending}
              loadingLabel="正在加载设备列表"
              error={
                devices.isError ? (
                  <p className="text-xs text-muted-foreground">暂时无法加载设备列表，请稍后重试。</p>
                ) : undefined
              }
              empty={{
                title: onlyOnline ? '当前无在线设备' : '暂无登记设备',
                description: onlyOnline ? '取消「仅看在线」可查看全部已登记终端。' : '客户端接入并注册后将在此展示。',
              }}
            />
          </Card>
        )}
      </PageContent>
    </PageShell>
  );
}
