import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { RowSelectionState } from '@tanstack/react-table';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ApiError } from '../../api/client';
import {
  LIFECYCLE_STATUS_META,
  LIFECYCLE_STATUS_OPTIONS,
  MANUAL_ASSET_TYPES,
  batchUpdateAssets,
  deleteManualAsset,
  enrollDevicesToAssets,
  getHardwareSummary,
  listUnifiedAssets,
  triggerInventoryCollect,
  warrantyState,
  type AssetLifecycleStatus,
  type InventoryManualAsset,
  type UnifiedAssetRow,
} from '../../api/inventory';
import { getLocationOptions } from '../../api/operations';
import { OsIcon } from '../../components/bb/os-icon';
import {
  Badge,
  Button,
  Icon,
  Input,
  MenuContent,
  MenuItem,
  MenuLabel,
  MenuRoot,
  MenuSeparator,
  MenuTrigger,
  SegmentedControl,
  appToast,
  cn,
  type IconName,
} from '../../components/ui';
import {
  ConfirmDialog,
  DataTable,
  DeviceScopeTreePanel as DeviceScopeSidebar,
  FilterBar,
  FilterDropdown,
  FloatingBatchBar,
  FormField,
  PageContent,
  PageHeader,
  PageShell,
  SearchField,
  SingleSelect,
  type DataTableColumn,
} from '../../components/patterns';
import { useAccess } from '../../state/access';
import { useSession } from '../../state/session';
import { Failed, Unavailable } from '../../components/patterns/QueryFeedback';
import { AdminDialog, FormActions } from '../../components/patterns/FormDialog';
import { useDeviceDepartments } from '../../components/patterns/device-rail';
import { SnapshotDiffDialog } from '../../components/patterns/hardware';
import { AssetDetailDrawer, type AssetDrawerTab } from './AssetDetailDrawer';
import { AssetEditorDialog } from './AssetEditorDialog';
import { AssetExportDialog, type ExportColumnDef } from './AssetExportDialog';
import { AssetStatStrip } from './AssetStatStrip';

type RecordKindTab = 'all' | 'device' | 'unenrolled' | 'standalone';

const ASSET_TYPE_LABELS: Record<string, string> = Object.fromEntries(
  MANUAL_ASSET_TYPES.map((t) => [t.value, t.label]),
);

function standaloneAssetIcon(r: UnifiedAssetRow): IconName {
  const t = (r.assetType || '').toLowerCase();
  const n = (r.assetName || '').toLowerCase();
  if (t.includes('monitor') || n.includes('显示器')) return 'monitor';
  if (t.includes('optical') || t.includes('cd') || t.includes('dvd') || n.includes('光驱')) return 'cd';
  if (t.includes('printer') || n.includes('打印')) return 'printer';
  if (n.includes('mouse') || n.includes('鼠标')) return 'mouse';
  if (t.includes('keyboard') || t.includes('hid') || n.includes('keyboard') || n.includes('键鼠') || n.includes('键盘')) {
    return 'keyboard';
  }
  if (t.includes('usb') || n.includes('u盘') || n.includes('usb')) return 'usb';
  if (t.includes('disk') || t.includes('storage')) return 'disk';
  if (t === 'workstation' || t === 'desktop' || t === 'laptop') return 'device';
  return 'server';
}

const WARRANTY_FILTER_OPTIONS = [
  { value: 'all', label: '全部维保' },
  { value: 'warning', label: '过保 / 30天临期' },
  { value: 'valid', label: '在保' },
  { value: 'expiring_30d', label: '30天内到期' },
  { value: 'expired', label: '已过保' },
];

function rowToEditableAsset(r: UnifiedAssetRow): Partial<InventoryManualAsset> {
  return {
    id: r.assetId,
    deviceId: r.deviceId,
    departmentId: r.departmentId,
    locationId: r.locationId,
    assetCode: r.assetCode,
    assetName: r.assetName,
    assetType: r.assetType,
    lifecycleStatus: r.lifecycleStatus,
    isPrimary: r.isPrimary,
    observedItemKey: r.observedItemKey,
    brand: r.brand,
    model: r.model,
    serialNo: r.serialNo,
    specification: r.specification,
    custodian: r.custodian,
    supplier: r.supplier,
    purchasePrice: r.purchasePrice,
    purchaseDate: r.purchaseDate,
    warrantyExpireAt: r.warrantyExpireAt,
    remark: r.remark,
  };
}

