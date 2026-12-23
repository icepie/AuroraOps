import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import {
  INVENTORY_CATEGORY_LABELS,
  ackInventoryChanges,
  listInventoryChanges,
  type InventoryChangeBatch,
} from '../../api/inventory';
import { getLocationOptions } from '../../api/operations';
import {
  Badge,
  Button,
  Card,
  CardHeader,
  CardTitle,
  Checkbox,
  Feedback,
  Icon,
  IconButton,
  Input,
  PendingRows,
  SegmentedControl,
  appToast,
} from '../../components/ui';
import {
  FilterDropdown,
  FormField,
  PageContent,
  PageHeader,
  PageShell,
  SearchField,
} from '../../components/patterns';
import { useAccess } from '../../state/access';
import { useSession } from '../../state/session';
import { Unavailable } from '../admin';
import { AdminDialog, FormActions } from '../admin/AdminDialog';
import { useDeviceDepartments } from '../devices/DeviceDepartment';
import { DeviceScopeSidebar } from '../devices/DeviceScopeSidebar';
import { timeLabel } from '../devices/device-model';
import { SnapshotDiffDialog } from '../inventory/HardwareChangesAuditTab';
import { AssetStatStrip } from './AssetStatStrip';
import {
  GitHubDiffStat,
  HardwareDiffCard,
  HardwareDiffView,
  fromChangeEvents,
  type DiffViewMode,
} from './HardwareDiffView';

const PERIPHERAL_CATEGORIES = new Set(['usb_storage', 'printer', 'optical_drive', 'usb_device', 'monitor']);

