import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { ApiError } from '../../api/client';
import type { DeviceFilters, DeviceRow } from '../../api/contracts';
import { getDeviceGroups, getDevices } from '../../api/operations';
import { Input } from '../../components/bb/input';
import { Badge, Button, cn, Empty, Feedback, Icon, IconButton, MenuContent, MenuGroup, MenuRadioItem, MenuRoot, MenuTrigger, PendingRows, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../components/ui';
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

const statusFilters = [{ value: '', label: '全部状态' }, { value: '1', label: '启用' }, { value: '2', label: '停用' }];

function FilterMenu({ label, value, options, select }: {
  label: string; value: string; options: { label: string; value: string }[]; select(value: string): void;
}) {
  return <MenuRoot>
    <MenuTrigger asChild>
      <Button aria-label={label} className="filter-trigger">
        <Icon name="filter" size={14} /><span>{options.find((option) => option.value === value)?.label ?? label}</span><Icon name="down" size={13} />
      </Button>
    </MenuTrigger>
    <MenuContent align="start">
      <MenuGroup value={value} onValueChange={select}>{options.map((option) =>
        <MenuRadioItem key={option.value} value={option.value}>{option.label}</MenuRadioItem>)}</MenuGroup>
    </MenuContent>
  </MenuRoot>;
}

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
  const nextAvailable = page !== undefined && filters.page < pageCount;
  const groupOptions = [{ label: '全部分组', value: '' }, ...(groups.data ?? []).map((group) => ({ label: group.label, value: String(group.value) }))];

  return (
    <div className="page devices-page">
      <div className="page-heading">
        <div className="heading-title"><h1>设备目录</h1>{total !== undefined && <span className="result-count" aria-live="polite">{total.toLocaleString('zh-CN')} 台</span>}</div>
        <div className="heading-actions">
          <IconButton icon="rows" label="紧凑行高" aria-pressed={compact} onClick={toggleDensity} />
          <IconButton icon="refresh" label="刷新设备" onClick={() => void devices.refetch()} disabled={devices.isFetching} spinning={devices.isFetching} />
        </div>
      </div>

      <section className="devices-panel" aria-label="设备列表" aria-busy={devices.isFetching}>
        <form className="list-toolbar" role="search" aria-label="筛选设备" onSubmit={submit}>
          <div className="search-wrap">
            <Input className="h-full min-w-0 border-0 px-0 py-0" aria-label="按设备名称、主机名或 IP 搜索" value={search} onChange={(event) => setSearch(event.target.value)} maxLength={128} placeholder="搜索设备…" />
            <IconButton icon="search" label="搜索设备" type="submit" disabled={devices.isPending} />
          </div>
          <FilterMenu label="设备启用状态" value={filters.status} options={statusFilters} select={(value) => {
            if (value === '' || value === '1' || value === '2') update({ status: value });
          }} />
          {canFilterGroup && groupOptions.length > 1 && <FilterMenu label="设备分组" value={filters.groupId} options={groupOptions} select={(value) => update({ groupId: value })} />}
          {applied && <Button kind="quiet" onClick={() => update({ name: '', status: '', groupId: '' })}>清除筛选</Button>}
        </form>

        {devices.isPending ? <PendingRows /> : devices.isError ? (
          <div className="panel-feedback"><Feedback title={devices.error instanceof ApiError && devices.error.code === 403 ? '无权查看设备' : '无法加载设备'} retry={() => void devices.refetch()}>{devices.error.message}</Feedback></div>
        ) : (
          <div className="table-scroll" tabIndex={0} role="region" aria-label="设备表格（可横向滚动）">
            <table className={cn('device-table', compact && 'device-table--compact')}>
              <caption className="sr-only">设备列表</caption>
              <thead><tr><th scope="col">设备</th><th scope="col">连接</th><th scope="col" className="adapt-table">平台</th><th scope="col" className="adapt-table">分组</th><th scope="col" className="adapt-table">最近心跳</th><th scope="col">启用状态</th></tr></thead>
              <tbody>{rows.length === 0 ? <tr className="empty-row"><td colSpan={6}>
                <Empty
                  title={applied ? '没有匹配的设备' : filters.page > 1 ? '这一页没有设备' : '暂无设备'}
                  filtered={applied}
                  text={!applied && filters.page === 1 ? '服务端尚未登记设备。' : undefined}
                  action={filters.page > 1 ? <Button onClick={() => update({ page: 1 }, true)}>返回第一页</Button> : undefined}
                />
              </td></tr> : rows.map((device) => {
                const id = deviceId(String(device.id));
                const identifier = [device.hostname && device.hostname !== device.name ? device.hostname : '', device.ip].filter(Boolean).join(' · ');
                return <tr key={device.id}>
                  <th scope="row"><div className="device-cell"><span className="device-icon"><Icon name="device" size={17} /></span><div><strong>{id && canDeviceDetail() ? <Link to={`/devices/${id}`} state={{ returnTo: '/devices' + location.search }}>{device.name || '未命名设备'}</Link> : device.name}</strong>{identifier && <small>{identifier}</small>}</div></div></th>
                  <td><Badge dot tone={device.online ? 'positive' : 'neutral'}>{device.online ? '在线' : '离线'}</Badge></td>
                  <td className="adapt-table">{formatPlatform(device)}</td>
                  <td className="adapt-table">{missing(device.groupName)}</td>
                  <td className="time-cell adapt-table">{timeLabel(device.heartbeatAt)}</td>
                  <td><Badge tone={device.status === 2 ? 'warning' : 'neutral'}>{statusText(device.status)}</Badge></td>
                </tr>;
              })}</tbody>
            </table>
          </div>
        )}

        <footer className="panel-footer">
          <p aria-live="polite">{page ? `第 ${page.page} 页${pageCount ? ` / ${pageCount}` : ''}` : '—'}</p>
          <div className="pagination">
            <label className="sr-only" htmlFor="page-size">每页显示设备数</label>
            <Select value={String(filters.pageSize)} onValueChange={(value) => update({ pageSize: Number(value) })}>
              <SelectTrigger id="page-size" className="h-[29px] w-auto gap-1 px-2 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="10">10 条 / 页</SelectItem>
                <SelectItem value="20">20 条 / 页</SelectItem>
                <SelectItem value="50">50 条 / 页</SelectItem>
              </SelectContent>
            </Select>
            <IconButton icon="prev" label="上一页" onClick={() => update({ page: filters.page - 1 }, true)} disabled={filters.page <= 1 || devices.isPending} />
            <IconButton icon="next" label="下一页" onClick={() => update({ page: filters.page + 1 }, true)} disabled={!nextAvailable || devices.isPending} />
          </div>
        </footer>
      </section>
    </div>
  );
}
