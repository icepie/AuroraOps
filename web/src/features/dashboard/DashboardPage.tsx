import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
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
  DataTableWrap,
  Empty,
  Icon,
  MetricCard,
  PendingRows,
  Progress,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  type IconName,
} from '../../components/ui';
import { PageContent, PageHeader, PageShell } from '../../components/patterns';
import { useAccess } from '../../state/access';
import { useSession } from '../../state/session';
import { deviceId, timeLabel } from '../devices/device-model';
import * as monitor from '../monitor/data';

const routeIcons: Record<string, IconName> = {
  '/devices': 'device',
  '/ops/hardware': 'cpu',
  '/org/user': 'users',
  '/org/dept': 'folder',
  '/org/post': 'file',
  '/permission/role': 'shield',
  '/permission/menu': 'menu',
  '/monitor/online': 'users',
  '/monitor/service': 'activity',
  '/settings/branding': 'globe',
  '/settings/access': 'settings',
  '/settings/releases': 'download',
  '/settings/login-appearance': 'device',
};

const routeDescriptions: Record<string, string> = {
  '/devices': '查看与管理已登记运维终端',
  '/ops/hardware': '检索设备 CPU、GPU 与内存规格',
  '/org/user': '维护后台账号与角色绑定',
  '/org/dept': '维护组织部门层级与负责人',
  '/org/post': '管理岗位编码与状态',
  '/permission/role': '配置角色菜单与 API 权限',
  '/permission/menu': '定制导航结构、图标与外链',
  '/monitor/online': '查看活跃会话与安全下线',
  '/monitor/service': '实时观测 CPU、内存、磁盘与流量',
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

  const filters = { name: '', status: '' as const, groupId: '', page: 1, pageSize: 8 };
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

  const links = navigation.filter((item) => item.path !== '/dashboard');
  const deviceList = devices.data?.list ?? [];
  const totalDevices = devices.data?.totalCount;
  const sampleOnlineCount = deviceList.filter((d) => d.online).length;
  const sampleOnlineRate =
    deviceList.length > 0 ? Math.round((sampleOnlineCount / deviceList.length) * 100) : null;

  const svc = service.data;
  const svcCpu = svc ? (svc.system.cpuPercent ?? svc.cpu.usagePercent) : null;
  const svcMem = svc ? svc.system.memoryUsedPercent : null;

  return (
    <PageShell>
      <PageHeader
        title="运维总览"
        subtitle="集中查看设备状态、服务运行健康与常用管理入口。"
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
                devices.isPending
                  ? '加载中…'
                  : devices.isError
                    ? '暂不可用'
                    : typeof totalDevices === 'number'
                      ? totalDevices.toLocaleString('zh-CN')
                      : '—'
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
                service.isPending
                  ? '加载中…'
                  : service.isError
                    ? '暂不可用'
                    : svcCpu !== null
                      ? `${monitor.formatNumber(svcCpu)}%`
                      : monitor.formatBytes(svc?.memory.processBytes ?? null)
              }
              subtitle={
                svc
                  ? `内存 ${svcMem !== null ? `${monitor.formatNumber(svcMem)}%` : monitor.formatBytes(svc.memory.processBytes)} · 协程 ${monitor.formatNumber(svc.goRoutines)}`
                  : '实时采集当前运行实例'
              }
              footerLabel="已运行"
              footerValue={svc ? monitor.formatUptime(svc.uptimeSeconds) : '—'}
            >
              <Progress value={svcMem ?? svcCpu} size="sm" label="服务资源占用" />
            </MetricCard>
          )}

          {canSeeService && (
            <MetricCard
              title="应用磁盘空间"
              icon={<Icon name="disk" size={14} />}
              value={
                service.isPending
                  ? '加载中…'
                  : svc?.disk.usedPercent != null
                    ? `${monitor.formatNumber(svc.disk.usedPercent)}%`
                    : '—'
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
                online.isPending
                  ? '加载中…'
                  : online.isError
                    ? '暂不可用'
                    : String(online.data?.totalCount ?? 0)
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

        {/* Main 2-column content */}
        <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]">
          {canSeeDevices && (
            <Card className="overflow-hidden">
              <CardHeader className="border-b border-border-seam">
                <div>
                  <CardTitle>近期设备状态</CardTitle>
                  <CardDescription>快速查看已登记设备的在线连接与最近心跳</CardDescription>
                </div>
                <CardAction>
                  <Link to="/devices">
                    <Button kind="quiet">
                      查看全部
                      <Icon name="next" size={13} />
                    </Button>
                  </Link>
                </CardAction>
              </CardHeader>
              {devices.isPending ? (
                <PendingRows label="正在加载设备列表" />
              ) : devices.isError ? (
                <CardContent className="pt-4">
                  <p className="text-xs text-muted-foreground">暂时无法加载设备列表，请稍后重试。</p>
                </CardContent>
              ) : deviceList.length === 0 ? (
                <Empty title="暂无登记设备" text="客户端接入并注册后将在此展示。" />
              ) : (
                <DataTableWrap label="近期设备状态表">
                  <Table compact className="min-w-[480px]">
                    <TableHeader>
                      <TableRow>
                        <TableHead>设备</TableHead>
                        <TableHead>连接</TableHead>
                        <TableHead>平台</TableHead>
                        <TableHead>最近心跳</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {deviceList.map((device) => {
                        const id = deviceId(String(device.id));
                        return (
                          <TableRow key={device.id}>
                            <TableCell className="text-foreground">
                              <div className="min-w-0">
                                <div className="truncate font-medium">
                                  {id && canDeviceDetail() ? (
                                    <Link to={`/devices/${id}`} className="hover:underline">
                                      {device.name || '未命名设备'}
                                    </Link>
                                  ) : (
                                    device.name || '未命名设备'
                                  )}
                                </div>
                                {device.ip && (
                                  <div className="font-mono text-[11px] text-subtle-foreground">
                                    {device.ip}
                                  </div>
                                )}
                              </div>
                            </TableCell>
                            <TableCell>
                              <Badge dot tone={device.online ? 'positive' : 'neutral'}>
                                {device.online ? '在线' : '离线'}
                              </Badge>
                            </TableCell>
                            <TableCell className="truncate">
                              {[device.osName, device.architecture].filter(Boolean).join(' · ') || '—'}
                            </TableCell>
                            <TableCell className="whitespace-nowrap tabular-nums">
                              {timeLabel(device.heartbeatAt)}
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </DataTableWrap>
              )}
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
                <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-1">
                  {links.map((item) => (
                    <li key={item.path}>
                      <Link
                        to={item.path}
                        className="group flex items-center justify-between gap-3 rounded-lg border border-border-seam bg-card px-3 py-2.5 text-decoration-none transition-colors duration-100 hover:border-border hover:bg-state-hover"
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
