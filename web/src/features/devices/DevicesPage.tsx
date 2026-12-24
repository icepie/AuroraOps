import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { RowSelectionState } from '@tanstack/react-table';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { ApiError } from '../../api/client';
import type { DeviceFilters, DeviceRow } from '../../api/contracts';
import {
  batchDevicePower,
  deleteDevice,
  getDeviceGroups,
  getDevices,
  getLocationOptions,
  setDeviceStatus,
  type BatchPowerAction,
} from '../../api/operations';
import { triggerInventoryCollect } from '../../api/inventory';
import { getDeviceTelemetrySummaries } from '../../api/telemetry';
import { OsIcon } from '../../components/bb/os-icon';
import {
  Badge,
  Button,
  Card,
  CardContent,
  Empty,
  Feedback,
  Icon,
  PendingRows,
  SegmentedControl,
  Tooltip,
  appToast,
} from '../../components/ui';
import {
  ConfirmDialog,
  DataTable,
  FilterBar,
  FilterDropdown,
  PageContent,
  PageHeader,
  PageShell,
  PaginationBar,
  SearchField,
  type DataTableColumn,
} from '../../components/patterns';
import { flattenLocationChoices } from '../locations/data';
import { useAccess } from '../../state/access';
import { useSession } from '../../state/session';
import { DeviceActionMenu, type DeviceSingleActionHandlers } from './DeviceActionMenu';
import { DeviceAssignDialog } from './DeviceAssignDialog';
import { DeviceCardGrid } from './DeviceCardGrid';
import { DeviceDepartmentFilter, useDeviceDepartments } from './DeviceDepartment';
import { DeviceEditDialog } from './DeviceEditDialog';
import { DeviceRenameDialog } from './DeviceRenameDialog';
import { DeviceUpdateDialog } from './DeviceUpdateDialog';
import { DeviceScopeSidebar } from './DeviceScopeSidebar';
import { ScreenMonitorView } from './ScreenMonitorView';
import { loadControlPreferences } from './control-preferences';
import { deviceId, missing, statusText, timeLabel } from './device-model';
import { overlayDeviceStatuses } from './status-stream';
import { useDeviceStatus } from './use-device-status';

type DeviceViewMode = 'cards' | 'table' | 'monitor';
type DeviceSortField = 'default' | 'name' | 'online' | 'heartbeat' | 'id';
type DeviceSortDir = 'asc' | 'desc';

const VIEW_PREF_KEY = 'auroraops.devices.view';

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

function writeFilters(filters: DeviceFilters, view?: DeviceViewMode): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.name.trim()) params.set('name', filters.name.trim());
  if (filters.status) params.set('status', filters.status);
  if (filters.groupId) params.set('group', filters.groupId);
  if (filters.locationId) params.set('location', filters.locationId);
  if (filters.departmentId) params.set('department', filters.departmentId);
  if (filters.page > 1) params.set('page', String(filters.page));
  if (filters.pageSize !== 20) params.set('size', String(filters.pageSize));
  if (view && view !== 'table') params.set('view', view);
  return params;
}

function readInitialView(params: URLSearchParams): DeviceViewMode {
  const raw = params.get('view');
  if (raw === 'cards' || raw === 'table' || raw === 'monitor') return raw;
  try {
    const saved = window.localStorage.getItem(VIEW_PREF_KEY);
    if (saved === 'cards' || saved === 'table' || saved === 'monitor') return saved;
  } catch {
    /* ignore */
  }
  return 'table';
}

function formatPlatform(device: DeviceRow) {
  return [device.osName, device.architecture].filter(Boolean).join(' · ') || '—';
}

function sortDevices(rows: DeviceRow[], field: DeviceSortField, dir: DeviceSortDir): DeviceRow[] {
  if (field === 'default') return rows;
  const factor = dir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    let cmp = 0;
    switch (field) {
      case 'name':
        cmp = (a.name || a.hostname || '').localeCompare(b.name || b.hostname || '', 'zh-CN');
        break;
      case 'online':
        cmp = (a.online ? 1 : 0) - (b.online ? 1 : 0);
        break;
      case 'heartbeat': {
        const ta = a.heartbeatAt ? Date.parse(a.heartbeatAt) || 0 : 0;
        const tb = b.heartbeatAt ? Date.parse(b.heartbeatAt) || 0 : 0;
        cmp = ta - tb;
        break;
      }
      case 'id':
        cmp = a.id - b.id;
        break;
    }
    if (cmp !== 0) return cmp * factor;
    return a.id - b.id;
  });
}

