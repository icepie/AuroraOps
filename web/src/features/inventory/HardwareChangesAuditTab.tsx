import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  INVENTORY_CATEGORY_LABELS,
  ackInventoryChanges,
  listInventoryChanges,
  type InventoryChangeBatch,
} from '../../api/inventory';
import {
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
import { FilterDropdown, FormField } from '../../components/patterns';
import { useAccess } from '../../state/access';
import { useSession } from '../../state/session';
import { AdminDialog, FormActions } from '../../components/patterns/FormDialog';
import {
  GitHubDiffStat,
  HardwareDiffCard,
  HardwareDiffView,
  SnapshotDiffDialog,
  fromChangeEvents,
  type DiffViewMode,
} from '../../components/patterns/hardware';
import { timeLabel } from '../../lib/device-format';

export { SnapshotDiffDialog };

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
