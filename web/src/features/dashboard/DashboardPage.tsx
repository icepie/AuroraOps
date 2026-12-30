import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import '../../i18n';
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
  type IconName,
} from '../../components/ui';
import { OsIcon } from '../../components/bb/os-icon';
import {
  CompactKpiCard,
  DataTable,
  DeviceQuickActions,
  DistributionBarCard,
  DualMeterVisual,
  EqualizerVisual,
  PageContent,
  PageShell,
  SparklineVisual,
  type DataTableColumn,
  type DistributionSegment,
} from '../../components/patterns';
import { useAccess } from '../../state/access';
import { useSession } from '../../state/session';
import { deviceId, timeLabel } from '../../lib/device-format';
import { overlayDeviceStatuses } from '../../lib/device-status/status-stream';
import { useDeviceStatus } from '../../state/use-device-status';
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
  const { t, i18n } = useTranslation(['dashboard', 'common', 'nav']);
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
  const recentDevices = useMemo(() => {
    const base = onlyOnline ? deviceList.filter((d) => d.online) : [...deviceList];
    return base
      .sort((a, b) => Number(Boolean(b.online)) - Number(Boolean(a.online)))
      .slice(0, 10);
  }, [deviceList, onlyOnline]);

  const osSegments = useMemo<DistributionSegment[]>(() => {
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
    const pct = (n: number) => Math.round((n / total) * 100);
    return [
      { key: 'win', label: 'Windows', count: win, pct: pct(win), subtext: t('dashboard:distribution.segmentSubtext', { pct: pct(win), online: winOnline }), colorClass: 'bg-timeline-accent' },
      { key: 'kylin', label: t('dashboard:distribution.kylin'), count: kylin, pct: pct(kylin), subtext: t('dashboard:distribution.segmentSubtext', { pct: pct(kylin), online: kylinOnline }), colorClass: 'bg-success' },
      { key: 'linux', label: t('dashboard:distribution.linuxOther'), count: linux, pct: pct(linux), subtext: t('dashboard:distribution.segmentSubtext', { pct: pct(linux), online: linuxOnline }), colorClass: 'bg-muted-foreground/50' },
    ];
  }, [deviceList, t]);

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
        header: t('dashboard:recent.colDevice'),
        meta: { label: t('dashboard:recent.colDevice'), mobilePrimary: true, cellClassName: 'text-foreground' },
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
                      {device.name || t('dashboard:recent.unnamedDevice')}
                    </Link>
                  ) : (
                    device.name || t('dashboard:recent.unnamedDevice')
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
        header: t('dashboard:recent.colStatus'),
        meta: { label: t('dashboard:recent.colStatus'), mobileBadge: true },
        cell: ({ row }) => (
          <div className="flex items-center gap-1.5 whitespace-nowrap">
            <Badge dot tone={row.original.online ? 'positive' : 'neutral'}>
              {row.original.online ? t('common:status.online') : t('common:status.offline')}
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
        header: t('dashboard:recent.colIp'),
        meta: { label: t('dashboard:recent.colIp'), cellClassName: 'font-mono text-xs text-muted-foreground tabular-nums' },
        cell: ({ row }) => row.original.ip || '—',
      },
      {
        id: 'seen',
        accessorFn: (row) => row.updatedAt || '',
        header: t('dashboard:recent.colSeen'),
        meta: { label: t('dashboard:recent.colSeen'), cellClassName: 'text-muted-foreground text-xs tabular-nums whitespace-nowrap' },
        cell: ({ row }) => timeLabel(row.original.updatedAt),
      },
      {
        id: 'actions',
        header: t('dashboard:recent.colActions'),
        meta: { label: t('dashboard:recent.colActions'), align: 'right', mobileActions: true },
        cell: ({ row }) => {
          const id = deviceId(String(row.original.id));
          return id ? <DeviceQuickActions deviceId={id} /> : null;
        },
      },
    ],
    [canDetail, t],
  );

  return (
    <PageShell>
      <PageContent size="wide" className="space-y-4 pt-4">
        {/* Row 1: Reusable Compact KPI Cards */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {canSeeDevices && (
            <CompactKpiCard
              title={t('dashboard:kpi.managedDevices')}
              to="/devices"
              loading={devices.isPending}
              rollingSyncKey="dashboard:total-devices"
              value={
                devices.isError
                  ? '—'
                  : typeof totalDevices === 'number'
                    ? totalDevices.toLocaleString(i18n.language || 'zh-CN')
                    : deviceList.length
              }
              meta={t('dashboard:kpi.onlineMeta', { online: sampleOnlineCount, rate: sampleOnlineRate ?? 0 })}
              topRight={<Icon name="device" size={14} className="text-subtle-foreground group-hover:text-foreground" />}
              visual={<SparklineVisual />}
            />
          )}

          {canSeeOnline && (
            <CompactKpiCard
              title={t('dashboard:kpi.activeSessions')}
              to="/monitor/online"
              loading={online.isPending}
              delayMs={70}
              rollingSyncKey="dashboard:online-sessions"
              value={online.isError ? '—' : String(online.data?.totalCount ?? 0)}
              meta={t('dashboard:kpi.activeWindow')}
              topRight={
                <span className="rounded bg-timeline-accent/12 px-1.5 py-0.5 font-mono text-[10px] font-medium text-timeline-accent">
                  QUIC
                </span>
              }
              visual={<EqualizerVisual />}
            />
          )}

          {canSeeService && (
            <CompactKpiCard
              title={t('dashboard:kpi.serverLoad')}
              to="/monitor/service"
              loading={service.isPending}
              delayMs={140}
              topRight={
                <span className="font-mono text-2xs text-subtle-foreground tabular-nums">
                  {svc ? monitor.formatUptime(svc.uptimeSeconds) : 'live'}
                </span>
              }
            >
              <DualMeterVisual
                items={[
                  {
                    label: 'CPU',
                    valueText: svcCpu !== null ? `${monitor.formatNumber(svcCpu)}%` : '—',
                    percent: svcCpu ?? 0,
                    barClassName: 'bg-success',
                  },
                  {
                    label: t('dashboard:kpi.memory'),
                    valueText:
                      svcMem !== null
                        ? `${monitor.formatNumber(svcMem)}%`
                        : monitor.formatBytes(svc?.memory.processBytes ?? null),
                    percent: svcMem ?? 20,
                    barClassName: 'bg-timeline-accent',
                  },
                ]}
              />
            </CompactKpiCard>
          )}

          {canSeeService && (
            <CompactKpiCard
              title={t('dashboard:kpi.diskUsage')}
              loading={service.isPending}
              delayMs={210}
              rollingSyncKey="dashboard:disk-used"
              value={svc?.disk.usedPercent != null ? `${monitor.formatNumber(svc.disk.usedPercent)}%` : '—'}
              meta={t('dashboard:kpi.diskFree', { free: svc ? monitor.formatBytes(svc.disk.freeBytes) : '—' })}
              topRight={<span className="block size-2 rounded-full bg-warning" aria-hidden="true" />}
              visual={
                <Link
                  to="/monitor/service"
                  className="shrink-0 rounded-md border border-border-seam bg-surface-recessed/70 px-2 py-1 text-2xs text-foreground transition-colors hover:bg-state-hover"
                >
                  {t('dashboard:kpi.serviceMonitor')}
                </Link>
              }
            />
          )}
        </div>

        {/* Row 2: Equal-height 7:5 Bento Grid */}
        <div className="grid grid-cols-1 items-stretch gap-3 lg:grid-cols-12">
          {canSeeDevices && (
            <DistributionBarCard
              className="lg:col-span-7"
              title={t('dashboard:distribution.title')}
              description={t('dashboard:distribution.description', { total: deviceList.length })}
              rightMeta={
                <span className="font-mono text-2xs text-success-foreground tabular-nums">
                  {t('dashboard:distribution.onlineRate', { rate: sampleOnlineRate ?? 0 })}
                </span>
              }
              segments={osSegments}
              footerLeft={t('dashboard:distribution.footerProtocol')}
              footerRight={
                <Link to="/ops/desktop" className="text-foreground hover:underline">
                  {t('dashboard:distribution.enterDesktop')}
                </Link>
              }
            />
          )}

          <Card className={canSeeDevices ? 'flex h-full flex-col lg:col-span-5' : 'flex h-full flex-col lg:col-span-12'}>
            <CardHeader className="pb-2">
              <div>
                <CardTitle>{t('dashboard:shortcuts.title')}</CardTitle>
                <CardDescription>{t('dashboard:shortcuts.description')}</CardDescription>
              </div>
              <CardAction>
                <span className="font-mono text-2xs text-subtle-foreground">{t('dashboard:shortcuts.searchHint')}</span>
              </CardAction>
            </CardHeader>
            <CardContent className="flex-1 pt-1">
              {links.length === 0 ? (
                <p className="py-4 text-xs text-muted-foreground">{t('dashboard:shortcuts.empty')}</p>
              ) : (
                <ul className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                  {links.slice(0, 6).map((item) => {
                    const itemTitle =
                      i18n.language === 'en-US'
                        ? t(`nav:routes.${item.path}`, { defaultValue: item.title })
                        : item.title;
                    const itemDesc = t(`dashboard:routeDesc.${item.path}`, {
                      defaultValue: routeDescriptions[item.path] ?? '',
                    });
                    return (
                    <li key={item.path}>
                      <Link
                        to={item.path}
                        className="group flex items-center gap-2.5 rounded-lg px-2 py-2 transition-colors hover:bg-state-hover"
                      >
                        <span
                          data-sticker=""
                          className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-surface-recessed text-muted-foreground group-hover:bg-[var(--a-primary-soft)] group-hover:text-[var(--a-primary-text)]"
                        >
                          <Icon name={routeIcons[item.path] ?? 'overview'} size={14} />
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-xs font-medium text-foreground">{itemTitle}</div>
                          {itemDesc && (
                            <div className="truncate text-[11px] text-subtle-foreground">
                              {itemDesc}
                            </div>
                          )}
                        </div>
                      </Link>
                    </li>
                    );
                  })}
                </ul>
              )}
            </CardContent>
          </Card>
        </div>

        {/* Row 3: Full-width Active Managed Devices Table (online sorted first) */}
        {canSeeDevices && (
          <Card className="overflow-hidden">
            <CardHeader className="border-b border-border-seam py-3">
              <div>
                <CardTitle className="flex items-center gap-2">
                  <span>{t('dashboard:recent.title')}</span>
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
                    {t('dashboard:recent.onlyOnline')}
                  </Button>
                  <Link to="/devices" className="inline-flex no-underline">
                    <Button kind="primary" className="h-7 px-2.5 text-xs">
                      {t('dashboard:recent.allDevices')}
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
              ariaLabel={t('dashboard:recent.tableAria')}
              bordered={false}
              hideToolbar
              defaultDensity="compact"
              minWidthClassName="min-w-[600px]"
              loading={devices.isPending}
              loadingLabel={t('dashboard:recent.loading')}
              error={
                devices.isError ? (
                  <p className="text-xs text-muted-foreground">{t('dashboard:recent.loadError')}</p>
                ) : undefined
              }
              empty={{
                title: onlyOnline ? t('dashboard:recent.emptyOnlineTitle') : t('dashboard:recent.emptyAllTitle'),
                description: onlyOnline ? t('dashboard:recent.emptyOnlineDesc') : t('dashboard:recent.emptyAllDesc'),
              }}
            />
          </Card>
        )}
      </PageContent>
    </PageShell>
  );
}