const statusFilters = [
  { value: '', label: '全部状态' },
  { value: '1', label: '启用' },
  { value: '2', label: '停用' },
];

const sortFieldOptions = [
  { value: 'default', label: '默认排序' },
  { value: 'online', label: '在线状态' },
  { value: 'name', label: '设备名称' },
  { value: 'heartbeat', label: '最近心跳' },
  { value: 'id', label: '设备编号' },
];

const POWER_META: Record<
  BatchPowerAction,
  { label: string; singleLabel: string; destructive: boolean; desc: string }
> = {
  wol: {
    label: '批量唤醒 (WOL)',
    singleLabel: '网络唤醒 (WOL)',
    destructive: false,
    desc: '将向目标设备的登记 MAC 地址发送网络唤醒魔术包。',
  },
  reboot: {
    label: '批量重启',
    singleLabel: '重启设备',
    destructive: true,
    desc: '将向在线目标设备下发重启指令，执行期间终端连接将暂时中断。',
  },
  shutdown: {
    label: '批量关机',
    singleLabel: '关闭设备',
    destructive: true,
    desc: '将向在线目标设备下发关机指令，设备关机后需通过物理开机或 WOL 唤醒。',
  },
};

type PendingPowerRequest = {
  action: BatchPowerAction;
  ids: number[];
  targetLabel: string;
};

