import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { ApiError } from '../../api/client';
import type { DeviceFilters, DeviceRow } from '../../api/contracts';
import { getDeviceGroups, getDevices, getLocationOptions } from '../../api/operations';
import { flattenLocationChoices } from '../locations/data';
import { Badge, Button, Feedback, Icon } from '../../components/ui';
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
import { overlayDeviceStatuses } from './status-stream';
import { useDeviceStatus } from './use-device-status';
import { DeviceDepartmentFilter } from './DeviceDepartment';
import { deviceId, missing, statusText, timeLabel } from './device-model';

function parsePage(value: string | null): number {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 && n <= 1_000_000 ? n : 1;
}

function readFilters(params: URLSearchParams): DeviceFilters {
  const status = params.get('status');
  const size = Number(params.get('size'));
  return {
    name: (params.get('name') ?? '').slice(0, 128),
    status: status === '1' || status === '2' ? status : '',
    groupId: deviceId(params.get('group') ?? undefined) ?? '',
    locationId: deviceId(params.get('location') ?? undefined) ?? '',
    departmentId: params.get('department') ?? '',
    page: parsePage(params.get('page')),
    pageSize: [10, 20, 50].includes(size) ? size : 20,
  };
}

function writeFilters(filters: DeviceFilters): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.name.trim()) params.set('name', filters.name.trim());
  if (filters.status) params.set('status', filters.status);
  if (filters.groupId) params.set('group', filters.groupId);
  if (filters.locationId) params.set('location', filters.locationId);
  if (filters.departmentId) params.set('department', filters.departmentId);
  if (filters.page > 1) params.set('page', String(filters.page));
  if (filters.pageSize !== 20) params.set('size', String(filters.pageSize));
  return params;
}

function formatPlatform(device: DeviceRow) {
  return [device.osName, device.architecture].filter(Boolean).join(' · ') || '—';
}

const statusFilters = [
  { value: '', label: '全部状态' },
  { value: '1', label: '启用' },
  { value: '2', label: '停用' },
];

