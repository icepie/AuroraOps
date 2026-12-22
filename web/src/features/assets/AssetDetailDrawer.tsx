import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import {
  INVENTORY_CATEGORY_LABELS,
  LIFECYCLE_STATUS_META,
  LIFECYCLE_STATUS_OPTIONS,
  MANUAL_ASSET_TYPES,
  USB_SUBCATEGORY_LABELS,
  ackInventoryChanges,
  batchUpdateAssets,
  enrollDevicesToAssets,
  enrollObservedItemToAsset,
  formatCapacityBytes,
  getDeviceInventory,
  triggerInventoryCollect,
  warrantyState,
  type AssetLifecycleStatus,
  type InventoryManualAsset,
  type InventoryObservedItem,
  type UnifiedAssetRow,
} from '../../api/inventory';
import { OsIcon } from '../../components/bb/os-icon';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../components/bb/tabs';
import {
  AlertBanner,
  Badge,
  Button,
  Card,
  CardHeader,
  CardTitle,
  Checkbox,
  DescriptionGrid,
  DescriptionItem,
  Feedback,
  Icon,
  MenuContent,
  MenuItem,
  MenuRoot,
  MenuTrigger,
  PendingRows,
  appToast,
  cn,
} from '../../components/ui';
import { Drawer } from '../../components/patterns';
import { useAccess } from '../../state/access';
import { useSession } from '../../state/session';
import { timeLabel } from '../devices/device-model';

const ASSET_TYPE_LABELS: Record<string, string> = Object.fromEntries(
  MANUAL_ASSET_TYPES.map((t) => [t.value, t.label]),
);

export type AssetDrawerTab = 'profile' | 'hardware' | 'peripherals' | 'changes';