export function DevicesPage() {
  const { session, invalidate } = useSession();
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const { can, canDeviceDetail } = useAccess();
  const canFilterGroup = can('/opsDeviceGroup/option');
  const canFilterLocation = can('/opsLocation/option');
  const canFilterDepartment = can('/dept/option');
  const canBatchPower = can('/opsDevice/batchPower', 'POST');
  const canBatchExec = can('/opsDevice/batchExec', 'POST');
  const canEditDevice = can('/opsDevice/edit', 'POST');
  const canCollectHardware = can('/opsAsset/collect', 'POST');
  const canDeviceStatus = can('/opsDevice/status', 'POST');
  const canDeleteDevice = can('/opsDevice/delete', 'POST');

  const filters = readFilters(params);
  if (!canFilterGroup) filters.groupId = '';
  if (!canFilterLocation) filters.locationId = '';
  if (!canFilterDepartment) filters.departmentId = '';

  const [viewMode, setViewMode] = useState<DeviceViewMode>(() => readInitialView(params));
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(
    () => canFilterLocation || canFilterDepartment,
  );
  const [sortField, setSortField] = useState<DeviceSortField>('default');
  const [sortDir, setSortDir] = useState<DeviceSortDir>('desc');
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({});
  const [watchedScreenIds, setWatchedScreenIds] = useState<number[]>([]);
  const [pendingPower, setPendingPower] = useState<PendingPowerRequest | null>(null);
  const [editingDevice, setEditingDevice] = useState<DeviceRow | null>(null);
  const [renamingDevice, setRenamingDevice] = useState<DeviceRow | null>(null);
  const [updatingDevice, setUpdatingDevice] = useState<DeviceRow | null>(null);
  const [assigningDevice, setAssigningDevice] = useState<DeviceRow | null>(null);
  const [deletingDevice, setDeletingDevice] = useState<DeviceRow | null>(null);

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
  const depts = useDeviceDepartments(canFilterDepartment);

  useEffect(() => {
    if (devices.error instanceof ApiError && devices.error.code === 401) invalidate();
  }, [devices.error, invalidate]);

  function handleViewChange(next: DeviceViewMode) {
    setViewMode(next);
    try {
      window.localStorage.setItem(VIEW_PREF_KEY, next);
    } catch {
      /* ignore */
    }
    setParams(writeFilters(filters, next));
  }

  function update(change: Partial<DeviceFilters>, keepPage = false) {
    setParams(writeFilters({ ...filters, page: keepPage ? filters.page : 1, ...change }, viewMode));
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
  const liveRows = overlayDeviceStatuses(baseline, live);
  const rows = useMemo(
    () => sortDevices(liveRows, sortField, sortDir),
    [liveRows, sortField, sortDir],
  );
  const visibleIds = useMemo(() => rows.map((r) => r.id), [rows]);
  const telemetrySummaryQ = useQuery({
    queryKey: ['device-telemetry-summary', session?.id, visibleIds.join(',')],
    enabled: Boolean(token && viewMode === 'cards' && visibleIds.length > 0),
    queryFn: ({ signal }) => getDeviceTelemetrySummaries(token!, visibleIds, signal),
    refetchInterval: 10_000,
    retry: false,
  });

  const selectedIds = useMemo(
    () =>
      Object.entries(rowSelection)
        .filter(([, checked]) => Boolean(checked))
        .map(([id]) => Number(id))
        .filter((n) => Number.isSafeInteger(n) && n > 0),
    [rowSelection],
  );

  function invalidateDeviceRelated() {
    for (const key of [
      'devices',
      'device',
      'admin-hardware',
      'hardware-observed-changes',
      'enrollment-devices',
      'ops-locations',
      'unified-assets',
      'asset-summary',
    ]) {
      void queryClient.invalidateQueries({ queryKey: [key] });
    }
  }

  const powerMutation = useMutation({
    mutationFn: async (req: PendingPowerRequest) => {
      const label = req.ids.length === 1 ? POWER_META[req.action].singleLabel : POWER_META[req.action].label;
      const toastId = appToast.loading(`正在对${req.targetLabel}执行${label}…`);
      try {
        const res = await batchDevicePower(token!, req.action, req.ids);
        return { req, res, toastId, label };
      } catch (err) {
        appToast.error(err instanceof Error ? err.message : `${label}执行失败。`, { id: toastId });
        throw err;
      }
    },
    onSuccess: ({ req, res, toastId, label }) => {
      setPendingPower(null);
      if (res.failed === 0) {
        appToast.success(
          req.ids.length === 1
            ? `${req.targetLabel}：${label}指令已下发。`
            : `${label}已执行：成功 ${res.succeeded} 台。`,
          { id: toastId },
        );
      } else {
        const firstReason = res.results.find((r) => !r.ok)?.message;
        appToast.warning(
          req.ids.length === 1
            ? `${req.targetLabel} ${label}未完成${firstReason ? `（${firstReason}）` : ''}。`
            : `${label}已完成：成功 ${res.succeeded} 台，未完成 ${res.failed} 台${firstReason ? `（${firstReason}）` : ''}。`,
          { id: toastId },
        );
      }
    },
    onError: () => {
      setPendingPower(null);
    },
  });

  const collectMutation = useMutation({
    mutationFn: async (device: DeviceRow) => {
      const name = device.name || `#${device.id}`;
      const toastId = appToast.loading(`正在采集「${name}」硬件与外设信息…`);
      try {
        const res = await triggerInventoryCollect(token!, [device.id]);
        return { device, name, res, toastId };
      } catch (err) {
        appToast.error(err instanceof Error ? err.message : `采集「${name}」硬件失败`, { id: toastId });
        throw err;
      }
    },
    onSuccess: ({ name, res, toastId }) => {
      if (res.failed === 0) {
        appToast.success(`已向「${name}」下发硬件采集任务，请稍候查看资产与变更记录。`, { id: toastId });
      } else {
        const reason = res.results?.find((r) => !r.ok)?.message;
        appToast.warning(`「${name}」采集未完成${reason ? `（${reason}）` : ''}。`, { id: toastId });
      }
      invalidateDeviceRelated();
    },
  });

  const statusMutation = useMutation({
    mutationFn: async (device: DeviceRow) => {
      const nextStatus: 1 | 2 = device.status === 1 ? 2 : 1;
      await setDeviceStatus(token!, device.id, nextStatus);
      return { device, nextStatus };
    },
    onSuccess: ({ device, nextStatus }) => {
      const name = device.name || `#${device.id}`;
      appToast.success(`已${nextStatus === 1 ? '启用' : '停用'}设备「${name}」`);
      invalidateDeviceRelated();
    },
    onError: (err) => {
      appToast.error(err instanceof Error ? err.message : '切换设备状态失败');
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (device: DeviceRow) => deleteDevice(token!, device.id),
    onSuccess: (_, device) => {
      const name = device.name || `#${device.id}`;
      setDeletingDevice(null);
      setRowSelection((prev) => {
        if (!prev[String(device.id)]) return prev;
        const next = { ...prev };
        delete next[String(device.id)];
        return next;
      });
      appToast.success(`已删除设备「${name}」`);
      invalidateDeviceRelated();
    },
    onError: (err) => {
      appToast.error(err instanceof Error ? err.message : '删除设备失败');
    },
  });

  function requestSinglePower(device: DeviceRow, action: BatchPowerAction) {
    const req: PendingPowerRequest = {
      action,
      ids: [device.id],
      targetLabel: `设备「${device.name || `#${device.id}`}」`,
    };
    if (action === 'wol' || !loadControlPreferences().confirmHighRiskPower) {
      powerMutation.mutate(req);
      return;
    }
    setPendingPower(req);
  }

  const canDetail = canDeviceDetail();

  const singleActionHandlers: DeviceSingleActionHandlers = {
    canDetail,
    canEdit: canEditDevice,
    canAssignLocation: canFilterLocation,
    canAssignDepartment: canFilterDepartment,
    canPower: canBatchPower,
    canExec: canBatchExec,
    canCollect: canCollectHardware,
    canStatus: canDeviceStatus,
    canDelete: canDeleteDevice,
    returnSearch: location.search,
    onEdit: (device) => setEditingDevice(device),
    onRename: (device) => setRenamingDevice(device),
    onAssign: (device) => setAssigningDevice(device),
    onUpdateClient: (device) => setUpdatingDevice(device),
    onCollect: (device) => collectMutation.mutate(device),
    onPower: requestSinglePower,
    onToggleStatus: (device) => statusMutation.mutate(device),
    onDelete: (device) => setDeletingDevice(device),
  };

  const total = page?.totalCount;
  const pageCount = page?.pageCount ?? 0;
  const applied = Boolean(
    filters.name || filters.status || filters.groupId || filters.locationId || filters.departmentId,
  );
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

  const toggleSingleSelect = (id: string, checked: boolean) => {
    setRowSelection((prev) => {
      const next = { ...prev };
      if (checked) next[id] = true;
      else delete next[id];
      return next;
    });
  };

  const columns = useMemo<DataTableColumn<DeviceRow>[]>(
    () => [
      {
        id: 'name',
        accessorFn: (row) => row.name || row.hostname || '',
        header: '设备',
        size: 210,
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
            <div className="flex min-w-[160px] max-w-[280px] items-center gap-2.5 py-0.5 sm:min-w-[180px]">
              <span
                aria-hidden="true"
                className="hidden size-8 shrink-0 items-center justify-center rounded-md border border-border-seam bg-surface-raised-solid text-muted-foreground sm:flex"
              >
                <OsIcon osName={device.osName} className="size-4" />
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
                      <span className="min-w-0 shrink-0 max-w-full truncate tabular-nums text-muted-foreground">
                        {ip}
                      </span>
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
        size: 82,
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
        size: 140,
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
        size: 92,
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
        size: 96,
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
        size: 136,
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
        size: 100,
        meta: { label: '启用状态', exportValue: (row) => statusText(row.status) },
        cell: ({ row }) => (
          <Badge pill tone={row.original.status === 2 ? 'warning' : 'neutral'}>
            {statusText(row.original.status)}
          </Badge>
        ),
      },
      {
        id: 'quickActions',
        header: '快捷操作',
        size: canEditDevice ? 188 : 162,
        enableSorting: false,
        enableHiding: true,
        meta: { label: '快捷操作', align: 'right', excludeFromExport: true },
        cell: ({ row }) => {
          const id = deviceId(String(row.original.id));
          if (!id) return null;
          const labelName = row.original.name || `#${id}`;
          return (
            <div className="flex items-center justify-end gap-0.5">
              {canEditDevice && (
                <Tooltip label="修改名称">
                  <button
                    type="button"
                    aria-label={`修改名称 ${labelName}`}
                    onClick={() => setRenamingDevice(row.original)}
                    className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-state-hover hover:text-foreground"
                  >
                    <Icon name="edit" size={14} />
                  </button>
                </Tooltip>
              )}
              <Tooltip label="桌面控制">
                <Link
                  to={`/ops/desktop?deviceId=${id}`}
                  aria-label={`桌面控制 ${labelName}`}
                  className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-state-hover hover:text-foreground"
                >
                  <Icon name="device" size={14} />
                </Link>
              </Tooltip>
              <Tooltip label="终端控制">
                <Link
                  to={`/ops/terminal?deviceId=${id}`}
                  aria-label={`终端控制 ${labelName}`}
                  className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-state-hover hover:text-foreground"
                >
                  <Icon name="terminal" size={14} />
                </Link>
              </Tooltip>
              <Tooltip label="文件管理">
                <Link
                  to={`/ops/files?deviceId=${id}`}
                  aria-label={`文件管理 ${labelName}`}
                  className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-state-hover hover:text-foreground"
                >
                  <Icon name="folder" size={14} />
                </Link>
              </Tooltip>
              <Tooltip label="性能监控">
                <Link
                  to={`/ops/telemetry?deviceId=${id}`}
                  aria-label={`性能监控 ${labelName}`}
                  className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-state-hover hover:text-foreground"
                >
                  <Icon name="activity" size={14} />
                </Link>
              </Tooltip>
              <DeviceActionMenu device={row.original} handlers={singleActionHandlers} />
            </div>
          );
        },
      },
    ],
    [
      canDetail,
      canEditDevice,
      canFilterLocation,
      canFilterDepartment,
      canBatchPower,
      canBatchExec,
      canCollectHardware,
      canDeviceStatus,
      canDeleteDevice,
      location.search,
    ],
  );

  const activeScopeCount = (filters.locationId ? 1 : 0) + (filters.departmentId ? 1 : 0);

  const filterBar = (
    <FilterBar aria-label="筛选设备" onSubmit={submit}>
      {(canFilterLocation || canFilterDepartment) && !sidebarOpen && (
        <Button
          type="button"
          kind="secondary"
          onClick={() => setSidebarOpen(true)}
          aria-expanded={false}
          aria-label="展开位置与部门筛选器"
        >
          <Icon name="filter" size={14} />
          <span>范围筛选</span>
          {activeScopeCount > 0 && (
            <Badge pill tone="info">
              {activeScopeCount}
            </Badge>
          )}
        </Button>
      )}
      <div className="flex w-full min-w-0 flex-1 flex-wrap items-center gap-2 sm:flex-nowrap md:w-auto md:min-w-[240px] md:max-w-md">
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
        <DeviceDepartmentFilter
          value={filters.departmentId ?? ''}
          onSelect={(departmentId) => update({ departmentId })}
        />
        <FilterDropdown
          label="排序方式"
          value={sortField}
          options={sortFieldOptions}
          onSelect={(value) => setSortField(value as DeviceSortField)}
        />
        {sortField !== 'default' && (
          <Button
            type="button"
            kind="quiet"
            size="icon"
            aria-label={sortDir === 'asc' ? '切换为降序' : '切换为升序'}
            onClick={() => setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
          >
            <Icon name={sortDir === 'asc' ? 'arrowUp' : 'arrowDown'} size={14} />
          </Button>
        )}
        {applied && (
          <Button type="button" kind="quiet" onClick={clearFilters}>
            清除筛选
          </Button>
        )}
      </div>
    </FilterBar>
  );

  const bulkActionBar = selectedIds.length > 0 && (
    <div
      data-device-bulk-bar=""
      className="sticky bottom-4 z-30 mx-auto flex w-fit max-w-full flex-wrap items-center justify-center gap-2 rounded-full border border-border-hairline bg-card/95 px-4 py-1.5 shadow-[var(--bb-shadow-overlay)] backdrop-blur-md"
    >
      <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-xs font-medium text-foreground tabular-nums">
        <span aria-hidden="true" className="size-1.5 rounded-full bg-timeline-accent" />
        已选 {selectedIds.length} 台设备
      </span>
      <span aria-hidden="true" className="h-3.5 w-px bg-border-seam" />
      <div className="flex flex-wrap items-center gap-1">
        {canBatchPower && (
          <>
            <Button
              kind="quiet"
              className="h-7 whitespace-nowrap px-2.5 text-xs"
              disabled={powerMutation.isPending}
              onClick={() =>
                setPendingPower({
                  action: 'wol',
                  ids: selectedIds,
                  targetLabel: `已选 ${selectedIds.length} 台设备`,
                })
              }
            >
              批量唤醒 (WOL)
            </Button>
            <Button
              kind="quiet"
              className="h-7 whitespace-nowrap px-2.5 text-xs"
              disabled={powerMutation.isPending}
              onClick={() =>
                setPendingPower({
                  action: 'reboot',
                  ids: selectedIds,
                  targetLabel: `已选 ${selectedIds.length} 台设备`,
                })
              }
            >
              批量重启
            </Button>
            <Button
              kind="quiet"
              className="h-7 whitespace-nowrap px-2.5 text-xs text-destructive-text hover:bg-surface-destructive"
              disabled={powerMutation.isPending}
              onClick={() =>
                setPendingPower({
                  action: 'shutdown',
                  ids: selectedIds,
                  targetLabel: `已选 ${selectedIds.length} 台设备`,
                })
              }
            >
              批量关机
            </Button>
          </>
        )}
        {(canBatchPower || can('/opsDevice/batchExec', 'POST')) && (
          <Button
            kind="primary"
            className="h-7 whitespace-nowrap rounded-full px-3 text-xs"
            onClick={() => navigate(`/ops/batch?deviceIds=${selectedIds.join(',')}`)}
          >
            <Icon name="rows" size={13} />
            批量执行
          </Button>
        )}
      </div>
      <span aria-hidden="true" className="h-3.5 w-px bg-border-seam" />
      <Button
        kind="quiet"
        className="h-7 whitespace-nowrap px-2 text-xs text-muted-foreground hover:text-foreground"
        onClick={() => setRowSelection({})}
      >
        取消选择
      </Button>
    </div>
  );

  return (
    <PageShell>
      <PageHeader
        title="设备目录"
        subtitle="按位置与部门管理受管运维终端，支持卡片、表格与多路屏幕监控切换。"
        count={total !== undefined ? `${total.toLocaleString('zh-CN')} 台` : undefined}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <SegmentedControl<DeviceViewMode>
              value={viewMode}
              onChange={handleViewChange}
              ariaLabel="设备视图切换"
              options={[
                { value: 'cards', label: '卡片' },
                { value: 'table', label: '表格' },
                { value: 'monitor', label: '屏幕监控' },
              ]}
            />
          </div>
        }
      />

      <PageContent size="wide" className="space-y-3">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
          <DeviceScopeSidebar
            open={sidebarOpen}
            onToggleOpen={() => setSidebarOpen((v) => !v)}
            canLocation={canFilterLocation}
            canDepartment={canFilterDepartment}
            locations={locations.data?.list}
            departments={depts.query.data?.list}
            locationId={filters.locationId ?? ''}
            departmentId={filters.departmentId ?? ''}
            onSelectLocation={(locationId) => update({ locationId })}
            onSelectDepartment={(departmentId) => update({ departmentId })}
          />

          <div className="min-w-0 flex-1 space-y-3">
            {bulkActionBar}

            {viewMode === 'table' ? (
              <DataTable
                data={rows}
                columns={columns}
                getRowId={(row) => String(row.id)}
                ariaLabel="设备列表"
                storageKey="devices-table"
                enableColumnResizing
                selectable
                rowSelection={rowSelection}
                onRowSelectionChange={setRowSelection}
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
                toolbar={filterBar}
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
            ) : (
              <div className="space-y-3">
                <Card>
                  <CardContent className="flex flex-wrap items-center justify-between gap-2 p-3">
                    <div className="min-w-0 flex-1">{filterBar}</div>
                    <Button
                      size="icon"
                      aria-label="刷新设备列表"
                      disabled={devices.isFetching}
                      onClick={() => void devices.refetch()}
                    >
                      <Icon name="refresh" size={14} />
                    </Button>
                  </CardContent>
                </Card>

                {devices.isError ? (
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
                ) : devices.isPending ? (
                  <Card className="p-4">
                    <PendingRows label="正在加载设备" />
                  </Card>
                ) : viewMode === 'cards' ? (
                  rows.length === 0 ? (
                    <Card className="p-8">
                      <Empty
                        title={applied ? '没有匹配的设备' : '暂无设备'}
                        text={
                          applied
                            ? `未找到符合${activeFilterSummary}的设备，请调整关键词或重置筛选条件。`
                            : '服务端尚未登记运维设备；设备接入并上报心跳后会自动显示在此目录中。'
                        }
                        action={
                          applied ? (
                            <Button kind="quiet" onClick={clearFilters}>
                              清除筛选
                            </Button>
                          ) : undefined
                        }
                      />
                    </Card>
                  ) : (
                    <>
                      <DeviceCardGrid
                        devices={rows}
                        metricsByDevice={telemetrySummaryQ.data?.metrics}
                        selectedIds={rowSelection}
                        onToggleSelect={toggleSingleSelect}
                        canDetail={canDetail}
                        onRename={canEditDevice ? setEditingDevice : undefined}
                        actionHandlers={singleActionHandlers}
                      />
                      {pageCount > 1 && (
                        <PaginationBar
                          page={page?.page ?? filters.page}
                          pageCount={pageCount}
                          totalCount={total}
                          pageSize={filters.pageSize}
                          onPageChange={(next) => update({ page: next }, true)}
                          onPageSizeChange={(size) => update({ pageSize: size })}
                        />
                      )}
                    </>
                  )
                ) : (
                  <ScreenMonitorView
                    devices={rows}
                    watchedIds={watchedScreenIds}
                    onChangeWatchedIds={setWatchedScreenIds}
                  />
                )}
              </div>
            )}
          </div>
        </div>
      </PageContent>

      <ConfirmDialog
        open={Boolean(pendingPower)}
        title={
          pendingPower
            ? `确认${
                pendingPower.ids.length === 1
                  ? POWER_META[pendingPower.action].singleLabel
                  : POWER_META[pendingPower.action].label
              }`
            : '确认电源操作'
        }
        description={
          pendingPower
            ? `操作对象：${pendingPower.targetLabel}。${POWER_META[pendingPower.action].desc}`
            : ''
        }
        confirmText={
          pendingPower
            ? `确认${
                pendingPower.ids.length === 1
                  ? POWER_META[pendingPower.action].singleLabel
                  : POWER_META[pendingPower.action].label
              }`
            : '确认'
        }
        destructive={pendingPower ? POWER_META[pendingPower.action].destructive : false}
        pending={powerMutation.isPending}
        onCancel={() => setPendingPower(null)}
        onConfirm={() => {
          if (pendingPower) powerMutation.mutate(pendingPower);
        }}
      />
      <ConfirmDialog
        open={Boolean(deletingDevice)}
        title={`确认删除设备「${deletingDevice?.name || (deletingDevice ? `#${deletingDevice.id}` : '')}」`}
        description="删除后将从受管设备列表中移除该终端记录，且不可撤销。客户端若重新接入会重新注册。"
        confirmText="确认删除"
        destructive
        pending={deleteMutation.isPending}
        onCancel={() => setDeletingDevice(null)}
        onConfirm={() => {
          if (deletingDevice) deleteMutation.mutate(deletingDevice);
        }}
      />
      {editingDevice && canEditDevice && session && (
        <DeviceEditDialog
          device={editingDevice}
          token={session.token}
          groups={groups.data}
          locations={locations.data?.list}
          departments={depts.query.data?.list}
          cancel={() => setEditingDevice(null)}
          done={() => {
            setEditingDevice(null);
            invalidateDeviceRelated();
          }}
        />
      )}
      {renamingDevice && canEditDevice && session && (
        <DeviceRenameDialog
          device={{
            id: renamingDevice.id,
            name: renamingDevice.name,
            hostname: renamingDevice.hostname,
          }}
          token={session.token}
          cancel={() => setRenamingDevice(null)}
          done={() => {
            setRenamingDevice(null);
            invalidateDeviceRelated();
          }}
        />
      )}
      {updatingDevice && canEditDevice && session && (
        <DeviceUpdateDialog
          device={updatingDevice}
          token={session.token}
          cancel={() => setUpdatingDevice(null)}
          done={() => {
            setUpdatingDevice(null);
            invalidateDeviceRelated();
          }}
        />
      )}
      {assigningDevice && canEditDevice && session && (
        <DeviceAssignDialog
          device={assigningDevice}
          token={session.token}
          locations={locations.data?.list}
          departments={depts.query.data?.list}
          canLocation={canFilterLocation}
          canDepartment={canFilterDepartment}
          cancel={() => setAssigningDevice(null)}
          done={() => {
            setAssigningDevice(null);
            invalidateDeviceRelated();
          }}
        />
      )}
    </PageShell>
  );
}
