import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import {
  INVENTORY_CATEGORY_LABELS,
  LIFECYCLE_STATUS_OPTIONS,
  MANUAL_ASSET_TYPES,
  ackInventoryChanges,
  enrollDevicesToAssets,
  formatCapacityBytes,
  getHardwareSummary,
  listInventoryChanges,
  type InventoryChangeBatch,
} from '../../api/inventory';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Feedback,
  Icon,
  PendingRows,
  Progress,
  appToast,
  cn,
} from '../../components/ui';
import { PageContent, PageHeader, PageShell } from '../../components/patterns';
import { useAccess } from '../../state/access';
import { useSession } from '../../state/session';
import { Unavailable } from '../../components/patterns/QueryFeedback';
import { timeLabel } from '../../lib/device-format';
import { AssetStatStrip, ChangeCountBadges } from './AssetStatStrip';

const ASSET_TYPE_LABELS: Record<string, string> = Object.fromEntries(
  MANUAL_ASSET_TYPES.map((t) => [t.value, t.label]),
);

export function AssetOverviewPage() {
  const { session } = useSession();
  const { can } = useAccess();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const allowed =
    can('/opsHardware/summary') || can('/opsAsset/summary') || can('/opsHardware/overview');
  const canChanges = can('/opsAsset/changes');
  const canAck = can('/opsAsset/changes/ack', 'POST');
  const canEnroll = can('/opsAsset/enrollDevices', 'POST');

  const summaryQ = useQuery({
    queryKey: ['asset-summary', session?.id, 'global'],
    enabled: Boolean(session && allowed),
    queryFn: ({ signal }) => getHardwareSummary(session!.token, {}, signal),
  });

  const changesQ = useQuery({
    queryKey: ['asset-overview-changes', session?.id],
    enabled: Boolean(session && allowed && canChanges),
    queryFn: ({ signal }) =>
      listInventoryChanges(session!.token, { ackStatus: 'unacked', limit: 6 }, signal),
  });

  function invalidateAssetOverview() {
    for (const key of [
      'asset-summary',
      'hardware-summary',
      'asset-overview-changes',
      'hardware-audit-changes',
      'unified-assets',
    ]) {
      void queryClient.invalidateQueries({ queryKey: [key] });
    }
  }

  const quickAckMutation = useMutation({
    mutationFn: (batches: InventoryChangeBatch[]) => {
      if (batches.length === 1) {
        const b = batches[0];
        return ackInventoryChanges(session!.token, {
          deviceId: b.deviceId || b.events?.[0]?.deviceId || 0,
          snapshotId: b.snapshotId,
          note: '总览页快捷核查确认',
        });
      }
      return ackInventoryChanges(session!.token, {
        batches: batches.map((b) => ({
          deviceId: b.deviceId || b.events?.[0]?.deviceId || 0,
          snapshotId: b.snapshotId,
        })),
        note: '总览页一键确认待核查变更',
      });
    },
    onSuccess: (res) => {
      appToast.success(`已核查确认 ${res.updated} 项硬件变更`);
      invalidateAssetOverview();
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '核查确认失败'),
  });

  const quickEnrollMutation = useMutation({
    mutationFn: () => enrollDevicesToAssets(session!.token, { deviceIds: [] }),
    onSuccess: (res) => {
      appToast.success(`已为 ${res.created} 台终端完成建档`);
      invalidateAssetOverview();
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '一键建档失败'),
  });

  const s = summaryQ.data;
  const totalPeripherals = s
    ? s.usbStorageCount + s.printerCount + s.opticalDriveCount + s.usbDeviceCount
    : 0;
  const enrolledCount = s?.enrolledDeviceCount ?? 0;
  const unenrolledCount =
    s?.unenrolledDeviceCount ?? Math.max(0, (s?.deviceTotal ?? 0) - enrolledCount);
  const enrollRate = s && s.deviceTotal > 0 ? Math.round((enrolledCount / s.deviceTotal) * 100) : 0;
  const collectRate =
    s && s.deviceTotal > 0 ? Math.round((s.collectedCount / s.deviceTotal) * 100) : 0;

  const archEntries = Object.entries(s?.archDistribution ?? {}).sort((a, b) => b[1] - a[1]);
  const typeEntries = Object.entries(s?.assetTypeDistribution ?? {}).sort((a, b) => b[1] - a[1]);
  const totalLifecycleAssets = Object.values(s?.lifecycleDistribution ?? {}).reduce(
    (a, b) => a + b,
    0,
  );
  const pendingBatches = changesQ.data?.list ?? [];

  const coverageTone = (rate: number) =>
    rate >= 100 ? 'positive' : rate >= 60 ? 'info' : 'warning';

  return (
    <PageShell>
      <PageHeader
        title="资产总览"
        subtitle="一览终端建档进度、硬件算力规模、外设接入与待核查变更，点击指标可直达对应台账。"
        actions={
          allowed && (
            <div className="flex flex-wrap items-center gap-2">
              {canEnroll && unenrolledCount > 0 && (
                <Button
                  type="button"
                  kind="primary"
                  disabled={quickEnrollMutation.isPending}
                  onClick={() => quickEnrollMutation.mutate()}
                >
                  <Icon name="plus" size={14} />
                  <span>一键建档 ({unenrolledCount} 台)</span>
                </Button>
              )}
              <Button
                type="button"
                kind="secondary"
                disabled={summaryQ.isFetching || changesQ.isFetching}
                onClick={() => {
                  void summaryQ.refetch();
                  void changesQ.refetch();
                }}
              >
                <Icon
                  name="refresh"
                  size={14}
                  className={cn((summaryQ.isFetching || changesQ.isFetching) && 'is-spinning')}
                />
                <span>刷新</span>
              </Button>
              <Link to="/assets/ledger" className="inline-flex no-underline">
                <Button type="button" kind={unenrolledCount > 0 ? 'secondary' : 'primary'}>
                  <Icon name="server" size={14} />
                  <span>进入资产台账</span>
                </Button>
              </Link>
            </div>
          )
        }
      />

      <PageContent>
        {!allowed ? (
          <Unavailable />
        ) : summaryQ.isPending ? (
          <PendingRows label="正在汇总全局资产数据" />
        ) : summaryQ.isError || !s ? (
          <Feedback title="无法加载资产总览" retry={() => void summaryQ.refetch()}>
            {summaryQ.error?.message || '请稍后重试'}
          </Feedback>
        ) : (
          <div className="space-y-4">
            <AssetStatStrip
              items={[
                {
                  key: 'devices',
                  label: '受管终端',
                  value: s.deviceTotal,
                  hint: `在线 ${s.onlineCount} · 已采集 ${s.collectedCount}`,
                  icon: 'device',
                  onClick: () => navigate('/assets/ledger?kind=device'),
                },
                {
                  key: 'enrolled',
                  label: '终端建档率',
                  value: `${enrollRate}%`,
                  hint:
                    unenrolledCount > 0
                      ? `已建档 ${enrolledCount} / 待建档 ${unenrolledCount}`
                      : `全部 ${enrolledCount} 台已建档`,
                  icon: 'rows',
                  tone: unenrolledCount > 0 ? 'warning' : 'positive',
                  onClick: () =>
                    navigate(
                      unenrolledCount > 0 ? '/assets/ledger?kind=unenrolled' : '/assets/ledger',
                    ),
                },
                {
                  key: 'standalone',
                  label: '独立与外设台账',
                  value: s.standaloneAssetCount ?? 0,
                  hint: `外设已入账 ${s.registeredPeripheralCount ?? 0} 件`,
                  icon: 'server',
                  onClick: () => navigate('/assets/ledger?kind=standalone'),
                },
                {
                  key: 'peripherals',
                  label: '自动发现外设',
                  value: totalPeripherals,
                  hint: `U盘 ${s.usbStorageCount} · 打印机 ${s.printerCount} · 光驱 ${s.opticalDriveCount}`,
                  icon: 'cpu',
                  tone: 'info',
                  onClick: () => navigate('/assets/peripherals'),
                },
                {
                  key: 'alerts',
                  label: '待核查变更',
                  value: s.unackedChangeCount,
                  hint:
                    s.expiredWarrantyCount > 0 || s.expiringWarrantyCount > 0
                      ? `过保 ${s.expiredWarrantyCount} · 临期 ${s.expiringWarrantyCount}`
                      : '维保正常',
                  icon: 'alert',
                  tone:
                    s.unackedChangeCount > 0 || s.expiredWarrantyCount > 0
                      ? 'warning'
                      : 'positive',
                  onClick: () => navigate('/assets/changes?ack=unacked'),
                },
              ]}
            />

            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              {/* Card 1: Enrollment & Collection Coverage */}
              <Card>
                <CardHeader className="flex flex-row items-center justify-between border-b border-border-seam py-3">
                  <CardTitle className="text-sm">建档与采集状态</CardTitle>
                  {unenrolledCount > 0 ? (
                    <Link
                      to="/assets/ledger?kind=unenrolled"
                      className="text-xs font-medium text-primary hover:underline"
                    >
                      去建档 ({unenrolledCount} 台)
                    </Link>
                  ) : (
                    <Badge pill tone="positive">
                      全部已建档
                    </Badge>
                  )}
                </CardHeader>
                <CardContent className="space-y-4 pt-4">
                  <div>
                    <div className="mb-1.5 flex items-center justify-between text-xs">
                      <span className="text-muted-foreground">终端建档覆盖</span>
                      <span className="font-medium tabular-nums text-foreground">
                        {enrolledCount} / {s.deviceTotal} ({enrollRate}%)
                      </span>
                    </div>
                    <Progress value={enrollRate} tone={coverageTone(enrollRate)} />
                  </div>
                  <div>
                    <div className="mb-1.5 flex items-center justify-between text-xs">
                      <span className="text-muted-foreground">硬件信息采集覆盖</span>
                      <span className="font-medium tabular-nums text-foreground">
                        {s.collectedCount} / {s.deviceTotal} ({collectRate}%)
                      </span>
                    </div>
                    <Progress value={collectRate} tone={coverageTone(collectRate)} />
                  </div>
                  <div className="grid grid-cols-3 divide-x divide-border-seam overflow-hidden rounded-lg border border-border-seam bg-surface-recessed/35 text-center text-xs">
                    <Link
                      to="/assets/ledger?kind=device"
                      className="px-2.5 py-2.5 transition-colors hover:bg-state-hover"
                    >
                      <div className="text-[11px] text-muted-foreground">采集完整</div>
                      <div className="mt-0.5 text-base font-semibold tabular-nums text-success-foreground">
                        {s.completeCount}
                      </div>
                    </Link>
                    <Link
                      to="/assets/ledger?kind=device"
                      className="px-2.5 py-2.5 transition-colors hover:bg-state-hover"
                    >
                      <div className="text-[11px] text-muted-foreground">部分缺失</div>
                      <div
                        className={cn(
                          'mt-0.5 text-base font-semibold tabular-nums',
                          s.partialCount > 0 ? 'text-warning-text' : 'text-muted-foreground',
                        )}
                      >
                        {s.partialCount}
                      </div>
                    </Link>
                    <Link
                      to="/assets/ledger?kind=device"
                      className="px-2.5 py-2.5 transition-colors hover:bg-state-hover"
                    >
                      <div className="text-[11px] text-muted-foreground">待采集</div>
                      <div className="mt-0.5 text-base font-semibold tabular-nums text-muted-foreground">
                        {s.uncollectedCount}
                      </div>
                    </Link>
                  </div>
                </CardContent>
              </Card>

              {/* Card 2: Compute & Architecture Scale */}
              <Card>
                <CardHeader className="flex flex-row items-center justify-between border-b border-border-seam py-3">
                  <CardTitle className="text-sm">算力规模与平台架构</CardTitle>
                  <Link
                    to="/assets/peripherals"
                    className="text-xs font-medium text-primary hover:underline"
                  >
                    查看外设与部件
                  </Link>
                </CardHeader>
                <CardContent className="space-y-4 pt-4">
                  <div className="grid grid-cols-2 divide-y divide-border-seam overflow-hidden rounded-lg border border-border-seam bg-surface-recessed/35 text-xs sm:grid-cols-4 sm:divide-x sm:divide-y-0">
                    <div className="px-3 py-2.5">
                      <div className="text-[11px] text-muted-foreground">CPU 物理核</div>
                      <div className="mt-0.5 text-base font-semibold tabular-nums text-foreground">
                        {s.totalPhysicalCores || s.totalLogicalCores}
                      </div>
                    </div>
                    <div className="px-3 py-2.5">
                      <div className="text-[11px] text-muted-foreground">内存总量</div>
                      <div className="mt-0.5 text-base font-semibold tabular-nums text-foreground">
                        {formatCapacityBytes(s.totalMemoryBytes)}
                      </div>
                    </div>
                    <div className="px-3 py-2.5">
                      <div className="text-[11px] text-muted-foreground">磁盘总量</div>
                      <div className="mt-0.5 text-base font-semibold tabular-nums text-foreground">
                        {formatCapacityBytes(s.totalDiskBytes)}
                      </div>
                    </div>
                    <div className="px-3 py-2.5">
                      <div className="text-[11px] text-muted-foreground">GPU 数量</div>
                      <div className="mt-0.5 text-base font-semibold tabular-nums text-foreground">
                        {s.totalGpuCount}
                      </div>
                    </div>
                  </div>
                  <div className="space-y-2">
                    <div className="text-xs font-medium text-muted-foreground">架构分布</div>
                    {archEntries.length === 0 ? (
                      <div className="text-xs text-muted-foreground">暂无终端架构数据</div>
                    ) : (
                      archEntries.map(([arch, count]) => {
                        const pct =
                          s.deviceTotal > 0 ? Math.round((count / s.deviceTotal) * 100) : 0;
                        return (
                          <div key={arch} className="space-y-1 text-xs">
                            <div className="flex items-center justify-between">
                              <code className="font-mono text-foreground">{arch}</code>
                              <span className="tabular-nums text-muted-foreground">
                                {count} 台 ({pct}%)
                              </span>
                            </div>
                            <Progress value={pct} tone="info" />
                          </div>
                        );
                      })
                    )}
                  </div>
                </CardContent>
              </Card>

              {/* Card 3: Lifecycle & Category Distribution */}
              <Card>
                <CardHeader className="flex flex-row items-center justify-between border-b border-border-seam py-3">
                  <CardTitle className="text-sm">台账状态与分类</CardTitle>
                  <Link
                    to="/assets/ledger?warranty=warning"
                    className="text-xs font-medium text-primary hover:underline"
                  >
                    维保预警 ({s.expiredWarrantyCount + s.expiringWarrantyCount})
                  </Link>
                </CardHeader>
                <CardContent className="space-y-4 pt-4">
                  <div className="grid grid-cols-5 divide-x divide-border-seam overflow-hidden rounded-lg border border-border-seam bg-surface-recessed/35 text-center text-xs">
                    {LIFECYCLE_STATUS_OPTIONS.map((opt) => {
                      const cnt = s.lifecycleDistribution?.[opt.value] ?? 0;
                      return (
                        <Link
                          key={opt.value}
                          to={`/assets/ledger?lifecycle=${opt.value}`}
                          className="px-2 py-2.5 transition-colors hover:bg-state-hover"
                        >
                          <div className="text-[11px] text-muted-foreground">{opt.label}</div>
                          <div
                            className={cn(
                              'mt-0.5 text-base font-semibold tabular-nums',
                              cnt > 0 ? 'text-foreground' : 'text-subtle-foreground/70',
                            )}
                          >
                            {cnt}
                          </div>
                        </Link>
                      );
                    })}
                  </div>
                  <div className="space-y-2">
                    <div className="text-xs font-medium text-muted-foreground">
                      资产分类明细（共 {totalLifecycleAssets} 条已建档）
                    </div>
                    {typeEntries.length === 0 ? (
                      <div className="text-xs text-muted-foreground">
                        尚无已建档资产，可前往「资产台账」一键建档。
                      </div>
                    ) : (
                      <div className="flex flex-wrap gap-1.5">
                        {typeEntries.map(([t, cnt]) => (
                          <Link
                            key={t}
                            to="/assets/ledger"
                            className="inline-flex items-center gap-1.5 rounded-full border border-border-seam bg-surface-recessed/50 px-2.5 py-1 text-xs text-foreground transition-colors hover:border-border hover:bg-state-hover"
                          >
                            <span>{ASSET_TYPE_LABELS[t] ?? t}</span>
                            <span className="font-semibold tabular-nums">{cnt}</span>
                          </Link>
                        ))}
                      </div>
                    )}
                  </div>
                </CardContent>
              </Card>

              {/* Card 4: Pending Governance / Unacked Changes */}
              <Card>
                <CardHeader className="flex flex-row items-center justify-between gap-2 border-b border-border-seam py-3">
                  <div className="flex items-center gap-2">
                    <CardTitle className="text-sm">待核查变更</CardTitle>
                    {s.unackedChangeCount > 0 && (
                      <Badge pill tone="warning">
                        {s.unackedChangeCount} 项
                      </Badge>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    {canAck && pendingBatches.length > 0 && (
                      <Button
                        type="button"
                        kind="quiet"
                        disabled={quickAckMutation.isPending}
                        onClick={() => quickAckMutation.mutate(pendingBatches)}
                        className="h-7 px-2 text-xs"
                      >
                        <Icon name="check" size={13} />
                        <span>全部确认</span>
                      </Button>
                    )}
                    <Link
                      to="/assets/changes?ack=unacked"
                      className="text-xs font-medium text-primary hover:underline"
                    >
                      查看全部
                    </Link>
                  </div>
                </CardHeader>
                <CardContent className="pt-2">
                  {!canChanges ? (
                    <div className="py-4 text-xs text-muted-foreground">
                      当前角色未授权查看变更审计。
                    </div>
                  ) : changesQ.isPending ? (
                    <PendingRows label="正在加载待核查变更" />
                  ) : pendingBatches.length === 0 ? (
                    <div className="flex items-center justify-center gap-2 rounded-lg border border-dashed border-border-seam bg-surface-recessed/30 px-3 py-8 text-xs text-muted-foreground">
                      <Icon name="check" size={14} className="text-success-foreground" />
                      <span>当前全部硬件与外设变更均已核查完毕。</span>
                    </div>
                  ) : (
                    <ul className="divide-y divide-border-seam text-xs">
                      {pendingBatches.slice(0, 5).map((b) => (
                        <li
                          key={`${b.deviceId}-${b.snapshotId}`}
                          className="flex items-center justify-between gap-3 py-2.5"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Link
                                to="/assets/changes?ack=unacked"
                                className="truncate font-medium text-foreground hover:text-primary hover:underline"
                              >
                                {b.deviceName || `设备 #${b.deviceId}`}
                              </Link>
                              <ChangeCountBadges
                                added={b.addedCount}
                                modified={b.modifiedCount}
                                removed={b.removedCount}
                              />
                            </div>
                            <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
                              {b.changeSummary ||
                                (b.events ?? [])
                                  .slice(0, 2)
                                  .map(
                                    (e) =>
                                      `${INVENTORY_CATEGORY_LABELS[e.category] ?? e.category}：${e.fieldLabel || e.itemKey}`,
                                  )
                                  .join('；')}
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-2">
                            <span className="text-[11px] text-subtle-foreground tabular-nums">
                              {timeLabel(b.collectedAt)}
                            </span>
                            {canAck && (
                              <Button
                                type="button"
                                kind="secondary"
                                disabled={quickAckMutation.isPending}
                                onClick={() => quickAckMutation.mutate([b])}
                                className="h-7 px-2.5 text-xs"
                              >
                                确认
                              </Button>
                            )}
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </CardContent>
              </Card>
            </div>
          </div>
        )}
      </PageContent>
    </PageShell>
  );
}
