import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useLocation, useParams } from 'react-router-dom';
import { ApiError } from '../../api/client';
import { getDevice } from '../../api/operations';
import { Badge, Button, Feedback, Icon, PendingRows } from '../../components/ui';
import { useSession } from '../../state/session';
import { deviceId, missing, statusText, timeLabel } from './device-model';

function Fields({ title, fields }: { title: string; fields: [string, string][] }) {
  return <section className="panel detail-panel"><h2>{title}</h2><dl>{fields.map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}</dl></section>;
}

export function DeviceDetails() {
  const route = useParams<{ id: string }>();
  const id = deviceId(route.id);
  const location = useLocation();
  const state = location.state as { returnTo?: string } | null;
  const listPath = state?.returnTo?.startsWith('/devices?') ? state.returnTo : '/devices';
  const { session, invalidate } = useSession();
  const detail = useQuery({
    queryKey: ['device', session?.id, id],
    queryFn: ({ signal }) => getDevice(session!.token, id!, signal),
    enabled: Boolean(session && id),
  });
  useEffect(() => {
    if (detail.error instanceof ApiError && detail.error.code === 401) invalidate();
  }, [detail.error, invalidate]);

  const data = detail.data;
  return <div className="page">
    <Link className="back-link" to={listPath}><Icon name="left" size={16} /> 返回设备目录</Link>
    <div className="page-heading detail-heading">
      <div><p className="eyebrow">设备详情</p><h1>{data?.name || (id ? `设备 #${id}` : '设备详情')}</h1><p>{data ? [data.hostname, data.ip].filter(Boolean).join(' · ') || '未设置主机名或地址' : '查看设备信息与服务端记录。'}</p></div>
      {data && <Button onClick={() => void detail.refetch()} disabled={detail.isFetching}><Icon name="refresh" size={17} />{detail.isFetching ? '正在刷新…' : '刷新'}</Button>}
    </div>
    {!id ? <Feedback title="设备编号无效">请从设备目录中选择设备。</Feedback> :
      detail.isPending ? <div className="panel"><PendingRows /></div> :
      detail.isError ? <Feedback title={detail.error instanceof ApiError && detail.error.code === 404 ? '设备不存在' : '无法读取设备详情'} retry={() => void detail.refetch()}>{detail.error.message}</Feedback> :
      data && <>
        <div className="device-summary"><span>登记编号 <code>#{data.id}</code></span><Badge dot tone={data.status === 1 ? 'positive' : data.status === 2 ? 'warning' : 'neutral'}>{statusText(data.status)}</Badge></div>
        <div className="detail-grid">
          <Fields title="设备信息" fields={[
            ['显示名称', missing(data.name)], ['主机名', missing(data.hostname)], ['设备类型', missing(data.deviceType)],
            ['分组编号', data.groupId ? `#${data.groupId}` : '未分组'], ['位置', missing(data.location)], ['备注', missing(data.remark)],
          ]} />
          <Fields title="系统与网络" fields={[
            ['操作系统', missing(data.osName)], ['架构', missing(data.architecture)], ['内核', missing(data.kernelVersion)], ['客户端版本', missing(data.clientVersion)],
            ['IP 地址', missing(data.ip)], ['MAC 地址', missing(data.macAddress)],
          ]} />
          <Fields title="时间记录" fields={[
            ['最近心跳', timeLabel(data.heartbeatAt)], ['监控上报', timeLabel(data.monitorReportedAt)],
            ['登记时间', timeLabel(data.createdAt)], ['更新时间', timeLabel(data.updatedAt)],
          ]} />
        </div>
      </>}
  </div>;
}
