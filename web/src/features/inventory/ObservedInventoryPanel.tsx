import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { ApiError } from '../../api/client';
import {
  INVENTORY_CATEGORY_LABELS,
  ackInventoryChanges,
  getDeviceInventory,
  listInventoryChanges,
  triggerInventoryCollect,
  type InventoryChangeBatch,
  type InventoryChangeEvent,
} from '../../api/inventory';
import {
  AlertBanner,
  Badge,
  Button,
  Card,
  CardHeader,
  CardTitle,
  DescriptionGrid,
  DescriptionItem,
  Feedback,
  Icon,
  IconButton,
  PendingRows,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  appToast,
  cn,
} from '../../components/ui';
import { useAccess } from '../../state/access';
import { useSession } from '../../state/session';
import { timeLabel } from '../../lib/device-format';

const CATEGORY_LABELS: Record<string, string> = INVENTORY_CATEGORY_LABELS;

function completenessMeta(value: string): { label: string; tone: 'positive' | 'warning' | 'destructive' | 'neutral' } {
  switch (value) {
    case 'complete':
      return { label: '完整观测', tone: 'positive' };
    case 'partial':
      return { label: '部分观测', tone: 'warning' };
    case 'failed':
      return { label: '采集失败', tone: 'destructive' };
    default:
      return { label: value || '未知状态', tone: 'neutral' };
  }
}

function qualityMeta(value: string): { label: string; tone: 'positive' | 'warning' | 'destructive' | 'neutral' } {
  switch (value) {
    case 'observed':
      return { label: '已观测', tone: 'positive' };
    case 'permission_denied':
      return { label: '权限受限', tone: 'warning' };
    case 'unsupported':
      return { label: '平台不支持', tone: 'neutral' };
    case 'source_conflict':
      return { label: '来源冲突', tone: 'warning' };
    case 'transient_error':
      return { label: '临时异常', tone: 'destructive' };
    default:
      return { label: value || '未知', tone: 'neutral' };
  }
}

function changeTypeMeta(value: string): { label: string; tone: 'positive' | 'warning' | 'destructive' | 'neutral' } {
  switch (value) {
    case 'added':
      return { label: '新增', tone: 'positive' };
    case 'removed':
      return { label: '移除', tone: 'destructive' };
    case 'modified':
      return { label: '变更', tone: 'warning' };
    default:
      return { label: value || '变更', tone: 'neutral' };
  }
}

function formatStateValue(state: string, value: string): string {
  if (state === 'value' && value) return value;
  if (state === 'not_collected') return '未采集';
  if (state === 'removed') return '已移除';
  if (state === 'none') return '无';
  return value || '—';
}

function ChangeEventList({ events }: { events: InventoryChangeEvent[] }) {
  if (events.length === 0) return null;
  return (
    <ul className="mt-2 space-y-1.5">
      {events.map((ev) => {
        const meta = changeTypeMeta(ev.changeType);
        const beforeText = formatStateValue(ev.beforeState, ev.beforeValue);
        const afterText = formatStateValue(ev.afterState, ev.afterValue);
        const rowTone =
          ev.changeType === 'added'
            ? 'border-surface-success-border bg-surface-success/55'
            : ev.changeType === 'removed'
              ? 'border-destructive/30 bg-destructive/5'
              : 'border-warning/30 bg-warning/5';
        return (
          <li
            key={ev.id || `${ev.snapshotId}-${ev.category}-${ev.itemKey}-${ev.changeType}`}
            className={cn('flex flex-wrap items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs', rowTone)}
          >
            <Badge pill tone={meta.tone}>
              {meta.label}
            </Badge>
            <span className="text-2xs text-muted-foreground">
              {CATEGORY_LABELS[ev.category] ?? ev.category}
            </span>
            <span className="font-medium text-foreground">{ev.fieldLabel || ev.itemKey}</span>
            <span
              aria-label={`${beforeText} → ${afterText}`}
              className="inline-flex flex-wrap items-center gap-1.5 font-mono text-[11px]"
            >
              <span
                className={cn(
                  'rounded px-1.5 py-0.5',
                  ev.changeType === 'added'
                    ? 'text-muted-foreground'
                    : 'bg-destructive/10 text-destructive-text line-through decoration-destructive-text/60',
                )}
              >
                {beforeText}
              </span>
              <span className="text-muted-foreground" aria-hidden="true">→</span>
              <span
                className={cn(
                  'rounded px-1.5 py-0.5 font-medium',
                  ev.changeType === 'removed'
                    ? 'text-muted-foreground'
                    : 'bg-surface-success text-success-foreground',
                )}
              >
                {afterText}
              </span>
            </span>
            {ev.ackStatus === 'acked' ? (
              <Badge pill tone="positive">
                已核查{ev.ackedBy ? ` · ${ev.ackedBy}` : ''}
              </Badge>
            ) : (
              <Badge pill tone="warning">
                待核查
              </Badge>
            )}
            {ev.source && <span className="ml-auto font-mono text-[11px] text-muted-foreground">{ev.source}</span>}
          </li>
        );
      })}
    </ul>
  );
}

