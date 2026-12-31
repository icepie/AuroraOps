/* Unified Device Hub (/devices/:id/:module?): capability-driven left feature menu, quick device switcher, inline remote workspaces, and operational controls. */
import { Suspense, lazy, useEffect, useMemo, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { ApiError } from '../../../api/client';
import type { Device, LocationChoice } from '../../../api/contracts';
import {
  getDevice,
  getDevices,
  getLocationOptions,
  saveDevice,
  saveDeviceDepartment,
} from '../../../api/operations';
import { OsIcon } from '../../../components/bb/os-icon';
import {
  AlertBanner,
  Badge,
  Button,
  Card,
  Feedback,
  Icon,
  IconButton,
  PanelLoadingSkeleton,
  PendingRows,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  appToast,
  cn,
} from '../../../components/ui';
import { PageContent, PageHeader, PageShell, SingleSelect } from '../../../components/patterns';
import { useAccess } from '../../../state/access';
import { useSession } from '../../../state/session';
import { AdminDialog, areDraftsDifferent, FormActions } from '../../../components/patterns/FormDialog';
import { Failed } from '../../../components/patterns/QueryFeedback';
import { flattenLocationChoices } from '../../../api/org-tree';
import { DeviceObservedInventorySection } from '../../inventory/ObservedInventoryPanel';
import { departmentChoices, useDeviceDepartments } from '../DeviceDepartment';
import { DeviceRenameDialog } from '../DeviceRenameDialog';
import { DeviceTamperActionsCard } from '../TamperProtectionPanel';
import { deviceId, missing, statusText } from '../device-model';
import { overlayDeviceStatuses } from '../status-stream';
import { useDeviceStatus } from '../use-device-status';
import { DeviceOverviewPanel } from './DeviceOverviewPanel';
import { DeviceNetworkPanel } from './DeviceNetworkPanel';
import { PlatformExclusivePanel } from './PlatformExclusivePanel';
import {
  DEVICE_MODULE_GROUPS,
  detectOsFamily,
  isValidDeviceModuleId,
  osFamilyLabel,
  resolveDeviceModules,
  type DeviceModuleId,
} from './registry';

const DesktopWorkspace = lazy(() =>
  import('../DesktopWorkspace').then((m) => ({ default: m.DesktopWorkspace })),
);
const TerminalWorkspace = lazy(() =>
  import('../TerminalWorkspace').then((m) => ({ default: m.TerminalWorkspace })),
);
const FilesWorkspace = lazy(() =>
  import('../FilesWorkspace').then((m) => ({ default: m.FilesWorkspace })),
);
const DeviceTelemetryMonitor = lazy(() =>
  import('../DeviceTelemetryMonitor').then((m) => ({ default: m.DeviceTelemetryMonitor })),
);

export function DeviceHubPage() {
  const route = useParams<{ id: string; module?: string }>();
  const id = deviceId(route.id);
  const activeModule: DeviceModuleId = isValidDeviceModuleId(route.module) ? route.module : 'overview';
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
  const canPower = can('/opsDevice/batchPower', 'POST') || can('/opsDevice/wol', 'POST');

  const [editingName, setEditingName] = useState(false);
  const [editingDepartment, setEditingDepartment] = useState(false);
  const [savedDepartment, setSavedDepartment] = useState(false);
  const [editingLocation, setEditingLocation] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [menuOpenMobile, setMenuOpenMobile] = useState(false);
  const [immersive, setImmersive] = useState(false);

  const detail = useQuery({
    queryKey: ['device', session?.id, id],
    queryFn: ({ signal }) => getDevice(session!.token, id!, signal),
    enabled: Boolean(session && id),
  });

  const switcherList = useQuery({
    queryKey: ['device-selector-list', session?.id],
    queryFn: ({ signal }) =>
      getDevices(session!.token, { name: '', status: '', groupId: '', page: 1, pageSize: 200 }, signal),
    enabled: Boolean(session?.token),
    staleTime: 60_000,
    retry: false,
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

  const baselineDevices = switcherList.data?.list ?? [];
  const liveStatuses = useDeviceStatus(
    switcherList.isError ? undefined : session?.token || undefined,
    'device-hub',
    baselineDevices.map((d) => d.id),
  );
  const deviceList = useMemo(
    () => overlayDeviceStatuses(baselineDevices, liveStatuses),
    [baselineDevices, liveStatuses],
  );

  const departments = useDeviceDepartments(
    Boolean(session && can('/dept/option') && detail.data?.departmentId),
  );
  const deptNameMap = new Map(
    departmentChoices(departments.query.data?.list).map((item) => [item.value, item.label]),
  );

  const data = detail.data;
  const switcherRow = deviceList.find((d) => String(d.id) === id);
  const effectiveOnline =
    typeof switcherRow?.online === 'boolean'
      ? switcherRow.online
      : data?.status === 1;

  const displayLocation = data ? missing(data.locationPath || data.locationName || data.location) : '—';
  const displayGroup = data ? (data.groupName || (data.groupId ? `#${data.groupId}` : '未分组')) : '—';
  const displayDepartment = data
    ? data.departmentId
      ? deptNameMap.get(String(data.departmentId)) || `#${data.departmentId}`
      : '未指定'
    : '—';

  const osFamily = detectOsFamily(data?.osName);
  const modules = useMemo(
    () => resolveDeviceModules(data, (path, method) => can(path, method as 'GET' | 'POST' | undefined)),
    [data, can],
  );
  const activeModuleMeta = modules.find((m) => m.id === activeModule) ?? modules[0];

  function selectModule(next: DeviceModuleId) {
    setMenuOpenMobile(false);
    setImmersive(false);
    if (!id) return;
    navigate(next === 'overview' ? `/devices/${id}` : `/devices/${id}/${next}`, {
      state: location.state,
    });
  }

  function switchDevice(nextId: string) {
    if (!nextId || nextId === id) return;
    setImmersive(false);
    navigate(activeModule === 'overview' ? `/devices/${nextId}` : `/devices/${nextId}/${activeModule}`, {
      state: location.state,
    });
  }

  return (
    <PageShell>
      {!(activeModule === 'desktop' && immersive) && (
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
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge
                  dot
                  pill
                  tone={effectiveOnline ? 'positive' : data.status === 2 ? 'warning' : 'neutral'}
                >
                  {effectiveOnline ? '在线' : statusText(data.status)}
                </Badge>
                {osFamily !== 'unknown' && (
                  <Badge tone="neutral">{osFamilyLabel(osFamily)}</Badge>
                )}
              </div>
            )
          }
          actions={
            data && (
              <>
                {deviceList.length > 1 && (
                  <Select value={id ?? ''} onValueChange={switchDevice}>
                    <SelectTrigger aria-label="快速切换设备" className="h-8 w-44 text-xs">
                      <SelectValue placeholder="切换设备" />
                    </SelectTrigger>
                    <SelectContent align="end">
                      {deviceList.map((item) => (
                        <SelectItem key={item.id} value={String(item.id)}>
                          <span className="inline-flex items-center gap-2">
                            <span
                              className={cn(
                                'size-1.5 shrink-0 rounded-full',
                                item.online ? 'bg-emerald-500' : 'bg-muted-foreground/40',
                              )}
                            />
                            <span className="truncate">
                              {item.name || item.hostname || `#${item.id}`}
                            </span>
                          </span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
                {activeModuleMeta?.popoutPath && (
                  <Link to={activeModuleMeta.popoutPath(data.id)} className="inline-flex no-underline">
                    <Button kind="secondary">
                      <Icon name="out" size={14} />
                      <span>独立打开</span>
                    </Button>
                  </Link>
                )}
                <Button
                  kind="quiet"
                  className="lg:hidden"
                  onClick={() => setMenuOpenMobile((v) => !v)}
                >
                  <Icon name="menu" size={14} />
                  <span>功能菜单</span>
                </Button>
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
      )}

      <PageContent size="wide" className="space-y-3">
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
                'device-selector-list',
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
        {editingDepartment && canEditDepartment && data && session && (
          <DeviceDepartmentDialog
            device={data}
            token={session.token}
            cancel={() => setEditingDepartment(false)}
            done={() => {
              setEditingDepartment(false);
              setSavedDepartment(true);
              appToast.success('设备部门已更新');
              void detail.refetch();
              for (const key of ['devices', 'admin-hardware', 'hardware-observed-changes']) {
                void query.invalidateQueries({ queryKey: [key] });
              }
            }}
          />
        )}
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
            <PendingRows label="正在加载设备工作台" />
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
            <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
              {/* Left Capability-Driven Feature Menu */}
              {!(activeModule === 'desktop' && immersive) && (
                <aside
                  aria-label="设备功能菜单"
                  className={cn(
                    'w-full shrink-0 lg:sticky lg:top-4 lg:w-52',
                    menuOpenMobile ? 'block' : 'hidden lg:block',
                  )}
                >
                  <Card className="overflow-hidden">
                    {/* Compact device identity summary */}
                    <div className="flex items-center gap-2.5 border-b border-border-seam bg-sidebar/70 px-3 py-2.5">
                      <OsIcon osName={data.osName} className="size-4 shrink-0 text-muted-foreground" />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs font-semibold text-foreground">
                          {data.hostname || data.name}
                        </div>
                        <div className="truncate font-mono text-2xs text-muted-foreground tabular-nums">
                          {data.ip || `#${data.id}`}
                        </div>
                      </div>
                    </div>

                    <nav className="space-y-3 p-2">
                      {DEVICE_MODULE_GROUPS.map((group) => {
                        const items = modules.filter((m) => m.group === group.id);
                        if (items.length === 0) return null;
                        return (
                          <div key={group.id} className="space-y-0.5">
                            <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-subtle-foreground">
                              {group.label}
                            </div>
                            {items.map((mod) => {
                              const isActive = mod.id === activeModule;
                              return (
                                <div
                                  key={mod.id}
                                  className={cn(
                                    'group flex items-center rounded-md transition-colors',
                                    isActive
                                      ? 'bg-state-active text-foreground'
                                      : 'text-muted-foreground hover:bg-state-hover hover:text-foreground',
                                  )}
                                >
                                  <button
                                    type="button"
                                    onClick={() => selectModule(mod.id)}
                                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 px-2 py-1.5 text-left text-xs font-medium"
                                  >
                                    <Icon
                                      name={mod.icon}
                                      size={14}
                                      className={cn(
                                        'shrink-0',
                                        isActive ? 'text-primary' : 'text-muted-foreground',
                                      )}
                                    />
                                    <span className="truncate">{mod.label}</span>
                                  </button>
                                  {mod.popoutPath && (
                                    <Link
                                      to={mod.popoutPath(data.id)}
                                      title={`独立页面打开${mod.label}`}
                                      aria-label={`独立页面打开${mod.label}`}
                                      className="mr-1 flex size-6 shrink-0 items-center justify-center rounded text-subtle-foreground opacity-0 transition-opacity hover:bg-background/70 hover:text-foreground group-hover:opacity-100"
                                    >
                                      <Icon name="out" size={11} />
                                    </Link>
                                  )}
                                </div>
                              );
                            })}
                            {group.id === 'remote' && (
                              <Link
                                to={`/ops/chat?deviceId=${data.id}`}
                                className="flex items-center gap-2 rounded-md px-2 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground"
                              >
                                <Icon name="bell" size={14} className="shrink-0" />
                                <span className="truncate">消息协作</span>
                                <Icon name="out" size={11} className="ml-auto opacity-60" />
                              </Link>
                            )}
                          </div>
                        );
                      })}
                    </nav>
                  </Card>
                </aside>
              )}

              {/* Right Module Stage */}
              <div className="min-w-0 flex-1">
                {activeModule === 'overview' ? (
                  <DeviceOverviewPanel
                    device={data}
                    deviceIdStr={id}
                    online={effectiveOnline}
                    token={session?.token ?? ''}
                    displayGroup={displayGroup}
                    displayLocation={displayLocation}
                    displayDepartment={displayDepartment}
                    canEditName={canEditName}
                    canEditLocation={canEditLocation}
                    canEditDepartment={canEditDepartment}
                    canPower={canPower}
                    onSelectModule={selectModule}
                    onOpenRename={() => setEditingName(true)}
                    onOpenLocation={() => {
                      setSavedNotice(false);
                      setEditingLocation(true);
                    }}
                    onOpenDepartment={() => {
                      setSavedDepartment(false);
                      setEditingDepartment(true);
                    }}
                    onUnregistered={() => navigate(listPath)}
                  />
                ) : activeModule === 'network' ? (
                  <DeviceNetworkPanel
                    device={data}
                    online={effectiveOnline}
                    token={session?.token ?? ''}
                  />
                ) : activeModule === 'kylin' ||
                  activeModule === 'uos' ||
                  activeModule === 'windows' ||
                  activeModule === 'linux' ? (
                  <PlatformExclusivePanel
                    device={data}
                    platform={activeModule}
                    online={effectiveOnline}
                    token={session?.token ?? ''}
                    canManagePeripheral={can('/opsInventory/peripheralPolicy', 'POST')}
                  />
                ) : activeModule === 'inventory' ? (
                  <DeviceObservedInventorySection deviceId={id} />
                ) : activeModule === 'tamper' ? (
                  <DeviceTamperActionsCard
                    deviceId={Number(data.id)}
                    deviceName={data.name || data.hostname || `#${data.id}`}
                    online={effectiveOnline}
                    onUnregistered={() => navigate(listPath)}
                  />
                ) : (
                  <Suspense
                    fallback={
                      <Card className="p-4">
                        <PanelLoadingSkeleton
                          variant={
                            activeModule === 'desktop'
                              ? 'desktop'
                              : activeModule === 'terminal'
                                ? 'terminal'
                                : activeModule === 'files'
                                  ? 'files'
                                  : 'telemetry'
                          }
                          label={`正在加载${activeModuleMeta?.label ?? '模块'}…`}
                        />
                      </Card>
                    }
                  >
                    {activeModule === 'desktop' ? (
                      <DesktopWorkspace
                        device={data}
                        online={effectiveOnline}
                        immersive={immersive}
                        onToggleImmersive={() => setImmersive((v) => !v)}
                      />
                    ) : activeModule === 'terminal' ? (
                      <TerminalWorkspace device={data} online={effectiveOnline} devices={deviceList} />
                    ) : activeModule === 'files' ? (
                      <FilesWorkspace device={data} online={effectiveOnline} />
                    ) : (
                      <DeviceTelemetryMonitor
                        device={data}
                        online={effectiveOnline}
                        onRefresh={() => void detail.refetch()}
                        refreshing={detail.isFetching}
                      />
                    )}
                  </Suspense>
                )}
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

function DeviceDepartmentDialog({
  device,
  token,
  cancel,
  done,
}: {
  device: Device;
  token: string;
  cancel(): void;
  done(): void;
}) {
  const initial = String(device.departmentId ?? 0);
  const [value, setValue] = useState(initial);
  const { query } = useDeviceDepartments();
  const choices = departmentChoices(query.data?.list);
  const hasChoice = choices.some((choice) => choice.value === value);
  const valid = value === '0' || hasChoice;
  const mutation = useMutation({
    mutationFn: () => saveDeviceDepartment(token, device.id, Number(value)),
    onSuccess: done,
  });
  return (
    <AdminDialog
      title="调整设备部门"
      caption={device.name}
      onClose={cancel}
      pending={mutation.isPending}
      dirty={value !== initial}
    >
      <form
        className="admin-editor"
        onSubmit={(event) => {
          event.preventDefault();
          if (valid && value !== initial && !mutation.isPending && query.isSuccess) mutation.mutate();
        }}
      >
        {query.isError ? (
          <Failed error={query.error} retry={() => void query.refetch()} />
        ) : query.isPending ? (
          <PendingRows label="正在加载部门选项" />
        ) : (
          <fieldset className="admin-fields" disabled={mutation.isPending}>
            {mutation.error && <Failed error={mutation.error} />}
            <SingleSelect
              label="所属部门"
              value={value}
              options={[
                { value: '0', label: '未指定' },
                ...(!valid
                  ? [{ value, label: `当前部门 #${value}（不在可选范围）`, disabled: true }]
                  : []),
                ...choices,
              ]}
              onValueChange={setValue}
            />
          </fieldset>
        )}
        <FormActions
          saving={mutation.isPending}
          cancel={cancel}
          text="保存部门"
          disabled={!query.isSuccess || !valid || value === initial}
        />
      </form>
    </AdminDialog>
  );
}
