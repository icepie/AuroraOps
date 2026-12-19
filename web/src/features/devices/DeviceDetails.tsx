import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useLocation, useParams } from 'react-router-dom';
import { ApiError } from '../../api/client';
import { getDevice } from '../../api/operations';
import {
  Badge,
  Card,
  CardHeader,
  CardTitle,
  DescriptionGrid,
  DescriptionItem,
  Feedback,
  Icon,
  IconButton,
  PendingRows,
} from '../../components/ui';
import { PageContent, PageHeader, PageShell } from '../../components/patterns';
import { useSession } from '../../state/session';
import { deviceId, missing, statusText, timeLabel } from './device-model';

function DetailCard({ title, fields }: { title: string; fields: [string, string, boolean?][] }) {
  return (
    <Card className="overflow-hidden">
      <CardHeader className="border-b border-border-seam">
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <DescriptionGrid columns={2}>
        {fields.map(([label, value, mono]) => (
          <DescriptionItem key={label} label={label} value={value} mono={mono} />
        ))}
      </DescriptionGrid>
    </Card>
  );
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

  return (
    <PageShell>
      <PageHeader
        leading={
          <Link
            to={listPath}
            aria-label="返回设备目录"
            className="flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground"
          >
            <Icon name="left" size={16} />
          </Link>
        }
        title={data?.name || (id ? `设备 #${id}` : '设备详情')}
        badge={
          data && (
            <Badge
              dot
              pill
              tone={data.status === 1 ? 'positive' : data.status === 2 ? 'warning' : 'neutral'}
            >
              {statusText(data.status)}
            </Badge>
          )
        }
        actions={
          data && (
            <IconButton
              icon="refresh"
              label="刷新设备详情"
              onClick={() => void detail.refetch()}
              disabled={detail.isFetching}
              spinning={detail.isFetching}
            />
          )
        }
      />

      <PageContent size="narrow">
        {!id ? (
          <Feedback title="设备编号无效">请从设备目录中选择设备。</Feedback>
        ) : detail.isPending ? (
          <Card>
            <PendingRows label="正在加载设备详情" />
          </Card>
        ) : detail.isError ? (
          <Feedback
            title={detail.error instanceof ApiError && detail.error.code === 404 ? '设备不存在' : '无法读取设备详情'}
            retry={() => void detail.refetch()}
          >
            {detail.error.message}
          </Feedback>
        ) : (
          data && (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <DetailCard
                title="设备信息"
                fields={[
                  ['登记编号', `#${data.id}`, true],
                  ['主机名', missing(data.hostname), true],
                  ['设备类型', missing(data.deviceType)],
                  ['分组编号', data.groupId ? `#${data.groupId}` : '未分组'],
                  ['位置', missing(data.location)],
                  ['备注', missing(data.remark)],
                ]}
              />
              <DetailCard
                title="系统与网络"
                fields={[
                  ['操作系统', missing(data.osName)],
                  ['架构', missing(data.architecture), true],
                  ['内核', missing(data.kernelVersion), true],
                  ['客户端版本', missing(data.clientVersion), true],
                  ['IP 地址', missing(data.ip), true],
                  ['MAC 地址', missing(data.macAddress), true],
                ]}
              />
              <div className="lg:col-span-2">
                <Card className="overflow-hidden">
                  <CardHeader className="border-b border-border-seam">
                    <CardTitle>时间记录</CardTitle>
                  </CardHeader>
                  <DescriptionGrid columns={4}>
                    <DescriptionItem label="最近心跳" value={timeLabel(data.heartbeatAt)} />
                    <DescriptionItem label="监控上报" value={timeLabel(data.monitorReportedAt)} />
                    <DescriptionItem label="登记时间" value={timeLabel(data.createdAt)} />
                    <DescriptionItem label="更新时间" value={timeLabel(data.updatedAt)} />
                  </DescriptionGrid>
                </Card>
              </div>
            </div>
          )
        )}
      </PageContent>
    </PageShell>
  );
}
