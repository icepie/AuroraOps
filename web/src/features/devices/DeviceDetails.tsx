import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { ApiError } from '../../api/client';
import type { Device, LocationChoice } from '../../api/contracts';
import { getDevice, getLocationOptions, saveDevice, saveDeviceDepartment } from '../../api/operations';
import {
  AlertBanner,
  Badge,
  Button,
  Card,
  CardHeader,
  CardTitle,
  DescriptionGrid,
  DescriptionItem,
  Feedback,
  Icon,
  IconButton,
  PendingRows,
  appToast,
} from '../../components/ui';
import { PageContent, PageHeader, PageShell, SingleSelect } from '../../components/patterns';
import { useAccess } from '../../state/access';
import { useSession } from '../../state/session';
import { AdminDialog, areDraftsDifferent, FormActions } from '../admin/AdminDialog';
import { Failed } from '../admin';
import { flattenLocationChoices } from '../locations/data';
import { DeviceObservedInventorySection } from '../inventory/ObservedInventoryPanel';
import { departmentChoices, useDeviceDepartments } from './DeviceDepartment';
import { DeviceRenameDialog } from './DeviceRenameDialog';
import { DeviceTamperActionsCard } from './TamperProtectionPanel';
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
  const navigate = useNavigate();
  const state = location.state as { returnTo?: string } | null;
  const listPath = state?.returnTo?.startsWith('/devices?') ? state.returnTo : '/devices';
  const { session, invalidate } = useSession();
  const { can } = useAccess();
  const query = useQueryClient();
  const canEditName = can('/opsDevice/edit', 'POST');
  const canEditLocation = can('/opsDevice/edit', 'POST') && can('/opsLocation/option');
  const canEditDepartment = can('/opsDevice/edit', 'POST') && can('/dept/option');
  const [editingName, setEditingName] = useState(false);
  const [editingDepartment, setEditingDepartment] = useState(false);
  const [savedDepartment, setSavedDepartment] = useState(false);
  const [editingLocation, setEditingLocation] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);

  const detail = useQuery({
    queryKey: ['device', session?.id, id],
    queryFn: ({ signal }) => getDevice(session!.token, id!, signal),
    enabled: Boolean(session && id),
  });
  const locations = useQuery({
    queryKey: ['ops-location-options', session?.id],
    queryFn: ({ signal }) => getLocationOptions(session!.token, signal),
    enabled: Boolean(session && canEditLocation && editingLocation),
    staleTime: 90_000,
  });

  useEffect(() => {
    if (detail.error instanceof ApiError && detail.error.code === 401) invalidate();
  }, [detail.error, invalidate]);

  const departments = useDeviceDepartments(Boolean(session && can('/dept/option') && detail.data?.departmentId));
  const deptNameMap = new Map(departmentChoices(departments.query.data?.list).map((item) => [item.value, item.label]));

  const data = detail.data;
  const displayLocation = data ? missing(data.locationPath || data.locationName || data.location) : '—';
  const displayGroup = data ? (data.groupName || (data.groupId ? `#${data.groupId}` : '未分组')) : '—';
  const displayDepartment = data
    ? data.departmentId
      ? deptNameMap.get(String(data.departmentId)) || `#${data.departmentId}`
      : '未指定'
    : '—';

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
            <>
              <Link to={`/ops/desktop?deviceId=${data.id}`}>
                <Button kind="primary">
                  <Icon name="monitor" size={14} />
                  <span>桌面</span>
                </Button>
              </Link>
              <Link to={`/ops/terminal?deviceId=${data.id}`}>
                <Button kind="secondary">
                  <Icon name="terminal" size={14} />
                  <span>终端</span>
                </Button>
              </Link>
              <Link to={`/ops/files?deviceId=${data.id}`}>
                <Button kind="secondary">
                  <Icon name="folder" size={14} />
                  <span>文件</span>
                </Button>
              </Link>
              <Link to={`/ops/telemetry?deviceId=${data.id}`}>
                <Button kind="secondary">
                  <Icon name="activity" size={14} />
                  <span>监控</span>
                </Button>
              </Link>
              {canEditName && (
                <Button
                  onClick={() => setEditingName(true)}
                >
                  <Icon name="edit" size={14} />
                  <span>修改名称</span>
                </Button>
              )}
              {canEditLocation && (
                <Button
                  onClick={() => {
                    setSavedNotice(false);
                    setEditingLocation(true);
                  }}
                >
                  调整位置
                </Button>
              )}
              {canEditDepartment && <Button onClick={() => { setSavedDepartment(false); setEditingDepartment(true); }}>调整部门</Button>}
              <IconButton
                icon="refresh"
                label="刷新设备详情"
                onClick={() => void detail.refetch()}
                disabled={detail.isFetching}
                spinning={detail.isFetching}
              />
            </>
          )
        }
      />

      <PageContent size="narrow">
        {editingName && canEditName && data && session && (
          <DeviceRenameDialog
            device={{ id: data.id, name: data.name, hostname: data.hostname }}
            token={session.token}
            cancel={() => setEditingName(false)}
            done={() => {
              setEditingName(false);
              void detail.refetch();
              for (const key of [
                'devices',
                'admin-hardware',
                'hardware-observed-changes',
                'enrollment-devices',
                'ops-locations',
              ]) {
                void query.invalidateQueries({ queryKey: [key] });
              }
            }}
          />
        )}
        {savedDepartment && <AlertBanner tone="success">设备部门已更新。</AlertBanner>}
        {editingDepartment && canEditDepartment && data && session && <DeviceDepartmentDialog
          device={data} token={session.token}
          cancel={() => setEditingDepartment(false)}
          done={() => {
            setEditingDepartment(false); setSavedDepartment(true); appToast.success('设备部门已更新'); void detail.refetch();
            for (const key of ['devices', 'admin-hardware', 'hardware-observed-changes']) {
              void query.invalidateQueries({ queryKey: [key] });
            }
          }}
        />}
        {savedNotice && (
          <AlertBanner tone="success" icon={<Icon name="check" size={14} />}>
            设备位置已更新。
          </AlertBanner>
        )}
        {editingLocation && canEditLocation && data && session && (
          <DeviceLocationDialog
            device={data}
            token={session.token}
            options={locations.data?.list}
            loading={locations.isPending}
            error={locations.error}
            retry={() => void locations.refetch()}
            cancel={() => setEditingLocation(false)}
            done={() => {
              setEditingLocation(false);
              setSavedNotice(true);
              appToast.success('设备位置已更新');
              void detail.refetch();
              void query.invalidateQueries({ queryKey: ['devices'] });
              void query.invalidateQueries({ queryKey: ['ops-locations'] });
              void query.invalidateQueries({ queryKey: ['admin-hardware'] });
            }}
          />
        )}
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
                  ['分组', displayGroup],
                  ['位置', displayLocation],
                  ['部门', displayDepartment],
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
              <div className="lg:col-span-2">
                <DeviceObservedInventorySection deviceId={id} />
              </div>
              <div className="lg:col-span-2">
                <DeviceTamperActionsCard
                  deviceId={Number(data.id)}
                  deviceName={data.name || data.hostname || `#${data.id}`}
                  online={data.status === 1}
                  onUnregistered={() => navigate(listPath)}
                />
              </div>
            </div>
          )
        )}
      </PageContent>
    </PageShell>
  );
}

