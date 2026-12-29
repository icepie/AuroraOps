import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createApiClient } from '../../api/client';
import { getDevices } from '../../api/operations';
import { OsIcon } from '../../components/bb/os-icon';
import {
  CompactKpiCard,
  ConfirmDialog,
  PageContent,
  PageHeader,
  PageShell,
  SearchField,
} from '../../components/patterns';
import {
  appToast,
  Badge,
  Button,
  Card,
  CardContent,
  Empty,
  Feedback,
  Icon,
  Input,
  PendingRows,
  SegmentedControl,
  cn,
  type IconName,
} from '../../components/ui';
import { useSession } from '../../state/session';
import { AdminDialog, FormActions } from '../../components/patterns/FormDialog';
import { overlayDeviceStatuses } from './status-stream';
import { useDeviceStatus } from './use-device-status';

interface ScheduledTask {
  id: number;
  name: string;
  action: 'wol' | 'shutdown' | 'reboot' | 'exec';
  scheduleType: 'daily' | 'weekly' | 'once';
  runTime: string;
  weekdays: string;
  runAt?: string;
  deviceIds: number[];
  command: string;
  enabled: boolean;
  nextRunAt?: string;
  lastRunAt?: string;
  lastSummary: string;
}

interface ScheduledRunItem {
  deviceId: number;
  deviceName?: string;
  ok: boolean;
  message: string;
}

interface ScheduledRun {
  id: number;
  taskId: number;
  taskName: string;
  action: string;
  trigger: string;
  total: number;
  succeeded: number;
  failed: number;
  detailsJson: string;
  createdAt: string;
}

const ACTION_META: Record<
  ScheduledTask['action'],
  { label: string; short: string; desc: string; icon: IconName; tone: 'info' | 'warning' | 'destructive' | 'neutral' }
> = {
  wol: {
    label: '定时开机 (WOL)',
    short: '定时开机',
    desc: '发送局域网魔术包唤醒离线终端',
    icon: 'signal',
    tone: 'info',
  },
  shutdown: {
    label: '定时关机',
    short: '定时关机',
    desc: '按时向受管终端下发安全关机指令',
    icon: 'alert',
    tone: 'destructive',
  },
  reboot: {
    label: '定时重启',
    short: '定时重启',
    desc: '定期重启终端以清理内存或应用更新',
    icon: 'refresh',
    tone: 'warning',
  },
  exec: {
    label: '定时命令',
    short: '定时命令',
    desc: '按计划执行 Shell 或 PowerShell 脚本',
    icon: 'terminal',
    tone: 'neutral',
  },
};

const WEEKDAY_ITEMS = [
  { val: '1', label: '一', full: '周一' },
  { val: '2', label: '二', full: '周二' },
  { val: '3', label: '三', full: '周三' },
  { val: '4', label: '四', full: '周四' },
  { val: '5', label: '五', full: '周五' },
  { val: '6', label: '六', full: '周六' },
  { val: '0', label: '日', full: '周日' },
];

function formatWeekdays(raw: string): string {
  const set = new Set(raw.split(',').map((s) => s.trim()).filter(Boolean));
  if (set.size === 7) return '每天';
  if (set.size === 5 && ['1', '2', '3', '4', '5'].every((d) => set.has(d))) return '工作日';
  if (set.size === 2 && set.has('6') && set.has('0')) return '周末';
  return WEEKDAY_ITEMS.filter((w) => set.has(w.val))
    .map((w) => w.full)
    .join('、') || raw;
}

function formatScheduleText(t: ScheduledTask): string {
  if (t.scheduleType === 'once') {
    return t.runAt ? `单次 · ${new Date(t.runAt).toLocaleString('zh-CN', { hour12: false })}` : '单次执行';
  }
  if (t.scheduleType === 'daily') {
    return `每日 ${t.runTime || '08:00'}`;
  }
  return `${formatWeekdays(t.weekdays)} ${t.runTime || '08:00'}`;
}

