import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { RowSelectionState } from '@tanstack/react-table';
import { Link, useSearchParams } from 'react-router-dom';
import { ApiError } from '../../api/client';
import {
  formatCapacityBytes,
  getHardwareSummary,
  triggerInventoryCollect,
  type BatchCollectResponse,
} from '../../api/inventory';
import { getLocationOptions } from '../../api/operations';
import { MetricCard } from '../../components/bb/metric-card';
import { OsIcon } from '../../components/bb/os-icon';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../components/bb/tabs';
import {
  AlertBanner,
  Badge,
  Button,
  Icon,
  Tooltip,
  appToast,
} from '../../components/ui';
import {
  DataTable,
  FilterBar,
  FilterDropdown,
  PageContent,
  PageHeader,
  PageShell,
  SearchField,
  type DataTableColumn,
} from '../../components/patterns';
import { useAccess } from '../../state/access';
import { useSession } from '../../state/session';
import { Failed, Unavailable } from '../../components/patterns/QueryFeedback';
import { DeviceDepartmentFilter, useDeviceDepartments } from '../../components/patterns/device-rail';
import { deviceId, timeLabel } from '../../lib/device-format';
import { flattenLocationChoices } from '../../api/org-tree';
import * as api from '../admin/data';
import { AssetScopeTree } from './AssetScopeTree';
import { DeviceHardwareDrawer, type HardwareDrawerTarget } from './DeviceHardwareDrawer';
import { HardwareChangesAuditTab, SnapshotDiffDialog } from './HardwareChangesAuditTab';
import { HardwareComponentsTab } from './HardwareComponentsTab';
import { ManualAssetLedgerTab } from './ManualAssetLedgerTab';
import { HardwareObservedChangesSection } from './ObservedInventoryPanel';

type WorkbenchTab = 'overview' | 'components' | 'manual' | 'changes';

function parseTab(raw: string | null): WorkbenchTab {
  if (raw === 'components' || raw === 'manual' || raw === 'changes') return raw;
  return 'overview';
}

