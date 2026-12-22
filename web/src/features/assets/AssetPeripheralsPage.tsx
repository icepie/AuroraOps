import { useMemo, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { RowSelectionState } from '@tanstack/react-table';
import {
  INVENTORY_CATEGORY_LABELS,
  USB_SUBCATEGORY_LABELS,
  enrollObservedItemToAsset,
  listHardwareItems,
  type ObservedItemRow,
  type UnifiedAssetRow,
} from '../../api/inventory';
import { getLocationOptions } from '../../api/operations';
import {
  Badge,
  Button,
  Checkbox,
  Icon,
  SegmentedControl,
  Tooltip,
  appToast,
  cn,
} from '../../components/ui';
import {
  DataTable,
  FilterBar,
  PageContent,
  PageHeader,
  PageShell,
  SearchField,
  type DataTableColumn,
} from '../../components/patterns';
import { useAccess } from '../../state/access';
import { useSession } from '../../state/session';
import { Failed, Unavailable } from '../admin';
import { useDeviceDepartments } from '../devices/DeviceDepartment';
import { DeviceScopeSidebar } from '../devices/DeviceScopeSidebar';
import { timeLabel } from '../devices/device-model';
import { SnapshotDiffDialog } from '../inventory/HardwareChangesAuditTab';
import { AssetDetailDrawer } from './AssetDetailDrawer';
import { AssetEditorDialog } from './AssetEditorDialog';

type SectionMode = 'peripherals' | 'components';

const PERIPHERAL_PILLS = [
  { value: 'peripherals', label: '全部外设' },
  { value: 'usb_storage', label: 'U 盘 / 移动存储' },
  { value: 'printer', label: '打印机' },
  { value: 'optical_drive', label: '光驱 (CD/DVD)' },
  { value: 'monitor', label: '显示器' },
  { value: 'usb_device', label: '其他 USB 外设' },
];

const COMPONENT_PILLS = [
  { value: 'components', label: '全部部件' },
  { value: 'cpu', label: '处理器' },
  { value: 'gpu', label: '显卡' },
  { value: 'memory', label: '内存' },
  { value: 'disk', label: '物理磁盘' },
  { value: 'nic', label: '网卡' },
  { value: 'motherboard', label: '主板 / BIOS' },
];

export function AssetPeripheralsPage() {
  const { session } = useSession();
  const { can } = useAccess();
  const queryClient = useQueryClient();

  const [section, setSection] = useState<SectionMode>('peripherals');
  const [category, setCategory] = useState('peripherals');
  const [searchInput, setSearchInput] = useState('');
  const [keyword, setKeyword] = useState('');
  const [includeVirtual, setIncludeVirtual] = useState(false);
  const [locationId, setLocationId] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [treeOpen, setTreeOpen] = useState(true);
  const [page, setPage] = useState(1);
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({});

  const [drawerRow, setDrawerRow] = useState<UnifiedAssetRow | null>(null);
  const [editing, setEditing] = useState<Parameters<typeof AssetEditorDialog>[0]['initial'] | null>(null);
  const [diffTarget, setDiffTarget] = useState<{ deviceId: number; deviceName: string } | null>(null);

  const allowed = can('/opsAsset/items');
  const canEnrollItem = can('/opsAsset/enrollItem', 'POST');
  const canFilterLocation = can('/opsLocation/option');
  const effectiveLocationId = canFilterLocation && locationId ? Number(locationId) : 0;
  const effectiveDepartmentId = can('/dept/option') && departmentId ? Number(departmentId) : 0;

  const itemsQ = useQuery({
    queryKey: [
      'hardware-items',
      session?.id,
      category,
      keyword,
      includeVirtual,
      effectiveLocationId,
      effectiveDepartmentId,
      page,
    ],
    enabled: Boolean(session && allowed),
    queryFn: ({ signal }) =>
      listHardwareItems(
        session!.token,
        {
          category,
          keyword,
          includeVirtual,
          locationId: effectiveLocationId,
          departmentId: effectiveDepartmentId,
          page,
          pageSize: 20,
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

  const enrollItemMutation = useMutation({
    mutationFn: (r: ObservedItemRow) =>
      enrollObservedItemToAsset(session!.token, {
        deviceId: r.deviceId,
        itemKey: r.itemKey,
        assetName: r.displayName,
      }),
    onSuccess: (res) => {
      appToast.success(res.created ? `已转入资产台账（${res.assetCode}）` : `已存在关联台账（${res.assetCode}）`);
      for (const k of ['hardware-items', 'unified-assets', 'asset-summary', 'hardware-summary']) {
        void queryClient.invalidateQueries({ queryKey: [k] });
      }
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '外设入账失败'),
  });

  const enrollBatchMutation = useMutation({
    mutationFn: async (items: ObservedItemRow[]) => {
      let created = 0;
      let skipped = 0;
      for (const item of items) {
        const res = await enrollObservedItemToAsset(session!.token, {
          deviceId: item.deviceId,
          itemKey: item.itemKey,
          assetName: item.displayName,
        });
        if (res.created) created++;
        else skipped++;
      }
      return { created, skipped };
    },
    onSuccess: ({ created, skipped }) => {
      setRowSelection({});
      appToast.success(
        `已完成 ${created} 件外设入账${skipped > 0 ? `（跳过 ${skipped} 件已入账）` : ''}`,
      );
      for (const k of ['hardware-items', 'unified-assets', 'asset-summary', 'hardware-summary']) {
        void queryClient.invalidateQueries({ queryKey: [k] });
      }
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '批量入账失败'),
  });

  const rows = itemsQ.data?.list ?? [];
  const itemRowId = (r: ObservedItemRow) => String(r.id || `${r.deviceId}-${r.category}-${r.itemKey}`);
  const selectedUnenrolledItems = useMemo(() => {
    const keys = new Set(
      Object.entries(rowSelection)
        .filter(([, v]) => v)
        .map(([k]) => k),
    );
    return rows.filter((r) => keys.has(itemRowId(r)) && !r.linkedAssetId);
  }, [rowSelection, rows]);

  function switchSection(next: SectionMode) {
    setSection(next);
    setCategory(next === 'peripherals' ? 'peripherals' : 'components');
    setPage(1);
    setRowSelection({});
  }

  function inspectHost(r: ObservedItemRow) {
    setDrawerRow({
      rowKey: `dev-${r.deviceId}`,
      recordKind: 'device',
      enrolled: Boolean(r.linkedAssetId),
      assetId: r.linkedAssetId ?? 0,
      assetCode: r.linkedAssetCode ?? '',
      assetName: r.deviceName || `#${r.deviceId}`,
      assetType: 'host',
      lifecycleStatus: r.linkedLifecycleStatus || 'in_use',
      isPrimary: true,
      brand: '',
      model: '',
      serialNo: '',
      specification: '',
      custodian: '',
      supplier: '',
      purchasePrice: 0,
      purchaseDate: '',
      warrantyExpireAt: '',
      source: 'discovered',
      remark: '',
      deviceId: r.deviceId,
      deviceName: r.deviceName || `#${r.deviceId}`,
      hostname: r.hostname,
      ip: r.ip,
      osName: '',
      architecture: '',
      departmentId: r.departmentId,
      locationId: r.locationId,
      locationName: '',
      locationPath: r.locationPath,
      cpu: '',
      gpu: '',
      memory: '',
      disk: '',
      peripheralsSummary: '',
      peripheralCount: 0,
      completeness: '',
      unackedChangeCount: 0,
      attachedAssetCount: 0,
      updatedAt: r.updatedAt,
    });
  }

  const columns = useMemo<DataTableColumn<ObservedItemRow>[]>(
    () => [
      {
        id: 'category',
        accessorFn: (r) => r.category,
        header: '类别',
        size: 132,
        meta: {
          label: '类别',
          exportValue: (r) =>
            r.category === 'usb_device' && r.subCategory
              ? USB_SUBCATEGORY_LABELS[r.subCategory] ?? INVENTORY_CATEGORY_LABELS[r.category] ?? r.category
              : INVENTORY_CATEGORY_LABELS[r.category] ?? r.category,
        },
        cell: ({ row }) => {
          const r = row.original;
          const label =
            r.category === 'usb_device' && r.subCategory
              ? USB_SUBCATEGORY_LABELS[r.subCategory] ?? INVENTORY_CATEGORY_LABELS[r.category] ?? r.category
              : INVENTORY_CATEGORY_LABELS[r.category] ?? r.category;
          const tone =
            r.category === 'usb_storage'
              ? 'warning'
              : r.category === 'printer' || r.category === 'optical_drive' || r.category === 'monitor'
                ? 'info'
                : 'neutral';
          return (
            <Badge pill tone={tone}>
              {label}
            </Badge>
          );
        },
      },
      {
        id: 'displayName',
        accessorFn: (r) => r.displayName,
        header: '名称',
        size: 220,
        enableHiding: false,
        meta: { label: '名称', cellClassName: 'font-medium text-foreground' },
        cell: ({ row }) => (
          <span className="block truncate" title={row.original.displayName}>
            {row.original.displayName}
            {row.original.isVirtual && (
              <Badge pill tone="neutral" className="ml-1.5">
                虚拟
              </Badge>
            )}
          </span>
        ),
      },
      {
        id: 'specSummary',
        accessorFn: (r) => r.specSummary || '',
        header: '规格 / 端口 / 能力',
        size: 250,
        meta: { label: '规格 / 端口 / 能力' },
        cell: ({ row }) => (
          <span className="block truncate text-muted-foreground" title={row.original.specSummary}>
            {row.original.specSummary || '—'}
          </span>
        ),
      },
      {
        id: 'serialNo',
        accessorFn: (r) => r.serialNo || r.itemKey || '',
        header: '序列号 / 唯一标识',
        size: 165,
        meta: { label: '序列号 / 唯一标识', mono: true },
        cell: ({ row }) => (
          <code className="block truncate text-[11px]" title={row.original.serialNo || row.original.itemKey}>
            {row.original.serialNo || row.original.itemKey || '—'}
          </code>
        ),
      },
      {
        id: 'device',
        accessorFn: (r) => r.deviceName || `#${r.deviceId}`,
        header: '所属终端 / 位置',
        size: 185,
        meta: { label: '所属终端 / 位置' },
        cell: ({ row }) => {
          const r = row.original;
          return (
            <div className="min-w-0 text-xs">
              <button
                type="button"
                className="block truncate font-medium text-foreground hover:text-primary hover:underline"
                onClick={() => inspectHost(r)}
              >
                {r.deviceName || `#${r.deviceId}`}
              </button>
              <div className="truncate text-[11px] text-muted-foreground">
                {r.locationPath || r.ip || '—'}
              </div>
            </div>
          );
        },
      },
      {
        id: 'reconcile',
        accessorFn: (r) => r.linkedAssetCode || '未入账',
        header: '台账对账',
        size: 140,
        meta: { label: '台账对账' },
        cell: ({ row }) => {
          const r = row.original;
          if (r.linkedAssetId) {
            return (
              <Badge pill tone="positive">
                已入账 {r.linkedAssetCode ? `· ${r.linkedAssetCode}` : ''}
              </Badge>
            );
          }
          if (section === 'peripherals' && canEnrollItem) {
            return (
              <Tooltip label="一键将该外设登记到资产台账">
                <button
                  type="button"
                  disabled={enrollItemMutation.isPending}
                  onClick={() => enrollItemMutation.mutate(r)}
                  className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-primary/35 bg-primary/10 px-2.5 text-xs font-medium text-primary transition-colors hover:bg-primary/20 disabled:opacity-50"
                >
                  <Icon name="plus" size={12} />
                  <span>入账登记</span>
                </button>
              </Tooltip>
            );
          }
          return <span className="text-xs text-muted-foreground">未入账</span>;
        },
      },
      {
        id: 'observedAt',
        accessorFn: (r) => r.observedAt || '',
        header: '最近观测',
        size: 145,
        meta: { label: '最近观测', tabular: true, exportValue: (r) => timeLabel(r.observedAt) },
        cell: ({ row }) => (
          <span className="whitespace-nowrap text-xs text-muted-foreground tabular-nums">
            {timeLabel(row.original.observedAt)}
          </span>
        ),
      },
    ],
    [section, canEnrollItem, enrollItemMutation],
  );

  const pills = section === 'peripherals' ? PERIPHERAL_PILLS : COMPONENT_PILLS;
  const showSidebar = canFilterLocation || departments.allowed;

  return (
    <PageShell>
      <PageHeader
        title="外设与部件"
        subtitle="分离盘点终端接入外设（U 盘 / 打印机 / 光驱 / 显示器 / USB）与主机核心硬件部件，支持外设一键转入资产台账。"
        actions={
          allowed && (
            <SegmentedControl
              ariaLabel="切换外设清单与核心部件"
              value={section}
              onChange={(v) => switchSection(v as SectionMode)}
              options={[
                { value: 'peripherals', label: '外设清单' },
                { value: 'components', label: '核心部件' },
              ]}
            />
          )
        }
      />

      <PageContent>
        {!allowed ? (
          <Unavailable />
        ) : (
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
              <div className="flex flex-wrap items-center gap-1.5">
                {pills.map((pill) => (
                  <button
                    key={pill.value}
                    type="button"
                    onClick={() => {
                      setCategory(pill.value);
                      setPage(1);
                    }}
                    className={cn(
                      'rounded-md border px-2.5 py-1 text-xs font-medium transition-colors',
                      category === pill.value
                        ? 'border-primary bg-primary text-primary-foreground'
                        : 'border-border-seam bg-card text-muted-foreground hover:border-border hover:text-foreground',
                    )}
                  >
                    {pill.label}
                  </button>
                ))}
              </div>

              {section === 'peripherals' && canEnrollItem && selectedUnenrolledItems.length > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/30 bg-primary/5 px-3.5 py-2 text-xs">
                  <span className="font-medium text-foreground">
                    已勾选 {selectedUnenrolledItems.length} 件待入账外设
                  </span>
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      kind="primary"
                      disabled={enrollBatchMutation.isPending}
                      onClick={() => enrollBatchMutation.mutate(selectedUnenrolledItems)}
                      className="whitespace-nowrap"
                    >
                      <Icon name="plus" size={13} />
                      <span>
                        {enrollBatchMutation.isPending
                          ? '批量入账中…'
                          : `批量入账登记 (${selectedUnenrolledItems.length})`}
                      </span>
                    </Button>
                    <Button type="button" kind="quiet" onClick={() => setRowSelection({})}>
                      取消选择
                    </Button>
                  </div>
                </div>
              )}

              <DataTable
                data={rows}
                columns={columns}
                getRowId={itemRowId}
                ariaLabel="外设与部件清单表格"
                storageKey={`auroraops-asset-${section}-table`}
                selectable={section === 'peripherals' && canEnrollItem}
                rowSelection={rowSelection}
                onRowSelectionChange={setRowSelection}
                enableColumnResizing
                exportFileName={`auroraops-${section}`}
                minWidthClassName="min-w-[860px]"
                loading={itemsQ.isPending}
                refreshing={itemsQ.isFetching}
                onRefresh={() => void itemsQ.refetch()}
                error={itemsQ.error ? <Failed error={itemsQ.error} retry={() => void itemsQ.refetch()} /> : undefined}
                empty={{
                  title: section === 'peripherals' ? '暂无匹配外设记录' : '暂无匹配硬件部件',
                  description: '可切换子分类、勾选虚拟设备，或在资产台账中对在线终端触发重新采集。',
                  filtered: Boolean(keyword || effectiveLocationId > 0 || effectiveDepartmentId > 0),
                }}
                toolbar={
                  <FilterBar
                    onSubmit={(e: FormEvent) => {
                      e.preventDefault();
                      setPage(1);
                      setKeyword(searchInput.trim());
                    }}
                  >
                    <SearchField
                      value={searchInput}
                      onChange={setSearchInput}
                      onClear={() => {
                        setSearchInput('');
                        setKeyword('');
                        setPage(1);
                      }}
                      placeholder="搜型号、序列号、VID:PID、MAC、打印端口或所属设备…"
                      ariaLabel="搜索外设或部件"
                    />
                    <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
                      <Checkbox
                        checked={includeVirtual}
                        onCheckedChange={(checked) => {
                          setIncludeVirtual(checked);
                          setPage(1);
                        }}
                      />
                      <span>包含虚拟打印机 / 虚拟网卡</span>
                    </label>
                    <Button type="submit">查询</Button>
                  </FilterBar>
                }
                pagination={
                  itemsQ.data
                    ? {
                        page,
                        pageCount: itemsQ.data.pageCount,
                        totalCount: itemsQ.data.totalCount,
                        onPageChange: setPage,
                      }
                    : undefined
                }
              />
            </div>
          </div>
        )}
      </PageContent>

      <AssetDetailDrawer
        row={drawerRow}
        initialTab="peripherals"
        onClose={() => setDrawerRow(null)}
        onEdit={(asset) => setEditing(asset)}
        onOpenDiff={(devId, devName) => setDiffTarget({ deviceId: devId, deviceName: devName })}
      />

      {editing && session && (
        <AssetEditorDialog
          initial={editing}
          token={session.token}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void itemsQ.refetch();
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
