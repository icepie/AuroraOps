import { useQuery } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { getDevice, getDevices } from '../../api/operations';
import { PageContent, PageHeader, PageShell, SingleSelect } from '../../components/patterns';
import {
  Button,
  Card,
  CardContent,
  DescriptionGrid,
  DescriptionItem,
  Feedback,
} from '../../components/ui';
import { useSession } from '../../state/session';

export type DeviceContextKind = 'desktop' | 'terminal' | 'files' | 'telemetry';

const KIND_META: Record<
  DeviceContextKind,
  { title: string; subtitle: string; notice: string }
> = {
  desktop: {
    title: '桌面控制',
    subtitle: '选择受管设备发起远程桌面协助，会话经终端确认并记录审计日志。',
    notice: '当前环境暂未开启远程桌面通道，开启服务后即可向所选设备发起桌面协助。',
  },
  terminal: {
    title: '终端控制',
    subtitle: '选择受管设备建立受控远程终端会话，全程留存操作审计。',
    notice: '当前环境暂未开启远程终端通道，开启服务后即可直接连接所选设备。',
  },
  files: {
    title: '文件管理',
    subtitle: '选择受管设备浏览与传输文件，所有操作均受权限范围与审计约束。',
    notice: '当前环境暂未开启远程文件服务，开启后即可在此管理所选设备文件。',
  },
  telemetry: {
    title: '设备性能监控',
    subtitle: '查看受管终端的 CPU、内存、磁盘与网络实时运行状态。',
    notice: '当前设备暂未上报实时性能数据，待客户端建立监控连接后将自动展示趋势。',
  },
};

export function DeviceContextWorkspacePage({ kind }: { kind: DeviceContextKind }) {
  const { session } = useSession();
  const token = session?.token ?? '';
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const selectedId = searchParams.get('deviceId') ?? '';
  const validId = /^[1-9][0-9]*$/.test(selectedId) ? selectedId : '';

  const devicesQ = useQuery({
    queryKey: ['device-selector-list'],
    queryFn: ({ signal }) =>
      getDevices(token, { name: '', status: '', groupId: '', page: 1, pageSize: 100 }, signal),
    enabled: Boolean(token),
  });

  const detailQ = useQuery({
    queryKey: ['device-context-detail', validId],
    queryFn: ({ signal }) => getDevice(token, validId, signal),
    enabled: Boolean(token && validId),
  });

  const meta = KIND_META[kind];

  return (
    <PageShell>
      <PageHeader title={meta.title} subtitle={meta.subtitle} />
      <PageContent className="space-y-4">
        <Card>
          <CardContent className="flex flex-wrap items-center gap-3 p-4">
            <SingleSelect
              id={`selector-${kind}`}
              layout="inline"
              label="目标设备"
              value={validId}
              placeholder="请选择设备…"
              triggerClassName="min-w-64"
              options={[
                { value: '', label: '请选择设备…' },
                ...(devicesQ.data?.list ?? []).map((d) => ({
                  value: String(d.id),
                  label: `#${d.id} · ${d.name} (${d.online ? '在线' : '未连接'})`,
                })),
              ]}
              onValueChange={(next) => {
                if (next) {
                  setSearchParams({ deviceId: next });
                } else {
                  setSearchParams({});
                }
              }}
            />
            {validId && (
              <Button kind="secondary" onClick={() => navigate(`/devices/${validId}`)}>
                查看设备详情
              </Button>
            )}
          </CardContent>
        </Card>

        {!validId ? (
          <Feedback tone="info" title="请先选择一台设备">
            可直接从上方切换设备，或从设备管理列表中跳转进入。
          </Feedback>
        ) : detailQ.isPending ? (
          <Feedback tone="info" title="正在加载设备信息…" />
        ) : detailQ.error ? (
          <Feedback title="无法加载该设备">当前账号可能无权访问该设备或设备不存在。</Feedback>
        ) : detailQ.data ? (
          <div className="space-y-4">
            <Card className="overflow-hidden">
              <DescriptionGrid columns={3}>
                <DescriptionItem
                  label="设备名称"
                  value={`#${detailQ.data.id} · ${detailQ.data.name}`}
                />
                <DescriptionItem
                  label="系统 / 架构"
                  value={`${detailQ.data.osName || '未知'} / ${detailQ.data.architecture || '未知'}`}
                />
                <DescriptionItem
                  label="位置 / 客户端版本"
                  value={`${detailQ.data.location || '未填写'} · ${detailQ.data.clientVersion || '—'}`}
                />
              </DescriptionGrid>
            </Card>
            <Feedback tone="info" title="服务状态">
              {meta.notice}
            </Feedback>
          </div>
        ) : null}
      </PageContent>
    </PageShell>
  );
}

export function DeviceScanPage() {
  const navigate = useNavigate();
  return (
    <PageShell>
      <PageHeader
        title="设备扫描"
        subtitle="在局域网内发现同组织待接入的 AuroraOps 客户端。"
      />
      <PageContent className="space-y-4">
        <Feedback tone="info" title="暂未开启局域网自动发现">
          当前环境未配置局域网发现服务。你可以直接配置 6–20 位设备接入密码，在客户端输入服务端地址与接入密码即可完成注册。
        </Feedback>
        <div>
          <Button kind="primary" onClick={() => navigate('/settings/enrollment')}>
            前往配置接入密码
          </Button>
        </div>
      </PageContent>
    </PageShell>
  );
}