function toDatetimeLocalValue(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function parseRunDetails(raw: string): ScheduledRunItem[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function ScheduledTasksPage() {
  const { session } = useSession();
  const token = session?.token ?? '';
  const api = createApiClient(window.location.href);
  const queryClient = useQueryClient();

  const [statusFilter, setStatusFilter] = useState<'all' | 'enabled' | 'paused'>('all');
  const [actionFilter, setActionFilter] = useState<'all' | ScheduledTask['action']>('all');
  const [search, setSearch] = useState('');
  const [expandedRunsTaskId, setExpandedRunsTaskId] = useState<number | null>(null);
  const [deleting, setDeleting] = useState<ScheduledTask | null>(null);

  // Editor modal state
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [name, setName] = useState('');
  const [action, setAction] = useState<ScheduledTask['action']>('shutdown');
  const [scheduleType, setScheduleType] = useState<ScheduledTask['scheduleType']>('daily');
  const [runTime, setRunTime] = useState('22:00');
  const [weekdays, setWeekdays] = useState<string[]>(['1', '2', '3', '4', '5']);
  const [runAt, setRunAt] = useState('');
  const [command, setCommand] = useState('');
  const [selectedDeviceIds, setSelectedDeviceIds] = useState<number[]>([]);
  const [deviceQuery, setDeviceQuery] = useState('');

  const listQ = useQuery({
    queryKey: ['ops-scheduled-tasks'],
    enabled: Boolean(token),
    queryFn: () => api<{ list: ScheduledTask[] }>('/opsSchedule/list', { token }),
  });

  const devicesQ = useQuery({
    queryKey: ['ops-devices-all-for-schedule'],
    enabled: Boolean(token),
    queryFn: ({ signal }) =>
      getDevices(token, { name: '', status: '', groupId: '', page: 1, pageSize: 500 }, signal),
  });

  const rawDevices = devicesQ.data?.list ?? [];
  const live = useDeviceStatus(token, window.location.href, rawDevices.map((d) => d.id));
  const devices = useMemo(() => overlayDeviceStatuses(rawDevices, live), [rawDevices, live]);

  const deviceMap = useMemo(() => {
    const m = new Map<number, (typeof devices)[number]>();
    for (const d of devices) m.set(d.id, d);
    return m;
  }, [devices]);

  const runsQ = useQuery({
    queryKey: ['ops-scheduled-runs', expandedRunsTaskId],
    enabled: Boolean(token && expandedRunsTaskId),
    queryFn: () => api<{ list: ScheduledRun[] }>(`/opsSchedule/${expandedRunsTaskId}/runs`, { token }),
  });

  const openCreate = () => {
    setEditingId(null);
    setName('');
    setAction('shutdown');
    setScheduleType('daily');
    setRunTime('22:00');
    setWeekdays(['1', '2', '3', '4', '5']);
    setRunAt('');
    setCommand('');
    setSelectedDeviceIds([]);
    setDeviceQuery('');
    setEditorOpen(true);
  };

  const openEdit = (t: ScheduledTask) => {
    setEditingId(t.id);
    setName(t.name);
    setAction(t.action);
    setScheduleType(t.scheduleType);
    setRunTime(t.runTime || '22:00');
    setWeekdays(
      t.weekdays
        ? t.weekdays.split(',').map((s) => s.trim()).filter(Boolean)
        : ['1', '2', '3', '4', '5'],
    );
    setRunAt(toDatetimeLocalValue(t.runAt));
    setCommand(t.command || '');
    setSelectedDeviceIds(t.deviceIds ?? []);
    setDeviceQuery('');
    setEditorOpen(true);
  };

  const saveMutation = useMutation({
    mutationFn: () =>
      api<ScheduledTask>('/opsSchedule/save', {
        method: 'POST',
        token,
        body: {
          id: editingId ?? 0,
          name: name.trim(),
          action,
          scheduleType,
          runTime,
          weekdays: weekdays.join(','),
          runAt: scheduleType === 'once' ? runAt : '',
          deviceIds: selectedDeviceIds,
          command: action === 'exec' ? command.trim() : '',
          enabled: true,
        },
      }),
    onSuccess: async (t) => {
      appToast.success(editingId ? `已更新定时任务「${t.name}」` : `已创建定时任务「${t.name}」`);
      setEditorOpen(false);
      await queryClient.invalidateQueries({ queryKey: ['ops-scheduled-tasks'] });
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '保存定时任务失败'),
  });

  const toggleMutation = useMutation({
    mutationFn: (id: number) => api(`/opsSchedule/${id}/toggle`, { method: 'POST', token }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['ops-scheduled-tasks'] });
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '切换状态失败'),
  });

  const runNowMutation = useMutation({
    mutationFn: (id: number) => api<ScheduledRun>(`/opsSchedule/${id}/run`, { method: 'POST', token }),
    onSuccess: async (run) => {
      if (run.failed === 0) {
        appToast.success(`已触发执行：全部 ${run.succeeded}/${run.total} 台成功`);
      } else {
        appToast.warning(`执行完成：成功 ${run.succeeded}/${run.total}，失败 ${run.failed}`);
      }
      setExpandedRunsTaskId(run.taskId);
      await queryClient.invalidateQueries({ queryKey: ['ops-scheduled-tasks'] });
      await queryClient.invalidateQueries({ queryKey: ['ops-scheduled-runs', run.taskId] });
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '执行失败'),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: number) => api(`/opsSchedule/${id}/delete`, { method: 'POST', token }),
    onSuccess: async () => {
      appToast.success('已删除定时任务');
      if (deleting && expandedRunsTaskId === deleting.id) {
        setExpandedRunsTaskId(null);
      }
      setDeleting(null);
      await queryClient.invalidateQueries({ queryKey: ['ops-scheduled-tasks'] });
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '删除失败'),
  });

  const tasks = listQ.data?.list ?? [];

  const stats = useMemo(() => {
    const enabledCount = tasks.filter((t) => t.enabled).length;
    const coveredDevices = new Set<number>();
    for (const t of tasks) {
      if (t.enabled) {
        for (const id of t.deviceIds ?? []) coveredDevices.add(id);
      }
    }
    return {
      total: tasks.length,
      enabled: enabledCount,
      paused: tasks.length - enabledCount,
      covered: coveredDevices.size,
    };
  }, [tasks]);

  const filteredTasks = useMemo(() => {
    const q = search.trim().toLowerCase();
    return tasks.filter((t) => {
      if (statusFilter === 'enabled' && !t.enabled) return false;
      if (statusFilter === 'paused' && t.enabled) return false;
      if (actionFilter !== 'all' && t.action !== actionFilter) return false;
      if (q) {
        const hay = `${t.name} ${t.command} ${t.lastSummary}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [tasks, statusFilter, actionFilter, search]);

  const filteredModalDevices = useMemo(() => {
    const q = deviceQuery.trim().toLowerCase();
    if (!q) return devices;
    return devices.filter((d) =>
      `${d.name} ${d.hostname} ${d.ip} ${d.osName}`.toLowerCase().includes(q),
    );
  }, [devices, deviceQuery]);

  const toggleDevice = (id: number) => {
    setSelectedDeviceIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  return (
    <PageShell>
      <PageHeader
        title="定时任务"
        subtitle="按日、按周或单次自动触发设备开机 (WOL)、重启、关机与远程命令，支持即时演练与执行回执审计。"
        actions={
          <div className="flex items-center gap-2">
            <Button kind="secondary" onClick={() => void listQ.refetch()} disabled={listQ.isFetching}>
              <Icon name="refresh" size={14} />
              <span>刷新</span>
            </Button>
            <Button kind="primary" onClick={openCreate}>
              <Icon name="plus" size={14} />
              <span>新建定时任务</span>
            </Button>
          </div>
        }
      />

      <PageContent size="wide" className="space-y-4">
        {/* Top Metrics (reusable CompactKpiCard) */}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <CompactKpiCard title="任务总数" value={String(stats.total)} meta="定时调度策略" />
          <CompactKpiCard
            title="运行中"
            value={String(stats.enabled)}
            meta="每 30s 巡检"
            topRight={<span className="block size-2 rounded-full bg-success" aria-hidden="true" />}
          />
          <CompactKpiCard title="已暂停" value={String(stats.paused)} meta="可随时演练" />
          <CompactKpiCard title="覆盖受管终端" value={`${stats.covered} 台`} meta="启用中去重设备" />
        </div>

        {/* Filter Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border-seam bg-card px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <SegmentedControl
              ariaLabel="按任务状态筛选"
              value={statusFilter}
              onChange={(v) => setStatusFilter(v as typeof statusFilter)}
              options={[
                { value: 'all', label: `全部 (${stats.total})` },
                { value: 'enabled', label: `运行中 (${stats.enabled})` },
                { value: 'paused', label: `已暂停 (${stats.paused})` },
              ]}
            />
            <div className="hidden h-5 w-px bg-border-seam sm:block" />
            <div className="flex flex-wrap items-center gap-1">
              {(['all', 'wol', 'shutdown', 'reboot', 'exec'] as const).map((k) => {
                const active = actionFilter === k;
                const label = k === 'all' ? '全部类型' : ACTION_META[k].short;
                return (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setActionFilter(k)}
                    className={cn(
                      'cursor-pointer rounded-full px-2.5 py-1 text-xs transition-colors',
                      active
                        ? 'bg-primary text-primary-foreground font-medium'
                        : 'text-muted-foreground hover:bg-state-hover hover:text-foreground',
                    )}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="w-full sm:w-64">
            <SearchField
              value={search}
              onChange={setSearch}
              onClear={() => setSearch('')}
              placeholder="搜索任务名或命令…"
              ariaLabel="搜索定时任务"
            />
          </div>
        </div>

        {/* Task Cards */}
        {listQ.isPending ? (
          <Card>
            <CardContent className="py-6">
              <PendingRows label="正在加载定时任务" />
            </CardContent>
          </Card>
        ) : listQ.isError ? (
          <Card>
            <CardContent className="py-8">
              <Feedback
                tone="destructive"
                title="加载定时任务失败"
                retry={() => void listQ.refetch()}
              >
                {listQ.error instanceof Error ? listQ.error.message : '请检查网络或权限后重试'}
              </Feedback>
            </CardContent>
          </Card>
        ) : filteredTasks.length === 0 ? (
          <Card>
            <CardContent className="py-12">
              <Empty
                title={tasks.length === 0 ? '尚未配置任何定时任务' : '没有符合筛选条件的任务'}
                text={
                  tasks.length === 0
                    ? '点击右上角「新建定时任务」，配置工作日定时关机、定时唤醒或例行运维命令。'
                    : '尝试切换状态筛选或清空搜索关键词。'
                }
                action={
                  tasks.length === 0 ? (
                    <Button kind="primary" onClick={openCreate}>
                      <Icon name="plus" size={14} />
                      <span>立即新建任务</span>
                    </Button>
                  ) : undefined
                }
              />
            </CardContent>
          </Card>
        ) : (
          <div className="grid gap-3">
            {filteredTasks.map((t) => {
              const meta = ACTION_META[t.action] ?? ACTION_META.exec;
              const expanded = expandedRunsTaskId === t.id;
              const targetDevices = (t.deviceIds ?? []).map((id) => ({
                id,
                dev: deviceMap.get(id),
              }));
              return (
                <Card
                  key={t.id}
                  className={cn(
                    'overflow-hidden transition-colors',
                    !t.enabled && 'opacity-75',
                  )}
                >
                  <CardContent className="p-4">
                    <div className="flex flex-wrap items-start justify-between gap-4">
                      {/* Left: Icon + Main Info */}
                      <div className="flex min-w-0 flex-1 items-start gap-3.5">
                        <div
                          className={cn(
                            'mt-0.5 flex size-10 shrink-0 items-center justify-center rounded-xl border',
                            t.enabled
                              ? 'border-primary/25 bg-primary/10 text-primary'
                              : 'border-border-seam bg-surface-recessed text-muted-foreground',
                          )}
                        >
                          <Icon name={meta.icon} size={18} />
                        </div>

                        <div className="min-w-0 flex-1 space-y-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={cn(
                                'size-2 rounded-full',
                                t.enabled ? 'bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.6)]' : 'bg-muted-foreground/40',
                              )}
                            />
                            <h3 className="truncate text-sm font-semibold text-foreground">{t.name}</h3>
                            <Badge pill tone={meta.tone}>
                              {meta.label}
                            </Badge>
                            <Badge pill tone="neutral" className="font-mono text-[11px]">
                              <Icon name="clock" size={11} className="mr-1 inline" />
                              {formatScheduleText(t)}
                            </Badge>
                          </div>

                          {/* Command preview if exec */}
                          {t.action === 'exec' && t.command && (
                            <div className="flex items-center gap-1.5 rounded-md border border-border-seam bg-surface-recessed px-2.5 py-1 font-mono text-[11px] text-foreground/90">
                              <span className="select-none text-muted-foreground">$</span>
                              <span className="truncate">{t.command}</span>
                            </div>
                          )}

                          {/* Target devices + schedule timestamps */}
                          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
                            <div className="flex flex-wrap items-center gap-1.5">
                              {targetDevices.slice(0, 4).map(({ id, dev }) => (
                                <span
                                  key={id}
                                  className="inline-flex items-center gap-1 rounded-md border border-border-seam bg-surface-recessed px-2 py-0.5 text-[11px] text-foreground"
                                >
                                  <span
                                    className={cn(
                                      'size-1.5 rounded-full',
                                      dev?.online ? 'bg-emerald-500' : 'bg-muted-foreground/40',
                                    )}
                                  />
                                  <span>{dev?.name || `设备 #${id}`}</span>
                                </span>
                              ))}
                              {targetDevices.length > 4 && (
                                <span className="text-[11px] text-muted-foreground">
                                  +{targetDevices.length - 4} 台
                                </span>
                              )}
                            </div>

                            {t.nextRunAt && t.enabled && (
                              <span className="text-[11px]">
                                下次执行：{new Date(t.nextRunAt).toLocaleString('zh-CN', { hour12: false })}
                              </span>
                            )}
                            {t.lastRunAt && (
                              <span className="text-[11px]">
                                上次：{new Date(t.lastRunAt).toLocaleString('zh-CN', { hour12: false })}
                                {t.lastSummary ? `（${t.lastSummary}）` : ''}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      {/* Right: Controls */}
                      <div className="flex shrink-0 flex-wrap items-center gap-2">
                        <button
                          type="button"
                          role="switch"
                          aria-checked={t.enabled}
                          aria-label={`切换任务 ${t.name} 状态`}
                          onClick={() => toggleMutation.mutate(t.id)}
                          className="flex cursor-pointer items-center gap-2 rounded-lg border border-border-seam bg-surface-recessed px-2.5 py-1.5 transition-colors hover:bg-state-hover"
                        >
                          <span className="text-[11px] text-muted-foreground">
                            {t.enabled ? '已启用' : '已暂停'}
                          </span>
                          <span
                            className={cn(
                              'relative inline-flex h-4 w-7 items-center rounded-full transition-colors',
                              t.enabled ? 'bg-emerald-500' : 'bg-muted-foreground/30',
                            )}
                          >
                            <span
                              className={cn(
                                'inline-block size-3 rounded-full bg-white shadow transition-transform',
                                t.enabled ? 'translate-x-3.5' : 'translate-x-0.5',
                              )}
                            />
                          </span>
                        </button>

                        <Button
                          kind="secondary"
                          className="h-8 px-2.5 text-xs"
                          disabled={runNowMutation.isPending}
                          onClick={() => runNowMutation.mutate(t.id)}
                        >
                          <Icon name="activity" size={13} />
                          <span>立即执行</span>
                        </Button>

                        <Button
                          kind="quiet"
                          className="h-8 px-2.5 text-xs"
                          onClick={() => setExpandedRunsTaskId(expanded ? null : t.id)}
                        >
                          <Icon name="clock" size={13} />
                          <span>{expanded ? '收起记录' : '执行记录'}</span>
                        </Button>

                        <Button
                          kind="quiet"
                          className="h-8 px-2 text-xs"
                          onClick={() => openEdit(t)}
                          title="编辑任务"
                        >
                          <Icon name="edit" size={13} />
                        </Button>

                        <Button
                          kind="quiet"
                          className="h-8 px-2 text-xs text-destructive"
                          onClick={() => setDeleting(t)}
                          title="删除任务"
                        >
                          <Icon name="delete" size={13} />
                        </Button>
                      </div>
                    </div>

                    {/* Expanded Execution History */}
                    {expanded && (
                      <div className="mt-4 space-y-2 rounded-xl border border-border-seam bg-surface-recessed p-3.5">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-medium text-foreground">最近执行记录</span>
                          <Button
                            kind="quiet"
                            className="h-6 px-2 text-[11px]"
                            onClick={() => void runsQ.refetch()}
                          >
                            <Icon name="refresh" size={11} />
                            <span>刷新</span>
                          </Button>
                        </div>

                        {runsQ.isPending ? (
                          <PendingRows label="正在加载执行记录" />
                        ) : (runsQ.data?.list ?? []).length === 0 ? (
                          <p className="py-3 text-center text-xs text-muted-foreground">
                            暂无执行记录，可点击「立即执行」进行测试。
                          </p>
                        ) : (
                          <div className="space-y-2">
                            {(runsQ.data?.list ?? []).map((r) => {
                              const items = parseRunDetails(r.detailsJson);
                              return (
                                <div
                                  key={r.id}
                                  className="rounded-lg border border-border-seam bg-card p-2.5 text-xs"
                                >
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div className="flex items-center gap-2">
                                      <Badge pill tone={r.trigger === 'manual' ? 'info' : 'neutral'}>
                                        {r.trigger === 'manual' ? '手动触发' : '定时触发'}
                                      </Badge>
                                      <span className="text-muted-foreground">
                                        {new Date(r.createdAt).toLocaleString('zh-CN', { hour12: false })}
                                      </span>
                                    </div>
                                    <Badge pill tone={r.failed === 0 ? 'positive' : 'warning'}>
                                      成功 {r.succeeded} / {r.total}
                                      {r.failed > 0 ? ` · 失败 ${r.failed}` : ''}
                                    </Badge>
                                  </div>
                                  {items.length > 0 && (
                                    <div className="mt-2 grid gap-1.5 border-t border-border-seam pt-2 sm:grid-cols-2">
                                      {items.map((it) => (
                                        <div
                                          key={`${r.id}-${it.deviceId}`}
                                          className="flex items-center justify-between gap-2 rounded-md bg-surface-recessed px-2 py-1 text-[11px]"
                                        >
                                          <span className="truncate font-medium text-foreground">
                                            #{it.deviceId} {it.deviceName || '未知设备'}
                                          </span>
                                          <span
                                            className={cn(
                                              'shrink-0',
                                              it.ok ? 'text-emerald-500' : 'text-destructive',
                                            )}
                                          >
                                            {it.message}
                                          </span>
                                        </div>
                                      ))}
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}
                  </CardContent>
                </Card>
              );
            })}
          </div>
        )}
      </PageContent>

      {/* Create / Edit Modal */}
      {editorOpen && (
        <AdminDialog
          title={editingId ? '编辑定时任务' : '新建定时任务'}
          caption="配置执行动作、触发周期与目标受管设备。"
          wide
          onClose={() => setEditorOpen(false)}
          pending={saveMutation.isPending}
        >
          <form
            className="space-y-5 px-5 py-4"
            onSubmit={(e) => {
              e.preventDefault();
              saveMutation.mutate();
            }}
          >
            <div className="grid gap-5 md:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)]">
              {/* Left: Schedule Settings */}
              <div className="space-y-4">
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-foreground">任务名称 *</label>
                  <Input
                    data-dialog-focus
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="例如：工作日 22:00 统一关机"
                    required
                  />
                </div>

                {/* Action Visual Grid */}
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-foreground">执行动作</label>
                  <div className="grid grid-cols-2 gap-2">
                    {(['wol', 'shutdown', 'reboot', 'exec'] as const).map((k) => {
                      const m = ACTION_META[k];
                      const active = action === k;
                      return (
                        <button
                          key={k}
                          type="button"
                          onClick={() => setAction(k)}
                          className={cn(
                            'flex cursor-pointer items-start gap-2.5 rounded-lg border p-2.5 text-left transition-colors',
                            active
                              ? 'border-primary bg-primary/8 text-foreground'
                              : 'border-border-seam bg-surface-recessed text-muted-foreground hover:border-foreground/25 hover:text-foreground',
                          )}
                        >
                          <Icon
                            name={m.icon}
                            size={16}
                            className={cn('mt-0.5 shrink-0', active && 'text-primary')}
                          />
                          <div className="min-w-0">
                            <p className="text-xs font-medium text-foreground">{m.short}</p>
                            <p className="mt-0.5 text-[10px] leading-snug text-muted-foreground">
                              {m.desc}
                            </p>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Schedule Type & Time */}
                <div className="space-y-2.5 rounded-lg border border-border-seam bg-surface-recessed p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-foreground">触发周期</span>
                    <SegmentedControl
                      ariaLabel="选择触发周期"
                      value={scheduleType}
                      onChange={(v) => setScheduleType(v as ScheduledTask['scheduleType'])}
                      options={[
                        { value: 'daily', label: '每日' },
                        { value: 'weekly', label: '按周' },
                        { value: 'once', label: '单次' },
                      ]}
                    />
                  </div>

                  {scheduleType === 'once' ? (
                    <div className="space-y-1">
                      <label className="block text-[11px] text-muted-foreground">执行日期与时间</label>
                      <Input
                        type="datetime-local"
                        value={runAt}
                        onChange={(e) => setRunAt(e.target.value)}
                        required
                      />
                    </div>
                  ) : (
                    <div className="space-y-1">
                      <label className="block text-[11px] text-muted-foreground">执行时刻（24 小时制）</label>
                      <Input
                        type="time"
                        value={runTime}
                        onChange={(e) => setRunTime(e.target.value)}
                        required
                      />
                    </div>
                  )}

                  {scheduleType === 'weekly' && (
                    <div className="space-y-1.5 pt-1">
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] text-muted-foreground">重复星期</span>
                        <div className="flex items-center gap-2 text-[11px]">
                          <button
                            type="button"
                            className="cursor-pointer text-primary hover:underline"
                            onClick={() => setWeekdays(['1', '2', '3', '4', '5'])}
                          >
                            工作日
                          </button>
                          <button
                            type="button"
                            className="cursor-pointer text-primary hover:underline"
                            onClick={() => setWeekdays(['1', '2', '3', '4', '5', '6', '0'])}
                          >
                            每天
                          </button>
                        </div>
                      </div>
                      <div className="grid grid-cols-7 gap-1.5">
                        {WEEKDAY_ITEMS.map((w) => {
                          const active = weekdays.includes(w.val);
                          return (
                            <button
                              key={w.val}
                              type="button"
                              onClick={() =>
                                setWeekdays((prev) =>
                                  active ? prev.filter((x) => x !== w.val) : [...prev, w.val],
                                )
                              }
                              className={cn(
                                'h-8 cursor-pointer rounded-md border text-xs font-medium transition-colors',
                                active
                                  ? 'border-primary bg-primary text-primary-foreground'
                                  : 'border-border-seam bg-card text-muted-foreground hover:text-foreground',
                              )}
                            >
                              {w.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>

                {action === 'exec' && (
                  <div className="space-y-1.5">
                    <label className="block text-xs font-medium text-foreground">定时执行命令 *</label>
                    <textarea
                      rows={3}
                      value={command}
                      onChange={(e) => setCommand(e.target.value)}
                      placeholder="输入 Shell 或 PowerShell 命令，例如：apt-get update && apt-get autoremove -y"
                      className="w-full rounded-lg border border-input bg-background px-3 py-2 font-mono text-xs text-foreground outline-none focus:border-primary"
                      required
                    />
                  </div>
                )}
              </div>

              {/* Right: Target Device Picker */}
              <div className="flex flex-col rounded-xl border border-border-seam bg-surface-recessed p-3">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-foreground">
                    目标设备 ({selectedDeviceIds.length})
                  </span>
                  <div className="flex items-center gap-2 text-[11px]">
                    <button
                      type="button"
                      className="cursor-pointer text-primary hover:underline"
                      onClick={() =>
                        setSelectedDeviceIds(devices.filter((d) => d.online).map((d) => d.id))
                      }
                    >
                      选在线
                    </button>
                    <button
                      type="button"
                      className="cursor-pointer text-primary hover:underline"
                      onClick={() => setSelectedDeviceIds(devices.map((d) => d.id))}
                    >
                      全选
                    </button>
                    <button
                      type="button"
                      className="cursor-pointer text-muted-foreground hover:text-foreground"
                      onClick={() => setSelectedDeviceIds([])}
                    >
                      清空
                    </button>
                  </div>
                </div>

                <Input
                  value={deviceQuery}
                  onChange={(e) => setDeviceQuery(e.target.value)}
                  placeholder="筛选设备名、IP…"
                  className="mb-2 h-8 text-xs"
                />

                <div className="max-h-72 flex-1 space-y-1.5 overflow-y-auto pr-0.5">
                  {filteredModalDevices.length === 0 ? (
                    <p className="py-6 text-center text-xs text-muted-foreground">暂无匹配设备</p>
                  ) : (
                    filteredModalDevices.map((d) => {
                      const checked = selectedDeviceIds.includes(d.id);
                      return (
                        <button
                          key={d.id}
                          type="button"
                          onClick={() => toggleDevice(d.id)}
                          className={cn(
                            'flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-left transition-colors',
                            checked
                              ? 'border-primary bg-primary/10'
                              : 'border-border-seam bg-card hover:bg-state-hover',
                          )}
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <OsIcon os={d.osName} className="size-4 shrink-0" />
                            <div className="min-w-0">
                              <p className="truncate text-xs font-medium text-foreground">
                                {d.name || d.hostname || `设备 #${d.id}`}
                              </p>
                              <p className="truncate text-[10px] text-muted-foreground">
                                {d.ip || '—'} · {d.online ? '在线' : '离线'}
                              </p>
                            </div>
                          </div>
                          <span
                            className={cn(
                              'flex size-4 shrink-0 items-center justify-center rounded border text-[10px]',
                              checked
                                ? 'border-primary bg-primary text-primary-foreground'
                                : 'border-border-seam',
                            )}
                          >
                            {checked ? '✓' : ''}
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            </div>

            <FormActions
              saving={saveMutation.isPending}
              cancel={() => setEditorOpen(false)}
              text={editingId ? '保存修改' : '创建定时任务'}
              disabled={
                !name.trim() ||
                selectedDeviceIds.length === 0 ||
                (action === 'exec' && !command.trim()) ||
                (scheduleType === 'once' && !runAt) ||
                (scheduleType === 'weekly' && weekdays.length === 0)
              }
            />
          </form>
        </AdminDialog>
      )}

      <ConfirmDialog
        open={Boolean(deleting)}
        title={`删除定时任务「${deleting?.name ?? ''}」`}
        description="删除后将停止后续自动调度并移除该任务配置，确定继续吗？"
        confirmText="确认删除"
        destructive
        pending={deleteMutation.isPending}
        onCancel={() => setDeleting(null)}
        onConfirm={() => {
          if (deleting) deleteMutation.mutate(deleting.id);
        }}
      />
    </PageShell>
  );
}
