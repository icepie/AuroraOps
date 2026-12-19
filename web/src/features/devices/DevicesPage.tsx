import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { ApiError } from '../../api/client';
import type { DeviceFilters, DeviceRow } from '../../api/contracts';
import { getDeviceGroups, getDevices } from '../../api/operations';
import { Badge, Button, Empty, Feedback, Icon, PendingRows } from '../../components/ui';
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

export function DevicesPage() {
  const { session, invalidate } = useSession();
  const [params, setParams] = useSearchParams();
  const filters = readFilters(params);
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
    enabled: Boolean(token),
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
  const online = rows.filter((row) => row.online).length;
  const nextAvailable = page !== undefined && filters.page < pageCount;

  return (
    <div className="page">
      <div className="page-heading">
        <div><p className="eyebrow">设备管理</p><h1>设备目录</h1><p>查看设备、分组、运行状态与最近通信记录。</p></div>
        <Button onClick={() => void devices.refetch()} disabled={devices.isFetching}>
          <Icon name="refresh" className={devices.isFetching ? 'is-spinning' : undefined} size={17} />
          {devices.isFetching ? '正在刷新…' : '刷新'}
        </Button>
      </div>

      <div className="metric-grid" aria-label="列表摘要">
        <section className="metric"><span className="metric-label"><Icon name="device" />匹配设备</span><strong>{total?.toLocaleString('zh-CN') ?? '—'}</strong><span>当前查询的总数量</span></section>
        <section className="metric"><span className="metric-label"><i className="metric-dot metric-dot--online" />在线</span><strong>{page ? online : '—'}</strong><span>当前页由服务端报告</span></section>
        <section className="metric"><span className="metric-label"><i className="metric-dot metric-dot--offline" />离线</span><strong>{page ? rows.length - online : '—'}</strong><span>当前页由服务端报告</span></section>
      </div>

      <section className="panel devices-panel" aria-labelledby="list-heading" aria-busy={devices.isPending || devices.isFetching}>
        <div className="panel-header">
          <div><h2 id="list-heading">设备列表</h2><p>按名称、主机名或 IP 搜索。</p></div>
          <Button kind="quiet" aria-pressed={compact} onClick={toggleDensity} title="切换紧凑行高"><Icon name="rows" size={17} /> 紧凑</Button>
        </div>
        <form className="list-toolbar" role="search" aria-label="筛选设备" onSubmit={submit}>
          <div className="search-wrap">
            <Icon name="search" size={17} />
            <input aria-label="按设备、主机名或 IP 搜索" value={search} onChange={(event) => setSearch(event.target.value)} maxLength={128} placeholder="名称、主机名或 IP…" />
          </div>
          <Button type="submit" disabled={devices.isPending}>搜索</Button>
          <label className="sr-only" htmlFor="device-status">设备启用状态</label>
          <select id="device-status" value={filters.status} onChange={(event) => update({ status: event.target.value as DeviceFilters['status'] })}>
            <option value="">全部启用状态</option><option value="1">启用</option><option value="2">停用</option>
          </select>
          {(groups.data?.length ?? 0) > 0 && <>
            <label className="sr-only" htmlFor="device-group">设备分组</label>
            <select id="device-group" value={filters.groupId} onChange={(event) => update({ groupId: event.target.value })}>
              <option value="">全部分组</option>
              {groups.data?.map((group) => <option key={group.value} value={group.value}>{group.label}</option>)}
            </select>
          </>}
          {applied && <Button kind="quiet" onClick={() => update({ name: '', status: '', groupId: '' })}>清除筛选</Button>}
        </form>

        {devices.isPending ? <PendingRows /> : devices.isError ? (
          <div className="panel-feedback"><Feedback title={devices.error instanceof ApiError && devices.error.code === 403 ? '无权查看设备' : '无法加载设备'} retry={() => void devices.refetch()}>{devices.error.message}</Feedback></div>
        ) : rows.length === 0 ? (
          <Empty
            title={applied ? '没有匹配的设备' : filters.page > 1 ? '这一页没有设备' : '还没有设备'}
            text={applied ? '更改搜索条件或清除筛选后再试。' : filters.page > 1 ? '返回第一页查看设备。' : '服务端尚未返回设备记录。登记设备后，可在这里查看。'}
            action={applied ? <Button onClick={() => update({ name: '', status: '', groupId: '' })}>清除筛选</Button> : filters.page > 1 ? <Button onClick={() => update({ page: 1 }, true)}>返回第一页</Button> : <Button onClick={() => void devices.refetch()}>重新检查</Button>}
          />
        ) : (
          <div className="table-scroll">
            <table className={`device-table${compact ? ' device-table--compact' : ''}`}>
              <caption className="sr-only">设备列表</caption>
              <thead><tr><th scope="col">设备</th><th scope="col">连接</th><th scope="col">平台</th><th scope="col">分组</th><th scope="col">最近心跳</th><th scope="col">启用状态</th><th scope="col"><span className="sr-only">详情</span></th></tr></thead>
              <tbody>
                {rows.map((device) => {
                  const id = deviceId(String(device.id));
                  return <tr key={device.id}>
                    <th scope="row"><div className="device-cell"><div className="device-icon"><Icon name="device" size={19} /></div><div><strong>{id ? <Link to={`/devices/${id}`} state={{ returnTo: '/devices'+location.search }}>{device.name || '未命名设备'}</Link> : device.name}</strong><small>{[device.hostname, device.ip].filter(Boolean).join(' · ') || '—'}</small></div></div></th>
                    <td><Badge dot tone={device.online ? 'positive' : 'neutral'}>{device.online ? '在线' : '离线'}</Badge></td>
                    <td>{formatPlatform(device)}</td><td>{missing(device.groupName)}</td>
                    <td className="time-cell">{timeLabel(device.heartbeatAt)}</td>
                    <td><Badge tone={device.status === 2 ? 'warning' : 'neutral'}>{statusText(device.status)}</Badge></td>
                    <td>{id && <Link className="table-arrow" to={`/devices/${id}`} state={{ returnTo: '/devices' + location.search }} aria-label={`查看 ${device.name || id} 的详情`}><Icon name="right" size={18} /></Link>}</td>
                  </tr>;
                })}
              </tbody>
            </table>
          </div>
        )}

        <footer className="panel-footer">
          <p aria-live="polite">{page ? `共 ${page.totalCount} 台 · 第 ${page.page} 页${pageCount ? ` / ${pageCount}` : ''}` : '—'}</p>
          <div className="pagination">
            <label className="sr-only" htmlFor="page-size">每页显示设备数</label>
            <select id="page-size" value={filters.pageSize} onChange={(event) => update({ pageSize: Number(event.target.value) })}>
              <option value={10}>每页 10 条</option><option value={20}>每页 20 条</option><option value={50}>每页 50 条</option>
            </select>
            <Button onClick={() => update({ page: filters.page - 1 }, true)} disabled={filters.page <= 1 || devices.isPending} aria-label="上一页"><Icon name="prev" size={17} /></Button>
            <Button onClick={() => update({ page: filters.page + 1 }, true)} disabled={!nextAvailable || devices.isPending} aria-label="下一页"><Icon name="next" size={17} /></Button>
          </div>
        </footer>
      </section>
    </div>
  );
}