export function AssetChangesPage() {
  const { session } = useSession();
  const { can } = useAccess();
  const queryClient = useQueryClient();
  const [params] = useSearchParams();

  const [ackFilter, setAckFilter] = useState<string>(() => params.get('ack') || 'all');
  useEffect(() => {
    setAckFilter(params.get('ack') || 'all');
  }, [params]);
  const [catFilter, setCatFilter] = useState<string>('all');
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [searchInput, setSearchInput] = useState('');
  const [keyword, setKeyword] = useState('');
  const [locationId, setLocationId] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [treeOpen, setTreeOpen] = useState(true);

  const [selectedBatchKeys, setSelectedBatchKeys] = useState<Set<string>>(() => new Set());
  const [collapsedKeys, setCollapsedKeys] = useState<Set<string>>(() => new Set());
  const [diffMode, setDiffMode] = useState<DiffViewMode>('unified');
  const [ackTarget, setAckTarget] = useState<InventoryChangeBatch[] | null>(null);
  const [ackNote, setAckNote] = useState('');
  const [diffTarget, setDiffTarget] = useState<{ deviceId: number; deviceName: string } | null>(null);

  const allowed = can('/opsAsset/changes');
  const canAck = can('/opsAsset/changes/ack', 'POST');
  const canDiff = can('/opsAsset/snapshots') && can('/opsAsset/snapshotDiff');
  const canFilterLocation = can('/opsLocation/option');

  const effectiveLocationId = canFilterLocation && locationId ? Number(locationId) : 0;
  const effectiveDepartmentId = can('/dept/option') && departmentId ? Number(departmentId) : 0;

  const changesQ = useQuery({
    queryKey: [
      'hardware-audit-changes',
      session?.id,
      effectiveLocationId,
      effectiveDepartmentId,
      keyword,
      ackFilter,
    ],
    enabled: Boolean(session && allowed),
    queryFn: ({ signal }) =>
      listInventoryChanges(
        session!.token,
        {
          locationId: effectiveLocationId,
          departmentId: effectiveDepartmentId,
          keyword,
          ackStatus: ackFilter === 'all' ? undefined : ackFilter,
          limit: 100,
        },
        signal,
      ),
  });

  const locations = useQuery({
    queryKey: ['ops-location-options', session?.id],
    enabled: Boolean(session && allowed && canFilterLocation),
    queryFn: ({ signal }) => getLocationOptions(session!.token, signal),
    staleTime: 90_000,
  });
  const departments = useDeviceDepartments(allowed && can('/dept/option'));

  const ackMutation = useMutation({
    mutationFn: ({ batches, note }: { batches: InventoryChangeBatch[]; note: string }) => {
      if (batches.length === 1) {
        const b = batches[0];
        return ackInventoryChanges(session!.token, {
          deviceId: b.deviceId || b.events[0]?.deviceId || 0,
          snapshotId: b.snapshotId,
          note,
        });
      }
      return ackInventoryChanges(session!.token, {
        batches: batches.map((b) => ({
          deviceId: b.deviceId || b.events[0]?.deviceId || 0,
          snapshotId: b.snapshotId,
        })),
        note,
      });
    },
    onSuccess: (res) => {
      appToast.success(`已完成 ${res.updated} 项变更核查登记`);
      setAckTarget(null);
      setAckNote('');
      setSelectedBatchKeys(new Set());
      for (const k of ['hardware-audit-changes', 'asset-overview-changes', 'asset-summary', 'hardware-summary', 'unified-assets', 'device-observed-inventory']) {
        void queryClient.invalidateQueries({ queryKey: [k] });
      }
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '核查提交失败'),
  });

  const rawBatches = changesQ.data?.list ?? [];
  const batches = useMemo(() => {
    if (catFilter === 'all' && typeFilter === 'all') return rawBatches;
    return rawBatches
      .map((b) => ({
        ...b,
        events: (b.events ?? []).filter((ev) => {
          const catMatch =
            catFilter === 'all' ||
            (catFilter === 'peripherals_only' && PERIPHERAL_CATEGORIES.has(ev.category)) ||
            (catFilter === 'core_only' && !PERIPHERAL_CATEGORIES.has(ev.category)) ||
            ev.category === catFilter;
          const typeMatch = typeFilter === 'all' || ev.changeType === typeFilter;
          return catMatch && typeMatch;
        }),
      }))
      .filter((b) => b.events.length > 0);
  }, [rawBatches, catFilter, typeFilter]);

  const stats = useMemo(() => {
    let unackedBatches = 0;
    let unackedEvents = 0;
    let peripheralEvents = 0;
    let coreEvents = 0;
    for (const b of batches) {
      const u = b.unackedCount ?? b.events.filter((e) => e.ackStatus !== 'acked').length;
      if (u > 0) unackedBatches++;
      unackedEvents += u;
      for (const ev of b.events) {
        if (PERIPHERAL_CATEGORIES.has(ev.category)) peripheralEvents++;
        else coreEvents++;
      }
    }
    return { unackedBatches, unackedEvents, peripheralEvents, coreEvents };
  }, [batches]);

  const batchKey = (b: InventoryChangeBatch) => `${b.deviceId || b.events[0]?.deviceId || 0}:${b.snapshotId}`;

  const unackedSelectableBatches = useMemo(
    () =>
      batches.filter(
        (b) => (b.unackedCount ?? b.events.filter((e) => e.ackStatus !== 'acked').length) > 0,
      ),
    [batches],
  );

  const selectedBatches = useMemo(
    () => unackedSelectableBatches.filter((b) => selectedBatchKeys.has(batchKey(b))),
    [unackedSelectableBatches, selectedBatchKeys],
  );

  function toggleBatch(key: string, checked: boolean) {
    setSelectedBatchKeys((prev) => {
      const next = new Set(prev);
      if (checked) next.add(key);
      else next.delete(key);
      return next;
    });
  }

  function toggleAllUnacked(checked: boolean) {
    if (!checked) {
      setSelectedBatchKeys(new Set());
      return;
    }
    setSelectedBatchKeys(new Set(unackedSelectableBatches.map(batchKey)));
  }

  function toggleCollapsed(key: string) {
    setCollapsedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  const showSidebar = canFilterLocation || departments.allowed;

  return (
    <PageShell>
      <PageHeader
        title="变更审计"
        subtitle="自动追踪主机硬件升级、部件替换与 U 盘/打印机/外设插拔记录，支持批量核查与跨时间点双快照对比。"
        actions={
          allowed &&
          canAck &&
          (selectedBatches.length > 0 ? (
            <Button
              type="button"
              kind="primary"
              className="whitespace-nowrap"
              onClick={() => {
                setAckNote('');
                setAckTarget(selectedBatches);
              }}
            >
              <Icon name="check" size={14} />
              <span>批量核查确认 ({selectedBatches.length} 批次)</span>
            </Button>
          ) : unackedSelectableBatches.length > 0 ? (
            <Button
              type="button"
              kind="secondary"
              className="whitespace-nowrap"
              onClick={() => {
                setAckNote('');
                setAckTarget(unackedSelectableBatches);
              }}
            >
              <Icon name="check" size={14} />
              <span>一键核查全部待办 ({unackedSelectableBatches.length} 批)</span>
            </Button>
          ) : null)
        }
      />

      <PageContent>
        {!allowed ? (
          <Unavailable />
        ) : (
          <div className="space-y-3">
            <AssetStatStrip
              items={[
                {
                  key: 'batches',
                  label: '变更批次',
                  value: batches.length,
                  hint: `待核查 ${stats.unackedBatches} 批`,
                  icon: 'activity',
                  active: ackFilter === 'all' && catFilter === 'all',
                  onClick: () => {
                    setAckFilter('all');
                    setCatFilter('all');
                  },
                },
                {
                  key: 'unacked',
                  label: '待核查变更项',
                  value: stats.unackedEvents,
                  hint: stats.unackedEvents > 0 ? '建议及时核查备案' : '全部已核查',
                  icon: 'alert',
                  tone: stats.unackedEvents > 0 ? 'warning' : 'positive',
                  active: ackFilter === 'unacked' && catFilter === 'all',
                  onClick: () => {
                    setCatFilter('all');
                    setAckFilter((a) => (a === 'unacked' && catFilter === 'all' ? 'all' : 'unacked'));
                  },
                },
                {
                  key: 'peripherals',
                  label: '外设插拔事件',
                  value: stats.peripheralEvents,
                  hint: 'U 盘 / 打印机 / 光驱 / USB',
                  icon: 'server',
                  tone: 'info',
                  active: catFilter === 'peripherals_only' && ackFilter === 'all',
                  onClick: () => {
                    setAckFilter('all');
                    setCatFilter((c) => (c === 'peripherals_only' && ackFilter === 'all' ? 'all' : 'peripherals_only'));
                  },
                },
                {
                  key: 'core',
                  label: '核心硬件变动',
                  value: stats.coreEvents,
                  hint: 'CPU / GPU / 内存 / 磁盘 / 网卡',
                  icon: 'cpu',
                  active: catFilter === 'core_only' && ackFilter === 'all',
                  onClick: () => {
                    setAckFilter('all');
                    setCatFilter((c) => (c === 'core_only' && ackFilter === 'all' ? 'all' : 'core_only'));
                  },
                },
              ]}
            />

            <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
              {showSidebar && (
                <DeviceScopeSidebar
                  open={treeOpen}
                  onToggleOpen={() => setTreeOpen((v) => !v)}
                  canLocation={canFilterLocation}
                  canDepartment={departments.allowed}
                  locations={locations.data?.list}
                  departments={departments.query.data?.list}
                  locationId={locationId}
                  departmentId={departmentId}
                  onSelectLocation={setLocationId}
                  onSelectDepartment={setDepartmentId}
                />
              )}

              <div className="min-w-0 flex-1">
                <Card className="overflow-hidden">
                  <CardHeader className="flex flex-wrap items-center justify-between gap-2 border-b border-border-seam">
                    <div className="flex flex-wrap items-center gap-2">
                      {canAck && unackedSelectableBatches.length > 0 && (
                        <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
                          <Checkbox
                            checked={
                              selectedBatches.length > 0 &&
                              selectedBatches.length === unackedSelectableBatches.length
                            }
                            onCheckedChange={toggleAllUnacked}
                          />
                          <span>全选待核查</span>
                        </label>
                      )}
                      <CardTitle className="text-sm">变更批次记录</CardTitle>
                      <Badge pill tone="neutral">{batches.length} 批</Badge>
                    </div>
                    <form
                      className="flex flex-wrap items-center gap-2"
                      onSubmit={(e) => {
                        e.preventDefault();
                        setKeyword(searchInput.trim());
                      }}
                    >
                      <SearchField
                        value={searchInput}
                        onChange={setSearchInput}
                        onClear={() => {
                          setSearchInput('');
                          setKeyword('');
                        }}
                        placeholder="按设备名、主机名或 IP…"
                        ariaLabel="搜索变更审计设备"
                      />
                      <FilterDropdown
                        label="状态"
                        value={ackFilter}
                        options={[
                          { value: 'all', label: '全部状态' },
                          { value: 'unacked', label: '仅待核查' },
                          { value: 'acked', label: '已核查' },
                        ]}
                        onSelect={setAckFilter}
                      />
                      <FilterDropdown
                        label="对象"
                        value={catFilter}
                        options={[
                          { value: 'all', label: '全部对象' },
                          { value: 'peripherals_only', label: '仅外设变动' },
                          { value: 'core_only', label: '仅核心硬件' },
                          ...Object.entries(INVENTORY_CATEGORY_LABELS).map(([value, label]) => ({ value, label })),
                        ]}
                        onSelect={setCatFilter}
                      />
                      <FilterDropdown
                        label="类型"
                        value={typeFilter}
                        options={[
                          { value: 'all', label: '全部类型' },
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
                    </form>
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
                        当终端发生硬件升级、U 盘插拔、打印机或光驱变动并完成上报后，系统将自动生成前后对比审计记录。
                      </Feedback>
                    </div>
                  ) : (
                    <div className="space-y-3 p-3.5">
                      {batches.map((batch) => {
                        const targetId = batch.deviceId || batch.events[0]?.deviceId || 0;
                        const unacked =
                          batch.unackedCount ??
                          batch.events.filter((e) => e.ackStatus !== 'acked').length;
                        const key = batchKey(batch);
                        const checked = selectedBatchKeys.has(key);
                        const collapsed = collapsedKeys.has(key);
                        const entries = fromChangeEvents(batch.events);
                        return (
                          <HardwareDiffCard
                            key={key}
                            collapsed={collapsed}
                            onToggleCollapse={() => toggleCollapsed(key)}
                            headerLeft={
                              <>
                                {canAck && unacked > 0 && (
                                  <Checkbox
                                    checked={checked}
                                    onCheckedChange={(v) => toggleBatch(key, v)}
                                    aria-label={`选择批次 ${batch.snapshotId}`}
                                  />
                                )}
                                <span className="text-xs font-semibold text-foreground">
                                  {batch.deviceName ? `${batch.deviceName} (#${targetId})` : `设备 #${targetId}`}
                                </span>
                                <code
                                  title={batch.snapshotId}
                                  className="rounded bg-background/60 px-1.5 py-0.5 font-mono text-[10px] text-subtle-foreground ring-1 ring-inset ring-border-seam/70"
                                >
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
                                {canDiff && targetId > 0 && (
                                  <Button
                                    type="button"
                                    kind="quiet"
                                    onClick={() =>
                                      setDiffTarget({
                                        deviceId: targetId,
                                        deviceName: batch.deviceName || `#${targetId}`,
                                      })
                                    }
                                  >
                                    快照对比
                                  </Button>
                                )}
                                {canAck && unacked > 0 && (
                                  <>
                                    <Button
                                      type="button"
                                      kind="quiet"
                                      onClick={() => {
                                        setAckNote('');
                                        setAckTarget([batch]);
                                      }}
                                    >
                                      <span>带备注核查</span>
                                    </Button>
                                    <Button
                                      type="button"
                                      kind="secondary"
                                      disabled={ackMutation.isPending}
                                      onClick={() => ackMutation.mutate({ batches: [batch], note: '' })}
                                    >
                                      <Icon name="check" size={13} />
                                      <span>核查确认</span>
                                    </Button>
                                  </>
                                )}
                                <span className="text-xs text-muted-foreground tabular-nums">
                                  {timeLabel(batch.collectedAt)}
                                </span>
                              </>
                            }
                          >
                            <HardwareDiffView
                              entries={entries}
                              mode={diffMode}
                              hunkSummary={batch.changeSummary || undefined}
                            />
                          </HardwareDiffCard>
                        );
                      })}
                    </div>
                  )}
                </Card>
              </div>
            </div>
          </div>
        )}
      </PageContent>

      {ackTarget && (
        <AdminDialog
          title={ackTarget.length > 1 ? `批量核查确认 (${ackTarget.length} 个批次)` : '标记硬件变更已核查'}
          caption={
            ackTarget.length === 1
              ? `批次 ${ackTarget[0].snapshotId}（${ackTarget[0].deviceName || `设备 #${ackTarget[0].deviceId}`}）`
              : `将一次性标记所选 ${ackTarget.length} 个变更批次全部事件为「已核查」`
          }
          onClose={() => setAckTarget(null)}
          pending={ackMutation.isPending}
        >
          <form
            className="admin-editor"
            onSubmit={(e) => {
              e.preventDefault();
              ackMutation.mutate({ batches: ackTarget, note: ackNote.trim() });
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

      {diffTarget && (
        <SnapshotDiffDialog
          deviceId={diffTarget.deviceId}
          deviceName={diffTarget.deviceName}
          onClose={() => setDiffTarget(null)}
        />
      )}
    </PageShell>
  );
}
