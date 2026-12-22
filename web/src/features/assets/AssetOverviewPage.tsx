import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import {
  INVENTORY_CATEGORY_LABELS,
  LIFECYCLE_STATUS_OPTIONS,
  MANUAL_ASSET_TYPES,
  formatCapacityBytes,
  getHardwareSummary,
  listInventoryChanges,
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
} from '../../components/ui';
import { PageContent, PageHeader, PageShell } from '../../components/patterns';
import { useAccess } from '../../state/access';
import { useSession } from '../../state/session';
import { Unavailable } from '../admin';
import { timeLabel } from '../devices/device-model';
import { AssetStatStrip } from './AssetStatStrip';

const ASSET_TYPE_LABELS: Record<string, string> = Object.fromEntries(
  MANUAL_ASSET_TYPES.map((t) => [t.value, t.label]),
);

export function AssetOverviewPage() {
  const { session } = useSession();
  const { can } = useAccess();
  const navigate = useNavigate();

  const allowed = can('/opsHardware/summary') || can('/opsAsset/summary') || can('/opsHardware/overview');
  const canChanges = can('/opsAsset/changes');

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

  const s = summaryQ.data;
  const totalPeripherals = s
    ? s.usbStorageCount + s.printerCount + s.opticalDriveCount + s.usbDeviceCount
    : 0;
  const enrolledCount = s?.enrolledDeviceCount ?? 0;
  const unenrolledCount = s?.unenrolledDeviceCount ?? Math.max(0, (s?.deviceTotal ?? 0) - enrolledCount);
  const enrollRate = s && s.deviceTotal > 0 ? Math.round((enrolledCount / s.deviceTotal) * 100) : 0;
  const collectRate = s && s.deviceTotal > 0 ? Math.round((s.collectedCount / s.deviceTotal) * 100) : 0;

  const archEntries = Object.entries(s?.archDistribution ?? {}).sort((a, b) => b[1] - a[1]);
  const typeEntries = Object.entries(s?.assetTypeDistribution ?? {}).sort((a, b) => b[1] - a[1]);
  const totalLifecycleAssets = Object.values(s?.lifecycleDistribution ?? {}).reduce((a, b) => a + b, 0);

  return (
    <PageShell>
      <PageHeader
        title="资产总览"
        subtitle="全局掌握终端建档率、硬件算力规模、外设分布、维保预警与待核查变更。"
        actions={
          allowed && (
            <div className="flex items-center gap-2">
              <Button type="button" kind="secondary" onClick={() => { void summaryQ.refetch(); void changesQ.refetch(); }}>
                <Icon name="refresh" size={14} />
                <span>刷新统计</span>
              </Button>
              <Link to="/assets/ledger">
                <Button type="button" kind="primary">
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
                  hint: `已建档 ${enrolledCount} / 待建档 ${unenrolledCount}`,
                  icon: 'rows',
                  tone: unenrolledCount > 0 ? 'warning' : 'positive',
                  onClick: () =>
                    navigate(unenrolledCount > 0 ? '/assets/ledger?kind=unenrolled' : '/assets/ledger'),
                },
                {
                  key: 'standalone',
                  label: '独立与附属资产',
                  value: s.standaloneAssetCount ?? 0,
                  hint: `外设入账 ${s.registeredPeripheralCount ?? 0} 件`,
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
                  label: '待核查变更 / 维保',
                  value: s.unackedChangeCount,
                  hint:
                    s.expiredWarrantyCount > 0 || s.expiringWarrantyCount > 0
                      ? `过保 ${s.expiredWarrantyCount} · 临期 ${s.expiringWarrantyCount}`
                      : '维保全部正常',
                  icon: 'alert',
                  tone:
                    s.unackedChangeCount > 0 || s.expiredWarrantyCount > 0 ? 'warning' : 'positive',
                  onClick: () => navigate('/assets/changes?ack=unacked'),
                },
              ]}
            />

            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              {/* Card 1: Enrollment & Collection Coverage */}
              <Card>
                <CardHeader className="flex flex-row items-center justify-between border-b border-border-seam py-3">
                  <CardTitle className="text-sm">建档与采集覆盖</CardTitle>
                  {unenrolledCount > 0 ? (
                    <Link to="/assets/ledger?kind=unenrolled" className="text-xs font-medium text-primary hover:underline">
                      去建档 ({unenrolledCount} 台)
                    </Link>
                  ) : (
                    <Badge pill tone="positive">全部已建档</Badge>
                  )}
                </CardHeader>
                <CardContent className="space-y-4 pt-4">
                  <div>
                    <div className="mb-1.5 flex items-center justify-between text-xs">
                      <span className="text-muted-foreground">终端一机一档建档覆盖</span>
                      <span className="font-medium tabular-nums text-foreground">
                        {enrolledCount} / {s.deviceTotal} ({enrollRate}%)
                      </span>
                    </div>
                    <Progress value={enrollRate} />
                  </div>
                  <div>
                    <div className="mb-1.5 flex items-center justify-between text-xs">
                      <span className="text-muted-foreground">硬件与外设自动采集覆盖</span>
                      <span className="font-medium tabular-nums text-foreground">
                        {s.collectedCount} / {s.deviceTotal} ({collectRate}%)
                      </span>
                    </div>
                    <Progress value={collectRate} />
                  </div>
                  <div className="grid grid-cols-3 gap-2 pt-1 text-center text-xs">
                    <div className="rounded-md border border-border-seam bg-surface-recessed/40 p-2.5">
                      <div className="text-muted-foreground">完整观测</div>
                      <div className="mt-1 text-base font-semibold tabular-nums text-positive-text">{s.completeCount}</div>
                    </div>
                    <div className="rounded-md border border-border-seam bg-surface-recessed/40 p-2.5">
                      <div className="text-muted-foreground">部分观测</div>
                      <div className="mt-1 text-base font-semibold tabular-nums text-warning-text">{s.partialCount}</div>
                    </div>
                    <div className="rounded-md border border-border-seam bg-surface-recessed/40 p-2.5">
                      <div className="text-muted-foreground">未采集</div>
                      <div className="mt-1 text-base font-semibold tabular-nums text-muted-foreground">{s.uncollectedCount}</div>
                    </div>
                  </div>
                </CardContent>
              </Card>

              {/* Card 2: Compute & Architecture Scale */}
              <Card>
                <CardHeader className="flex flex-row items-center justify-between border-b border-border-seam py-3">
                  <CardTitle className="text-sm">算力规模与平台架构</CardTitle>
                  <Link to="/assets/peripherals" className="text-xs font-medium text-primary hover:underline">
                    查看外设与部件
                  </Link>
                </CardHeader>
                <CardContent className="space-y-4 pt-4">
                  <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 text-xs">
                    <div className="rounded-md border border-border-seam bg-surface-recessed/40 p-2.5">
                      <div className="text-muted-foreground">CPU 物理核</div>
                      <div className="mt-1 text-base font-semibold tabular-nums">{s.totalPhysicalCores || s.totalLogicalCores}</div>
                    </div>
                    <div className="rounded-md border border-border-seam bg-surface-recessed/40 p-2.5">
                      <div className="text-muted-foreground">内存总量</div>
                      <div className="mt-1 text-base font-semibold tabular-nums">{formatCapacityBytes(s.totalMemoryBytes)}</div>
                    </div>
                    <div className="rounded-md border border-border-seam bg-surface-recessed/40 p-2.5">
                      <div className="text-muted-foreground">磁盘总量</div>
                      <div className="mt-1 text-base font-semibold tabular-nums">{formatCapacityBytes(s.totalDiskBytes)}</div>
                    </div>
                    <div className="rounded-md border border-border-seam bg-surface-recessed/40 p-2.5">
                      <div className="text-muted-foreground">GPU 数量</div>
                      <div className="mt-1 text-base font-semibold tabular-nums">{s.totalGpuCount}</div>
                    </div>
                  </div>
                  <div className="space-y-2">
                    <div className="text-xs font-medium text-muted-foreground">架构分布</div>
                    {archEntries.length === 0 ? (
                      <div className="text-xs text-muted-foreground">暂无终端架构数据</div>
                    ) : (
                      archEntries.map(([arch, count]) => {
                        const pct = s.deviceTotal > 0 ? Math.round((count / s.deviceTotal) * 100) : 0;
                        return (
                          <div key={arch} className="space-y-1 text-xs">
                            <div className="flex items-center justify-between">
                              <code className="text-foreground">{arch}</code>
                              <span className="tabular-nums text-muted-foreground">{count} 台 ({pct}%)</span>
                            </div>
                            <Progress value={pct} />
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
                  <CardTitle className="text-sm">台账生命周期与分类分布</CardTitle>
                  <Link to="/assets/ledger?warranty=warning" className="text-xs font-medium text-primary hover:underline">
                    维保预警 ({s.expiredWarrantyCount + s.expiringWarrantyCount})
                  </Link>
                </CardHeader>
                <CardContent className="space-y-4 pt-4">
                  <div className="grid grid-cols-5 gap-2 text-center text-xs">
                    {LIFECYCLE_STATUS_OPTIONS.map((opt) => {
                      const cnt = s.lifecycleDistribution?.[opt.value] ?? 0;
                      return (
                        <Link
                          key={opt.value}
                          to={`/assets/ledger?lifecycle=${opt.value}`}
                          className="rounded-md border border-border-seam bg-surface-recessed/40 p-2 transition-colors hover:border-primary/40 hover:bg-state-hover"
                        >
                          <div className="text-[11px] text-muted-foreground">{opt.label}</div>
                          <div className="mt-1 text-base font-semibold tabular-nums text-foreground">{cnt}</div>
                        </Link>
                      );
                    })}
                  </div>
                  <div className="space-y-1.5">
                    <div className="text-xs font-medium text-muted-foreground">资产分类明细（共 {totalLifecycleAssets} 条已建档）</div>
                    {typeEntries.length === 0 ? (
                      <div className="text-xs text-muted-foreground">尚无已建档资产，可前往「资产台账」一键建档。</div>
                    ) : (
                      <div className="flex flex-wrap gap-1.5">
                        {typeEntries.map(([t, cnt]) => (
                          <Badge key={t} pill tone="neutral">
                            {ASSET_TYPE_LABELS[t] ?? t}：{cnt}
                          </Badge>
                        ))}
                      </div>
                    )}
                  </div>
                </CardContent>
              </Card>

              {/* Card 4: Pending Governance / Unacked Changes */}
              <Card>
                <CardHeader className="flex flex-row items-center justify-between border-b border-border-seam py-3">
                  <CardTitle className="text-sm">待核查硬件与外设变更</CardTitle>
                  <Link to="/assets/changes?ack=unacked" className="text-xs font-medium text-primary hover:underline">
                    进入变更审计
                  </Link>
                </CardHeader>
                <CardContent className="pt-3">
                  {!canChanges ? (
                    <div className="text-xs text-muted-foreground">当前角色未授权查看变更审计。</div>
                  ) : changesQ.isPending ? (
                    <PendingRows label="正在加载待核查变更" />
                  ) : (changesQ.data?.list ?? []).length === 0 ? (
                    <div className="flex items-center gap-2 rounded-md border border-dashed border-border-seam bg-surface-recessed/30 px-3 py-6 text-xs text-muted-foreground">
                      <Icon name="check" size={14} className="text-positive-text" />
                      <span>当前全部硬件与外设变更均已核查完毕。</span>
                    </div>
                  ) : (
                    <ul className="divide-y divide-border-seam text-xs">
                      {(changesQ.data?.list ?? []).slice(0, 5).map((b) => (
                        <li key={`${b.deviceId}-${b.snapshotId}`} className="flex items-center justify-between gap-2 py-2">
                          <div className="min-w-0">
                            <div className="truncate font-medium text-foreground">
                              {b.deviceName || `设备 #${b.deviceId}`}
                              <span className="ml-2 font-normal text-muted-foreground">
                                +{b.addedCount} / ~{b.modifiedCount} / -{b.removedCount}
                              </span>
                            </div>
                            <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
                              {b.changeSummary ||
                                (b.events ?? [])
                                  .slice(0, 2)
                                  .map((e) => `${INVENTORY_CATEGORY_LABELS[e.category] ?? e.category}:${e.fieldLabel || e.itemKey}`)
                                  .join('；')}
                            </div>
                          </div>
                          <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
                            {timeLabel(b.collectedAt)}
                          </span>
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
