import { useMemo, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  INVENTORY_CATEGORY_LABELS,
  USB_SUBCATEGORY_LABELS,
  listHardwareItems,
  type ObservedItemRow,
} from '../../api/inventory';
import { Badge, Button, Checkbox, cn } from '../../components/ui';
import {
  DataTable,
  FilterBar,
  SearchField,
  type DataTableColumn,
} from '../../components/patterns';
import { useSession } from '../../state/session';
import { Failed } from '../../components/patterns/QueryFeedback';
import { timeLabel } from '../../lib/device-format';
import type { HardwareDrawerTarget } from './DeviceHardwareDrawer';

const CATEGORY_PILLS: Array<{ value: string; label: string }> = [
  { value: 'all', label: '全部部件' },
  { value: 'peripherals', label: '全部外设' },
  { value: 'usb_storage', label: 'U 盘 / 移动存储' },
  { value: 'printer', label: '打印机' },
  { value: 'optical_drive', label: '光驱 (CD/DVD)' },
  { value: 'usb_device', label: 'USB 外设' },
  { value: 'cpu', label: '处理器' },
  { value: 'gpu', label: '显卡' },
  { value: 'memory', label: '内存' },
  { value: 'disk', label: '物理磁盘' },
  { value: 'nic', label: '网卡' },
  { value: 'motherboard', label: '主板 / BIOS' },
  { value: 'monitor', label: '显示器' },
];

export function HardwareComponentsTab({
  locationId,
  departmentId,
  deviceId,
  initialCategory = 'all',
  onInspectDevice,
}: {
  locationId: number;
  departmentId: number;
  deviceId: number;
  initialCategory?: string;
  onInspectDevice(target: HardwareDrawerTarget): void;
}) {
  const { session } = useSession();
  const [category, setCategory] = useState(initialCategory);
  const [searchInput, setSearchInput] = useState('');
  const [keyword, setKeyword] = useState('');
  const [includeVirtual, setIncludeVirtual] = useState(false);
  const [page, setPage] = useState(1);

  const itemsQ = useQuery({
    queryKey: ['hardware-items', session?.id, category, keyword, includeVirtual, locationId, departmentId, deviceId, page],
    enabled: Boolean(session),
    queryFn: ({ signal }) =>
      listHardwareItems(
        session!.token,
        {
          category: category === 'all' ? '' : category,
          keyword,
          includeVirtual,
          locationId,
          departmentId,
          deviceId,
          page,
          pageSize: 20,
        },
        signal,
      ),
  });

  const rows = itemsQ.data?.list ?? [];

  const columns = useMemo<DataTableColumn<ObservedItemRow>[]>(
    () => [
      {
        id: 'category',
        accessorFn: (r) => r.category,
        header: '类别',
        size: 130,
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
              : r.category === 'printer' || r.category === 'optical_drive'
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
        header: '部件 / 外设名称',
        size: 220,
        enableHiding: false,
        meta: { label: '部件 / 外设名称', cellClassName: 'font-medium text-foreground' },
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
        size: 260,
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
        size: 180,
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
        header: '所属设备',
        size: 170,
        meta: { label: '所属设备' },
        cell: ({ row }) => {
          const r = row.original;
          return (
            <button
              type="button"
              className="text-left font-medium text-foreground hover:underline"
              onClick={() =>
                onInspectDevice({
                  deviceId: r.deviceId,
                  deviceName: r.deviceName || `#${r.deviceId}`,
                  hostname: r.hostname,
                  ip: r.ip,
                })
              }
            >
              {r.deviceName || `#${r.deviceId}`}
            </button>
          );
        },
      },
      {
        id: 'locationPath',
        accessorFn: (r) => r.locationPath || '',
        header: '位置',
        size: 150,
        meta: { label: '位置' },
        cell: ({ row }) => row.original.locationPath || '—',
      },
      {
        id: 'observedAt',
        accessorFn: (r) => r.observedAt || '',
        header: '最近观测',
        size: 150,
        meta: { label: '最近观测', tabular: true, exportValue: (r) => timeLabel(r.observedAt) },
        cell: ({ row }) => (
          <span className="whitespace-nowrap text-muted-foreground tabular-nums">
            {timeLabel(row.original.observedAt)}
          </span>
        ),
      },
    ],
    [onInspectDevice],
  );

  function submitSearch(e: FormEvent) {
    e.preventDefault();
    setPage(1);
    setKeyword(searchInput.trim());
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-1.5">
        {CATEGORY_PILLS.map((pill) => (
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

      <DataTable
        data={rows}
        columns={columns}
        getRowId={(r) => String(r.id || `${r.deviceId}-${r.category}-${r.itemKey}`)}
        ariaLabel="部件与外设资产清单"
        storageKey="admin-hardware-components-table"
        enableColumnResizing
        exportFileName="auroraops-hardware-components"
        minWidthClassName="min-w-[860px]"
        loading={itemsQ.isPending}
        refreshing={itemsQ.isFetching}
        onRefresh={() => void itemsQ.refetch()}
        error={itemsQ.error ? <Failed error={itemsQ.error} retry={() => void itemsQ.refetch()} /> : undefined}
        empty={{
          title: '暂无匹配的部件或外设',
          description: '可切换分类、勾选虚拟设备，或在资产总览触发在线设备「立即采集」。',
          filtered: Boolean(keyword || category !== 'all' || locationId > 0 || departmentId > 0 || deviceId > 0),
        }}
        toolbar={
          <FilterBar onSubmit={submitSearch}>
            <SearchField
              value={searchInput}
              onChange={setSearchInput}
              onClear={() => {
                setSearchInput('');
                setKeyword('');
                setPage(1);
              }}
              placeholder="搜型号、序列号、VID:PID、MAC、打印端口或设备名…"
              ariaLabel="搜索部件或外设"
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
  );
}