function ChangeBatchList({
  batches,
  showDeviceLink,
  onAckBatch,
  ackingKey,
}: {
  batches: InventoryChangeBatch[];
  showDeviceLink: boolean;
  onAckBatch?: (batch: InventoryChangeBatch) => void;
  ackingKey?: string | null;
}) {
  return (
    <div className="divide-y divide-border-seam">
      {batches.map((batch) => {
        const comp = completenessMeta(batch.completeness);
        const targetDeviceId = batch.deviceId || batch.events[0]?.deviceId || 0;
        const batchKey = `${targetDeviceId}-${batch.snapshotId}`;
        const unacked =
          batch.unackedCount ??
          (batch.events ?? []).filter((e) => e.ackStatus !== 'acked').length;
        return (
          <div key={batchKey} className="px-4 py-3">
            <div className="flex flex-wrap items-center gap-2">
              <Badge pill tone={comp.tone}>
                {comp.label}
              </Badge>
              {targetDeviceId > 0 && showDeviceLink ? (
                <Link
                  to={`/devices/${targetDeviceId}`}
                  className="text-xs font-medium text-foreground hover:underline"
                >
                  {batch.deviceName ? `${batch.deviceName} (#${targetDeviceId})` : `设备 #${targetDeviceId}`}
                </Link>
              ) : targetDeviceId > 0 ? (
                <span className="text-xs font-medium text-foreground">
                  {batch.deviceName ? `${batch.deviceName} (#${targetDeviceId})` : `设备 #${targetDeviceId}`}
                </span>
              ) : null}
              <code className="text-xs text-muted-foreground">{batch.snapshotId}</code>
              <span className="text-xs text-muted-foreground">
                +{batch.addedCount} / ~{batch.modifiedCount} / -{batch.removedCount}
              </span>
              {unacked > 0 && onAckBatch && (
                <Button
                  type="button"
                  kind="secondary"
                  disabled={ackingKey === batchKey}
                  onClick={() => onAckBatch(batch)}
                >
                  <Icon name="check" size={13} />
                  <span>{ackingKey === batchKey ? '核查中…' : `标记已核查 (${unacked})`}</span>
                </Button>
              )}
              <span className="ml-auto text-xs text-muted-foreground">{timeLabel(batch.collectedAt)}</span>
            </div>
            {batch.changeSummary && (
              <p className="mt-1 text-xs text-foreground">{batch.changeSummary}</p>
            )}
            <ChangeEventList events={batch.events ?? []} />
          </div>
        );
      })}
    </div>
  );
}

