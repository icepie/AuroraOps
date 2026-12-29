import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  INVENTORY_CATEGORY_LABELS,
  ackInventoryChanges,
  diffDeviceSnapshots,
  listDeviceSnapshots,
  listInventoryChanges,
  type InventoryChangeBatch,
} from '../../api/inventory';
import {
  AlertBanner,
  Badge,
  Button,
  Card,
  CardHeader,
  CardTitle,
  Feedback,
  Icon,
  IconButton,
  Input,
  PendingRows,
  SegmentedControl,
  appToast,
} from '../../components/ui';
import { FilterDropdown, FormField, SingleSelect } from '../../components/patterns';
import { useAccess } from '../../state/access';
import { useSession } from '../../state/session';
import { AdminDialog, FormActions } from '../../components/patterns/FormDialog';
import {
  GitHubDiffStat,
  HardwareDiffCard,
  HardwareDiffView,
  fromChangeEvents,
  fromSnapshotDiffItems,
  type DiffViewMode,
} from '../assets/HardwareDiffView';
import { timeLabel } from '../devices/device-model';

export function HardwareChangesAuditTab({
  locationId,
  departmentId,
  deviceId,
  keyword,
  initialAckFilter = 'all',
  onOpenDiff,
}: {
  locationId: number;
  departmentId: number;
  deviceId: number;
  keyword: string;
  initialAckFilter?: 'all' | 'unacked' | 'acked';
  onOpenDiff?(deviceId: number, deviceName: string): void;
}) {
  const { session } = useSession();
  const { can } = useAccess();
  const queryClient = useQueryClient();

  const canAck = can('/opsAsset/changes/ack', 'POST');
  const canDiff = can('/opsAsset/snapshots') && can('/opsAsset/snapshotDiff');

  const [ackFilter, setAckFilter] = useState<string>(initialAckFilter);
  const [catFilter, setCatFilter] = useState<string>('all');
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [diffMode, setDiffMode] = useState<DiffViewMode>('unified');
  const [ackTarget, setAckTarget] = useState<InventoryChangeBatch | null>(null);
  const [ackNote, setAckNote] = useState('');

  useEffect(() => {
    setAckFilter(initialAckFilter);
  }, [initialAckFilter]);

  const changesQ = useQuery({
    queryKey: ['hardware-audit-changes', session?.id, locationId, departmentId, deviceId, keyword, ackFilter],
    enabled: Boolean(session),
    queryFn: ({ signal }) =>
      listInventoryChanges(
        session!.token,
        {
          locationId,
          departmentId,
          deviceId: deviceId || undefined,
          keyword,
          ackStatus: ackFilter === 'all' ? undefined : ackFilter,
          limit: 80,
        },
        signal,
      ),
  });

  const ackMutation = useMutation({
    mutationFn: ({ batch, note }: { batch: InventoryChangeBatch; note: string }) =>
      ackInventoryChanges(session!.token, {
        deviceId: batch.deviceId || batch.events[0]?.deviceId || 0,
        snapshotId: batch.snapshotId,
        note,
      }),
    onSuccess: () => {
      appToast.success('已完成变更核查登记');
      setAckTarget(null);
      setAckNote('');
      for (const k of ['hardware-audit-changes', 'hardware-observed-changes', 'hardware-summary', 'admin-hardware', 'device-observed-inventory']) {
        void queryClient.invalidateQueries({ queryKey: [k] });
      }
    },
    onError: (err) => {
      appToast.error(err instanceof Error ? err.message : '核查提交失败');
    },
  });

  const batches = useMemo(() => {
    const raw = changesQ.data?.list ?? [];
    if (catFilter === 'all' && typeFilter === 'all') return raw;
    return raw
      .map((b) => ({
        ...b,
        events: (b.events ?? []).filter(
          (ev) =>
            (catFilter === 'all' || ev.category === catFilter) &&
            (typeFilter === 'all' || ev.changeType === typeFilter),
        ),
      }))
      .filter((b) => b.events.length > 0);
  }, [changesQ.data?.list, catFilter, typeFilter]);

  return (
    <div className="space-y-3">
      <Card className="overflow-hidden">
        <CardHeader className="flex flex-wrap items-center justify-between gap-2 border-b border-border-seam">
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle>硬件与外设变更审计</CardTitle>
            <Badge pill tone="neutral">{batches.length} 批次</Badge>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <FilterDropdown
              label="核查状态"
              value={ackFilter}
              options={[
                { value: 'all', label: '全部状态' },
                { value: 'unacked', label: '仅待核查' },
                { value: 'acked', label: '已核查' },
              ]}
              onSelect={setAckFilter}
            />
            <FilterDropdown
              label="硬件分类"
              value={catFilter}
              options={[
                { value: 'all', label: '全部分类' },
                ...Object.entries(INVENTORY_CATEGORY_LABELS).map(([value, label]) => ({ value, label })),
              ]}
              onSelect={setCatFilter}
            />
            <FilterDropdown
              label="变更类型"
              value={typeFilter}
              options={[
                { value: 'all', label: '全部变更' },
                { value: 'added', label: '新增 / 接入' },
                { value: 'modified', label: '规格变更' },
                { value: 'removed', label: '移除 / 拔出' },
              ]}
              onSelect={setTypeFilter}
            />
            <SegmentedControl<DiffViewMode>
              value={diffMode}
              onChange={setDiffMode}
              ariaLabel="差异视图模式"
              options={[
                { value: 'unified', label: 'Unified' },
                { value: 'split', label: 'Split' },
              ]}
            />
            <IconButton
              icon="refresh"
              label="刷新变更审计"
              onClick={() => void changesQ.refetch()}
              disabled={changesQ.isFetching}
              spinning={changesQ.isFetching}
            />
          </div>
        </CardHeader>

        {changesQ.isPending ? (
          <PendingRows label="正在加载硬件变更审计记录" />
        ) : changesQ.isError ? (
          <div className="p-4">
            <Feedback title="无法读取变更审计" retry={() => void changesQ.refetch()}>
              {changesQ.error.message}
            </Feedback>
          </div>
        ) : batches.length === 0 ? (
          <div className="p-4">
            <Feedback tone="info" title="暂无匹配的变更记录">
              当终端发生硬件升级、U 盘插拔、打印机/光驱或外设变动并完成上报后，系统将自动生成前后对比审计记录。
            </Feedback>
          </div>
        ) : (
          <div className="space-y-3 p-3.5">
            {batches.map((batch) => {
              const targetId = batch.deviceId || batch.events[0]?.deviceId || 0;
              const unacked =
                batch.unackedCount ??
                batch.events.filter((e) => e.ackStatus !== 'acked').length;
              return (
                <HardwareDiffCard
                  key={`${targetId}-${batch.snapshotId}`}
                  headerLeft={
                    <>
                      <span className="text-xs font-semibold text-foreground">
                        {batch.deviceName ? `${batch.deviceName} (#${targetId})` : `设备 #${targetId}`}
                      </span>
                      <code className="rounded bg-background/60 px-1.5 py-0.5 font-mono text-[10px] text-subtle-foreground ring-1 ring-inset ring-border-seam/70">
                        #{batch.snapshotId.slice(0, 8)}
                      </code>
                      <Badge pill tone={unacked > 0 ? 'warning' : 'positive'}>
                        {unacked > 0 ? `待核查 ${unacked} 项` : '已核查'}
                      </Badge>
                      <GitHubDiffStat
                        added={batch.addedCount}
                        modified={batch.modifiedCount}
                        removed={batch.removedCount}
                      />
                    </>
                  }
                  headerRight={
                    <>
                      {canDiff && onOpenDiff && targetId > 0 && (
                        <Button
                          type="button"
                          kind="quiet"
                          onClick={() => onOpenDiff(targetId, batch.deviceName || `#${targetId}`)}
                        >
                          快照对比
                        </Button>
                      )}
                      {canAck && unacked > 0 && (
                        <Button
                          type="button"
                          kind="secondary"
                          onClick={() => {
                            setAckNote('');
                            setAckTarget(batch);
                          }}
                        >
                          <Icon name="check" size={13} />
                          <span>核查确认</span>
                        </Button>
                      )}
                      <span className="text-xs text-muted-foreground tabular-nums">
                        {timeLabel(batch.collectedAt)}
                      </span>
                    </>
                  }
                >
                  <HardwareDiffView
                    entries={fromChangeEvents(batch.events)}
                    mode={diffMode}
                    hunkSummary={batch.changeSummary || undefined}
                  />
                </HardwareDiffCard>
              );
            })}
          </div>
        )}
      </Card>

      {ackTarget && (
        <AdminDialog
          title="标记硬件变更已核查"
          caption={`批次 ${ackTarget.snapshotId}（${ackTarget.deviceName || `设备 #${ackTarget.deviceId}`}）`}
          onClose={() => setAckTarget(null)}
          pending={ackMutation.isPending}
        >
          <form
            className="admin-editor"
            onSubmit={(e) => {
              e.preventDefault();
              ackMutation.mutate({ batch: ackTarget, note: ackNote.trim() });
            }}
          >
            <FormField label="核查备注（选填）" htmlFor="ack-note-input">
              <Input
                id="ack-note-input"
                data-dialog-focus
                value={ackNote}
                onChange={(e) => setAckNote(e.target.value)}
                placeholder="例如：运维扩容内存已备案 / 已确认正常插拔外设"
              />
            </FormField>
            <FormActions saving={ackMutation.isPending} cancel={() => setAckTarget(null)} text="确认已核查" />
          </form>
        </AdminDialog>
      )}
    </div>
  );
}

export function SnapshotDiffDialog({
  deviceId,
  deviceName,
  onClose,
}: {
  deviceId: number;
  deviceName: string;
  onClose(): void;
}) {
  const { session } = useSession();
  const [fromId, setFromId] = useState('');
  const [toId, setToId] = useState('');
  const [onlyChanged, setOnlyChanged] = useState(true);
  const [diffMode, setDiffMode] = useState<DiffViewMode>('split');

  const snapsQ = useQuery({
    queryKey: ['device-snapshots', session?.id, deviceId],
    enabled: Boolean(session && deviceId > 0),
    queryFn: ({ signal }) => listDeviceSnapshots(session!.token, deviceId, 30, signal),
  });

  const snaps = snapsQ.data?.list ?? [];
  const effectiveTo = toId || snaps[0]?.snapshotId || '';
  const effectiveFrom = fromId || snaps[Math.min(1, Math.max(0, snaps.length - 1))]?.snapshotId || '';

  const diffQ = useQuery({
    queryKey: ['device-snapshot-diff', session?.id, deviceId, effectiveFrom, effectiveTo],
    enabled: Boolean(session && deviceId > 0 && effectiveFrom && effectiveTo),
    queryFn: ({ signal }) => diffDeviceSnapshots(session!.token, deviceId, effectiveFrom, effectiveTo, signal),
  });

  const options = snaps.map((s) => ({
    value: s.snapshotId,
    label: `${timeLabel(s.collectedAt)} · ${s.snapshotId.slice(0, 12)}${s.isBaseline ? ' (基线)' : ''}${s.hasChanges ? ' [有变更]' : ''}`,
  }));

  const items = (diffQ.data?.items ?? []).filter((it) => !onlyChanged || it.diffType !== 'unchanged');

  return (
    <AdminDialog
      title={`双快照硬件对比：${deviceName}`}
      caption="任选两次历史硬件快照，逐项对比主板、CPU、内存、磁盘、显卡、网卡及外设变化。"
      wide
      onClose={onClose}
    >
      <div className="space-y-4 px-5 py-4">
        {snapsQ.isPending ? (
          <PendingRows label="正在加载历史快照列表" />
        ) : snaps.length < 2 ? (
          <AlertBanner tone="info" icon={<Icon name="info" size={14} />}>
            该设备目前仅存有 {snaps.length} 份历史快照，至少需要 2 份快照才能执行跨时间点对比。
          </AlertBanner>
        ) : (
          <>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <SingleSelect
                label="对比基准快照（较早）"
                value={effectiveFrom}
                options={options}
                onValueChange={setFromId}
              />
              <SingleSelect
                label="目标快照（较新）"
                value={effectiveTo}
                options={options}
                onValueChange={setToId}
              />
            </div>

            {diffQ.isPending ? (
              <PendingRows label="正在计算快照差异" />
            ) : diffQ.isError ? (
              <Feedback title="快照对比失败" retry={() => void diffQ.refetch()}>
                {diffQ.error.message}
              </Feedback>
            ) : diffQ.data ? (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <GitHubDiffStat
                      added={diffQ.data.addedCount}
                      modified={diffQ.data.modifiedCount}
                      removed={diffQ.data.removedCount}
                    />
                    <Badge pill tone="neutral">未变化 {diffQ.data.unchangedCount}</Badge>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <SegmentedControl<DiffViewMode>
                      value={diffMode}
                      onChange={setDiffMode}
                      ariaLabel="快照差异模式"
                      options={[
                        { value: 'unified', label: 'Unified' },
                        { value: 'split', label: 'Split' },
                      ]}
                    />
                    <Button
                      type="button"
                      kind="quiet"
                      onClick={() => setOnlyChanged((v) => !v)}
                    >
                      {onlyChanged ? '显示全部项' : '仅看差异项'}
                    </Button>
                  </div>
                </div>

                {items.length === 0 ? (
                  <AlertBanner tone="success" icon={<Icon name="check" size={14} />}>
                    两次快照的硬件与外设配置完全一致，无差异项。
                  </AlertBanner>
                ) : (
                  <div className="max-h-[50vh] overflow-auto rounded-lg border border-border-seam">
                    <HardwareDiffView
                      entries={fromSnapshotDiffItems(items)}
                      mode={diffMode}
                      hunkSummary={`${effectiveFrom.slice(0, 8)} … ${effectiveTo.slice(0, 8)}`}
                    />
                  </div>
                )}
              </div>
            ) : null}
          </>
        )}
      </div>
    </AdminDialog>
  );
}
