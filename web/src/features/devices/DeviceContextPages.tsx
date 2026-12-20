import { useQuery } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { getDevice, getDevices } from '../../api/operations';
import { PageContent, PageHeader, PageShell, SingleSelect } from '../../components/patterns';
import { Button, Feedback } from '../../components/ui';
import { useSession } from '../../state/session';

export type DeviceContextKind = 'desktop' | 'terminal' | 'files' | 'telemetry';

const KIND_META: Record<
  DeviceContextKind,
  { title: string; subtitle: string; notice: string }
> = {
  desktop: {
    title: '桌面控制',
    subtitle: '按稳定设备 ID 选择受管终端；桌面协助需经设备端明确授权与会话审计。',
    notice:
      '本阶段已完成按设备 ID 授权导航与设备上下文选择；主动桌面控制通道与设备端交互授权将在后续安全批次接入（不提供未授权或明文控制路径）。',
  },
  terminal: {
    title: '终端控制',
    subtitle: '按稳定设备 ID 选择受管终端；本阶段不开放任意远程命令执行路径。',
    notice:
      '本阶段已完成按设备 ID 授权导航与 RBAC 拦截；受审计的终端会话将在后续安全批次单独验收。',
  },
  files: {
    title: '文件管理',
    subtitle: '按稳定设备 ID 选择受管终端；所有文件操作均受设备范围与审计约束。',
    notice:
      '本阶段已完成按设备 ID 授权导航与设备上下文切换；受控文件管理通道将在后续安全批次接入。',
  },
  telemetry: {
    title: '设备性能监控',
    subtitle: '按 RDev 遥测交互迁移的受管终端性能视图（与「服务监控」中的服务端指标分离）。',
    notice:
      '本阶段已完成按设备 ID 授权导航、设备选择器与二进制 WSS 订阅前置校验；实时遥测帧接入将在客户端管理连接阶段联调。',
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
      <PageContent>
        <div className="mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-[var(--line)] bg-[var(--surface)] p-4">
          <SingleSelect
            id={`selector-${kind}`}
            layout="inline"
            label="目标设备（按稳定设备 ID）"
            value={validId}
            placeholder="请选择已授权设备…"
            triggerClassName="min-w-64"
            options={[
              { value: '', label: '请选择已授权设备…' },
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
        </div>

        {!validId ? (
          <Feedback tone="info" title="请先选择一台已纳管且获授权的设备">
            可直接从上方设备选择器切换，或从设备管理列表跳转至此页面。
          </Feedback>
        ) : detailQ.isPending ? (
          <Feedback tone="info" title="正在加载设备上下文…" />
        ) : detailQ.error ? (
          <Feedback title="无法加载该设备">当前账号可能无权访问该设备或设备不存在。</Feedback>
        ) : detailQ.data ? (
          <div className="space-y-4">
            <div className="grid gap-3 rounded-lg border border-[var(--line)] bg-[var(--surface)] p-4 md:grid-cols-3">
              <div>
                <div className="text-xs text-[var(--muted)]">设备 ID / 名称</div>
                <div className="mt-1 font-medium">
                  #{detailQ.data.id} · {detailQ.data.name}
                </div>
              </div>
              <div>
                <div className="text-xs text-[var(--muted)]">系统 / 架构</div>
                <div className="mt-1 text-sm">
                  {detailQ.data.osName || '未知'} / {detailQ.data.architecture || '未知'}
                </div>
              </div>
              <div>
                <div className="text-xs text-[var(--muted)]">位置 / 客户端版本</div>
                <div className="mt-1 text-sm">
                  {detailQ.data.location || '未填写'} · {detailQ.data.clientVersion || '-'}
                </div>
              </div>
            </div>
            <Feedback tone="info" title="安全分期状态">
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
        subtitle="在批准的局域网内仅发现同组织、允许发现的自研客户端（无明文回退，不做任意端口探测）。"
      />
      <PageContent>
        <Feedback tone="info" title="标准加密局域网发现待下一安全批次联调">
          当前环境未启用组织 DTLS 1.3 发现凭据；系统不会降级为明文广播或任意端口扫描。请使用经证书校验的一次性 HTTPS 登记令牌完成设备纳管。
        </Feedback>
        <div className="mt-4">
          <Button kind="primary" onClick={() => navigate('/settings/enrollment')}>
            前往「设备注册信息」签发一次性登记令牌
          </Button>
        </div>
      </PageContent>
    </PageShell>
  );
}
