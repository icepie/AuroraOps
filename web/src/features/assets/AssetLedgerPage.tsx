import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { RowSelectionState } from '@tanstack/react-table';
import { useSearchParams } from 'react-router-dom';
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
  SegmentedControl,
  Tooltip,
  appToast,
  cn,
} from '../../components/ui';
import {
  ConfirmDialog,
  DataTable,
  FilterBar,
  FilterDropdown,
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
import { Failed, Unavailable } from '../admin';
import { AdminDialog, FormActions } from '../admin/AdminDialog';
import { useDeviceDepartments } from '../devices/DeviceDepartment';
import { DeviceScopeSidebar } from '../devices/DeviceScopeSidebar';
import { SnapshotDiffDialog } from '../inventory/HardwareChangesAuditTab';
import { AssetDetailDrawer } from './AssetDetailDrawer';
import { AssetEditorDialog } from './AssetEditorDialog';
import { AssetStatStrip } from './AssetStatStrip';

type RecordKindTab = 'all' | 'device' | 'unenrolled' | 'standalone';

const ASSET_TYPE_LABELS: Record<string, string> = Object.fromEntries(
  MANUAL_ASSET_TYPES.map((t) => [t.value, t.label]),
);

const WARRANTY_FILTER_OPTIONS = [
  { value: 'all', label: '全部维保' },
  { value: 'warning', label: '过保 / 30天临期' },
  { value: 'valid', label: '在保' },
  { value: 'expiring_30d', label: '30天内到期' },
  { value: 'expired', label: '已过保' },
];

export function AssetLedgerPage() {
  const { session, invalidate } = useSession();
  const { can } = useAccess();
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
  const [searchInput, setSearchInput] = useState('');
  const [keyword, setKeyword] = useState('');
  const [locationId, setLocationId] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [treeOpen, setTreeOpen] = useState(true);
  const [page, setPage] = useState(1);
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({});

  const [drawerRow, setDrawerRow] = useState<UnifiedAssetRow | null>(null);
  const [editing, setEditing] = useState<Partial<InventoryManualAsset> | null>(null);
  const [deleting, setDeleting] = useState<UnifiedAssetRow | null>(null);
  const [batchModalOpen, setBatchModalOpen] = useState(false);
  const [diffTarget, setDiffTarget] = useState<{ deviceId: number; deviceName: string } | null>(null);

  const allowed = can('/opsAsset/unified') || can('/opsAsset/list') || can('/opsHardware/overview');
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
    if (!drawerRow) return null;
    return rows.find((r) => r.rowKey === drawerRow.rowKey) ?? drawerRow;
  }, [drawerRow, rows]);

  function invalidateAll() {
    for (const k of ['unified-assets', 'asset-summary', 'hardware-summary', 'hardware-items', 'device-observed-inventory']) {
      void queryClient.invalidateQueries({ queryKey: [k] });
    }
  }

  const enrollMutation = useMutation({
    mutationFn: (deviceIds: number[]) => enrollDevicesToAssets(session!.token, { deviceIds }),
    onSuccess: (res) => {
      setRowSelection({});
      if (res.created > 0) {
        appToast.success(`已完成 ${res.created} 台终端自动建档${res.skipped > 0 ? `（跳过 ${res.skipped} 台已建档）` : ''}`);
      } else {
        appToast.message('所选终端均已建档');
      }
      invalidateAll();
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '建档失败'),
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
      if (deleting && drawerRow?.rowKey === deleting.rowKey) setDrawerRow(null);
      invalidateAll();
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '删除资产失败'),
  });

  const selectedRows = useMemo(() => {
    const keys = new Set(Object.entries(rowSelection).filter(([, v]) => v).map(([k]) => k));
    return rows.filter((r) => keys.has(r.rowKey));
  }, [rowSelection, rows]);

  const selectedUnenrolledDeviceIds = useMemo(
    () => selectedRows.filter((r) => r.recordKind === 'device' && !r.enrolled).map((r) => r.deviceId),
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
        size: 118,
        meta: { label: '资产编号', mono: true },
        cell: ({ row }) => {
          const r = row.original;
          if (!r.enrolled) {
            return (
              <span className="inline-flex items-center rounded border border-dashed border-warning/60 bg-warning/10 px-1.5 py-0.5 text-[11px] font-medium text-warning-text">
                待建档
              </span>
            );
          }
          return <code className="text-xs font-medium text-foreground">{r.assetCode || '—'}</code>;
        },
      },
      {
        id: 'assetName',
        accessorFn: (r) => r.assetName,
        header: '资产名称',
        size: 230,
        enableHiding: false,
        meta: { label: '资产名称', cellClassName: 'font-medium text-foreground' },
        cell: ({ row }) => {
          const r = row.original;
          return (
            <button
              type="button"
              onClick={() => setDrawerRow(r)}
              className="group flex w-full min-w-0 items-center gap-2 text-left"
            >
              {r.recordKind === 'device' ? (
                <>
                  <span
                    aria-label={r.online ? '在线' : '离线'}
                    className={cn(
                      'size-2 shrink-0 rounded-full',
                      r.online ? 'bg-positive' : 'bg-muted-foreground/40',
                    )}
                  />
                  <OsIcon osName={r.osName} className="size-4 shrink-0" />
                </>
              ) : (
                <Icon name="server" size={14} className="shrink-0 text-muted-foreground" />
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
        accessorFn: (r) => LIFECYCLE_STATUS_META[r.lifecycleStatus]?.label ?? '在用',
        header: '状态',
        size: 92,
        meta: { label: '生命周期状态' },
        cell: ({ row }) => {
          const meta = LIFECYCLE_STATUS_META[row.original.lifecycleStatus] ?? { label: '在用', tone: 'positive' as const };
          return (
            <Badge pill tone={meta.tone}>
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
              ? [r.cpu, r.memory, r.disk].filter(Boolean).join(' · ') || r.specification || '未采集硬件配置'
              : [r.brand, r.model].filter(Boolean).join(' ') || r.specification || '—';
          return (
            <div className="min-w-0 space-y-1">
              <div className="truncate text-xs text-foreground" title={primaryLine}>
                {primaryLine}
              </div>
              <div className="flex flex-wrap items-center gap-1">
                {r.peripheralCount > 0 && (
                  <Badge pill tone="info">
                    {r.peripheralsSummary || `外设 ${r.peripheralCount}`}
                  </Badge>
                )}
                {r.unackedChangeCount > 0 && (
                  <Badge pill tone="warning">
                    变更待核查 {r.unackedChangeCount}
                  </Badge>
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
        accessorFn: (r) => [r.custodian, r.locationPath || r.locationName].filter(Boolean).join(' / '),
        header: '责任人 / 位置',
        size: 170,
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
        size: 132,
        meta: { label: '维保到期', tabular: true },
        cell: ({ row }) => {
          const exp = row.original.warrantyExpireAt?.slice(0, 10) || '';
          if (!exp) return <span className="text-xs text-muted-foreground">—</span>;
          const ws = warrantyState(exp);
          return (
            <Badge
              pill
              tone={ws === 'expired' ? 'destructive' : ws === 'expiring' ? 'warning' : 'positive'}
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
        size: 128,
        enableSorting: false,
        meta: { label: '操作', align: 'right' as const, pin: 'right' as const, excludeFromExport: true },
        cell: ({ row }) => {
          const r = row.original;
          return (
            <div className="flex items-center justify-end gap-1">
              {!r.enrolled && r.recordKind === 'device' && canEnroll && (
                <Tooltip label="一键自动建档">
                  <button
                    type="button"
                    aria-label={`一键建档 ${r.assetName}`}
                    disabled={enrollMutation.isPending}
                    onClick={() => enrollMutation.mutate([r.deviceId])}
                    className="inline-flex h-7 items-center gap-1 rounded-md border border-primary/30 bg-primary/10 px-2 text-[11px] font-medium text-primary hover:bg-primary/20 disabled:opacity-50"
                  >
                    <Icon name="plus" size={12} />
                    <span>建档</span>
                  </button>
                </Tooltip>
              )}
              <Tooltip label="查看详情抽屉">
                <button
                  type="button"
                  aria-label={`查看资产详情 ${r.assetName}`}
                  onClick={() => setDrawerRow(r)}
                  className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-state-hover hover:text-foreground"
                >
                  <Icon name="eye" size={14} />
                </button>
              </Tooltip>
              {r.enrolled && canEdit && (
                <Tooltip label="编辑档案">
                  <button
                    type="button"
                    aria-label={`编辑资产 ${r.assetName}`}
                    onClick={() =>
                      setEditing({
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
                      })
                    }
                    className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-state-hover hover:text-foreground"
                  >
                    <Icon name="edit" size={14} />
                  </button>
                </Tooltip>
              )}
              {r.enrolled && canDelete && (
                <Tooltip label="删除台账记录">
                  <button
                    type="button"
                    aria-label={`删除资产 ${r.assetName}`}
                    onClick={() => setDeleting(r)}
                    className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-destructive/10 hover:text-destructive-text"
                  >
                    <Icon name="delete" size={14} />
                  </button>
                </Tooltip>
              )}
            </div>
          );
        },
      },
    ],
    [canEnroll, canEdit, canDelete, enrollMutation],
  );

  const summary = summaryQ.data;
  const enrolledDevCount = summary?.enrolledDeviceCount ?? 0;
  const unenrolledDevCount = summary?.unenrolledDeviceCount ?? Math.max(0, (summary?.deviceTotal ?? 0) - enrolledDevCount);
  const standaloneCount = summary?.standaloneAssetCount ?? 0;
  const totalAssetsDisplay = (summary?.deviceTotal ?? 0) + standaloneCount;
  const warrantyWarnCount = (summary?.expiredWarrantyCount ?? 0) + (summary?.expiringWarrantyCount ?? 0);

  const showSidebar = canFilterLocation || departments.allowed;

  return (
    <PageShell>
      <PageHeader
        title="资产台账"
        subtitle="一机一档统一管理受管终端与独立资产，支持自动发现一键建档、维保追踪与实时硬件配置核对。"
        actions={
          allowed && (
            <div className="flex flex-wrap items-center gap-2">
              {canEnroll && unenrolledDevCount > 0 && selectedUnenrolledDeviceIds.length === 0 && (
                <Button
                  type="button"
                  kind="secondary"
                  disabled={enrollMutation.isPending}
                  onClick={() => enrollMutation.mutate([])}
                >
                  <Icon name="shieldCheck" size={14} />
                  <span>{enrollMutation.isPending ? '建档中…' : `一键建档全部待入账 (${unenrolledDevCount})`}</span>
                </Button>
              )}
              {canEdit && (
                <Button
                  type="button"
                  kind="primary"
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
                    active: recordKind === 'device',
                    onClick: () => switchKind('device'),
                  },
                  {
                    key: 'unenrolled',
                    label: '待建档终端',
                    value: unenrolledDevCount,
                    hint: unenrolledDevCount > 0 ? '点击一键补齐档案' : '全部已入账',
                    icon: 'alert',
                    tone: unenrolledDevCount > 0 ? 'warning' : 'default',
                    active: recordKind === 'unenrolled',
                    onClick: () => switchKind('unenrolled'),
                  },
                  {
                    key: 'standalone',
                    label: '独立与外设台账',
                    value: standaloneCount,
                    hint: `外设转入 ${summary.registeredPeripheralCount ?? 0} 件`,
                    icon: 'cpu',
                    active: recordKind === 'standalone',
                    onClick: () => switchKind('standalone'),
                  },
                  {
                    key: 'warranty',
                    label: '维保预警',
                    value: warrantyWarnCount,
                    hint:
                      warrantyWarnCount > 0
                        ? `过保 ${summary.expiredWarrantyCount} · 临期 ${summary.expiringWarrantyCount}`
                        : '全部正常',
                    icon: 'shieldCheck',
                    tone: warrantyWarnCount > 0 ? 'destructive' : 'positive',
                    active: warrantyStatus === 'warning',
                    onClick: () => {
                      setWarrantyStatus((prev) => (prev === 'warning' ? 'all' : 'warning'));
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
                {/* Contextual batch action bar */}
                {selectedRows.length > 0 && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/30 bg-primary/5 px-3.5 py-2 text-xs">
                    <span className="font-medium text-foreground">
                      已选择 {selectedRows.length} 项（待建档 {selectedUnenrolledDeviceIds.length} · 已建档 {selectedAssetIds.length}）
                    </span>
                    <div className="flex flex-wrap items-center gap-2">
                      {canEnroll && selectedUnenrolledDeviceIds.length > 0 && (
                        <Button
                          type="button"
                          kind="primary"
                          disabled={enrollMutation.isPending}
                          onClick={() => enrollMutation.mutate(selectedUnenrolledDeviceIds)}
                        >
                          <Icon name="plus" size={13} />
                          <span>批量建档 ({selectedUnenrolledDeviceIds.length})</span>
                        </Button>
                      )}
                      {canCollect && selectedDeviceIds.length > 0 && (
                        <Button
                          type="button"
                          kind="secondary"
                          disabled={collectMutation.isPending}
                          onClick={() => collectMutation.mutate(selectedDeviceIds)}
                        >
                          <Icon name="refresh" size={13} />
                          <span>批量采集 ({selectedDeviceIds.length})</span>
                        </Button>
                      )}
                      {canBatchUpdate && selectedAssetIds.length > 0 && (
                        <Button
                          type="button"
                          kind="secondary"
                          onClick={() => setBatchModalOpen(true)}
                        >
                          <Icon name="edit" size={13} />
                          <span>批量改状态 / 责任人 ({selectedAssetIds.length})</span>
                        </Button>
                      )}
                      <Button type="button" kind="quiet" onClick={() => setRowSelection({})}>
                        取消选择
                      </Button>
                    </div>
                  </div>
                )}

                <DataTable
                  data={rows}
                  columns={columns}
                  getRowId={(r) => r.rowKey}
                  ariaLabel="统一资产台账表格"
                  storageKey="auroraops-unified-asset-ledger"
                  rowSelection={rowSelection}
                  onRowSelectionChange={setRowSelection}
                  enableColumnResizing
                  exportFileName="auroraops-asset-ledger"
                  minWidthClassName="min-w-[880px]"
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
                    title: recordKind === 'unenrolled' ? '全部受管终端均已完成建档' : '暂无匹配资产记录',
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
                      <SegmentedControl
                        ariaLabel="切换资产范围视图"
                        value={recordKind}
                        onChange={(v) => switchKind(v as RecordKindTab)}
                        options={[
                          { value: 'all', label: '全部' },
                          { value: 'device', label: '受管终端' },
                          { value: 'unenrolled', label: unenrolledDevCount > 0 ? `待建档 (${unenrolledDevCount})` : '待建档' },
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
                          ...LIFECYCLE_STATUS_OPTIONS.map((o) => ({ value: o.value, label: o.label })),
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
        onClose={() => setDrawerRow(null)}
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
