import { Suspense, lazy } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { getDevice, getDevices, getLocationOptions } from '../../api/operations';
import { PageContent, PageHeader, PageShell, SingleSelect } from '../../components/patterns';
import {
  Badge,
  Button,
  Card,
  CardContent,
  DescriptionGrid,
  DescriptionItem,
  Feedback,
  Icon,
  PendingRows,
} from '../../components/ui';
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
  const navigate = useNavigate();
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

  function selectDevice(next: string) {
    if (next) {
      setSearchParams({ deviceId: next });
    } else {
      setSearchParams({});
    }
  }

  return (
    <PageShell>
      <PageHeader title={meta.title} subtitle={meta.subtitle} />
      <PageContent size="wide" className="space-y-4">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
          {/* Desktop RDev-style collapsible/searchable DeviceRail */}
          <div className="hidden lg:block lg:h-[calc(100vh-13rem)] lg:sticky lg:top-4">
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

          <div className="min-w-0 flex-1 space-y-4">
            <Card>
              <CardContent className="flex flex-wrap items-center justify-between gap-3 p-3.5">
                <div className="flex flex-wrap items-center gap-3">
                  <SingleSelect
                    id={`selector-${kind}`}
                    layout="inline"
                    label="目标设备"
                    value={validId}
                    placeholder="请选择设备…"
                    triggerClassName="min-w-64"
                    options={[
                      { value: '', label: '请选择设备…' },
                      ...deviceList.map((d) => ({
                        value: String(d.id),
                        label: `#${d.id} · ${d.name} (${d.online ? '在线' : '未连接'})`,
                      })),
                    ]}
                    onValueChange={selectDevice}
                  />
                  {validId && (
                    <Badge dot tone={selectedOnline ? 'positive' : 'neutral'}>
                      {selectedOnline ? '在线' : '离线'}
                    </Badge>
                  )}
                </div>

                {validId && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {WORKSPACE_LINKS.filter((item) => item.kind !== kind).map((item) => (
                      <Link
                        key={item.kind}
                        to={`${item.path}?deviceId=${validId}`}
                        className="button button--quiet button--standard inline-flex items-center gap-1.5 no-underline"
                      >
                        <Icon name={item.icon} size={14} />
                        {item.label}
                      </Link>
                    ))}
                    <Button kind="secondary" onClick={() => navigate(`/devices/${validId}`)}>
                      设备详情
                    </Button>
                  </div>
                )}
              </CardContent>
            </Card>

            {!validId ? (
              <Feedback tone="info" title="请先选择一台设备">
                可从左侧设备栏或上方下拉框选择目标设备，也可从设备管理卡片/表格直接点击进入。
              </Feedback>
            ) : detailQ.isPending ? (
              <Feedback tone="info" title="正在加载设备信息…" />
            ) : detailQ.error ? (
              <Feedback title="无法加载该设备">当前账号可能无权访问该设备或设备不存在。</Feedback>
            ) : detailQ.data ? (
              <Suspense
                fallback={
                  <Card className="p-4">
                    <PendingRows />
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
                  <DesktopWorkspace device={detailQ.data} online={selectedOnline} />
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

export function DeviceScanPage() {
  const navigate = useNavigate();
  return (
    <PageShell>
      <PageHeader
        title="设备扫描"
        subtitle="在局域网内发现同组织待接入的 AuroraOps 客户端。"
      />
      <PageContent className="space-y-4">
        <Feedback tone="info" title="暂未开启局域网自动发现">
          当前环境未配置局域网发现服务。你可以直接配置 6–20 位设备接入密码，在客户端输入服务端地址与接入密码即可完成注册。
        </Feedback>
        <div>
          <Button kind="primary" onClick={() => navigate('/settings/enrollment')}>
            前往配置接入密码
          </Button>
        </div>
      </PageContent>
    </PageShell>
  );
}
