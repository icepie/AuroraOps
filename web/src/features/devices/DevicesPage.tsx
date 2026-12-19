import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { ApiError } from '../../api/client';
import type { DeviceFilters, DeviceRow } from '../../api/contracts';
import { getDeviceGroups, getDevices } from '../../api/operations';
import {
  Badge,
  Button,
  Card,
  DataTableWrap,
  Empty,
  Feedback,
  Icon,
  IconButton,
  PendingRows,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../components/ui';
import {
  FilterBar,
  FilterDropdown,
  PageContent,
  PageHeader,
  PageShell,
  PageToolbar,
  PaginationBar,
  SearchField,
} from '../../components/patterns';
import { useAccess } from '../../state/access';
import { useSession } from '../../state/session';
import { useWorkspace } from '../../state/workspace';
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
    page: parsePage(params.get('page')),
    pageSize: [10, 20, 50].includes(size) ? size : 20,
  };
}

function writeFilters(filters: DeviceFilters): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.name.trim()) params.set('name', filters.name.trim());
  if (filters.status) params.set('status', filters.status);
  if (filters.groupId) params.set('group', filters.groupId);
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
  const filters = readFilters(params);
  if (!canFilterGroup) filters.groupId = '';
  const [search, setSearch] = useState(filters.name);
  const location = useLocation();
  const compact = useWorkspace((state) => state.compactRows);
  const toggleDensity = useWorkspace((state) => state.toggleDensity);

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

  const page = devices.data;
  const rows = page?.list ?? [];
  const total = page?.totalCount;
  const pageCount = page?.pageCount ?? 0;
  const applied = Boolean(filters.name || filters.status || filters.groupId);
  const groupOptions = [
    { label: '全部分组', value: '' },
    ...(groups.data ?? []).map((group) => ({ label: group.label, value: String(group.value) })),
  ];

  return (
    <PageShell>
      <PageHeader
        title="设备目录"
        subtitle="查看和管理已登记运维设备、在线心跳与分组状态。"
        count={total !== undefined ? `${total.toLocaleString('zh-CN')} 台` : undefined}
        actions={
          <>
            <IconButton icon="rows" label="紧凑行高" aria-pressed={compact} onClick={toggleDensity} />
            <IconButton
              icon="refresh"
              label="刷新设备"
              onClick={() => void devices.refetch()}
              disabled={devices.isFetching}
              spinning={devices.isFetching}
            />
          </>
        }
      />

      <PageToolbar>
        <FilterBar aria-label="筛选设备" onSubmit={submit}>
          <SearchField
            value={search}
            onChange={setSearch}
            onClear={() => {
              setSearch('');
              update({ name: '' });
            }}
            placeholder="按名称、主机名或 IP 搜索…"
            ariaLabel="按设备名称、主机名或 IP 搜索"
            disabled={devices.isPending}
          />
          <Button type="submit" disabled={devices.isPending}>
            搜索
          </Button>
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
          {applied && (
            <Button kind="quiet" onClick={() => update({ name: '', status: '', groupId: '' })}>
              清除筛选
            </Button>
          )}
        </FilterBar>
      </PageToolbar>

      <PageContent>
        {devices.isPending ? (
          <Card>
            <PendingRows label="正在加载设备" />
          </Card>
        ) : devices.isError ? (
          <Feedback
            title={devices.error instanceof ApiError && devices.error.code === 403 ? '无权查看设备' : '无法加载设备'}
            retry={() => void devices.refetch()}
          >
            {devices.error.message}
          </Feedback>
        ) : (
          <Card className="overflow-hidden" aria-busy={devices.isFetching}>
            <DataTableWrap label="设备表格（可横向滚动）">
              <Table compact={compact}>
                <caption className="sr-only">设备列表</caption>
                <TableHeader>
                  <TableRow>
                    <TableHead>设备</TableHead>
                    <TableHead>连接</TableHead>
                    <TableHead>平台</TableHead>
                    <TableHead>分组</TableHead>
                    <TableHead>最近心跳</TableHead>
                    <TableHead>启用状态</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.length === 0 ? (
                    <TableRow className="hover:bg-transparent">
                      <TableCell colSpan={6} className="p-0">
                        <Empty
                          title={applied ? '没有匹配的设备' : filters.page > 1 ? '这一页没有设备' : '暂无设备'}
                          filtered={applied}
                          text={!applied && filters.page === 1 ? '服务端尚未登记设备。' : undefined}
                          action={
                            filters.page > 1 ? (
                              <Button onClick={() => update({ page: 1 }, true)}>返回第一页</Button>
                            ) : undefined
                          }
                        />
                      </TableCell>
                    </TableRow>
                  ) : (
                    rows.map((device) => {
                      const id = deviceId(String(device.id));
                      const identifier = [
                        device.hostname && device.hostname !== device.name ? device.hostname : '',
                        device.ip,
                      ]
                        .filter(Boolean)
                        .join(' · ');
                      return (
                        <TableRow key={device.id}>
                          <TableCell className="text-foreground">
                            <div className="flex min-w-[140px] max-w-[300px] items-center gap-2.5">
                              <span className="hidden size-7 shrink-0 items-center justify-center rounded-md border border-border-seam bg-surface-raised-solid text-muted-foreground sm:flex">
                                <Icon name="device" size={14} />
                              </span>
                              <div className="min-w-0">
                                <div className="truncate font-medium text-foreground">
                                  {id && canDeviceDetail() ? (
                                    <Link
                                      to={`/devices/${id}`}
                                      state={{ returnTo: '/devices' + location.search }}
                                      className="hover:underline"
                                    >
                                      {device.name || '未命名设备'}
                                    </Link>
                                  ) : (
                                    device.name || '未命名设备'
                                  )}
                                </div>
                                {identifier && (
                                  <div className="truncate font-mono text-[11px] text-subtle-foreground">
                                    {identifier}
                                  </div>
                                )}
                              </div>
                            </div>
                          </TableCell>
                          <TableCell>
                            <Badge dot tone={device.online ? 'positive' : 'neutral'}>
                              {device.online ? '在线' : '离线'}
                            </Badge>
                          </TableCell>
                          <TableCell className="truncate">{formatPlatform(device)}</TableCell>
                          <TableCell className="truncate">{missing(device.groupName)}</TableCell>
                          <TableCell className="whitespace-nowrap tabular-nums">
                            {timeLabel(device.heartbeatAt)}
                          </TableCell>
                          <TableCell>
                            <Badge pill tone={device.status === 2 ? 'warning' : 'neutral'}>
                              {statusText(device.status)}
                            </Badge>
                          </TableCell>
                        </TableRow>
                      );
                    })
                  )}
                </TableBody>
              </Table>
            </DataTableWrap>

            <PaginationBar
              page={page?.page ?? filters.page}
              pageCount={pageCount}
              totalCount={total}
              pageSize={filters.pageSize}
              onPageChange={(next) => update({ page: next }, true)}
              onPageSizeChange={(size) => update({ pageSize: size })}
              disabled={devices.isPending}
            />
          </Card>
        )}
      </PageContent>
    </PageShell>
  );
}