function DeviceLocationDialog({
  device,
  token,
  options,
  loading,
  error,
  retry,
  cancel,
  done,
}: {
  device: Device;
  token: string;
  options?: LocationChoice[] | null;
  loading: boolean;
  error: unknown;
  retry(): void;
  cancel(): void;
  done(): void;
}) {
  const initialLocationId = device.locationId ?? 0;
  const [locationId, setLocationId] = useState(initialLocationId);
  const choices = flattenLocationChoices(options);
  const hasCurrent =
    initialLocationId === 0 || choices.some(({ item }) => item.value === initialLocationId);

  const mutation = useMutation({
    mutationFn: () =>
      saveDevice(token, {
        ...device,
        departmentId: undefined,
        locationId,
      }),
    onSuccess: done,
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    if (mutation.isPending) return;
    mutation.mutate();
  }

  return (
    <AdminDialog
      title={`调整设备位置：${device.name || `#${device.id}`}`}
      caption="从位置管理目录中选择设备所属物理位置。"
      onClose={cancel}
      pending={mutation.isPending}
      dirty={areDraftsDifferent({ locationId: initialLocationId }, { locationId })}
    >
      <form className="admin-editor" onSubmit={submit}>
        {error ? (
          <Failed error={error} retry={retry} />
        ) : loading ? (
          <PendingRows label="正在加载位置选项" />
        ) : (
          <>
            {mutation.error && <Failed error={mutation.error} />}
            <fieldset className="ao-form-grid" disabled={mutation.isPending}>
              <SingleSelect
                label="所属位置"
                value={String(locationId)}
                options={[
                  { value: '0', label: '未指定' },
                  ...(!hasCurrent && initialLocationId > 0
                    ? [
                        {
                          value: String(initialLocationId),
                          label:
                            device.locationPath ||
                            device.locationName ||
                            `当前位置（#${initialLocationId}）`,
                        },
                      ]
                    : []),
                  ...choices.map(({ item, depth }) => ({
                    value: String(item.value),
                    label: `${'　'.repeat(depth)}${item.label}`,
                  })),
                ]}
                onValueChange={(next) => setLocationId(Number(next))}
              />
            </fieldset>
            <FormActions saving={mutation.isPending} cancel={cancel} text="保存位置" />
          </>
        )}
      </form>
    </AdminDialog>
  );
}

function DeviceDepartmentDialog({ device, token, cancel, done }: { device: Device; token: string; cancel(): void; done(): void }) {
  const initial = String(device.departmentId ?? 0);
  const [value, setValue] = useState(initial);
  const { query } = useDeviceDepartments();
  const choices = departmentChoices(query.data?.list);
  const hasChoice = choices.some((choice) => choice.value === value);
  const valid = value === '0' || hasChoice;
  const mutation = useMutation({ mutationFn: () => saveDeviceDepartment(token, device.id, Number(value)), onSuccess: done });
  return <AdminDialog title="调整设备部门" caption={device.name} onClose={cancel}
      pending={mutation.isPending} dirty={value !== initial}>
    <form className="admin-editor" onSubmit={(event) => {
      event.preventDefault();
      if (valid && value !== initial && !mutation.isPending && query.isSuccess) mutation.mutate();
    }}>
      {query.isError ? <Failed error={query.error} retry={() => void query.refetch()} /> : query.isPending ?
      <PendingRows label="正在加载部门选项" /> :
      <fieldset className="admin-fields" disabled={mutation.isPending}>
        {mutation.error && <Failed error={mutation.error} retry={() => void query.refetch()} />}
        <SingleSelect label="所属部门" value={value} options={[
          { value: '0', label: '未指定' },
          ...(!valid ? [{value, label: `当前部门 #${value}（不在可选范围）`, disabled: true}] : []),
          ...choices,
        ]} onValueChange={setValue} />
      </fieldset>}
      <FormActions saving={mutation.isPending} cancel={cancel} text="保存部门" disabled={!query.isSuccess || !valid || value === initial} />
    </form>
  </AdminDialog>;
}