export function DeviceObservedInventorySection({ deviceId }: { deviceId: string }) {
  const { session, invalidate } = useSession();
  const { can } = useAccess();
  const queryClient = useQueryClient();
  const allowed = can('/opsAsset/deviceInventory');
  const canCollect = can('/opsAsset/collect', 'POST');
  const canAck = can('/opsAsset/changes/ack', 'POST');
  const [ackingKey, setAckingKey] = useState<string | null>(null);

  const query = useQuery({
    queryKey: ['device-observed-inventory', session?.id, deviceId],
    queryFn: ({ signal }) => getDeviceInventory(session!.token, deviceId, signal),
    enabled: Boolean(session && allowed && deviceId),
    retry: false,
  });

  const collectMutation = useMutation({
    mutationFn: () => triggerInventoryCollect(session!.token, [Number(deviceId)]),
    onSuccess: (res) => {
      const first = res.results?.[0];
      if (first?.ok) {
        appToast.success(first.message || '已完成硬件与外设采集');
      } else {
        appToast.error(first?.message || '采集未能完成');
      }
      void query.refetch();
      void queryClient.invalidateQueries({ queryKey: ['admin-hardware'] });
      void queryClient.invalidateQueries({ queryKey: ['hardware-summary'] });
      void queryClient.invalidateQueries({ queryKey: ['hardware-observed-changes'] });
    },
    onError: (err) => {
      appToast.error(err instanceof Error ? err.message : '触发采集失败');
    },
  });

  const ackMutation = useMutation({
    mutationFn: (batch: InventoryChangeBatch) => {
      const tid = batch.deviceId || Number(deviceId);
      setAckingKey(`${tid}-${batch.snapshotId}`);
      return ackInventoryChanges(session!.token, { deviceId: tid, snapshotId: batch.snapshotId });
    },
    onSuccess: () => {
      appToast.success('已标记该批次硬件变更为已核查');
      void query.refetch();
      void queryClient.invalidateQueries({ queryKey: ['hardware-summary'] });
      void queryClient.invalidateQueries({ queryKey: ['hardware-observed-changes'] });
    },
    onSettled: () => setAckingKey(null),
  });

  useEffect(() => {
    if (query.error instanceof ApiError && query.error.code === 401) invalidate();
  }, [query.error, invalidate]);

  const forbidden = !allowed || (query.error instanceof ApiError && query.error.code === 403);
  const data = query.data;
  const latest = data?.latestSnapshot ?? null;
  const observedItems = data?.observedItems ?? [];
  const manualAssets = data?.manualAssets ?? [];
  const changeBatches = data?.changeBatches ?? [];
  const hasDegradedQuality =
    latest?.completeness === 'partial' ||
    latest?.completeness === 'failed' ||
    observedItems.some((item) => item.quality !== 'observed');

  return (
    <Card className="overflow-hidden" aria-label="客户端硬件观测快照">
      <CardHeader className="flex flex-row items-center justify-between gap-2 border-b border-border-seam">
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle>客户端硬件观测（只读）</CardTitle>
          {latest && (
            <>
              <Badge pill tone={completenessMeta(latest.completeness).tone}>
                {completenessMeta(latest.completeness).label}
              </Badge>
              {latest.isBaseline && (
                <Badge pill tone="neutral">
                  基线快照
                </Badge>
              )}
            </>
          )}
        </div>
        {allowed && (
          <div className="flex items-center gap-1.5">
            {canCollect && (
              <Button
                type="button"
                kind="secondary"
                disabled={collectMutation.isPending}
                onClick={() => collectMutation.mutate()}
              >
                <Icon name="refresh" size={13} />
                <span>{collectMutation.isPending ? '采集中…' : '立即采集'}</span>
              </Button>
            )}
            <IconButton
              icon="refresh"
              label="刷新硬件观测快照"
              onClick={() => void query.refetch()}
              disabled={query.isFetching}
              spinning={query.isFetching}
            />
          </div>
        )}
      </CardHeader>

      {forbidden ? (
        <div className="p-4">
          <Feedback tone="warning" title="无硬件观测权限">
            当前角色未授权查看设备硬件观测快照（需分配只读权限 GET:/opsAsset/deviceInventory）。
          </Feedback>
        </div>
      ) : query.isPending ? (
        <PendingRows label="正在加载硬件观测快照" />
      ) : query.isError ? (
        <div className="p-4">
          <Feedback title="无法读取硬件观测快照" retry={() => void query.refetch()}>
            {query.error.message}
          </Feedback>
        </div>
      ) : !latest && observedItems.length === 0 ? (
        <div className="p-4">
          <Feedback tone="info" title="尚未收到观测快照">
            该设备尚未上报客户端硬件与系统观测快照；手工资产台账（{manualAssets.length} 条）保持独立未受影响。
          </Feedback>
        </div>
      ) : (
        <div className="divide-y divide-border-seam">
          {hasDegradedQuality && (
            <div className="p-4 pb-0">
              <AlertBanner tone="warning" icon={<Icon name="bell" size={14} />}>
                观测快照不完整（{completenessMeta(latest?.completeness ?? 'partial').label}
                ）：受权限或平台限制未能采集的字段不会伪造数值，也不会误删已有观测记录。
              </AlertBanner>
            </div>
          )}

          {latest && (
            <DescriptionGrid columns={4}>
              <DescriptionItem label="快照编号" value={latest.snapshotId} mono />
              <DescriptionItem label="采集时间" value={timeLabel(latest.collectedAt)} />
              <DescriptionItem
                label="客户端来源"
                value={[latest.clientCore, latest.clientGui, latest.clientVersion].filter(Boolean).join(' / ') || '—'}
                mono
              />
              <DescriptionItem
                label="手工资产台账"
                value={`独立保存（${manualAssets.length} 条）`}
              />
            </DescriptionGrid>
          )}

          <div className="p-4">
            <div className="mb-2 text-xs font-medium text-muted-foreground">
              当前观测硬件与系统项（{observedItems.length} 项）
            </div>
            {observedItems.length === 0 ? (
              <Feedback tone="info" title="当前无可用观测明细">
                最新快照未能解析出有效的硬件观测项，请检查客户端采集权限或诊断日志。
              </Feedback>
            ) : (
              <div className="overflow-x-auto rounded-md border border-border-seam">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-border-seam bg-surface-recessed/60 text-muted-foreground">
                      <th className="px-3 py-2 font-medium">分类</th>
                      <th className="px-3 py-2 font-medium">项目</th>
                      <th className="px-3 py-2 font-medium">规格摘要</th>
                      <th className="px-3 py-2 font-medium">观测质量</th>
                      <th className="px-3 py-2 font-medium">采集来源</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border-seam">
                    {observedItems.map((item) => {
                      const q = qualityMeta(item.quality);
                      return (
                        <tr key={item.id || `${item.category}-${item.itemKey}`}>
                          <td className="px-3 py-2 whitespace-nowrap text-muted-foreground">
                            {CATEGORY_LABELS[item.category] ?? item.category}
                          </td>
                          <td className="px-3 py-2 font-medium text-foreground">{item.displayName}</td>
                          <td className="px-3 py-2 text-foreground">{item.specSummary || '—'}</td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            <Badge pill tone={q.tone}>
                              {q.label}
                            </Badge>
                          </td>
                          <td className="px-3 py-2 font-mono text-[11px] text-muted-foreground">
                            {item.source || '—'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div>
            <div className="px-4 pt-3 text-xs font-medium text-muted-foreground">
              观测变更历史（{changeBatches.length} 批次）
            </div>
            {changeBatches.length === 0 ? (
              <div className="p-4">
                <Feedback tone="info" title="暂无观测变更记录">
                  自基线快照以来尚未检测到硬件或系统变更。
                </Feedback>
              </div>
            ) : (
              <ChangeBatchList
                batches={changeBatches}
                showDeviceLink={false}
                onAckBatch={canAck ? (batch) => ackMutation.mutate(batch) : undefined}
                ackingKey={ackingKey}
              />
            )}
          </div>
        </div>
      )}
    </Card>
  );
}

export function HardwareObservedChangesSection({ locationId = 0, departmentId = 0, deviceId = 0, keyword = '' }: { locationId?: number; departmentId?: number; deviceId?: number; keyword?: string }) {
  const { session, invalidate } = useSession();
  const { can, canDeviceDetail } = useAccess();
  const allowed = can('/opsAsset/changes');
  const canDetail = canDeviceDetail();

  const [changeCategoryFilter, setChangeCategoryFilter] = useState<string>('all');
  const [changeTypeFilter, setChangeTypeFilter] = useState<string>('all');

  const query = useQuery({
    queryKey: ['hardware-observed-changes', session?.id, locationId, departmentId, deviceId, keyword],
    queryFn: ({ signal }) => listInventoryChanges(session!.token, { limit: 50, locationId, departmentId, deviceId, keyword }, signal),
    enabled: Boolean(session && allowed),
    retry: false,
  });

  useEffect(() => {
    if (query.error instanceof ApiError && query.error.code === 401) invalidate();
  }, [query.error, invalidate]);

  const forbidden = !allowed || (query.error instanceof ApiError && query.error.code === 403);
  const rawBatches = query.data?.list ?? [];
  const batches = useMemo(() => {
    if (changeCategoryFilter === 'all' && changeTypeFilter === 'all') return rawBatches;
    return rawBatches
      .map((b) => ({
        ...b,
        events: (b.events ?? []).filter(
          (ev) =>
            (changeCategoryFilter === 'all' || ev.category === changeCategoryFilter) &&
            (changeTypeFilter === 'all' || ev.changeType === changeTypeFilter),
        ),
      }))
      .filter((b) => b.events.length > 0);
  }, [rawBatches, changeCategoryFilter, changeTypeFilter]);

  return (
    <Card className="overflow-hidden" aria-label="硬件观测变更历史">
      <CardHeader className="flex flex-row items-center justify-between gap-2 border-b border-border-seam">
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle>最近硬件观测变更（只读）</CardTitle>
          {allowed && query.isSuccess && (
            <Badge pill tone="neutral">
              {batches.length} 批次
            </Badge>
          )}
          {allowed && rawBatches.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <Select value={changeCategoryFilter} onValueChange={setChangeCategoryFilter}>
                <SelectTrigger
                  aria-label="按硬件分类筛选变更"
                  className="h-7 min-w-[96px] px-2 text-2xs"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">全部分类</SelectItem>
                  {Object.entries(CATEGORY_LABELS).map(([k, v]) => (
                    <SelectItem key={k} value={k}>
                      {v}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select value={changeTypeFilter} onValueChange={setChangeTypeFilter}>
                <SelectTrigger
                  aria-label="按变更类型筛选"
                  className="h-7 min-w-[88px] px-2 text-2xs"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">全部变更</SelectItem>
                  <SelectItem value="added">新增</SelectItem>
                  <SelectItem value="modified">变更</SelectItem>
                  <SelectItem value="removed">移除</SelectItem>
                </SelectContent>
              </Select>
            </div>
          )}
        </div>
        {allowed && (
          <IconButton
            icon="refresh"
            label="刷新硬件变更历史"
            onClick={() => void query.refetch()}
            disabled={query.isFetching}
            spinning={query.isFetching}
          />
        )}
      </CardHeader>

      {forbidden ? (
        <div className="p-4">
          <Feedback tone="warning" title="无硬件变更观测权限">
            当前角色未授权查看硬件观测变更记录（需分配只读权限 GET:/opsAsset/changes）。
          </Feedback>
        </div>
      ) : query.isPending ? (
        <PendingRows label="正在加载硬件观测变更记录" />
      ) : query.isError ? (
        <div className="p-4">
          <Feedback title="无法读取硬件观测变更记录" retry={() => void query.refetch()}>
            {query.error.message}
          </Feedback>
        </div>
      ) : batches.length === 0 ? (
        <div className="p-4">
          <Feedback tone="info" title="暂无硬件观测变更记录">
            {locationId || departmentId || deviceId || keyword ? '当前筛选范围内暂无硬件或系统变化。' : '客户端上报新快照并检测到硬件或系统变化后，将在此展示只读变更历史。'}
          </Feedback>
        </div>
      ) : (
        <ChangeBatchList batches={batches} showDeviceLink={canDetail} />
      )}
    </Card>
  );
}
