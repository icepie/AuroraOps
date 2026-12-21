import { useMemo, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import {
  adoptScannedClient,
  getDeviceScan,
  runDeviceScan,
  type DiscoveredClient,
} from '../../api/operations';
import { DataTable, PageContent, PageHeader, PageShell, type DataTableColumn } from '../../components/patterns';
import {
  AlertBanner,
  appToast,
  Badge,
  Button,
  Card,
  CardContent,
  Icon,
} from '../../components/ui';
import { OsIcon } from '../../components/bb/os-icon';
import { useAccess } from '../../state/access';
import { useSession } from '../../state/session';

function formatSeenTime(iso?: string): string {
  if (!iso) return '—';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleTimeString('zh-CN', { hour12: false });
}

export function DeviceScanPage() {
  const { session } = useSession();
  const { can } = useAccess();
  const navigate = useNavigate();
  const token = session?.token ?? '';
  const canScan = can('/opsDevice/scan', 'POST') || can('/opsDevice/list');
  const canAdopt = can('/opsDevice/scan/adopt', 'POST') || can('/opsDevice/edit', 'POST');

  const [adoptingKey, setAdoptingKey] = useState<string | null>(null);

  const scanQ = useQuery({
    queryKey: ['ops-device-scan', session?.id],
    enabled: Boolean(token && canScan),
    queryFn: ({ signal }) => getDeviceScan(token, signal),
    staleTime: 10_000,
  });

  const runScanMut = useMutation({
    mutationFn: () => runDeviceScan(token),
    onSuccess: (res) => {
      const count = res.list?.length ?? 0;
      appToast.success(count > 0 ? `扫描完成，发现 ${count} 台局域网终端` : '局域网扫描已完成，暂未发现新终端');
      void scanQ.refetch();
    },
    onError: (err) => {
      appToast.error(err instanceof Error ? err.message : '局域网扫描失败');
    },
  });

  const adoptMut = useMutation({
    mutationFn: async (item: DiscoveredClient) => {
      const key = item.deviceUuid || item.ip;
      setAdoptingKey(key);
      return adoptScannedClient(token, {
        ip: item.ip,
        port: item.port,
        deviceName: item.deviceName || item.hostname || item.ip,
      });
    },
    onSuccess: (res) => {
      appToast.success(res.message || '终端已自动完成登记并接入控制台');
      void scanQ.refetch();
    },
    onError: (err) => {
      appToast.error(err instanceof Error ? err.message : '自动纳管失败');
    },
    onSettled: () => {
      setAdoptingKey(null);
    },
  });

  const data = runScanMut.data ?? scanQ.data;
  const rows = data?.list ?? [];
  const meta = data?.meta;

  const stats = useMemo(() => {
    const total = rows.length;
    const pending = rows.filter((r) => !r.registered).length;
    const registered = total - pending;
    const online = rows.filter((r) => r.registered && r.online).length;
    return { total, pending, registered, online };
  }, [rows]);

  const columns = useMemo<DataTableColumn<DiscoveredClient>[]>(
    () => [
      {
        id: 'host',
        accessorFn: (r) => `${r.registeredName || r.deviceName || r.hostname} ${r.deviceUuid}`,
        header: '终端设备',
        enableHiding: false,
        meta: { label: '终端设备' },
        cell: ({ row }) => {
          const item = row.original;
          const title = item.registeredName || item.deviceName || item.hostname || item.ip;
          return (
            <div className="flex items-center gap-2.5">
              <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-md border border-border-seam bg-surface-recessed">
                <OsIcon os={item.osName} osName={item.osName} className="size-4" />
              </span>
              <div className="min-w-0">
                <div className="truncate font-medium text-foreground">{title}</div>
                <div className="truncate font-mono text-[11px] text-subtle-foreground">
                  {item.hostname && item.hostname !== title ? `${item.hostname} · ` : ''}
                  {item.deviceUuid ? item.deviceUuid.slice(0, 13) : '—'}
                </div>
              </div>
            </div>
          );
        },
      },
      {
        id: 'network',
        accessorFn: (r) => `${r.ip} ${(r.macAddresses ?? []).join(' ')}`,
        header: '内网地址 / MAC',
        meta: { label: '内网地址 / MAC', mono: true },
        cell: ({ row }) => {
          const item = row.original;
          return (
            <div className="space-y-0.5 font-mono text-xs">
              <div className="text-foreground">{item.ip}</div>
              {item.macAddresses?.[0] && (
                <div className="text-[11px] text-subtle-foreground">{item.macAddresses[0]}</div>
              )}
            </div>
          );
        },
      },
      {
        id: 'platform',
        accessorFn: (r) => `${r.osName} ${r.arch} ${r.clientVersion}`,
        header: '系统 / 客户端版本',
        meta: { label: '系统 / 客户端版本' },
        cell: ({ row }) => {
          const item = row.original;
          return (
            <div className="text-xs">
              <div className="text-foreground">
                {item.osName || '未知'} / {item.arch || '未知'}
              </div>
              <div className="font-mono text-[11px] text-subtle-foreground">
                v{item.clientVersion || '—'}
              </div>
            </div>
          );
        },
      },
      {
        id: 'status',
        accessorFn: (r) => (r.registered ? (r.online ? '已纳管在线' : '已纳管离线') : '待接入'),
        header: '纳管状态',
        meta: { label: '纳管状态' },
        cell: ({ row }) => {
          const item = row.original;
          if (!item.registered) {
            return (
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge pill tone="warning">待接入</Badge>
                {item.clientEnrolled && (
                  <Badge pill tone="neutral">已登记至其他服务端</Badge>
                )}
              </div>
            );
          }
          return (
            <Badge dot pill tone={item.online ? 'positive' : 'neutral'}>
              {item.online ? '已纳管 · 在线' : '已纳管 · 离线'}
            </Badge>
          );
        },
      },
      {
        id: 'lastSeenAt',
        accessorFn: (r) => r.lastSeenAt,
        header: '最近发现',
        meta: { label: '最近发现', tabular: true },
        cell: ({ row }) => (
          <span className="text-xs tabular-nums text-muted-foreground">
            {formatSeenTime(row.original.lastSeenAt)}
          </span>
        ),
      },
      {
        id: 'actions',
        header: '操作',
        enableSorting: false,
        enableHiding: false,
        meta: { label: '操作', align: 'right', pin: 'right', excludeFromExport: true },
        cell: ({ row }) => {
          const item = row.original;
          const key = item.deviceUuid || item.ip;
          const isAdopting = adoptingKey === key && adoptMut.isPending;

          if (item.registered && item.deviceId) {
            return (
              <div className="flex items-center justify-end gap-1.5">
                <Link
                  to={`/ops/desktop?deviceId=${item.deviceId}`}
                  className="button button--quiet button--standard text-xs no-underline"
                >
                  桌面
                </Link>
                <Link
                  to={`/ops/terminal?deviceId=${item.deviceId}`}
                  className="button button--quiet button--standard text-xs no-underline"
                >
                  终端
                </Link>
                <Button kind="secondary" onClick={() => navigate(`/devices/${item.deviceId}`)}>
                  详情
                </Button>
              </div>
            );
          }

          return (
            <div className="flex items-center justify-end gap-1.5">
              {canAdopt ? (
                <Button
                  kind="primary"
                  disabled={isAdopting || item.clientEnrolled}
                  onClick={() => adoptMut.mutate(item)}
                >
                  {isAdopting ? '正在纳管…' : item.clientEnrolled ? '已绑定其他服务端' : '一键纳管'}
                </Button>
              ) : (
                <span className="text-xs text-muted-foreground">无纳管权限</span>
              )}
            </div>
          );
        },
      },
    ],
    [adoptMut, adoptingKey, canAdopt, navigate],
  );

  return (
    <PageShell>
      <PageHeader
        title="设备扫描"
        subtitle="通过局域网 UDP 广播主动发现同网段 AuroraOps 客户端，支持一键签发令牌自动纳管。"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button kind="secondary" onClick={() => navigate('/settings/enrollment')}>
              <Icon name="settings" size={14} />
              注册配置
            </Button>
            <Button
              kind="primary"
              disabled={runScanMut.isPending}
              onClick={() => runScanMut.mutate()}
            >
              <Icon name="signal" size={14} />
              {runScanMut.isPending ? '正在扫描局域网…' : '立即扫描'}
            </Button>
          </div>
        }
      />
      <PageContent size="wide" className="space-y-4">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Card>
            <CardContent className="p-3.5">
              <div className="text-xs text-muted-foreground">已发现终端</div>
              <div className="mt-1 text-2xl font-semibold tabular-nums text-foreground">{stats.total}</div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-3.5">
              <div className="text-xs text-muted-foreground">待接入终端</div>
              <div className="mt-1 text-2xl font-semibold tabular-nums text-warning-text">{stats.pending}</div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-3.5">
              <div className="text-xs text-muted-foreground">已纳管 / 在线</div>
              <div className="mt-1 text-2xl font-semibold tabular-nums text-foreground">
                {stats.registered}
                <span className="ml-1 text-xs font-normal text-muted-foreground">/ {stats.online} 在线</span>
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-3.5">
              <div className="text-xs text-muted-foreground">局域网发现通道</div>
              <div className="mt-1.5 flex items-center gap-1.5">
                <Badge dot pill tone={meta?.listening !== false ? 'positive' : 'warning'}>
                  {meta?.listening !== false ? '已开放' : '仅主动探测'}
                </Badge>
                <span className="font-mono text-[11px] text-subtle-foreground">
                  UDP {meta?.serverPort ?? 18097}/{meta?.clientPort ?? 18098}
                </span>
              </div>
            </CardContent>
          </Card>
        </div>

        {meta?.subnets && meta.subnets.length > 0 && (
          <AlertBanner tone="info" icon={<Icon name="signal" size={14} />}>
            局域网发现已直接开放，当前扫描网段：
            <span className="ml-1 font-mono text-xs">{meta.subnets.join('、')}</span>
            {meta.lastScanAt && (
              <span className="ml-2 text-xs text-muted-foreground">
                （上次扫描：{formatSeenTime(meta.lastScanAt)}）
              </span>
            )}
          </AlertBanner>
        )}

        <DataTable
          data={rows}
          columns={columns}
          getRowId={(r) => r.deviceUuid || r.ip}
          ariaLabel="局域网发现终端列表"
          storageKey="ops-device-scan-table"
          searchable
          searchPlaceholder="按主机名、IP、MAC 或 UUID 筛选…"
          loading={scanQ.isPending}
          refreshing={scanQ.isFetching || runScanMut.isPending}
          onRefresh={() => runScanMut.mutate()}
          empty={{
            title: '暂未发现同网段客户端',
            description:
              '点击右上角「立即扫描」向当前局域网广播发现探测。请确认目标终端已启动 AuroraOps 客户端并与服务端位于同一二层网段（Docker 桥接容器内需使用 host 网络或部署到宿主机）。',
          }}
        />
      </PageContent>
    </PageShell>
  );
}