export function HardwareAssetsPage() {
  const { session, invalidate } = useSession();
  const { can, canDeviceDetail } = useAccess();
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();

  const [tab, setTab] = useState<WorkbenchTab>(() => parseTab(params.get('tab')));
  const [componentInitialCat, setComponentInitialCat] = useState<string>('all');
  const [auditAckFilter, setAuditAckFilter] = useState<'all' | 'unacked' | 'acked'>('all');

  const [name, setName] = useState('');
  const [keyword, setKeyword] = useState('');
  const [locationId, setLocationId] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [selectedDevice, setSelectedDevice] = useState<{ id: number; label: string } | null>(null);
  const [treeOpen, setTreeOpen] = useState(true);
  const [page, setPage] = useState(1);
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({});

  const [drawerTarget, setDrawerTarget] = useState<HardwareDrawerTarget | null>(null);
  const [diffTarget, setDiffTarget] = useState<{ deviceId: number; deviceName: string } | null>(null);
  const [createManualDeviceId, setCreateManualDeviceId] = useState<number | null>(null);
  const [collectResult, setCollectResult] = useState<BatchCollectResponse | null>(null);

  const exactId = selectedDevice?.id ?? 0;
  const effectiveDepartmentId = can('/dept/option') ? Number(departmentId) : 0;
  const allowed = can('/opsHardware/overview');
  const canSummary = can('/opsHardware/summary');
  const canItems = can('/opsAsset/items');
  const canManual = can('/opsAsset/list');
  const canChanges = can('/opsAsset/changes');
  const canCollect = can('/opsAsset/collect', 'POST');
  const canDeviceInv = can('/opsAsset/deviceInventory');
  const canFilterLocation = can('/opsLocation/option');
  const effectiveLocationId = canFilterLocation && locationId ? Number(locationId) : 0;

  const records = useQuery({
    queryKey: ['admin-hardware', session?.id, page, keyword, effectiveLocationId, effectiveDepartmentId, exactId],
    enabled: Boolean(session && allowed),
    queryFn: ({ signal }) =>
      api.hardwareRecords(
        { token: session!.token, signal },
        page,
        keyword,
        effectiveLocationId,
        effectiveDepartmentId,
        exactId,
      ),
  });

  // Keep sibling devices visible in the left scope tree when drilling into a single device
  // so operators can switch directly between devices in one click.
  const scopeDevicesQ = useQuery({
    queryKey: ['admin-hardware-scope-tree', session?.id, keyword, effectiveLocationId, effectiveDepartmentId],
    enabled: Boolean(session && allowed && exactId > 0),
    queryFn: ({ signal }) =>
      api.hardwareRecords(
        { token: session!.token, signal },
        1,
        keyword,
        effectiveLocationId,
        effectiveDepartmentId,
        0,
      ),
    staleTime: 30_000,
  });

  const summaryQ = useQuery({
    queryKey: ['hardware-summary', session?.id, keyword, effectiveLocationId, effectiveDepartmentId, exactId],
    enabled: Boolean(session && allowed && canSummary),
    queryFn: ({ signal }) =>
      getHardwareSummary(
        session!.token,
        {
          locationId: effectiveLocationId,
          departmentId: effectiveDepartmentId,
          deviceId: exactId,
          keyword,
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

  const departments = useDeviceDepartments(allowed);

  useEffect(() => {
    if (records.error instanceof ApiError && records.error.code === 401) invalidate();
  }, [records.error, invalidate]);

  const collectMutation = useMutation({
    mutationFn: (ids: number[]) => triggerInventoryCollect(session!.token, ids),
    onSuccess: (res) => {
      setCollectResult(res);
      setRowSelection({});
      if (res.succeeded > 0 && res.failed === 0) {
        appToast.success(`已完成 ${res.succeeded} 台设备的硬件与外设采集`);
      } else if (res.succeeded > 0) {
        appToast.message(`采集完成：成功 ${res.succeeded} 台，失败/离线 ${res.failed} 台`);
      } else {
        appToast.error(res.results?.[0]?.message || '所选设备当前无法采集');
      }
      for (const k of [
        'admin-hardware',
        'hardware-summary',
        'hardware-items',
        'hardware-observed-changes',
        'hardware-audit-changes',
        'device-observed-inventory',
      ]) {
        void queryClient.invalidateQueries({ queryKey: [k] });
      }
    },
    onError: (err) => {
      appToast.error(err instanceof Error ? err.message : '触发采集失败');
    },
  });

  function switchTab(next: WorkbenchTab) {
    setTab(next);
    const nextParams = new URLSearchParams(params);
    if (next === 'overview') nextParams.delete('tab');
    else nextParams.set('tab', next);
    setParams(nextParams, { replace: true });
  }

  const rows = records.data?.list ?? [];
  const canDetail = canDeviceDetail();
  const selectedIds = useMemo(
    () =>
      Object.entries(rowSelection)
        .filter(([, checked]) => checked)
        .map(([k]) => Number(k))
        .filter((n) => Number.isSafeInteger(n) && n > 0),
    [rowSelection],
  );

  const locationOptions = [
    { label: '全部位置', value: '' },
    ...flattenLocationChoices(locations.data?.list).map(({ item, depth }) => ({
      label: `${'　'.repeat(depth)}${item.label}`,
      value: String(item.value),
    })),
  ];

  const columns = useMemo<DataTableColumn<api.HardwareRecord>[]>(
    () => [
      {
        id: 'device',
        accessorFn: (r) => r.deviceName || r.hostname || `#${r.deviceId}`,
        header: '设备',
        size: 190,
        enableHiding: false,
        meta: { label: '设备', cellClassName: 'font-medium text-foreground' },
        cell: ({ row }) => {
          const r = row.original;
          const id = deviceId(String(r.deviceId));
          const title = r.deviceName || r.hostname || `#${r.deviceId}`;
          return (
            <div className="flex min-w-0 items-center gap-2">
              {r.online !== undefined && (
                <span
                  aria-label={r.online ? '在线' : '离线'}
                  className={
                    r.online
                      ? 'size-2 shrink-0 rounded-full bg-success'
                      : 'size-2 shrink-0 rounded-full bg-muted-foreground/40'
                  }
                />
              )}
              <OsIcon osName={r.osName} className="size-4 shrink-0" />
              {id && canDetail ? (
                <Link to={`/devices/${id}`} className="truncate hover:underline">
                  {title}
                </Link>
              ) : (
                <span className="truncate">{title}</span>
              )}
            </div>
          );
        },
      },
      {
        id: 'ip',
        accessorFn: (r) => r.ip || '',
        header: 'IP',
        size: 130,
        meta: { label: 'IP 地址', mono: true },
        cell: ({ row }) => <code>{row.original.ip || '—'}</code>,
      },
      {
        id: 'location',
        accessorFn: (r) => r.locationPath || r.locationName || '',
        header: '位置',
        size: 160,
        meta: { label: '位置' },
        cell: ({ row }) => row.original.locationPath || row.original.locationName || '—',
      },
      {
        id: 'platform',
        accessorFn: (r) => [r.osName, r.architecture].filter(Boolean).join(' · ') || '—',
        header: '平台',
        size: 150,
        meta: { label: '平台' },
      },
      {
        id: 'cpu',
        accessorFn: (r) => r.cpu || '',
        header: 'CPU',
        size: 200,
        meta: { label: 'CPU', cellClassName: 'admin-long' },
        cell: ({ row }) => row.original.cpu || '—',
      },
      {
        id: 'gpu',
        accessorFn: (r) => r.gpu || '',
        header: 'GPU',
        size: 170,
        meta: { label: 'GPU', cellClassName: 'admin-long' },
        cell: ({ row }) => row.original.gpu || '—',
      },
      {
        id: 'memory',
        accessorFn: (r) => r.memory || '',
        header: '内存',
        size: 140,
        meta: { label: '内存', cellClassName: 'admin-long' },
        cell: ({ row }) => row.original.memory || '—',
      },
      {
        id: 'disk',
        accessorFn: (r) => r.disk || '',
        header: '磁盘',
        size: 180,
        meta: { label: '磁盘', cellClassName: 'admin-long' },
        cell: ({ row }) => row.original.disk || '—',
      },
      {
        id: 'peripherals',
        accessorFn: (r) => r.peripheralsSummary || '',
        header: '外设',
        size: 160,
        meta: { label: '外设 (USB/打印机/光驱)' },
        cell: ({ row }) =>
          row.original.peripheralsSummary ? (
            <Badge pill tone="info">
              {row.original.peripheralsSummary}
            </Badge>
          ) : (
            <span className="text-muted-foreground">—</span>
          ),
      },
      {
        id: 'completeness',
        accessorFn: (r) => r.completeness || '',
        header: '采集状态',
        size: 130,
        meta: {
          label: '采集状态',
          exportValue: (r) =>
            r.completeness === 'complete'
              ? '完整观测'
              : r.completeness === 'partial'
                ? '部分观测'
                : r.completeness === 'failed'
                  ? '采集失败'
                  : '未采集',
        },
        cell: ({ row }) => {
          const c = row.original.completeness;
          if (!c) return <span className="text-muted-foreground">未采集</span>;
          return (
            <div className="flex flex-col gap-0.5">
              <Badge
                pill
                tone={c === 'complete' ? 'positive' : c === 'failed' ? 'destructive' : 'warning'}
              >
                {c === 'complete' ? '完整观测' : c === 'failed' ? '采集失败' : '部分观测'}
              </Badge>
              {row.original.lastCollectedAt && (
                <span className="text-[11px] text-muted-foreground tabular-nums">
                  {timeLabel(row.original.lastCollectedAt)}
                </span>
              )}
            </div>
          );
        },
      },
      ...(canDeviceInv || canCollect
        ? [
            {
              id: 'actions',
              header: '操作',
              size: 100,
              enableSorting: false,
              meta: { label: '操作', align: 'right' as const, pin: 'right' as const, excludeFromExport: true },
              cell: ({ row }) => {
                const r = row.original;
                return (
                  <div className="flex items-center justify-end gap-1">
                    {canDeviceInv && (
                      <Tooltip label="查看硬件与外设档案">
                        <button
                          type="button"
                          aria-label={`查看硬件档案 ${r.deviceName || r.deviceId}`}
                          onClick={() =>
                            setDrawerTarget({
                              deviceId: r.deviceId,
                              deviceName: r.deviceName || r.hostname || `#${r.deviceId}`,
                              hostname: r.hostname,
                              ip: r.ip,
                              osName: r.osName,
                              online: r.online,
                            })
                          }
                          className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-state-hover hover:text-foreground"
                        >
                          <Icon name="eye" size={14} />
                        </button>
                      </Tooltip>
                    )}
                    {canCollect && (
                      <Tooltip label="立即重新采集">
                        <button
                          type="button"
                          aria-label={`立即采集 ${r.deviceName || r.deviceId}`}
                          disabled={collectMutation.isPending}
                          onClick={() => collectMutation.mutate([r.deviceId])}
                          className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-state-hover hover:text-foreground disabled:opacity-50"
                        >
                          <Icon name="refresh" size={14} />
                        </button>
                      </Tooltip>
                    )}
                  </div>
                );
              },
            } satisfies DataTableColumn<api.HardwareRecord>,
          ]
        : []),
    ],
    [canDetail, canDeviceInv, canCollect, collectMutation],
  );

  const showScopeTree = canFilterLocation || departments.allowed || Boolean(selectedDevice);
  const activeScopeFilters =
    (effectiveLocationId > 0 ? 1 : 0) +
    (effectiveDepartmentId > 0 ? 1 : 0) +
    (exactId > 0 ? 1 : 0);

  const summary = summaryQ.data;
  const totalPeripherals = summary
    ? summary.usbStorageCount + summary.printerCount + summary.opticalDriveCount + summary.usbDeviceCount
    : 0;

  return (
    <PageShell>
      <PageHeader
        title="硬件资产"
        subtitle="统一盘点主机核心硬件、USB 外设（U 盘 / 打印机 / 光驱）、独立手工台账与变更审计。"
        actions={
          allowed && (
            <div className="flex flex-wrap items-center gap-2">
              {canCollect && selectedIds.length > 0 && (
                <Button
                  type="button"
                  kind="primary"
                  disabled={collectMutation.isPending}
                  onClick={() => collectMutation.mutate(selectedIds)}
                >
                  <Icon name="refresh" size={14} />
                  <span>
                    {collectMutation.isPending
                      ? '批量采集中…'
                      : `批量重新采集 (${selectedIds.length})`}
                  </span>
                </Button>
              )}
              {canCollect && selectedIds.length === 0 && rows.length > 0 && tab === 'overview' && (
                <Button
                  type="button"
                  kind="secondary"
                  disabled={collectMutation.isPending}
                  onClick={() => collectMutation.mutate(rows.map((r) => r.deviceId))}
                >
                  <Icon name="refresh" size={14} />
                  <span>{collectMutation.isPending ? '采集中…' : '采集当前页'}</span>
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
          <div className="space-y-4">
            {/* Top KPI Summary Row */}
            {summary && (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-5">
                <MetricCard
                  title="纳管终端与采集覆盖"
                  icon={<Icon name="device" size={14} />}
                  value={`${summary.collectedCount} / ${summary.deviceTotal}`}
                  subtitle={`在线 ${summary.onlineCount} 台 · 完整 ${summary.completeCount} · 部分 ${summary.partialCount}`}
                  footerLabel="未采集终端"
                  footerValue={`${summary.uncollectedCount} 台`}
                />
                <MetricCard
                  title="计算与存储资源"
                  icon={<Icon name="cpu" size={14} />}
                  value={`${summary.totalPhysicalCores || summary.totalLogicalCores} 核`}
                  subtitle={`逻辑线程 ${summary.totalLogicalCores} · 显卡 ${summary.totalGpuCount} 张`}
                  footerLabel="内存 / 磁盘总量"
                  footerValue={`${formatCapacityBytes(summary.totalMemoryBytes)} / ${formatCapacityBytes(summary.totalDiskBytes)}`}
                />
                <MetricCard
                  title="外设资产 (USB/打印/光驱)"
                  icon={<Icon name="server" size={14} />}
                  value={`${totalPeripherals} 件`}
                  subtitle={`U盘 ${summary.usbStorageCount} · 打印机 ${summary.printerCount} · 光驱 ${summary.opticalDriveCount}`}
                  footerLabel="其他 USB 外设"
                  footerValue={`${summary.usbDeviceCount} 件`}
                  className={canItems ? 'cursor-pointer transition-colors hover:border-primary/50' : undefined}
                  onClick={
                    canItems
                      ? () => {
                          setComponentInitialCat('peripherals');
                          switchTab('components');
                        }
                      : undefined
                  }
                />
                <MetricCard
                  title="待核查硬件变更"
                  icon={<Icon name="alert" size={14} />}
                  value={`${summary.unackedChangeCount} 项`}
                  subtitle="含核心硬件升级与 U 盘/外设插拔"
                  footerLabel="状态"
                  footerValue={summary.unackedChangeCount > 0 ? '待运维核查' : '全部已核查'}
                  className={canChanges ? 'cursor-pointer transition-colors hover:border-primary/50' : undefined}
                  onClick={
                    canChanges
                      ? () => {
                          setAuditAckFilter('unacked');
                          switchTab('changes');
                        }
                      : undefined
                  }
                />
                <MetricCard
                  title="手工资产台账"
                  icon={<Icon name="shieldCheck" size={14} />}
                  value={`${summary.manualAssetCount} 条`}
                  subtitle="独立生命周期记录 · 永不被覆盖"
                  footerLabel="维保预警"
                  footerValue={
                    summary.expiredWarrantyCount > 0 || summary.expiringWarrantyCount > 0
                      ? `过保 ${summary.expiredWarrantyCount} · 临期 ${summary.expiringWarrantyCount}`
                      : '全部正常'
                  }
                  className={canManual ? 'cursor-pointer transition-colors hover:border-primary/50' : undefined}
                  onClick={canManual ? () => switchTab('manual') : undefined}
                />
              </div>
            )}

            {collectResult && (
              <AlertBanner
                tone={collectResult.failed > 0 ? 'warning' : 'success'}
                icon={<Icon name={collectResult.failed > 0 ? 'alert' : 'check'} size={14} />}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>
                    主动采集结果：共 {collectResult.total} 台，成功 {collectResult.succeeded} 台，离线/失败 {collectResult.failed} 台。
                    {collectResult.results
                      .slice(0, 3)
                      .map((r) => `${r.deviceName || `#${r.deviceId}`}(${r.message})`)
                      .join('；')}
                  </span>
                  <button
                    type="button"
                    className="text-xs underline"
                    onClick={() => setCollectResult(null)}
                  >
                    关闭提示
                  </button>
                </div>
              </AlertBanner>
            )}

            {/* Main Left-Scope-Tree + Right 4-Tab Workbench */}
            <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
              {showScopeTree && treeOpen && (
                <AssetScopeTree
                  open={treeOpen}
                  onOpenChange={setTreeOpen}
                  scopes={{
                    location: {
                      allowed: canFilterLocation,
                      tree: locations.data?.list,
                      selected: effectiveLocationId,
                      set: (id) => {
                        setLocationId(id ? String(id) : '');
                        setPage(1);
                      },
                      failed: locations.isError,
                      loading: locations.isPending,
                      retry: () => void locations.refetch(),
                    },
                    department: {
                      allowed: departments.allowed,
                      tree: departments.query.data?.list,
                      selected: effectiveDepartmentId,
                      set: (id) => {
                        setDepartmentId(id ? String(id) : '');
                        setPage(1);
                      },
                      failed: departments.query.isError,
                      loading: departments.query.isPending,
                      retry: () => void departments.query.refetch(),
                    },
                  }}
                  rows={exactId > 0 && scopeDevicesQ.data?.list ? scopeDevicesQ.data.list : rows}
                  page={page}
                  pageCount={records.data?.pageCount}
                  waiting={records.isPending}
                  failed={records.isError}
                  device={selectedDevice}
                  selectDevice={(value) => {
                    setSelectedDevice(value);
                    setPage(1);
                  }}
                />
              )}

              <div className="min-w-0 flex-1 space-y-4">
                <Tabs
                  value={tab}
                  onValueChange={(v) => switchTab(v as WorkbenchTab)}
                  variant="underline"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-seam">
                    <TabsList className="border-b-0">
                      <TabsTrigger value="overview">资产总览</TabsTrigger>
                      {canItems && <TabsTrigger value="components">部件与外设清单</TabsTrigger>}
                      {canManual && <TabsTrigger value="manual">手工台账</TabsTrigger>}
                      {canChanges && (
                        <TabsTrigger value="changes">
                          <span>变更审计</span>
                          {summary && summary.unackedChangeCount > 0 && (
                            <Badge pill tone="warning">
                              {summary.unackedChangeCount}
                            </Badge>
                          )}
                        </TabsTrigger>
                      )}
                    </TabsList>
                    {showScopeTree && !treeOpen && (
                      <Button
                        type="button"
                        kind="secondary"
                        onClick={() => setTreeOpen(true)}
                        aria-expanded={false}
                        aria-label="展开设备范围"
                      >
                        <Icon name="filter" size={14} />
                        <span>设备范围</span>
                        {activeScopeFilters > 0 && (
                          <Badge pill tone="info">
                            {activeScopeFilters}
                          </Badge>
                        )}
                      </Button>
                    )}
                  </div>

                  <TabsContent value="overview" className="mt-4 space-y-4">
                    <DataTable
                      data={rows}
                      columns={columns}
                      getRowId={(r) => String(r.deviceId)}
                      ariaLabel="硬件资产表格"
                      storageKey="admin-hardware-table"
                      rowSelection={canCollect ? rowSelection : undefined}
                      onRowSelectionChange={canCollect ? setRowSelection : undefined}
                      enableColumnResizing
                      exportFileName="auroraops-hardware"
                      minWidthClassName="min-w-[820px]"
                      loading={records.isPending}
                      refreshing={records.isFetching}
                      onRefresh={() => void records.refetch()}
                      error={
                        records.error ? (
                          <Failed error={records.error} retry={() => void records.refetch()} />
                        ) : undefined
                      }
                      empty={{
                        title: '暂无匹配设备',
                        filtered: Boolean(
                          keyword || effectiveLocationId || effectiveDepartmentId || exactId,
                        ),
                      }}
                      toolbar={
                        <FilterBar
                          onSubmit={(e) => {
                            e.preventDefault();
                            setPage(1);
                            setKeyword(name.trim());
                          }}
                        >
                          <SearchField
                            value={name}
                            onChange={setName}
                            onClear={() => {
                              setName('');
                              setKeyword('');
                              setPage(1);
                            }}
                            placeholder="按设备名、主机名或 IP 查找…"
                            ariaLabel="按设备名、主机名或 IP 查找"
                          />
                          {canFilterLocation && locationOptions.length > 1 && (
                            <FilterDropdown
                              label="设备位置"
                              value={locationId}
                              options={locationOptions}
                              onSelect={(value) => {
                                setLocationId(value);
                                setPage(1);
                              }}
                            />
                          )}
                          <DeviceDepartmentFilter
                            value={departmentId}
                            onSelect={(value) => {
                              setDepartmentId(value);
                              setPage(1);
                            }}
                          />
                          <Button type="submit">查询</Button>
                          {(keyword ||
                            effectiveLocationId > 0 ||
                            effectiveDepartmentId > 0 ||
                            exactId > 0) && (
                            <Button
                              kind="quiet"
                              onClick={() => {
                                setName('');
                                setKeyword('');
                                setLocationId('');
                                setDepartmentId('');
                                setSelectedDevice(null);
                                setPage(1);
                              }}
                            >
                              清除筛选
                            </Button>
                          )}
                        </FilterBar>
                      }
                      pagination={
                        records.data
                          ? {
                              page,
                              pageCount: records.data.pageCount,
                              totalCount: records.data.totalCount,
                              onPageChange: setPage,
                            }
                          : undefined
                      }
                    />
                    <HardwareObservedChangesSection
                      locationId={effectiveLocationId}
                      departmentId={effectiveDepartmentId}
                      deviceId={exactId}
                      keyword={keyword}
                    />
                  </TabsContent>

                  {canItems && (
                    <TabsContent value="components" className="mt-4">
                      <HardwareComponentsTab
                        key={componentInitialCat}
                        locationId={effectiveLocationId}
                        departmentId={effectiveDepartmentId}
                        deviceId={exactId}
                        initialCategory={componentInitialCat}
                        onInspectDevice={setDrawerTarget}
                      />
                    </TabsContent>
                  )}

                  {canManual && (
                    <TabsContent value="manual" className="mt-4">
                      <ManualAssetLedgerTab
                        locationId={effectiveLocationId}
                        departmentId={effectiveDepartmentId}
                        deviceId={exactId}
                        externalCreateDeviceId={createManualDeviceId}
                        onClearExternalCreate={() => setCreateManualDeviceId(null)}
                      />
                    </TabsContent>
                  )}

                  {canChanges && (
                    <TabsContent value="changes" className="mt-4">
                      <HardwareChangesAuditTab
                        locationId={effectiveLocationId}
                        departmentId={effectiveDepartmentId}
                        deviceId={exactId}
                        keyword={keyword}
                        initialAckFilter={auditAckFilter}
                        onOpenDiff={(deviceId, deviceName) =>
                          setDiffTarget({ deviceId, deviceName })
                        }
                      />
                    </TabsContent>
                  )}
                </Tabs>
              </div>
            </div>
          </div>
        )}
      </PageContent>

      {drawerTarget && (
        <DeviceHardwareDrawer
          target={drawerTarget}
          onClose={() => setDrawerTarget(null)}
          onOpenDiff={(deviceId, deviceName) => {
            setDrawerTarget(null);
            setDiffTarget({ deviceId, deviceName });
          }}
          onAddManualAsset={(devId) => {
            setDrawerTarget(null);
            setCreateManualDeviceId(devId);
            switchTab('manual');
          }}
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
