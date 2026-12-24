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
  MetricCard,
  Progress,
  Skeleton,
  type IconName,
} from '../../components/ui';
import { DataTable, PageContent, PageHeader, PageShell, type DataTableColumn } from '../../components/patterns';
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
  '/ops/desktop': '实时 H.264 / MJPEG 远程桌面控制与剪贴板协同',
  '/ops/terminal': '多标签分屏 PTY 远程终端会话',
  '/ops/files': '远程浏览、上传、下载与管理终端文件系统',
  '/ops/telemetry': '实时观测受管终端 CPU、内存、磁盘与网络指标',
  '/ops/hardware': '查看设备硬件、外设清单、手工台账与变更审计',
  '/ops/schedule': '按日、按周或单次自动触发设备开机、关机、重启与命令调度',
  '/ops/wallpaper': '实时预览、动态水印并向受管终端统一下发桌面壁纸',
  '/ops/chat': '一对一远程协助申请、实时消息文件传输与全员公告推送',
  '/ops/software': '分类管理软件商店安装包、自定义脚本与批量静默下发',
  '/ops/server-files': '集中管理服务端软件包、壁纸与对象存储共享文件',
  '/ops/control-settings': '配置远程桌面画质、输入与默认控制偏好',
  '/ops/scan': '扫描局域网在线主机并快速引导客户端接入',
  '/ops/location': '维护机房、楼宇、工位等物理位置层级',
  '/assets/overview': '全局盘点建档率、架构分布、维保预警与待办治理',
  '/assets/ledger': '一机一档统一资产台账、终端一键建档与自定义模板导出',
  '/assets/peripherals': '盘点 U 盘、打印机、光驱、核心部件并一键入账对账',
  '/assets/changes': '审计硬件升级与外设插拔记录，支持批量核查与快照对比',
  '/org/user': '维护后台账号与角色绑定',
  '/org/dept': '维护组织部门层级与负责人',
  '/org/post': '管理岗位编码与状态',
  '/permission/role': '配置角色菜单与 API 权限',
  '/permission/menu': '定制导航结构、图标与外链',
  '/monitor/online': '查看活跃会话与安全下线',
  '/monitor/service': '实时观测 CPU、内存、磁盘与流量',
  '/monitor/logs': '统一检索设备日志、用户操作日志与服务端系统日志',
  '/settings/enrollment': '管理设备入网令牌、自定义登记字段与接入预览',
  '/settings/branding': '自定义软件名称、Logo 与图标',
  '/settings/access': '管理后台登录入口路径',
  '/settings/releases': '上传、核对并发布客户端安装包',
  '/settings/login-appearance': '配置登录页版式与页脚版权信息',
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
    queryKey: ['dashboard-online-count', session?.id],
    queryFn: ({ signal }) => monitor.readOnline({ token: token!, signal }, 1, 5),
    enabled: Boolean(token && canSeeOnline),
    refetchInterval: 30_000,
  });

  const rawDevices = devices.data?.list ?? [];
  const rawIds = useMemo(() => rawDevices.map((d) => Number(d.id)).filter((id) => id > 0), [rawDevices]);
  const liveStatuses = useDeviceStatus(token, 'dashboard', rawIds);
  const priority = ['/devices', '/ops/desktop', '/ops/terminal', '/ops/files', '/ops/telemetry', '/assets/ledger'];
  const links = navigation.filter((item) => item.path !== '/dashboard').sort((a, b) => {
    const rank = (path: string) => priority.includes(path) ? priority.indexOf(path) : priority.length;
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
        header: '设备',
        meta: { label: '设备', cellClassName: 'text-foreground' },
        cell: ({ row }) => {
          const device = row.original;
          const id = deviceId(String(device.id));
          return (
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
              {device.ip && (
                <div className="font-mono text-[11px] text-subtle-foreground">{device.ip}</div>
              )}
            </div>
          );
        },
      },
      {
        id: 'online',
        accessorFn: (row) => (row.online ? 1 : 0),
        header: '连接',
        meta: { label: '连接' },
        cell: ({ row }) => (
          <Badge dot tone={row.original.online ? 'positive' : 'neutral'}>
            {row.original.online ? '在线' : '离线'}
          </Badge>
        ),
      },
      {
        id: 'platform',
        accessorFn: (row) => [row.osName, row.architecture].filter(Boolean).join(' · ') || '—',
        header: '平台',
        meta: { label: '平台' },
      },
      {
        id: 'heartbeatAt',
        accessorFn: (row) => row.heartbeatAt || '',
        header: '最近心跳',
        meta: { label: '最近心跳', tabular: true },
        cell: ({ row }) => timeLabel(row.original.heartbeatAt),
      },
    ],
    [canDetail],
  );

  return (
    <PageShell>
      <PageHeader
        title="运维总览"
        subtitle="设备在线情况与服务运行状态"
        actions={
          <div className="flex items-center gap-2">
            {canSeeService && (
              <Link to="/monitor/service">
                <Button>
                  <Icon name="activity" size={14} />
                  服务监控
                </Button>
              </Link>
            )}
            {canSeeDevices && (
              <Link to="/devices">
                <Button kind="primary">
                  <Icon name="device" size={14} />
                  设备目录
                </Button>
              </Link>
            )}
          </div>
        }
      />

      <PageContent size="wide">
        {/* Top KPI Row */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {canSeeDevices && (
            <MetricCard
              title="已登记设备"
              icon={<Icon name="device" size={14} />}
              value={
                devices.isPending ? (
                  <Skeleton className="mt-1 h-7 w-20 rounded" />
                ) : devices.isError ? (
                  '暂不可用'
                ) : typeof totalDevices === 'number' ? (
                  totalDevices.toLocaleString('zh-CN')
                ) : (
                  '—'
                )
              }
              subtitle={
                deviceList.length > 0
                  ? `最近列表在线 ${sampleOnlineCount} / ${deviceList.length} 台`
                  : '等待终端接入登记'
              }
              footerLabel="管理入口"
              footerValue={
                <Link to="/devices" className="text-foreground hover:underline">
                  查看设备目录 →
                </Link>
              }
            >
              <Progress value={sampleOnlineRate} tone="positive" size="sm" label="设备在线率" />
            </MetricCard>
          )}

          {canSeeService && (
            <MetricCard
              title="服务 CPU / 内存"
              icon={<Icon name="cpu" size={14} />}
              value={
                service.isPending ? (
                  <Skeleton delayMs={80} className="mt-1 h-7 w-20 rounded" />
                ) : service.isError ? (
                  '暂不可用'
                ) : svcCpu !== null ? (
                  `${monitor.formatNumber(svcCpu)}%`
                ) : (
                  monitor.formatBytes(svc?.memory.processBytes ?? null)
                )
              }
              subtitle={
                svc
                  ? `内存 ${svcMem !== null ? `${monitor.formatNumber(svcMem)}%` : monitor.formatBytes(svc.memory.processBytes)} · 协程 ${monitor.formatNumber(svc.goRoutines)}`
                  : '实时采集当前运行实例'
              }
              footerLabel="已运行"
              footerValue={svc ? monitor.formatUptime(svc.uptimeSeconds) : '—'}
            >
              <Progress value={svcCpu ?? svcMem} size="sm" label="服务 CPU 占用" />
            </MetricCard>
          )}

          {canSeeService && (
            <MetricCard
              title="应用磁盘空间"
              icon={<Icon name="disk" size={14} />}
              value={
                service.isPending ? (
                  <Skeleton delayMs={160} className="mt-1 h-7 w-20 rounded" />
                ) : svc?.disk.usedPercent != null ? (
                  `${monitor.formatNumber(svc.disk.usedPercent)}%`
                ) : (
                  '—'
                )
              }
              subtitle={
                svc?.disk.usedBytes != null
                  ? `已用 ${monitor.formatBytes(svc.disk.usedBytes)} / ${monitor.formatBytes(svc.disk.totalBytes)}`
                  : '文件系统容量概览'
              }
              footerLabel="可用空间"
              footerValue={svc ? monitor.formatBytes(svc.disk.freeBytes) : '—'}
            >
              <Progress value={svc?.disk.usedPercent} size="sm" label="磁盘使用率" />
            </MetricCard>
          )}

          {canSeeOnline && (
            <MetricCard
              title="在线后台会话"
              icon={<Icon name="users" size={14} />}
              value={
                online.isPending ? (
                  <Skeleton delayMs={240} className="mt-1 h-7 w-16 rounded" />
                ) : online.isError ? (
                  '暂不可用'
                ) : (
                  String(online.data?.totalCount ?? 0)
                )
              }
              subtitle="过去 15 分钟内活跃会话"
              footerLabel="会话审计"
              footerValue={
                <Link to="/monitor/online" className="text-foreground hover:underline">
                  查看在线用户 →
                </Link>
              }
            />
          )}
        </div>

        {/* OS & Architecture Distribution Bento Card (Stitch v2 flush 3-column layout, zero box-in-box) */}
        {canSeeDevices && deviceList.length > 0 && (
          <Card>
            <CardHeader className="pb-2">
              <div>
                <CardTitle>终端系统与在线分布</CardTitle>
                <CardDescription>
                  当前纳管 {deviceList.length} 台受管终端的操作系统占比与在线状态
                </CardDescription>
              </div>
              <CardAction>
                <span className="font-mono text-2xs text-muted-foreground tabular-nums">
                  在线率 {sampleOnlineRate ?? 0}%
                </span>
              </CardAction>
            </CardHeader>
            <CardContent className="space-y-3.5 pt-1">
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
            </CardContent>
          </Card>
        )}

        {/* Main 2-column content */}
        <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]">
          {canSeeDevices && (
            <Card className="overflow-hidden">
              <CardHeader className="border-b border-border-seam">
                <div>
                  <CardTitle className="flex items-center gap-2">
                    <span>近期设备状态</span>
                    <span className="rounded bg-surface-recessed px-1.5 py-0.5 font-mono text-2xs font-normal text-muted-foreground tabular-nums">
                      {recentDevices.length} / {deviceList.length}
                    </span>
                  </CardTitle>
                  <CardDescription>快速查看已登记设备的在线连接与最近心跳</CardDescription>
                </div>
                <CardAction>
                  <div className="flex items-center gap-1.5">
                    <Button
                      kind={onlyOnline ? 'secondary' : 'quiet'}
                      onClick={() => setOnlyOnline((v) => !v)}
                      className="h-7 px-2 text-xs"
                    >
                      仅看在线
                    </Button>
                    <Link to="/devices">
                      <Button kind="quiet" className="h-7 px-2 text-xs">
                        查看全部
                        <Icon name="next" size={13} />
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
                minWidthClassName="min-w-[480px]"
                loading={devices.isPending}
                loadingLabel="正在加载设备列表"
                error={
                  devices.isError ? (
                    <p className="text-xs text-muted-foreground">暂时无法加载设备列表，请稍后重试。</p>
                  ) : undefined
                }
                empty={{
                  title: '暂无登记设备',
                  description: '客户端接入并注册后将在此展示。',
                }}
              />
            </Card>
          )}

          <Card>
            <CardHeader className="border-b border-border-seam">
              <div>
                <CardTitle>管理入口</CardTitle>
                <CardDescription>当前账号已授权的功能模块</CardDescription>
              </div>
            </CardHeader>
            <CardContent className="pt-3">
              {links.length === 0 ? (
                <p className="py-4 text-xs text-muted-foreground">当前账号没有其他可访问的管理模块。</p>
              ) : (
                <ul className="grid max-h-[460px] grid-cols-1 gap-2 overflow-y-auto pr-1 sm:grid-cols-2">
                  {links.map((item) => (
                    <li key={item.path}>
                      <Link
                        to={item.path}
                        className="group flex items-center justify-between gap-3 rounded-lg bg-card px-2 py-2 text-decoration-none transition-colors duration-100 hover:bg-state-hover"
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-surface-recessed text-muted-foreground group-hover:text-foreground">
                            <Icon name={routeIcons[item.path] ?? 'overview'} size={14} />
                          </span>
                          <div className="min-w-0">
                            <div className="truncate text-xs font-medium text-foreground">
                              {item.title}
                            </div>
                            {routeDescriptions[item.path] && (
                              <div className="truncate text-[11px] text-subtle-foreground">
                                {routeDescriptions[item.path]}
                              </div>
                            )}
                          </div>
                        </div>
                        <Icon
                          name="next"
                          size={13}
                          className="shrink-0 text-subtle-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-foreground"
                        />
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </div>
      </PageContent>
    </PageShell>
  );
}