function parseAttrs(raw?: string): Record<string, unknown> {
  if (!raw) return {};
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function strVal(obj: Record<string, unknown>, key: string): string {
  const v = obj[key];
  return typeof v === 'string' ? v.trim() : '';
}

function numVal(obj: Record<string, unknown>, key: string): number {
  const v = obj[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

function boolVal(obj: Record<string, unknown>, key: string): boolean {
  return obj[key] === true;
}

function strList(obj: Record<string, unknown>, key: string): string[] {
  const v = obj[key];
  return Array.isArray(v)
    ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '')
    : [];
}

export interface AssetDetailDrawerProps {
  row: UnifiedAssetRow | null;
  initialTab?: AssetDrawerTab;
  onClose(): void;
  onEdit(asset: Partial<InventoryManualAsset>): void;
  onOpenDiff?(deviceId: number, deviceName: string): void;
  onMutated?(): void;
}

export function AssetDetailDrawer({
  row,
  initialTab = 'profile',
  onClose,
  onEdit,
  onOpenDiff,
  onMutated,
}: AssetDetailDrawerProps) {
  const { session } = useSession();
  const { can, canDeviceDetail } = useAccess();
  const queryClient = useQueryClient();

  const [tab, setTab] = useState<AssetDrawerTab>(initialTab);
  const [showVirtual, setShowVirtual] = useState(false);

  const rowKey = row?.rowKey ?? '';
  useEffect(() => {
    if (rowKey) {
      setTab(initialTab);
    }
  }, [rowKey, initialTab]);

  const deviceId = row?.deviceId ?? 0;
  const hasDevice = deviceId > 0;
  const canEdit = can('/opsAsset/edit', 'POST');
  const canBatchUpdate = can('/opsAsset/batchUpdate', 'POST');
  const canEnroll = can('/opsAsset/enrollDevices', 'POST');
  const canEnrollItem = can('/opsAsset/enrollItem', 'POST');
  const canCollect = can('/opsAsset/collect', 'POST');
  const canAck = can('/opsAsset/changes/ack', 'POST');
  const canDiff = can('/opsAsset/snapshots') && can('/opsAsset/snapshotDiff');
  const canInv = can('/opsAsset/deviceInventory');

  const invQ = useQuery({
    queryKey: ['device-observed-inventory', session?.id, String(deviceId)],
    enabled: Boolean(session && row && hasDevice && canInv),
    queryFn: ({ signal }) => getDeviceInventory(session!.token, deviceId, signal),
    retry: false,
  });

  function invalidateAll() {
    for (const k of [
      'unified-assets',
      'asset-summary',
      'hardware-summary',
      'hardware-items',
      'hardware-audit-changes',
      'device-observed-inventory',
    ]) {
      void queryClient.invalidateQueries({ queryKey: [k] });
    }
    onMutated?.();
  }

  const collectMutation = useMutation({
    mutationFn: () => triggerInventoryCollect(session!.token, [deviceId]),
    onSuccess: (res) => {
      const first = res.results?.[0];
      if (first?.ok) appToast.success(first.message || '已完成硬件与外设采集');
      else appToast.error(first?.message || '设备当前无法采集');
      void invQ.refetch();
      invalidateAll();
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '触发采集失败'),
  });

  const enrollDeviceMutation = useMutation({
    mutationFn: async (openEditorAfter: boolean) => {
      const res = await enrollDevicesToAssets(session!.token, { deviceIds: [deviceId] });
      return { res, openEditorAfter };
    },
    onSuccess: ({ res, openEditorAfter }) => {
      const created = res.items?.[0];
      if (res.created > 0) {
        appToast.success(`已自动建档（${created?.assetCode || '成功'}）`);
      } else {
        appToast.message('该终端已存在主资产档案');
      }
      invalidateAll();
      if (openEditorAfter && created && row) {
        onEdit({
          id: created.assetId,
          deviceId: row.deviceId,
          departmentId: row.departmentId,
          locationId: row.locationId,
          assetCode: created.assetCode,
          assetName: created.deviceName || row.assetName,
          assetType: row.assetType || 'host',
          lifecycleStatus: 'in_use',
          isPrimary: true,
          brand: row.brand,
          model: row.model,
          serialNo: row.serialNo,
          specification: row.specification,
          custodian: row.custodian,
          supplier: row.supplier,
          purchasePrice: row.purchasePrice,
          purchaseDate: row.purchaseDate,
          warrantyExpireAt: row.warrantyExpireAt,
          remark: row.remark,
        });
      }
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '一键建档失败'),
  });

  const quickStatusMutation = useMutation({
    mutationFn: (nextStatus: AssetLifecycleStatus) =>
      batchUpdateAssets(session!.token, {
        assetIds: [row!.assetId],
        lifecycleStatus: nextStatus,
      }),
    onSuccess: (_res, nextStatus) => {
      const label = LIFECYCLE_STATUS_META[nextStatus]?.label ?? nextStatus;
      appToast.success(`资产状态已切换为「${label}」`);
      invalidateAll();
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '状态切换失败'),
  });

  const enrollItemMutation = useMutation({
    mutationFn: (item: InventoryObservedItem) =>
      enrollObservedItemToAsset(session!.token, {
        deviceId,
        itemKey: item.itemKey,
        assetName: item.displayName,
      }),
    onSuccess: (res) => {
      appToast.success(
        res.created ? `已转入资产台账（${res.assetCode}）` : `已存在关联台账（${res.assetCode}）`,
      );
      void invQ.refetch();
      invalidateAll();
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '外设入账失败'),
  });

  const ackBatchMutation = useMutation({
    mutationFn: (snapshotIds: string[]) =>
      snapshotIds.length === 1
        ? ackInventoryChanges(session!.token, {
            deviceId,
            snapshotId: snapshotIds[0],
            note: '抽屉内快速核查确认',
          })
        : ackInventoryChanges(session!.token, {
            batches: snapshotIds.map((snapshotId) => ({ deviceId, snapshotId })),
            note: '抽屉内一键全部核查确认',
          }),
    onSuccess: (res) => {
      appToast.success(`已完成 ${res.updated} 项变更核查`);
      void invQ.refetch();
      invalidateAll();
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '核查提交失败'),
  });

  const grouped = useMemo(() => {
    const byCat = new Map<string, InventoryObservedItem[]>();
    for (const it of invQ.data?.observedItems ?? []) {
      const arr = byCat.get(it.category) ?? [];
      arr.push(it);
      byCat.set(it.category, arr);
    }
    return byCat;
  }, [invQ.data?.observedItems]);

  const linkedItemKeys = useMemo(() => {
    const map = new Map<string, InventoryManualAsset>();
    for (const a of invQ.data?.manualAssets ?? []) {
      if (a.observedItemKey) map.set(a.observedItemKey, a);
    }
    return map;
  }, [invQ.data?.manualAssets]);

  const latest = invQ.data?.latestSnapshot ?? null;
  const changeBatches = invQ.data?.changeBatches ?? [];
  const attachedAssets = (invQ.data?.manualAssets ?? []).filter((a) => !a.isPrimary);

  const osItem = grouped.get('os')?.[0];
  const mbItem = grouped.get('motherboard')?.[0];
  const cpuItem = grouped.get('cpu')?.[0];
  const memPhysItem = grouped.get('memory_physical')?.[0];
  const memOsItem = grouped.get('memory_os')?.[0];
  const disks = grouped.get('disk') ?? [];
  const gpus = grouped.get('gpu') ?? [];
  const allNics = grouped.get('nic') ?? [];
  const nics = showVirtual
    ? allNics
    : allNics.filter((n) => !boolVal(parseAttrs(n.attributesJson), 'isVirtual'));
  const monitors = grouped.get('monitor') ?? [];
  const opticalDrives = grouped.get('optical_drive') ?? [];
  const allPrinters = grouped.get('printer') ?? [];
  const printers = showVirtual
    ? allPrinters
    : allPrinters.filter((p) => !boolVal(parseAttrs(p.attributesJson), 'isVirtual'));
  const usbStorages = grouped.get('usb_storage') ?? [];
  const usbDevices = grouped.get('usb_device') ?? [];

  const memModules = useMemo(() => {
    const attrs = parseAttrs(memPhysItem?.attributesJson);
    return Array.isArray(attrs.modules) ? (attrs.modules as Record<string, unknown>[]) : [];
  }, [memPhysItem?.attributesJson]);

  const lifecycleMeta = LIFECYCLE_STATUS_META[row?.lifecycleStatus || 'in_use'] ?? {
    label: '在用',
    tone: 'positive' as const,
  };
  const wState = warrantyState(row?.warrantyExpireAt);

  const peripheralItems: InventoryObservedItem[] = [
    ...usbStorages,
    ...printers,
    ...opticalDrives,
    ...monitors,
    ...usbDevices,
  ];

  const unackedSnapshotIds = changeBatches
    .filter((b) => (b.unackedCount ?? b.events.filter((e) => e.ackStatus !== 'acked').length) > 0)
    .map((b) => b.snapshotId);

  const unackedTotal = changeBatches.reduce(
    (sum, b) => sum + (b.unackedCount ?? b.events.filter((e) => e.ackStatus !== 'acked').length),
    0,
  );

  return (
    <Drawer
      open={Boolean(row)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={
        row ? (
          <span className="flex items-center gap-2">
            {row.online !== undefined && (
              <span
                className={cn(
                  'size-2 shrink-0 rounded-full',
                  row.online ? 'bg-success' : 'bg-muted-foreground/40',
                )}
              />
            )}
            {row.osName && <OsIcon osName={row.osName} className="size-4 shrink-0" />}
            <span className="truncate">{row.assetName}</span>
            {row.enrolled ? (
              canBatchUpdate && row.assetId > 0 ? (
                <MenuRoot>
                  <MenuTrigger asChild>
                    <button
                      type="button"
                      disabled={quickStatusMutation.isPending}
                      className="inline-flex items-center gap-0.5 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      title="点击快速切换生命周期状态"
                    >
                      <Badge pill tone={lifecycleMeta.tone}>
                        {lifecycleMeta.label} ▾
                      </Badge>
                    </button>
                  </MenuTrigger>
                  <MenuContent align="start">
                    {LIFECYCLE_STATUS_OPTIONS.map((opt) => (
                      <MenuItem
                        key={opt.value}
                        disabled={opt.value === row.lifecycleStatus || quickStatusMutation.isPending}
                        onSelect={() => quickStatusMutation.mutate(opt.value)}
                      >
                        <span>{opt.label}</span>
                        {opt.value === row.lifecycleStatus && (
                          <Icon name="check" size={13} className="ml-auto text-primary" />
                        )}
                      </MenuItem>
                    ))}
                  </MenuContent>
                </MenuRoot>
              ) : (
                <Badge pill tone={lifecycleMeta.tone}>
                  {lifecycleMeta.label}
                </Badge>
              )
            ) : (
              <Badge pill tone="warning">
                待建档
              </Badge>
            )}
          </span>
        ) : (
          ''
        )
      }
      subtitle={
        row
          ? [
              row.assetCode ? `编号 ${row.assetCode}` : '尚未分配资产编号',
              row.ip || row.hostname,
              row.locationPath || row.locationName,
            ]
              .filter(Boolean)
              .join(' · ')
          : undefined
      }
      headerExtra={
        row && (
          <div className="flex items-center gap-1.5">
            {!row.enrolled && hasDevice && canEnroll && (
              <>
                <Button
                  type="button"
                  kind="primary"
                  disabled={enrollDeviceMutation.isPending}
                  onClick={() => enrollDeviceMutation.mutate(false)}
                  className="whitespace-nowrap"
                >
                  <Icon name="plus" size={13} />
                  <span>{enrollDeviceMutation.isPending ? '建档中…' : '一键建档'}</span>
                </Button>
                {canEdit && (
                  <Button
                    type="button"
                    kind="secondary"
                    disabled={enrollDeviceMutation.isPending}
                    onClick={() => enrollDeviceMutation.mutate(true)}
                    className="whitespace-nowrap"
                  >
                    <Icon name="edit" size={13} />
                    <span>建档并编辑</span>
                  </Button>
                )}
              </>
            )}
            {row.enrolled && canEdit && (
              <Button
                type="button"
                kind="secondary"
                className="whitespace-nowrap"
                onClick={() =>
                  onEdit({
                    id: row.assetId,
                    deviceId: row.deviceId,
                    departmentId: row.departmentId,
                    locationId: row.locationId,
                    assetCode: row.assetCode,
                    assetName: row.assetName,
                    assetType: row.assetType,
                    lifecycleStatus: row.lifecycleStatus,
                    isPrimary: row.isPrimary,
                    observedItemKey: row.observedItemKey,
                    brand: row.brand,
                    model: row.model,
                    serialNo: row.serialNo,
                    specification: row.specification,
                    custodian: row.custodian,
                    supplier: row.supplier,
                    purchasePrice: row.purchasePrice,
                    purchaseDate: row.purchaseDate,
                    warrantyExpireAt: row.warrantyExpireAt,
                    remark: row.remark,
                  })
                }
              >
                <Icon name="edit" size={13} />
                <span>编辑</span>
              </Button>
            )}
            {hasDevice && canCollect && (
              <Button
                type="button"
                kind="quiet"
                disabled={collectMutation.isPending}
                onClick={() => collectMutation.mutate()}
                className="whitespace-nowrap"
              >
                <Icon name="refresh" size={13} />
                <span>{collectMutation.isPending ? '采集中…' : '采集'}</span>
              </Button>
            )}
          </div>
        )
      }
    >
      {row && (
        <Tabs value={tab} onValueChange={(v) => setTab(v as AssetDrawerTab)} variant="underline">
          <TabsList>
            <TabsTrigger value="profile">档案与维保</TabsTrigger>
            {hasDevice && canInv && <TabsTrigger value="hardware">硬件配置</TabsTrigger>}
            {hasDevice && canInv && (
              <TabsTrigger value="peripherals">
                <span>关联外设</span>
                {peripheralItems.length > 0 && (
                  <Badge pill tone="info">
                    {peripheralItems.length}
                  </Badge>
                )}
              </TabsTrigger>
            )}
            {hasDevice && canInv && (
              <TabsTrigger value="changes">
                <span>变更时间线</span>
                {unackedTotal > 0 && (
                  <Badge pill tone="warning">
                    {unackedTotal}
                  </Badge>
                )}
              </TabsTrigger>
            )}
          </TabsList>

          {/* Tab 1: Asset Profile & Warranty */}
          <TabsContent value="profile" className="mt-4 space-y-4">
            {!row.enrolled && hasDevice && (
              <AlertBanner tone="warning" icon={<Icon name="info" size={14} />}>
                该终端已通过客户端自动纳管，但尚未正式入账。点击右上角「一键建档」立即自动编号入账，或点击「建档并编辑」补充责任人、采购与维保信息。
              </AlertBanner>
            )}

            <Card className="p-4">
              <div className="mb-3 flex items-center justify-between">
                <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  基础台账信息
                </h4>
                {hasDevice && canDeviceDetail() && (
                  <Link
                    to={`/devices/${row.deviceId}`}
                    className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
                    onClick={onClose}
                  >
                    <span>进入终端控制台</span>
                    <Icon name="right" size={12} />
                  </Link>
                )}
              </div>
              <DescriptionGrid>
                <DescriptionItem label="资产编号" value={<code>{row.assetCode || '未编号'}</code>} />
                <DescriptionItem
                  label="资产分类"
                  value={ASSET_TYPE_LABELS[row.assetType] ?? (row.assetType || '—')}
                />
                <DescriptionItem
                  label="生命周期状态"
                  value={
                    row.enrolled ? (
                      <Badge pill tone={lifecycleMeta.tone}>
                        {lifecycleMeta.label}
                      </Badge>
                    ) : (
                      <Badge pill tone="neutral">
                        未建档
                      </Badge>
                    )
                  }
                />
                <DescriptionItem label="责任人 / 使用人" value={row.custodian || '未指定'} />
                <DescriptionItem
                  label="所属位置"
                  value={row.locationPath || row.locationName || '未分配'}
                />
                <DescriptionItem
                  label="关联终端"
                  value={
                    hasDevice ? `${row.deviceName || `#${row.deviceId}`} (${row.ip || '无 IP'})` : '独立资产'
                  }
                />
                <DescriptionItem
                  label="品牌 / 型号"
                  value={[row.brand, row.model].filter(Boolean).join(' ') || '—'}
                />
                <DescriptionItem
                  label="序列号 (SN)"
                  value={<code className="text-[11px]">{row.serialNo || '—'}</code>}
                />
              </DescriptionGrid>
              {(row.specification || row.cpu || row.memory || row.disk) && (
                <div className="mt-3 rounded-md border border-border-seam bg-surface-recessed/50 px-3 py-2 text-xs text-muted-foreground">
                  <span className="font-medium text-foreground">配置摘要：</span>
                  {row.specification ||
                    [
                      row.cpu && `CPU ${row.cpu}`,
                      row.memory && `内存 ${row.memory}`,
                      row.disk && `磁盘 ${row.disk}`,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                </div>
              )}
            </Card>

            <Card className="p-4">
              <h4 className="mb-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                采购与维保信息
              </h4>
              <DescriptionGrid>
                <DescriptionItem label="供应商" value={row.supplier || '—'} />
                <DescriptionItem
                  label="购置金额"
                  value={
                    row.purchasePrice > 0
                      ? `¥ ${row.purchasePrice.toLocaleString('zh-CN', { minimumFractionDigits: 2 })}`
                      : '—'
                  }
                />
                <DescriptionItem label="购置日期" value={row.purchaseDate?.slice(0, 10) || '—'} />
                <DescriptionItem
                  label="维保到期"
                  value={
                    row.warrantyExpireAt ? (
                      <Badge
                        pill
                        tone={
                          wState === 'expired'
                            ? 'destructive'
                            : wState === 'expiring'
                              ? 'warning'
                              : 'positive'
                        }
                      >
                        {row.warrantyExpireAt.slice(0, 10)}
                        {wState === 'expired'
                          ? ' (已过保)'
                          : wState === 'expiring'
                            ? ' (30天内到期)'
                            : ' (在保)'}
                      </Badge>
                    ) : (
                      '—'
                    )
                  }
                />
                <DescriptionItem
                  label="数据来源"
                  value={
                    row.source === 'discovered'
                      ? '终端自动建档'
                      : row.source === 'discovered_peripheral'
                        ? '外设自动入账'
                        : '手工登记'
                  }
                />
                <DescriptionItem label="备注" value={row.remark || '—'} />
              </DescriptionGrid>
            </Card>
          </TabsContent>

          {/* Tab 2: Hardware Configuration */}
          {hasDevice && canInv && (
            <TabsContent value="hardware" className="mt-4 space-y-3">
              {invQ.isPending ? (
                <PendingRows label="正在读取终端硬件快照" />
              ) : invQ.isError ? (
                <Feedback title="无法加载硬件配置" retry={() => void invQ.refetch()}>
                  {invQ.error.message}
                </Feedback>
              ) : !latest ? (
                <AlertBanner tone="info" icon={<Icon name="info" size={14} />}>
                  该终端尚未上报硬件快照，可点击右上角「采集」立即触发一次全量盘点。
                </AlertBanner>
              ) : (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border-seam bg-surface-recessed/50 px-3 py-2 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge
                        pill
                        tone={
                          latest.completeness === 'complete'
                            ? 'positive'
                            : latest.completeness === 'failed'
                              ? 'destructive'
                              : 'warning'
                        }
                      >
                        {latest.completeness === 'complete'
                          ? '完整观测'
                          : latest.completeness === 'failed'
                            ? '采集失败'
                            : '部分观测'}
                      </Badge>
                      <span className="text-muted-foreground">
                        快照 {latest.snapshotId.slice(0, 12)}
                      </span>
                      <span className="text-muted-foreground tabular-nums">
                        · {timeLabel(latest.collectedAt)}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
                        <Checkbox checked={showVirtual} onCheckedChange={setShowVirtual} />
                        <span>含虚拟网卡</span>
                      </label>
                      {canDiff && onOpenDiff && (
                        <Button
                          type="button"
                          kind="quiet"
                          onClick={() => onOpenDiff(deviceId, row.deviceName || row.assetName)}
                        >
                          快照对比
                        </Button>
                      )}
                    </div>
                  </div>

                  {/* System / Motherboard / CPU */}
                  <Card className="p-3.5">
                    <DescriptionGrid>
                      <DescriptionItem
                        label="操作系统"
                        value={osItem?.specSummary || row.osName || '—'}
                      />
                      <DescriptionItem
                        label="架构"
                        value={
                          row.architecture ||
                          strVal(parseAttrs(osItem?.attributesJson), 'architecture') ||
                          '—'
                        }
                      />
                      <DescriptionItem
                        label="主板 / BIOS"
                        value={mbItem?.specSummary || mbItem?.displayName || '—'}
                      />
                      <DescriptionItem
                        label="主板序列号"
                        value={
                          <code className="text-[11px]">
                            {strVal(parseAttrs(mbItem?.attributesJson), 'boardSerial') || '—'}
                          </code>
                        }
                      />
                      <DescriptionItem
                        label="处理器"
                        value={cpuItem?.specSummary || cpuItem?.displayName || '—'}
                      />
                      <DescriptionItem
                        label="内存总量"
                        value={memPhysItem?.specSummary || memOsItem?.specSummary || '—'}
                      />
                    </DescriptionGrid>
                  </Card>

                  {/* Memory DIMMs */}
                  {memModules.length > 0 && (
                    <Card className="overflow-hidden">
                      <CardHeader className="border-b border-border-seam py-2.5">
                        <CardTitle className="text-xs">内存插槽明细 ({memModules.length})</CardTitle>
                      </CardHeader>
                      <div className="divide-y divide-border-seam text-xs">
                        {memModules.map((m, idx) => (
                          <div
                            key={idx}
                            className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2"
                          >
                            <span className="font-medium text-foreground">
                              {strVal(m, 'slot') || `DIMM #${idx + 1}`} ·{' '}
                              {formatCapacityBytes(numVal(m, 'sizeBytes'))}
                            </span>
                            <span className="text-muted-foreground">
                              {[
                                strVal(m, 'memoryType'),
                                numVal(m, 'speedMhz') ? `${numVal(m, 'speedMhz')} MHz` : '',
                                strVal(m, 'manufacturer'),
                                strVal(m, 'serialNo'),
                              ]
                                .filter(Boolean)
                                .join(' · ') || '—'}
                            </span>
                          </div>
                        ))}
                      </div>
                    </Card>
                  )}

                  {/* GPUs */}
                  {gpus.length > 0 && (
                    <Card className="overflow-hidden">
                      <CardHeader className="border-b border-border-seam py-2.5">
                        <CardTitle className="text-xs">显卡 ({gpus.length})</CardTitle>
                      </CardHeader>
                      <div className="divide-y divide-border-seam text-xs">
                        {gpus.map((g) => (
                          <div
                            key={g.itemKey}
                            className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2"
                          >
                            <span className="font-medium text-foreground">{g.displayName}</span>
                            <span className="text-muted-foreground">{g.specSummary || '—'}</span>
                          </div>
                        ))}
                      </div>
                    </Card>
                  )}

                  {/* Physical Disks */}
                  {disks.length > 0 && (
                    <Card className="overflow-hidden">
                      <CardHeader className="border-b border-border-seam py-2.5">
                        <CardTitle className="text-xs">物理磁盘 ({disks.length})</CardTitle>
                      </CardHeader>
                      <div className="divide-y divide-border-seam text-xs">
                        {disks.map((d) => {
                          const attrs = parseAttrs(d.attributesJson);
                          const sn = strVal(attrs, 'serialNo');
                          return (
                            <div
                              key={d.itemKey}
                              className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2"
                            >
                              <div>
                                <div className="font-medium text-foreground">{d.displayName}</div>
                                <div className="text-[11px] text-muted-foreground">
                                  {d.specSummary}
                                </div>
                              </div>
                              {sn && (
                                <code className="text-[11px] text-muted-foreground">SN: {sn}</code>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </Card>
                  )}

                  {/* NICs */}
                  {nics.length > 0 && (
                    <Card className="overflow-hidden">
                      <CardHeader className="border-b border-border-seam py-2.5">
                        <CardTitle className="text-xs">网络适配器 ({nics.length})</CardTitle>
                      </CardHeader>
                      <div className="divide-y divide-border-seam text-xs">
                        {nics.map((n) => {
                          const attrs = parseAttrs(n.attributesJson);
                          const ips = strList(attrs, 'ipv4Addrs');
                          const mac = strVal(attrs, 'macAddress');
                          return (
                            <div
                              key={n.itemKey}
                              className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2"
                            >
                              <div>
                                <div className="font-medium text-foreground">{n.displayName}</div>
                                <div className="text-[11px] text-muted-foreground">
                                  {[mac, ips.join(', ')].filter(Boolean).join(' · ') ||
                                    n.specSummary}
                                </div>
                              </div>
                              <Badge pill tone={boolVal(attrs, 'linkUp') ? 'positive' : 'neutral'}>
                                {boolVal(attrs, 'linkUp') ? '已连接' : '未连接'}
                              </Badge>
                            </div>
                          );
                        })}
                      </div>
                    </Card>
                  )}
                </>
              )}
            </TabsContent>
          )}

          {/* Tab 3: Attached Peripherals & Reconciliation */}
          {hasDevice && canInv && (
            <TabsContent value="peripherals" className="mt-4 space-y-3">
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span>
                  自动发现的外设（U 盘 / 打印机 / 光驱 / 显示器 / USB）可直接一键转入资产台账。
                </span>
                <label className="inline-flex cursor-pointer items-center gap-1.5">
                  <Checkbox checked={showVirtual} onCheckedChange={setShowVirtual} />
                  <span>含虚拟打印机</span>
                </label>
              </div>

              {invQ.isPending ? (
                <PendingRows label="正在加载外设清单" />
              ) : peripheralItems.length === 0 ? (
                <AlertBanner tone="info" icon={<Icon name="info" size={14} />}>
                  当前快照未检测到可识别的物理外设。
                </AlertBanner>
              ) : (
                <Card className="divide-y divide-border-seam overflow-hidden">
                  {peripheralItems.map((it) => {
                    const attrs = parseAttrs(it.attributesJson);
                    const sub = strVal(attrs, 'subCategory');
                    const sn = strVal(attrs, 'serialNo');
                    const catLabel =
                      it.category === 'usb_device' && sub
                        ? USB_SUBCATEGORY_LABELS[sub] ?? INVENTORY_CATEGORY_LABELS[it.category]
                        : INVENTORY_CATEGORY_LABELS[it.category] ?? it.category;
                    const linked = linkedItemKeys.get(it.itemKey);
                    return (
                      <div
                        key={it.itemKey}
                        className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge
                              pill
                              tone={
                                it.category === 'usb_storage'
                                  ? 'warning'
                                  : it.category === 'printer' || it.category === 'optical_drive'
                                    ? 'info'
                                    : 'neutral'
                              }
                            >
                              {catLabel}
                            </Badge>
                            <span className="truncate font-medium text-foreground">
                              {it.displayName}
                            </span>
                          </div>
                          <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
                            {[it.specSummary, sn && `SN: ${sn}`].filter(Boolean).join(' · ') ||
                              it.itemKey}
                          </div>
                        </div>
                        <div className="shrink-0">
                          {linked ? (
                            <button
                              type="button"
                              onClick={() => canEdit && onEdit(linked)}
                              className={cn(canEdit && 'cursor-pointer hover:opacity-80')}
                            >
                              <Badge pill tone="positive">
                                已入账 {linked.assetCode ? `· ${linked.assetCode}` : ''}
                              </Badge>
                            </button>
                          ) : canEnrollItem ? (
                            <Button
                              type="button"
                              kind="secondary"
                              disabled={enrollItemMutation.isPending}
                              onClick={() => enrollItemMutation.mutate(it)}
                              className="whitespace-nowrap"
                            >
                              <Icon name="plus" size={12} />
                              <span>转入台账</span>
                            </Button>
                          ) : (
                            <span className="text-[11px] text-muted-foreground">未入账</span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </Card>
              )}

              {attachedAssets.length > 0 && (
                <Card className="overflow-hidden">
                  <CardHeader className="border-b border-border-seam py-2.5">
                    <CardTitle className="text-xs">
                      已挂接的附属资产台账 ({attachedAssets.length})
                    </CardTitle>
                  </CardHeader>
                  <div className="divide-y divide-border-seam text-xs">
                    {attachedAssets.map((a) => (
                      <div
                        key={a.id}
                        className="flex items-center justify-between gap-2 px-3.5 py-2"
                      >
                        <div className="min-w-0">
                          <div className="font-medium text-foreground">
                            {a.assetName}{' '}
                            {a.assetCode && (
                              <code className="ml-1 text-[11px] text-muted-foreground">
                                {a.assetCode}
                              </code>
                            )}
                          </div>
                          <div className="text-[11px] text-muted-foreground">
                            {[
                              ASSET_TYPE_LABELS[a.assetType] ?? a.assetType,
                              a.brand,
                              a.model,
                              a.custodian && `责任人 ${a.custodian}`,
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </div>
                        </div>
                        {canEdit && (
                          <Button
                            type="button"
                            kind="quiet"
                            className="whitespace-nowrap"
                            onClick={() => onEdit(a)}
                          >
                            编辑
                          </Button>
                        )}
                      </div>
                    ))}
                  </div>
                </Card>
              )}
            </TabsContent>
          )}

          {/* Tab 4: Change History Timeline */}
          {hasDevice && canInv && (
            <TabsContent value="changes" className="mt-4 space-y-3">
              {(canDiff && onOpenDiff) || (canAck && unackedSnapshotIds.length > 0) ? (
                <div className="flex flex-wrap items-center justify-end gap-2">
                  {canAck && unackedSnapshotIds.length > 0 && (
                    <Button
                      type="button"
                      kind="primary"
                      disabled={ackBatchMutation.isPending}
                      onClick={() => ackBatchMutation.mutate(unackedSnapshotIds)}
                      className="whitespace-nowrap"
                    >
                      <Icon name="check" size={13} />
                      <span>全部核查确认 ({unackedTotal})</span>
                    </Button>
                  )}
                  {canDiff && onOpenDiff && (
                    <Button
                      type="button"
                      kind="secondary"
                      className="whitespace-nowrap"
                      onClick={() => onOpenDiff(deviceId, row.deviceName || row.assetName)}
                    >
                      双快照硬件对比
                    </Button>
                  )}
                </div>
              ) : null}
              {invQ.isPending ? (
                <PendingRows label="正在加载变更时间线" />
              ) : changeBatches.length === 0 ? (
                <AlertBanner tone="info" icon={<Icon name="check" size={14} />}>
                  该终端暂无硬件或外设变更记录。
                </AlertBanner>
              ) : (
                <div className="space-y-3">
                  {changeBatches.map((batch) => {
                    const unacked =
                      batch.unackedCount ??
                      batch.events.filter((e) => e.ackStatus !== 'acked').length;
                    return (
                      <Card key={batch.snapshotId} className="overflow-hidden p-3.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <Badge pill tone={unacked > 0 ? 'warning' : 'positive'}>
                              {unacked > 0 ? `待核查 ${unacked}` : '已核查'}
                            </Badge>
                            <code className="text-[11px] text-muted-foreground">
                              {batch.snapshotId.slice(0, 14)}
                            </code>
                            <span className="text-muted-foreground tabular-nums">
                              {timeLabel(batch.collectedAt)}
                            </span>
                          </div>
                          {canAck && unacked > 0 && (
                            <Button
                              type="button"
                              kind="secondary"
                              disabled={ackBatchMutation.isPending}
                              onClick={() => ackBatchMutation.mutate([batch.snapshotId])}
                              className="whitespace-nowrap"
                            >
                              <Icon name="check" size={12} />
                              <span>确认核查</span>
                            </Button>
                          )}
                        </div>
                        {batch.changeSummary && (
                          <p className="mt-1.5 text-xs text-foreground">{batch.changeSummary}</p>
                        )}
                        <ul className="mt-2 space-y-1.5">
                          {batch.events.map((ev) => (
                            <li
                              key={ev.id || `${ev.snapshotId}-${ev.itemKey}-${ev.changeType}`}
                              className="flex flex-wrap items-center gap-1.5 rounded border border-border-seam bg-surface-recessed/40 px-2.5 py-1.5 text-xs"
                            >
                              <Badge
                                pill
                                tone={
                                  ev.changeType === 'added'
                                    ? 'positive'
                                    : ev.changeType === 'removed'
                                      ? 'destructive'
                                      : 'warning'
                                }
                              >
                                {ev.changeType === 'added'
                                  ? '新增'
                                  : ev.changeType === 'removed'
                                    ? '移除'
                                    : '变更'}
                              </Badge>
                              <span className="text-muted-foreground">
                                {INVENTORY_CATEGORY_LABELS[ev.category] ?? ev.category}
                              </span>
                              <span className="font-medium text-foreground">
                                {ev.fieldLabel || ev.itemKey}
                              </span>
                              <span className="inline-flex items-center gap-1 font-mono text-[11px]">
                                <span className="text-destructive-text line-through">
                                  {ev.beforeValue ||
                                    (ev.beforeState === 'none' ? '无' : '未采集')}
                                </span>
                                <span>→</span>
                                <span className="font-medium text-success-foreground">
                                  {ev.afterValue || (ev.afterState === 'removed' ? '已移除' : '—')}
                                </span>
                              </span>
                            </li>
                          ))}
                        </ul>
                      </Card>
                    );
                  })}
                </div>
              )}
            </TabsContent>
          )}
        </Tabs>
      )}
    </Drawer>
  );
}