export function AssetLedgerPage() {
  const { session, invalidate } = useSession();
  const { can, canDeviceDetail } = useAccess();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();

  const initialKind = (): RecordKindTab => {
    const k = params.get('kind');
    if (k === 'device' || k === 'unenrolled' || k === 'standalone') return k;
    return 'all';
  };

  const [recordKind, setRecordKind] = useState<RecordKindTab>(initialKind);
  const [lifecycleStatus, setLifecycleStatus] = useState(() => params.get('lifecycle') || 'all');
  const [warrantyStatus, setWarrantyStatus] = useState(() => params.get('warranty') || 'all');

  useEffect(() => {
    const k = params.get('kind');
    const nextKind: RecordKindTab = k === 'device' || k === 'unenrolled' || k === 'standalone' ? k : 'all';
    setRecordKind(nextKind);
    setLifecycleStatus(params.get('lifecycle') || 'all');
    setWarrantyStatus(params.get('warranty') || 'all');
    setPage(1);
  }, [params]);
  const [searchInput, setSearchInput] = useState('');
  const [keyword, setKeyword] = useState('');
  const [locationId, setLocationId] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [treeOpen, setTreeOpen] = useState(true);
  const [page, setPage] = useState(1);
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({});

  const [drawerState, setDrawerState] = useState<{
    row: UnifiedAssetRow;
    tab: AssetDrawerTab;
  } | null>(null);
  const [editing, setEditing] = useState<Partial<InventoryManualAsset> | null>(null);
  const [deleting, setDeleting] = useState<UnifiedAssetRow | null>(null);
  const [batchModalOpen, setBatchModalOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [diffTarget, setDiffTarget] = useState<{ deviceId: number; deviceName: string } | null>(
    null,
  );

  const allowed =
    can('/opsAsset/unified') || can('/opsAsset/list') || can('/opsHardware/overview');
  const canSummary = can('/opsHardware/summary') || can('/opsAsset/summary');
  const canEdit = can('/opsAsset/edit', 'POST');
  const canDelete = can('/opsAsset/delete', 'POST');
  const canEnroll = can('/opsAsset/enrollDevices', 'POST');
  const canBatchUpdate = can('/opsAsset/batchUpdate', 'POST');
  const canCollect = can('/opsAsset/collect', 'POST');
  const canFilterLocation = can('/opsLocation/option');

  const effectiveLocationId = canFilterLocation && locationId ? Number(locationId) : 0;
  const effectiveDepartmentId = can('/dept/option') && departmentId ? Number(departmentId) : 0;

  const listQ = useQuery({
    queryKey: [
      'unified-assets',
      session?.id,
      recordKind,
      lifecycleStatus,
      warrantyStatus,
      keyword,
      effectiveLocationId,
      effectiveDepartmentId,
      page,
    ],
    enabled: Boolean(session && allowed),
    queryFn: ({ signal }) =>
      listUnifiedAssets(
        session!.token,
        {
          recordKind,
          lifecycleStatus,
          warrantyStatus,
          keyword,
          locationId: effectiveLocationId,
          departmentId: effectiveDepartmentId,
          page,
          pageSize: 20,
        },
        signal,
      ),
  });

  const summaryQ = useQuery({
    queryKey: ['asset-summary', session?.id, keyword, effectiveLocationId, effectiveDepartmentId],
    enabled: Boolean(session && allowed && canSummary),
    queryFn: ({ signal }) =>
      getHardwareSummary(
        session!.token,
        { locationId: effectiveLocationId, departmentId: effectiveDepartmentId, keyword },
        signal,
      ),
  });

  const locations = useQuery({
    queryKey: ['ops-location-options', session?.id],
    enabled: Boolean(session && allowed && canFilterLocation),
    queryFn: ({ signal }) => getLocationOptions(session!.token, signal),
    staleTime: 90_000,
  });

  const departments = useDeviceDepartments(allowed);

  useEffect(() => {
    if (listQ.error instanceof ApiError && listQ.error.code === 401) invalidate();
  }, [listQ.error, invalidate]);

  const rows = listQ.data?.list ?? [];

  // Keep open drawer synchronized with refreshed table data.
  const activeDrawerRow = useMemo(() => {
    if (!drawerState) return null;
    return rows.find((r) => r.rowKey === drawerState.row.rowKey) ?? drawerState.row;
  }, [drawerState, rows]);

  function openDrawer(row: UnifiedAssetRow, tab: AssetDrawerTab = 'profile') {
    setDrawerState({ row, tab });
  }

  function invalidateAll() {
    for (const k of [
      'unified-assets',
      'asset-summary',
      'hardware-summary',
      'hardware-items',
      'device-observed-inventory',
    ]) {
      void queryClient.invalidateQueries({ queryKey: [k] });
    }
  }

  const enrollMutation = useMutation({
    mutationFn: async ({
      deviceIds,
      openEditorRow,
    }: {
      deviceIds: number[];
      openEditorRow?: UnifiedAssetRow;
    }) => {
      const res = await enrollDevicesToAssets(session!.token, { deviceIds });
      return { res, openEditorRow };
    },
    onSuccess: ({ res, openEditorRow }) => {
      setRowSelection({});
      const created = res.items?.[0];
      if (res.created > 0) {
        appToast.success(
          `已完成 ${res.created} 台终端建档${created?.assetCode ? `（${created.assetCode}）` : ''}${res.skipped > 0 ? `，跳过 ${res.skipped} 台已建档` : ''}`,
        );
      } else {
        appToast.message('所选终端均已建档');
      }
      invalidateAll();
      if (openEditorRow && created) {
        setEditing({
          ...rowToEditableAsset(openEditorRow),
          id: created.assetId,
          assetCode: created.assetCode,
          assetName: created.deviceName || openEditorRow.assetName,
          lifecycleStatus: 'in_use',
          isPrimary: true,
        });
      }
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '建档失败'),
  });

  const quickStatusMutation = useMutation({
    mutationFn: ({ assetId, nextStatus }: { assetId: number; nextStatus: AssetLifecycleStatus }) =>
      batchUpdateAssets(session!.token, { assetIds: [assetId], lifecycleStatus: nextStatus }),
    onSuccess: (_res, { nextStatus }) => {
      const label = LIFECYCLE_STATUS_META[nextStatus]?.label ?? nextStatus;
      appToast.success(`资产状态已切换为「${label}」`);
      invalidateAll();
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '状态切换失败'),
  });

  const collectMutation = useMutation({
    mutationFn: (deviceIds: number[]) => triggerInventoryCollect(session!.token, deviceIds),
    onSuccess: (res) => {
      setRowSelection({});
      if (res.succeeded > 0 && res.failed === 0) {
        appToast.success(`已完成 ${res.succeeded} 台终端的硬件与外设采集`);
      } else if (res.succeeded > 0) {
        appToast.message(`采集完成：成功 ${res.succeeded} 台，离线/失败 ${res.failed} 台`);
      } else {
        appToast.error(res.results?.[0]?.message || '所选终端当前无法采集');
      }
      invalidateAll();
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '触发采集失败'),
  });

  const deleteMutation = useMutation({
    mutationFn: (assetId: number) => deleteManualAsset(session!.token, assetId),
    onSuccess: () => {
      appToast.success('已移除资产台账记录');
      setDeleting(null);
      if (deleting && drawerState?.row.rowKey === deleting.rowKey) setDrawerState(null);
      invalidateAll();
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '删除资产失败'),
  });

  const selectedRows = useMemo(() => {
    const keys = new Set(
      Object.entries(rowSelection)
        .filter(([, v]) => v)
        .map(([k]) => k),
    );
    return rows.filter((r) => keys.has(r.rowKey));
  }, [rowSelection, rows]);

  const selectedUnenrolledDeviceIds = useMemo(
    () =>
      selectedRows
        .filter((r) => r.recordKind === 'device' && !r.enrolled)
        .map((r) => r.deviceId),
    [selectedRows],
  );
  const selectedDeviceIds = useMemo(
    () => selectedRows.filter((r) => r.deviceId > 0).map((r) => r.deviceId),
    [selectedRows],
  );
  const selectedAssetIds = useMemo(
    () => selectedRows.filter((r) => r.assetId > 0).map((r) => r.assetId),
    [selectedRows],
  );

  function switchKind(next: RecordKindTab) {
    setRecordKind(next);
    setPage(1);
    setRowSelection({});
    const nextParams = new URLSearchParams(params);
    if (next === 'all') nextParams.delete('kind');
    else nextParams.set('kind', next);
    setParams(nextParams, { replace: true });
  }

  const columns = useMemo<DataTableColumn<UnifiedAssetRow>[]>(
    () => [
      {
        id: 'assetCode',
        accessorFn: (r) => r.assetCode || (r.enrolled ? '' : '待建档'),
        header: '资产编号',
        size: 112,
        meta: { label: '资产编号', mono: true },
        cell: ({ row }) => {
          const r = row.original;
          if (!r.enrolled) {
            return (
              <button
                type="button"
                onClick={() => openDrawer(r, 'profile')}
                className="inline-flex items-center whitespace-nowrap rounded border border-dashed border-warning/60 bg-warning/10 px-1.5 py-0.5 text-[11px] font-medium text-warning-text hover:bg-warning/20"
              >
                待建档
              </button>
            );
          }
          return (
            <button
              type="button"
              onClick={() => openDrawer(r, 'profile')}
              className="whitespace-nowrap font-mono text-xs font-medium text-foreground hover:text-primary hover:underline"
            >
              {r.assetCode || '—'}
            </button>
          );
        },
      },
      {
        id: 'assetName',
        accessorFn: (r) => r.assetName,
        header: '资产名称',
        size: 225,
        enableHiding: false,
        meta: { label: '资产名称', cellClassName: 'font-medium text-foreground' },
        cell: ({ row }) => {
          const r = row.original;
          return (
            <button
              type="button"
              onClick={() => openDrawer(r, 'profile')}
              className="group flex w-full min-w-0 items-center gap-2 text-left"
            >
              {r.recordKind === 'device' ? (
                <>
                  <span
                    aria-label={r.online ? '在线' : '离线'}
                    className={cn(
                      'size-2 shrink-0 rounded-full',
                      r.online ? 'bg-success' : 'bg-muted-foreground/40',
                    )}
                  />
                  <OsIcon osName={r.osName} className="size-4 shrink-0" />
                </>
              ) : (
                <Icon
                  name={standaloneAssetIcon(r)}
                  size={15}
                  className="shrink-0 text-muted-foreground"
                />
              )}
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium text-foreground group-hover:text-primary group-hover:underline">
                  {r.assetName}
                </div>
                <div className="flex items-center gap-1.5 truncate text-[11px] text-muted-foreground">
                  {r.recordKind === 'device' ? (
                    <>
                      <span className="font-mono">{r.ip || r.hostname || `#${r.deviceId}`}</span>
                      {r.architecture && <span>· {r.architecture}</span>}
                    </>
                  ) : (
                    <>
                      <span>{ASSET_TYPE_LABELS[r.assetType] ?? (r.assetType || '独立资产')}</span>
                      {r.deviceName && <span>· 挂接 {r.deviceName}</span>}
                    </>
                  )}
                </div>
              </div>
            </button>
          );
        },
      },
      {
        id: 'lifecycle',
        accessorFn: (r) =>
          !r.enrolled ? '未建档' : (LIFECYCLE_STATUS_META[r.lifecycleStatus]?.label ?? '在用'),
        header: '状态',
        size: 96,
        meta: { label: '生命周期状态' },
        cell: ({ row }) => {
          const r = row.original;
          if (!r.enrolled) {
            return (
              <span className="inline-flex items-center whitespace-nowrap rounded-full border border-border-seam bg-surface-recessed px-2 py-0.5 text-[11px] text-muted-foreground">
                未建档
              </span>
            );
          }
          const meta = LIFECYCLE_STATUS_META[r.lifecycleStatus] ?? {
            label: '在用',
            tone: 'positive' as const,
          };
          if (canBatchUpdate && r.assetId > 0) {
            return (
              <MenuRoot>
                <MenuTrigger asChild>
                  <button
                    type="button"
                    aria-label={`切换状态 ${r.assetName}`}
                    title="点击快速切换生命周期状态"
                    className="inline-flex items-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <Badge pill tone={meta.tone} className="whitespace-nowrap hover:opacity-85">
                      {meta.label} ▾
                    </Badge>
                  </button>
                </MenuTrigger>
                <MenuContent align="start">
                  <MenuLabel>快捷切换状态</MenuLabel>
                  {LIFECYCLE_STATUS_OPTIONS.map((opt) => (
                    <MenuItem
                      key={opt.value}
                      disabled={opt.value === r.lifecycleStatus || quickStatusMutation.isPending}
                      onSelect={() =>
                        quickStatusMutation.mutate({ assetId: r.assetId, nextStatus: opt.value })
                      }
                    >
                      <span>{opt.label}</span>
                      {opt.value === r.lifecycleStatus && (
                        <Icon name="check" size={13} className="ml-auto text-primary" />
                      )}
                    </MenuItem>
                  ))}
                </MenuContent>
              </MenuRoot>
            );
          }
          return (
            <Badge pill tone={meta.tone} className="whitespace-nowrap">
              {meta.label}
            </Badge>
          );
        },
      },
      {
        id: 'specs',
        accessorFn: (r) =>
          [r.cpu, r.memory, r.disk, r.brand, r.model, r.specification].filter(Boolean).join(' / '),
        header: '核心配置 / 规格',
        size: 270,
        meta: { label: '核心配置 / 规格' },
        cell: ({ row }) => {
          const r = row.original;
          const primaryLine =
            r.recordKind === 'device'
              ? [r.cpu, r.memory, r.disk].filter(Boolean).join(' · ') ||
                r.specification ||
                '未采集硬件配置'
              : [r.brand, r.model].filter(Boolean).join(' ') || r.specification || '—';
          return (
            <div className="min-w-0 space-y-1">
              <div className="truncate text-xs text-foreground" title={primaryLine}>
                {primaryLine}
              </div>
              <div className="flex flex-wrap items-center gap-1">
                {r.peripheralCount > 0 && (
                  <button
                    type="button"
                    title="点击查看关联外设并支持转入台账"
                    onClick={() => openDrawer(r, 'peripherals')}
                    className="rounded-full transition-opacity hover:opacity-80"
                  >
                    <Badge pill tone="info">
                      {r.peripheralsSummary || `外设 ${r.peripheralCount}`}
                    </Badge>
                  </button>
                )}
                {r.unackedChangeCount > 0 && (
                  <button
                    type="button"
                    title="点击查看硬件变更时间线并核查"
                    onClick={() => openDrawer(r, 'changes')}
                    className="rounded-full transition-opacity hover:opacity-80"
                  >
                    <Badge pill tone="warning">
                      变更待核查 {r.unackedChangeCount}
                    </Badge>
                  </button>
                )}
                {r.serialNo && r.recordKind === 'standalone' && (
                  <code className="text-[11px] text-muted-foreground">SN: {r.serialNo}</code>
                )}
              </div>
            </div>
          );
        },
      },
      {
        id: 'owner',
        accessorFn: (r) =>
          [r.custodian, r.locationPath || r.locationName].filter(Boolean).join(' / '),
        header: '责任人 / 位置',
        size: 165,
        meta: { label: '责任人 / 位置' },
        cell: ({ row }) => {
          const r = row.original;
          return (
            <div className="min-w-0 text-xs">
              <div className="truncate text-foreground">{r.custodian || '未指定责任人'}</div>
              <div className="truncate text-[11px] text-muted-foreground">
                {r.locationPath || r.locationName || '未分配位置'}
              </div>
            </div>
          );
        },
      },
      {
        id: 'warranty',
        accessorFn: (r) => r.warrantyExpireAt || '',
        header: '维保到期',
        size: 128,
        meta: { label: '维保到期', tabular: true },
        cell: ({ row }) => {
          const exp = row.original.warrantyExpireAt?.slice(0, 10) || '';
          if (!exp) return <span className="text-xs text-muted-foreground">—</span>;
          const ws = warrantyState(exp);
          return (
            <Badge
              pill
              tone={ws === 'expired' ? 'destructive' : ws === 'expiring' ? 'warning' : 'positive'}
              className="whitespace-nowrap"
            >
              {exp}
              {ws === 'expired' ? ' 过保' : ws === 'expiring' ? ' 临期' : ''}
            </Badge>
          );
        },
      },
      {
        id: 'actions',
        header: '操作',
        size: 146,
        enableSorting: false,
        meta: {
          label: '操作',
          align: 'right' as const,
          pin: 'right' as const,
          excludeFromExport: true,
        },
        cell: ({ row }) => {
          const r = row.original;
          const isDevice = r.deviceId > 0;
          return (
            <div className="flex flex-nowrap items-center justify-end gap-1.5 whitespace-nowrap">
              {!r.enrolled && r.recordKind === 'device' && canEnroll ? (
                <button
                  type="button"
                  aria-label={`一键建档 ${r.assetName}`}
                  disabled={enrollMutation.isPending}
                  onClick={() => enrollMutation.mutate({ deviceIds: [r.deviceId] })}
                  className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-primary/35 bg-primary/10 px-2.5 text-xs font-medium text-primary transition-colors hover:bg-primary/20 disabled:opacity-50"
                >
                  <Icon name="plus" size={12} />
                  <span>建档</span>
                </button>
              ) : (
                <button
                  type="button"
                  aria-label={`查看资产详情 ${r.assetName}`}
                  onClick={() => openDrawer(r, 'profile')}
                  className="inline-flex h-7 shrink-0 items-center whitespace-nowrap rounded-md border border-border-seam bg-card px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-state-hover"
                >
                  详情
                </button>
              )}

              {/* Non-modal so dialogs opened from these items cannot leave the
                  body stuck with pointer-events: none after closing. */}
              <MenuRoot modal={false}>
                <MenuTrigger asChild>
                  <button
                    type="button"
                    aria-label={`更多操作 ${r.assetName}`}
                    className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground"
                  >
                    <Icon name="more" size={15} />
                  </button>
                </MenuTrigger>
                <MenuContent align="end" className="min-w-44">
                  {!r.enrolled && r.recordKind === 'device' && canEnroll && canEdit && (
                    <MenuItem
                      disabled={enrollMutation.isPending}
                      onSelect={() =>
                        enrollMutation.mutate({ deviceIds: [r.deviceId], openEditorRow: r })
                      }
                    >
                      <Icon name="edit" size={13} />
                      <span>建档并补充信息…</span>
                    </MenuItem>
                  )}
                  <MenuItem onSelect={() => openDrawer(r, 'profile')}>
                    <Icon name="eye" size={13} />
                    <span>查看档案与维保</span>
                  </MenuItem>
                  {r.enrolled && canEdit && (
                    <MenuItem onSelect={() => setEditing(rowToEditableAsset(r))}>
                      <Icon name="edit" size={13} />
                      <span>编辑台账信息</span>
                    </MenuItem>
                  )}
                  {isDevice && (
                    <>
                      <MenuSeparator />
                      <MenuItem onSelect={() => openDrawer(r, 'hardware')}>
                        <Icon name="cpu" size={13} />
                        <span>查看硬件配置</span>
                      </MenuItem>
                      <MenuItem onSelect={() => openDrawer(r, 'peripherals')}>
                        <Icon name="server" size={13} />
                        <span>
                          关联外设{r.peripheralCount > 0 ? ` (${r.peripheralCount})` : ''}
                        </span>
                      </MenuItem>
                      <MenuItem onSelect={() => openDrawer(r, 'changes')}>
                        <Icon name="activity" size={13} />
                        <span>
                          变更时间线
                          {r.unackedChangeCount > 0 ? ` (${r.unackedChangeCount} 待核查)` : ''}
                        </span>
                      </MenuItem>
                      {canCollect && (
                        <MenuItem
                          disabled={collectMutation.isPending}
                          onSelect={() => collectMutation.mutate([r.deviceId])}
                        >
                          <Icon name="refresh" size={13} />
                          <span>立即采集硬件</span>
                        </MenuItem>
                      )}
                      {canDeviceDetail() && (
                        <MenuItem onSelect={() => navigate(`/devices/${r.deviceId}`)}>
                          <Icon name="device" size={13} />
                          <span>进入终端控制台</span>
                        </MenuItem>
                      )}
                    </>
                  )}
                  {r.enrolled && canDelete && (
                    <>
                      <MenuSeparator />
                      <MenuItem
                        className="text-destructive-text focus:text-destructive-text"
                        onSelect={() => setDeleting(r)}
                      >
                        <Icon name="delete" size={13} />
                        <span>删除台账记录</span>
                      </MenuItem>
                    </>
                  )}
                </MenuContent>
              </MenuRoot>
            </div>
          );
        },
      },
    ],
    [
      canEnroll,
      canEdit,
      canDelete,
      canCollect,
      canBatchUpdate,
      canDeviceDetail,
      enrollMutation,
      collectMutation,
      quickStatusMutation,
      navigate,
    ],
  );

  const summary = summaryQ.data;
  const enrolledDevCount = summary?.enrolledDeviceCount ?? 0;
  const unenrolledDevCount =
    summary?.unenrolledDeviceCount ?? Math.max(0, (summary?.deviceTotal ?? 0) - enrolledDevCount);
  const standaloneCount = summary?.standaloneAssetCount ?? 0;
  const totalAssetsDisplay = (summary?.deviceTotal ?? 0) + standaloneCount;
  const warrantyWarnCount =
    (summary?.expiredWarrantyCount ?? 0) + (summary?.expiringWarrantyCount ?? 0);

  const showSidebar = canFilterLocation || departments.allowed;

  return (
    <PageShell>
      <PageHeader
        title="资产台账"
        subtitle="一机一档统一管理受管终端与独立资产，支持勾选批量操作、一键建档、快捷切换生命周期与实时硬件核对。"
        actions={
          allowed && (
            <div className="flex flex-wrap items-center gap-2">
              {canEnroll && unenrolledDevCount > 0 && selectedUnenrolledDeviceIds.length === 0 && (
                <Button
                  type="button"
                  kind="secondary"
                  disabled={enrollMutation.isPending}
                  onClick={() => enrollMutation.mutate({ deviceIds: [] })}
                  className="whitespace-nowrap"
                >
                  <Icon name="rows" size={14} />
                  <span>
                    {enrollMutation.isPending
                      ? '建档中…'
                      : `一键建档全部待入账 (${unenrolledDevCount})`}
                  </span>
                </Button>
              )}
              <Button
                type="button"
                kind="secondary"
                className="whitespace-nowrap"
                disabled={rows.length === 0}
                onClick={() => setExportOpen(true)}
              >
                <Icon name="export" size={14} />
                <span>自定义导出</span>
              </Button>
              {canEdit && (
                <Button
                  type="button"
                  kind="primary"
                  className="whitespace-nowrap"
                  onClick={() =>
                    setEditing({
                      id: 0,
                      deviceId: 0,
                      locationId: effectiveLocationId,
                      departmentId: effectiveDepartmentId,
                      assetType: 'printer',
                      lifecycleStatus: 'in_use',
                      assetName: '',
                    })
                  }
                >
                  <Icon name="plus" size={14} />
                  <span>登记独立资产</span>
                </Button>
              )}
            </div>
          )
        }
      />

      <PageContent>
        {!allowed ? (
          <Unavailable />
        ) : (
          <div className="space-y-3">
            {summary && (
              <AssetStatStrip
                items={[
                  {
                    key: 'all',
                    label: '资产总数',
                    value: totalAssetsDisplay,
                    hint: `终端 ${summary.deviceTotal} · 独立 ${standaloneCount}`,
                    icon: 'server',
                    active: recordKind === 'all' && warrantyStatus === 'all',
                    onClick: () => {
                      switchKind('all');
                      setWarrantyStatus('all');
                    },
                  },
                  {
                    key: 'enrolled',
                    label: '已建档终端',
                    value: `${enrolledDevCount} / ${summary.deviceTotal}`,
                    hint: `在线 ${summary.onlineCount} 台`,
                    icon: 'device',
                    tone: 'positive',
                    active: recordKind === 'device' && warrantyStatus === 'all',
                    onClick: () => {
                      setWarrantyStatus('all');
                      switchKind('device');
                    },
                  },
                  {
                    key: 'unenrolled',
                    label: '待建档终端',
                    value: unenrolledDevCount,
                    hint: unenrolledDevCount > 0 ? '点击筛选待入账终端' : '全部已入账',
                    icon: 'alert',
                    tone: unenrolledDevCount > 0 ? 'warning' : 'default',
                    active: recordKind === 'unenrolled' && warrantyStatus === 'all',
                    onClick: () => {
                      setWarrantyStatus('all');
                      switchKind('unenrolled');
                    },
                  },
                  {
                    key: 'standalone',
                    label: '独立与外设台账',
                    value: standaloneCount,
                    hint: `外设转入 ${summary.registeredPeripheralCount ?? 0} 件`,
                    icon: 'cpu',
                    active: recordKind === 'standalone' && warrantyStatus === 'all',
                    onClick: () => {
                      setWarrantyStatus('all');
                      switchKind('standalone');
                    },
                  },
                  {
                    key: 'warranty',
                    label: '维保预警',
                    value: warrantyWarnCount,
                    hint:
                      warrantyWarnCount > 0
                        ? `过保 ${summary.expiredWarrantyCount} · 临期 ${summary.expiringWarrantyCount}`
                        : '全部正常',
                    icon: 'check',
                    tone: warrantyWarnCount > 0 ? 'destructive' : 'positive',
                    active: warrantyStatus === 'warning' && recordKind === 'all',
                    onClick: () => {
                      const next = warrantyStatus === 'warning' && recordKind === 'all' ? 'all' : 'warning';
                      switchKind('all');
                      setWarrantyStatus(next);
                      setPage(1);
                    },
                  },
                ]}
              />
            )}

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
                  onSelectLocation={(id) => {
                    setLocationId(id);
                    setPage(1);
                  }}
                  onSelectDepartment={(id) => {
                    setDepartmentId(id);
                    setPage(1);
                  }}
                />
              )}

              <div className="min-w-0 flex-1 space-y-3">
                {/* Contextual floating batch action bar (reusable FloatingBatchBar) */}
                <FloatingBatchBar
                  count={selectedRows.length}
                  unitLabel="项"
                  detail={`待建档 ${selectedUnenrolledDeviceIds.length} · 已建档 ${selectedAssetIds.length}`}
                  onClear={() => setRowSelection({})}
                >
                  {canEnroll && selectedUnenrolledDeviceIds.length > 0 && (
                    <Button
                      type="button"
                      kind="primary"
                      disabled={enrollMutation.isPending}
                      onClick={() =>
                        enrollMutation.mutate({ deviceIds: selectedUnenrolledDeviceIds })
                      }
                      className="h-7 whitespace-nowrap rounded-full px-3 text-xs"
                    >
                      <Icon name="plus" size={13} />
                      <span>批量建档 ({selectedUnenrolledDeviceIds.length})</span>
                    </Button>
                  )}
                  {canCollect && selectedDeviceIds.length > 0 && (
                    <Button
                      type="button"
                      kind="quiet"
                      disabled={collectMutation.isPending}
                      onClick={() => collectMutation.mutate(selectedDeviceIds)}
                      className="h-7 whitespace-nowrap px-2.5 text-xs"
                    >
                      <Icon name="refresh" size={13} />
                      <span>批量采集 ({selectedDeviceIds.length})</span>
                    </Button>
                  )}
                  {canBatchUpdate && selectedAssetIds.length > 0 && (
                    <Button
                      type="button"
                      kind="quiet"
                      onClick={() => setBatchModalOpen(true)}
                      className="h-7 whitespace-nowrap px-2.5 text-xs"
                    >
                      <Icon name="edit" size={13} />
                      <span>批量改状态 / 责任人 ({selectedAssetIds.length})</span>
                    </Button>
                  )}
                </FloatingBatchBar>

                <DataTable
                  data={rows}
                  columns={columns}
                  getRowId={(r) => r.rowKey}
                  ariaLabel="统一资产台账表格"
                  storageKey="auroraops-unified-asset-ledger"
                  selectable
                  rowSelection={rowSelection}
                  onRowSelectionChange={setRowSelection}
                  enableColumnResizing
                  exportFileName="auroraops-asset-ledger"
                  minWidthClassName="min-w-[920px]"
                  loading={listQ.isPending}
                  refreshing={listQ.isFetching}
                  onRefresh={() => {
                    void listQ.refetch();
                    void summaryQ.refetch();
                  }}
                  error={
                    listQ.error ? (
                      <Failed error={listQ.error} retry={() => void listQ.refetch()} />
                    ) : undefined
                  }
                  empty={{
                    title:
                      recordKind === 'unenrolled' ? '全部受管终端均已完成建档' : '暂无匹配资产记录',
                    description:
                      recordKind === 'unenrolled'
                        ? '您可以切换回「全部」查看完整台账，或点击右上角登记独立资产。'
                        : '调整左侧范围树、状态筛选或关键词，或登记新资产。',
                    filtered: Boolean(
                      keyword ||
                        effectiveLocationId > 0 ||
                        effectiveDepartmentId > 0 ||
                        lifecycleStatus !== 'all' ||
                        warrantyStatus !== 'all' ||
                        recordKind !== 'all',
                    ),
                  }}
                  toolbar={
                    <FilterBar
                      onSubmit={(e: FormEvent) => {
                        e.preventDefault();
                        setPage(1);
                        setKeyword(searchInput.trim());
                      }}
                    >
                      {showSidebar && !treeOpen && (
                        <Button
                          type="button"
                          kind={effectiveLocationId > 0 || effectiveDepartmentId > 0 ? 'secondary' : 'quiet'}
                          size="standard"
                          aria-label="展开位置与部门筛选器"
                          aria-expanded={false}
                          onClick={() => setTreeOpen(true)}
                          className="gap-1.5"
                        >
                          <Icon name="rows" size={13} />
                          <span>范围筛选</span>
                        </Button>
                      )}
                      <SegmentedControl
                        ariaLabel="切换资产范围视图"
                        value={recordKind}
                        onChange={(v) => switchKind(v as RecordKindTab)}
                        options={[
                          { value: 'all', label: '全部' },
                          { value: 'device', label: '受管终端' },
                          {
                            value: 'unenrolled',
                            label:
                              unenrolledDevCount > 0 ? `待建档 (${unenrolledDevCount})` : '待建档',
                          },
                          { value: 'standalone', label: '独立与外设' },
                        ]}
                      />
                      <SearchField
                        value={searchInput}
                        onChange={setSearchInput}
                        onClear={() => {
                          setSearchInput('');
                          setKeyword('');
                          setPage(1);
                        }}
                        placeholder="搜编号、名称、IP、型号、序列号、责任人…"
                        ariaLabel="搜索资产台账"
                      />
                      <FilterDropdown
                        label="状态"
                        value={lifecycleStatus}
                        options={[
                          { value: 'all', label: '全部状态' },
                          ...LIFECYCLE_STATUS_OPTIONS.map((o) => ({
                            value: o.value,
                            label: o.label,
                          })),
                        ]}
                        onSelect={(v) => {
                          setLifecycleStatus(v);
                          setPage(1);
                        }}
                      />
                      <FilterDropdown
                        label="维保"
                        value={warrantyStatus}
                        options={WARRANTY_FILTER_OPTIONS}
                        onSelect={(v) => {
                          setWarrantyStatus(v);
                          setPage(1);
                        }}
                      />
                      <Button type="submit">查询</Button>
                      {(keyword ||
                        lifecycleStatus !== 'all' ||
                        warrantyStatus !== 'all' ||
                        locationId ||
                        departmentId) && (
                        <Button
                          kind="quiet"
                          onClick={() => {
                            setSearchInput('');
                            setKeyword('');
                            setLifecycleStatus('all');
                            setWarrantyStatus('all');
                            setLocationId('');
                            setDepartmentId('');
                            setPage(1);
                          }}
                        >
                          重置
                        </Button>
                      )}
                    </FilterBar>
                  }
                  pagination={
                    listQ.data
                      ? {
                          page,
                          pageCount: listQ.data.pageCount,
                          totalCount: listQ.data.totalCount,
                          onPageChange: setPage,
                        }
                      : undefined
                  }
                />
              </div>
            </div>
          </div>
        )}
      </PageContent>

      <AssetDetailDrawer
        row={activeDrawerRow}
        initialTab={drawerState?.tab ?? 'profile'}
        onClose={() => setDrawerState(null)}
        onEdit={(asset) => setEditing(asset)}
        onOpenDiff={(devId, devName) => setDiffTarget({ deviceId: devId, deviceName: devName })}
        onMutated={invalidateAll}
      />

      {editing && session && (
        <AssetEditorDialog
          initial={editing}
          token={session.token}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            invalidateAll();
          }}
        />
      )}

      {batchModalOpen && session && selectedAssetIds.length > 0 && (
        <BatchUpdateAssetsDialog
          assetIds={selectedAssetIds}
          token={session.token}
          onClose={() => setBatchModalOpen(false)}
          onSaved={() => {
            setBatchModalOpen(false);
            setRowSelection({});
            invalidateAll();
          }}
        />
      )}

      <ConfirmDialog
        open={Boolean(deleting)}
        title="确认删除资产台账记录"
        description={
          deleting
            ? deleting.recordKind === 'device'
              ? `确定删除「${deleting.assetName}」的资产建档信息？受管终端与历史硬件观测快照将保留，并重新回到「待建档」状态。`
              : `确定删除独立资产「${deleting.assetName}」？此操作不可撤销。`
            : ''
        }
        confirmText="确认删除"
        destructive
        pending={deleteMutation.isPending}
        onCancel={() => setDeleting(null)}
        onConfirm={() => {
          if (deleting?.assetId) deleteMutation.mutate(deleting.assetId);
        }}
      />

      {exportOpen && (
        <AssetExportDialog<UnifiedAssetRow>
          rows={selectedRows.length > 0 ? selectedRows : rows}
          columns={[
            { key: 'assetCode', defaultLabel: '资产编号', getValue: (r) => r.assetCode || '' },
            { key: 'assetName', defaultLabel: '资产名称', getValue: (r) => r.assetName || '' },
            {
              key: 'recordKind',
              defaultLabel: '台账类型',
              getValue: (r) =>
                r.recordKind === 'device' ? (r.enrolled ? '已建档终端' : '待建档终端') : '独立与外设',
            },
            {
              key: 'lifecycleStatus',
              defaultLabel: '状态',
              getValue: (r) =>
                LIFECYCLE_STATUS_META[r.lifecycleStatus as AssetLifecycleStatus]?.label ||
                r.lifecycleStatus ||
                '',
            },
            { key: 'ip', defaultLabel: 'IP 地址', getValue: (r) => r.ip || '' },
            { key: 'hostname', defaultLabel: '主机名', getValue: (r) => r.hostname || '' },
            { key: 'osName', defaultLabel: '操作系统', getValue: (r) => r.osName || '' },
            { key: 'architecture', defaultLabel: 'CPU 架构', getValue: (r) => r.architecture || '' },
            {
              key: 'specs',
              defaultLabel: '核心配置 / 规格',
              getValue: (r) =>
                [r.cpu, r.memory, r.gpu, r.specification, r.brand, r.model]
                  .filter(Boolean)
                  .join(' · '),
            },
            { key: 'serialNo', defaultLabel: '序列号 (SN)', getValue: (r) => r.serialNo || '' },
            { key: 'custodian', defaultLabel: '责任人', getValue: (r) => r.custodian || '' },
            { key: 'locationName', defaultLabel: '所在位置', getValue: (r) => r.locationPath || r.locationName || '' },
            { key: 'warrantyExpireAt', defaultLabel: '维保到期日', getValue: (r) => r.warrantyExpireAt || '' },
            { key: 'remark', defaultLabel: '备注', defaultSelected: false, getValue: (r) => r.remark || '' },
          ] satisfies ExportColumnDef<UnifiedAssetRow>[]}
          onClose={() => setExportOpen(false)}
        />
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

function BatchUpdateAssetsDialog({
  assetIds,
  token,
  onClose,
  onSaved,
}: {
  assetIds: number[];
  token: string;
  onClose(): void;
  onSaved(): void;
}) {
  const [lifecycleStatus, setLifecycleStatus] = useState('');
  const [custodian, setCustodian] = useState('');
  const [applyCustodian, setApplyCustodian] = useState(false);

  const mutation = useMutation({
    mutationFn: () =>
      batchUpdateAssets(token, {
        assetIds,
        lifecycleStatus: lifecycleStatus || undefined,
        custodian: applyCustodian ? custodian.trim() : undefined,
      }),
    onSuccess: (res) => {
      appToast.success(`已批量更新 ${res.updated} 条资产记录`);
      onSaved();
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '批量更新失败'),
  });

  return (
    <AdminDialog
      title={`批量修改 ${assetIds.length} 条已建档资产`}
      caption="仅修改您填写或选择的字段，留空项将保持原值不变。"
      onClose={onClose}
      pending={mutation.isPending}
    >
      <form
        className="admin-editor space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!lifecycleStatus && !applyCustodian) {
            appToast.error('请至少选择一项需要修改的内容');
            return;
          }
          mutation.mutate();
        }}
      >
        <SingleSelect
          label="生命周期状态"
          value={lifecycleStatus}
          options={[
            { value: '', label: '保持不变' },
            ...LIFECYCLE_STATUS_OPTIONS.map((o) => ({ value: o.value, label: o.label })),
          ]}
          onValueChange={setLifecycleStatus}
        />
        <FormField label="统一修改责任人（输入即生效）" htmlFor="batch-custodian">
          <Input
            id="batch-custodian"
            value={custodian}
            onChange={(e) => {
              setCustodian(e.target.value);
              setApplyCustodian(e.target.value.trim().length > 0);
            }}
            placeholder="留空则保持原责任人不变"
          />
        </FormField>
        <FormActions saving={mutation.isPending} cancel={onClose} text="应用批量修改" />
      </form>
    </AdminDialog>
  );
}