export function DevicesPage() {
  const { session, invalidate } = useSession();
  const [params, setParams] = useSearchParams();
  const { can, canDeviceDetail } = useAccess();
  const canFilterGroup = can('/opsDeviceGroup/option');
  const canFilterLocation = can('/opsLocation/option');
  const filters = readFilters(params);
  if (!canFilterGroup) filters.groupId = '';
  if (!canFilterLocation) filters.locationId = '';
  if (!can('/dept/option')) filters.departmentId = '';
  const [search, setSearch] = useState(filters.name);
  const location = useLocation();

  useEffect(() => setSearch(filters.name), [filters.name]);
  const token = session?.token;
  const devices = useQuery({
    queryKey: ['devices', session?.id, filters],
    queryFn: ({ signal }) => getDevices(token!, filters, signal),
    enabled: Boolean(token),
  });
  const groups = useQuery({
    queryKey: ['device-groups', session?.id],
    queryFn: ({ signal }) => getDeviceGroups(token!, signal),
    enabled: Boolean(token) && canFilterGroup,
    staleTime: 90_000,
  });
  const locations = useQuery({
    queryKey: ['ops-location-options', session?.id],
    queryFn: ({ signal }) => getLocationOptions(token!, signal),
    enabled: Boolean(token) && canFilterLocation,
    staleTime: 90_000,
  });

  useEffect(() => {
    if (devices.error instanceof ApiError && devices.error.code === 401) invalidate();
  }, [devices.error, invalidate]);

  function update(change: Partial<DeviceFilters>, keepPage = false) {
    setParams(writeFilters({ ...filters, page: keepPage ? filters.page : 1, ...change }));
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    update({ name: search });
  }

  function clearFilters() {
    setSearch('');
    update({ name: '', status: '', groupId: '', locationId: '', departmentId: '' });
  }

  const page = devices.data;
  const baseline = page?.list ?? [];
  const live = useDeviceStatus(
    devices.isError ? undefined : token,
    writeFilters(filters).toString(),
    baseline.map((row) => row.id),
  );
  const rows = overlayDeviceStatuses(baseline, live);
  const total = page?.totalCount;
  const pageCount = page?.pageCount ?? 0;
  const applied = Boolean(filters.name || filters.status || filters.groupId || filters.locationId || filters.departmentId);
  const groupOptions = [
    { label: '全部分组', value: '' },
    ...(groups.data ?? []).map((group) => ({ label: group.label, value: String(group.value) })),
  ];
  const locationOptions = [
    { label: '全部位置', value: '' },
    ...flattenLocationChoices(locations.data?.list).map(({ item, depth }) => ({
      label: `${'　'.repeat(depth)}${item.label}`,
      value: String(item.value),
    })),
  ];
  const activeFilterSummary = [
    filters.name ? `关键词「${filters.name}」` : '',
    filters.status
      ? `状态「${statusFilters.find((item) => item.value === filters.status)?.label ?? filters.status}」`
      : '',
    filters.groupId
      ? `分组「${groupOptions.find((item) => item.value === filters.groupId)?.label ?? filters.groupId}」`
      : '',
    filters.locationId
      ? `位置「${locationOptions.find((item) => item.value === filters.locationId)?.label.trim() ?? filters.locationId}」`
      : '',
    filters.departmentId ? '部门筛选' : '',
  ]
    .filter(Boolean)
    .join('、');

  const canDetail = canDeviceDetail();

  const columns = useMemo<DataTableColumn<DeviceRow>[]>(
    () => [
      {
        id: 'name',
        accessorFn: (row) => row.name || row.hostname || '',
        header: '设备',
        size: 260,
        enableHiding: false,
        meta: {
          label: '设备',
          cellClassName: 'text-foreground',
          exportValue: (row) => [row.name || '未命名设备', row.ip].filter(Boolean).join(' '),
        },
        cell: ({ row }) => {
          const device = row.original;
          const id = deviceId(String(device.id));
          const displayName = device.name || '未命名设备';
          const hostname =
            device.hostname && device.hostname !== displayName ? device.hostname : '';
          const ip = device.ip || '';
          const identityTitle = [displayName, ip, hostname].filter(Boolean).join(' · ');
          return (
            <div className="flex min-w-[160px] max-w-[320px] items-center gap-2.5 py-0.5 sm:min-w-[200px]">
              <span
                aria-hidden="true"
                className="hidden size-8 shrink-0 items-center justify-center rounded-md border border-border-seam bg-surface-raised-solid text-muted-foreground sm:flex"
              >
                <Icon name="device" size={14} />
              </span>
              <div className="min-w-0 flex-1 space-y-0.5" title={identityTitle}>
                <div className="truncate text-sm font-medium leading-5 text-foreground">
                  {id && canDetail ? (
                    <Link
                      to={`/devices/${id}`}
                      state={{ returnTo: '/devices' + location.search }}
                      className="block truncate rounded-sm underline-offset-2 hover:underline focus-visible:underline"
                    >
                      {displayName}
                    </Link>
                  ) : (
                    <span className="block truncate">{displayName}</span>
                  )}
                </div>
                {(ip || hostname) && (
                  <div className="flex min-w-0 items-center gap-1.5 font-mono text-xs leading-4">
                    {ip && (
                      <span className="min-w-0 shrink-0 max-w-full truncate tabular-nums text-muted-foreground">{ip}</span>
                    )}
                    {ip && hostname && (
                      <span aria-hidden="true" className="shrink-0 text-subtle-foreground">
                        ·
                      </span>
                    )}
                    {hostname && (
                      <span className="min-w-0 truncate text-subtle-foreground">{hostname}</span>
                    )}
                  </div>
                )}
              </div>
            </div>
          );
        },
      },
      {
        id: 'online',
        accessorFn: (row) => (row.online ? 1 : 0),
        header: '连接',
        size: 100,
        meta: {
          label: '连接状态',
          exportValue: (row) => (row.online ? '在线' : '离线'),
        },
        cell: ({ row }) => (
          <Badge dot tone={row.original.online ? 'positive' : 'neutral'}>
            {row.original.online ? '在线' : '离线'}
          </Badge>
        ),
      },
      {
        id: 'platform',
        accessorFn: (row) => formatPlatform(row),
        header: '平台',
        size: 170,
        meta: { label: '平台' },
        cell: ({ row }) => {
          const platform = formatPlatform(row.original);
          return (
            <span className="block truncate text-muted-foreground" title={platform}>
              {platform}
            </span>
          );
        },
      },
      {
        id: 'groupName',
        accessorFn: (row) => row.groupName || '',
        header: '分组',
        size: 140,
        meta: { label: '分组', exportValue: (row) => missing(row.groupName) },
        cell: ({ row }) => {
          const group = missing(row.original.groupName);
          return (
            <span className="block truncate" title={group}>
              {group}
            </span>
          );
        },
      },
      {
        id: 'location',
        accessorFn: (row) => row.locationPath || row.locationName || row.location || '',
        header: '位置',
        size: 180,
        meta: {
          label: '位置',
          exportValue: (row) => missing(row.locationPath || row.locationName || row.location),
        },
        cell: ({ row }) => {
          const locText = missing(
            row.original.locationPath || row.original.locationName || row.original.location,
          );
          return (
            <span className="block truncate" title={locText}>
              {locText}
            </span>
          );
        },
      },
      {
        id: 'heartbeatAt',
        accessorFn: (row) => row.heartbeatAt || '',
        header: '最近心跳',
        size: 170,
        meta: { label: '最近心跳', tabular: true, exportValue: (row) => timeLabel(row.heartbeatAt) },
        cell: ({ row }) => (
          <span className="whitespace-nowrap tabular-nums">
            {timeLabel(row.original.heartbeatAt)}
          </span>
        ),
      },
      {
        id: 'status',
        accessorFn: (row) => row.status,
        header: '启用状态',
        size: 110,
        meta: { label: '启用状态', exportValue: (row) => statusText(row.status) },
        cell: ({ row }) => (
          <Badge pill tone={row.original.status === 2 ? 'warning' : 'neutral'}>
            {statusText(row.original.status)}
          </Badge>
        ),
      },
    ],
    [canDetail, location.search],
  );

  return (
    <PageShell>
      <PageHeader
        title="设备目录"
        subtitle="查看和管理已登记运维设备、在线心跳与分组状态。"
        count={total !== undefined ? `${total.toLocaleString('zh-CN')} 台` : undefined}
      />

      <PageContent size="wide">
        <DataTable
          data={rows}
          columns={columns}
          getRowId={(row) => String(row.id)}
          ariaLabel="设备列表"
          storageKey="devices-table"
          enableColumnResizing
          exportFileName="auroraops-devices"
          loading={devices.isPending}
          loadingLabel="正在加载设备"
          refreshing={devices.isFetching}
          onRefresh={() => void devices.refetch()}
          error={
            devices.isError ? (
              <Feedback
                title={
                  devices.error instanceof ApiError && devices.error.code === 403
                    ? '无权查看设备'
                    : '无法加载设备'
                }
                retry={() => void devices.refetch()}
              >
                {devices.error.message}
              </Feedback>
            ) : undefined
          }
          toolbar={
            <FilterBar aria-label="筛选设备" onSubmit={submit}>
              <div className="flex w-full min-w-0 flex-1 flex-wrap items-center gap-2 sm:flex-nowrap md:w-auto md:min-w-[260px] md:max-w-md">
                <div className="min-w-0 flex-1">
                  <SearchField
                    value={search}
                    onChange={setSearch}
                    onClear={() => {
                      setSearch('');
                      update({ name: '' });
                    }}
                    placeholder="按名称、主机名或 IP 搜索…"
                    ariaLabel="按设备名称、主机名或 IP 搜索"
                    className="w-full min-w-0 sm:max-w-none"
                    disabled={devices.isPending}
                  />
                </div>
                <Button type="submit" disabled={devices.isPending}>
                  搜索
                </Button>
              </div>
              <div className="flex w-full flex-wrap items-center gap-2 md:w-auto">
                <FilterDropdown
                  label="设备启用状态"
                  value={filters.status}
                  options={statusFilters}
                  onSelect={(value) => {
                    if (value === '' || value === '1' || value === '2') update({ status: value });
                  }}
                />
                {canFilterGroup && groupOptions.length > 1 && (
                  <FilterDropdown
                    label="设备分组"
                    value={filters.groupId}
                    options={groupOptions}
                    onSelect={(value) => update({ groupId: value })}
                  />
                )}
                {canFilterLocation && locationOptions.length > 1 && (
                  <FilterDropdown
                    label="设备位置"
                    value={filters.locationId ?? ''}
                    options={locationOptions}
                    onSelect={(value) => update({ locationId: value })}
                  />
                )}
                <DeviceDepartmentFilter value={filters.departmentId ?? ''} onSelect={(departmentId) => update({ departmentId })} />
                {applied && (
                  <Button type="button" kind="quiet" onClick={clearFilters}>
                    清除筛选
                  </Button>
                )}
              </div>
            </FilterBar>
          }
          empty={{
            title:
              filters.page > 1
                ? '这一页没有设备'
                : applied
                  ? '没有匹配的设备'
                  : '暂无设备',
            filtered: applied,
            description:
              filters.page > 1
                ? applied
                  ? `第 ${filters.page} 页没有符合${activeFilterSummary}的设备，可返回第一页或清除筛选。`
                  : `第 ${filters.page} 页暂无设备记录，可能总页数已变化，请返回第一页查看。`
                : applied
                  ? `未找到符合${activeFilterSummary}的设备，请调整关键词或重置筛选条件后重试。`
                  : '服务端尚未登记运维设备；设备接入并上报心跳后会自动显示在此目录中。',
            action:
              filters.page > 1 ? (
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <Button type="button" onClick={() => update({ page: 1 }, true)}>
                    返回第一页
                  </Button>
                  {applied && (
                    <Button type="button" kind="quiet" onClick={clearFilters}>
                      清除筛选
                    </Button>
                  )}
                </div>
              ) : applied ? (
                <Button type="button" kind="quiet" onClick={clearFilters}>
                  清除筛选
                </Button>
              ) : (
                <Button
                  type="button"
                  kind="quiet"
                  onClick={() => void devices.refetch()}
                  disabled={devices.isFetching}
                >
                  刷新列表
                </Button>
              ),
          }}
          pagination={{
            page: page?.page ?? filters.page,
            pageCount,
            totalCount: total,
            pageSize: filters.pageSize,
            onPageChange: (next) => update({ page: next }, true),
            onPageSizeChange: (size) => update({ pageSize: size }),
          }}
        />
      </PageContent>
    </PageShell>
  );
}
