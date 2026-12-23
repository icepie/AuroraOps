/* Batch execution workspace (/ops/batch) supporting concurrent batch power ops (WOL/reboot/shutdown) and batch command execution with live device online status. */
import { useMemo, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import {
  batchDeviceExec,
  batchDevicePower,
  getDevices,
  type BatchExecItemResult,
  type BatchExecResponse,
  type BatchPowerAction,
  type BatchPowerItemResult,
  type BatchPowerResponse,
} from '../../api/operations';
import {
  AlertBanner,
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Feedback,
  Icon,
  Input,
  PendingRows,
  SegmentedControl,
  appToast,
  cn,
} from '../../components/ui';
import {
  ConfirmDialog,
  DataTable,
  PageContent,
  PageHeader,
  PageShell,
  type DataTableColumn,
} from '../../components/patterns';
import { useAccess } from '../../state/access';
import { useSession } from '../../state/session';
import { StatusDot } from './monitor-primitives';
import { loadControlPreferences } from './control-preferences';
import { overlayDeviceStatuses } from './status-stream';
import { useDeviceStatus } from './use-device-status';
import { BatchSchedulePanel, BatchWallpaperPanel } from './BatchScheduleAndWallpaper';

type BatchMode = 'power' | 'exec' | 'schedule' | 'wallpaper';

function parseDeviceIds(raw: string | null): number[] {
  if (!raw) return [];
  const seen = new Set<number>();
  const out: number[] = [];
  for (const part of raw.split(',')) {
    const n = Number(part.trim());
    if (Number.isSafeInteger(n) && n > 0 && !seen.has(n)) {
      seen.add(n);
      out.push(n);
    }
  }
  return out.slice(0, 100);
}

const ACTION_META: Record<
  BatchPowerAction,
  { label: string; description: string; destructive: boolean }
> = {
  wol: {
    label: '批量网络唤醒 (WOL)',
    description: '向所选设备的登记 MAC 地址发送局域网魔术包。',
    destructive: false,
  },
  reboot: {
    label: '批量重启',
    description: '向所选在线设备下发重启指令，未在线或未开通控制通道的设备将返回实际原因。',
    destructive: true,
  },
  shutdown: {
    label: '批量关机',
    description: '向所选在线设备下发关机指令，执行后设备将断开连接，请确认业务窗口。',
    destructive: true,
  },
};

export function BatchOperationsPage() {
  const { session } = useSession();
  const { can } = useAccess();
  const token = session?.token ?? '';
  const [params, setParams] = useSearchParams();
  const [mode, setMode] = useState<BatchMode>(() => {
    const m = params.get('mode');
    if (m === 'exec' || m === 'schedule' || m === 'wallpaper') return m;
    return 'power';
  });
  const [action, setAction] = useState<BatchPowerAction>('wol');
  const [command, setCommand] = useState('');
  const [timeoutSec, setTimeoutSec] = useState(() => loadControlPreferences().batchDefaultTimeoutSec);
  const [filterText, setFilterText] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [lastPowerRun, setLastPowerRun] = useState<BatchPowerResponse | null>(null);
  const [lastExecRun, setLastExecRun] = useState<BatchExecResponse | null>(null);

  const selectedIds = useMemo(() => parseDeviceIds(params.get('deviceIds')), [params]);
  const canBatchPower = can('/opsDevice/batchPower', 'POST');
  const canBatchExec = can('/opsDevice/batchExec', 'POST');

  const devicesQ = useQuery({
    queryKey: ['batch-device-candidates', session?.id],
    enabled: Boolean(token),
    queryFn: ({ signal }) =>
      getDevices(token, { name: '', status: '', groupId: '', page: 1, pageSize: 500 }, signal),
  });

  const baselineDevices = devicesQ.data?.list ?? [];
  const liveStatuses = useDeviceStatus(
    devicesQ.isError ? undefined : token || undefined,
    'batch-ops',
    baselineDevices.map((d) => d.id),
  );
  const allDevices = useMemo(
    () => overlayDeviceStatuses(baselineDevices, liveStatuses),
    [baselineDevices, liveStatuses],
  );
  const byId = useMemo(() => new Map(allDevices.map((d) => [d.id, d])), [allDevices]);

  const filteredDevices = useMemo(() => {
    const q = filterText.trim().toLocaleLowerCase();
    if (!q) return allDevices;
    return allDevices.filter(
      (d) =>
        String(d.id).includes(q) ||
        d.name.toLocaleLowerCase().includes(q) ||
        (d.ip ?? '').toLocaleLowerCase().includes(q) ||
        (d.hostname ?? '').toLocaleLowerCase().includes(q),
    );
  }, [allDevices, filterText]);

  function updateIds(next: number[]) {
    const nextParams = new URLSearchParams(params);
    if (next.length === 0) {
      nextParams.delete('deviceIds');
    } else {
      nextParams.set('deviceIds', next.join(','));
    }
    setParams(nextParams);
  }

  function toggleDevice(id: number) {
    if (selectedIds.includes(id)) {
      updateIds(selectedIds.filter((item) => item !== id));
    } else if (selectedIds.length < 100) {
      updateIds([...selectedIds, id]);
    } else {
      appToast.warning('单次批量执行最多选择 100 台设备。');
    }
  }

  const powerMutation = useMutation({
    mutationFn: () => batchDevicePower(token, action, selectedIds),
    onSuccess: (res) => {
      setConfirmOpen(false);
      setLastPowerRun(res);
      if (res.failed === 0) {
        appToast.success(`${ACTION_META[res.action].label}已完成，共成功 ${res.succeeded} 台。`);
      } else {
        appToast.warning(
          `${ACTION_META[res.action].label}已结束：成功 ${res.succeeded} 台，未成功 ${res.failed} 台。`,
        );
      }
    },
    onError: (err) => {
      setConfirmOpen(false);
      appToast.error(err instanceof Error ? err.message : '批量电源请求失败。');
    },
  });

  const execMutation = useMutation({
    mutationFn: () => batchDeviceExec(token, command.trim(), selectedIds, timeoutSec),
    onSuccess: (res) => {
      setConfirmOpen(false);
      setLastExecRun(res);
      if (res.failed === 0) {
        appToast.success(`批量命令执行完成，${res.succeeded} 台全部成功。`);
      } else {
        appToast.warning(`批量命令结束：成功 ${res.succeeded} 台，失败 ${res.failed} 台。`);
      }
    },
    onError: (err) => {
      setConfirmOpen(false);
      appToast.error(err instanceof Error ? err.message : '批量命令请求失败。');
    },
  });

  const powerColumns = useMemo<DataTableColumn<BatchPowerItemResult>[]>(
    () => [
      {
        id: 'device',
        accessorFn: (r) => r.deviceName || `#${r.deviceId}`,
        header: '目标设备',
        enableHiding: false,
        cell: ({ row }) => (
          <span className="font-medium text-foreground">
            #{row.original.deviceId} {row.original.deviceName || ''}
          </span>
        ),
      },
      {
        id: 'ok',
        accessorFn: (r) => (r.ok ? '成功' : '未执行'),
        header: '结果',
        size: 110,
        cell: ({ row }) => (
          <Badge dot tone={row.original.ok ? 'positive' : 'warning'}>
            {row.original.ok ? '已下发' : '未完成'}
          </Badge>
        ),
      },
      {
        id: 'message',
        accessorFn: (r) => r.message,
        header: '详细说明',
        cell: ({ row }) => (
          <span className="text-muted-foreground">
            {row.original.message}
            {row.original.targets?.length ? `（${row.original.targets.join(', ')}）` : ''}
          </span>
        ),
      },
    ],
    [],
  );

  const execColumns = useMemo<DataTableColumn<BatchExecItemResult>[]>(
    () => [
      {
        id: 'device',
        accessorFn: (r) => r.deviceName || `#${r.deviceId}`,
        header: '目标设备',
        enableHiding: false,
        cell: ({ row }) => (
          <span className="font-medium text-foreground">
            #{row.original.deviceId} {row.original.deviceName || ''}
          </span>
        ),
      },
      {
        id: 'status',
        accessorFn: (r) => (r.ok ? '成功' : r.code),
        header: '退出状态',
        size: 130,
        cell: ({ row }) => (
          <Badge dot tone={row.original.ok ? 'positive' : 'destructive'}>
            {row.original.ok ? `退出码 0` : row.original.message || `退出码 ${row.original.exitCode}`}
          </Badge>
        ),
      },
      {
        id: 'output',
        accessorFn: (r) => r.stdout || r.stderr || r.message,
        header: '输出摘要',
        cell: ({ row }) => {
          const out = row.original.stdout?.trim();
          const err = row.original.stderr?.trim();
          return (
            <div className="space-y-1 font-mono text-[11px]">
              {out && (
                <pre className="max-h-40 overflow-auto rounded bg-surface-recessed p-2 whitespace-pre-wrap text-foreground">
                  {out}
                </pre>
              )}
              {err && (
                <pre className="max-h-32 overflow-auto rounded bg-surface-destructive p-2 whitespace-pre-wrap text-destructive-text">
                  {err}
                </pre>
              )}
              {!out && !err && <span className="text-muted-foreground">{row.original.message || '（无输出）'}</span>}
              {row.original.truncated && (
                <span className="text-[10px] text-warning-text">输出超过 64 KiB，已截断</span>
              )}
            </div>
          );
        },
      },
    ],
    [],
  );

  const running = powerMutation.isPending || execMutation.isPending;

  return (
    <PageShell>
      <PageHeader
        title="批量执行"
        subtitle="并发向多台受管设备执行网络唤醒、远程重启、关机或 Shell 命令，并汇总逐台结果。"
        actions={
          <Link
            to="/devices"
            className="button button--secondary button--standard inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap no-underline"
          >
            <Icon name="left" size={14} />
            <span>返回设备管理</span>
          </Link>
        }
      />

      <PageContent size="wide" className="space-y-4">
        <div className="grid gap-4 lg:grid-cols-[minmax(300px,380px)_minmax(0,1fr)]">
          {/* Left: Target Devices Picker with live online status */}
          <Card className="flex flex-col overflow-hidden">
            <CardHeader className="flex-row items-center justify-between gap-2 border-b border-border-seam py-3">
              <div className="flex items-center gap-2">
                <CardTitle>目标设备</CardTitle>
                <Badge pill tone={selectedIds.length > 0 ? 'info' : 'neutral'}>
                  已选 {selectedIds.length} / 100
                </Badge>
              </div>
              <div className="flex items-center gap-1">
                <Button
                  kind="quiet"
                  onClick={() => updateIds(allDevices.filter((d) => d.online).slice(0, 100).map((d) => d.id))}
                >
                  选在线
                </Button>
                {selectedIds.length > 0 && (
                  <Button kind="quiet" onClick={() => updateIds([])}>
                    清空
                  </Button>
                )}
              </div>
            </CardHeader>
            <CardContent className="space-y-2.5 p-3">
              <Input
                value={filterText}
                onChange={(e) => setFilterText(e.target.value)}
                placeholder="筛选设备名、主机名或 IP…"
                aria-label="筛选目标设备"
              />
              <div className="max-h-[420px] space-y-1 overflow-y-auto pr-1">
                {devicesQ.isPending && <PendingRows label="正在加载设备列表…" />}
                {devicesQ.isError && (
                  <Feedback title="无法加载设备列表" retry={() => void devicesQ.refetch()}>
                    {devicesQ.error instanceof Error ? devicesQ.error.message : '请求失败，请稍后重试。'}
                  </Feedback>
                )}
                {!devicesQ.isError &&
                  filteredDevices.map((d) => {
                  const checked = selectedIds.includes(d.id);
                  return (
                    <button
                      key={d.id}
                      type="button"
                      onClick={() => toggleDevice(d.id)}
                      className={cn(
                        'flex w-full cursor-pointer items-center gap-2 rounded-md border px-2.5 py-2 text-left text-xs transition-colors',
                        checked
                          ? 'border-primary/50 bg-state-active text-foreground'
                          : 'border-border-seam bg-card text-muted-foreground hover:bg-state-hover hover:text-foreground',
                      )}
                    >
                      <StatusDot online={Boolean(d.online)} className="size-1.5 shrink-0" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium text-foreground">{d.name}</span>
                        <span className="block truncate font-mono text-[11px] text-muted-foreground">
                          #{d.id} · {d.ip || d.hostname || '未上报 IP'}
                        </span>
                      </span>
                      <Icon name={checked ? 'check' : 'plus'} size={13} className="shrink-0" />
                    </button>
                  );
                })}
                {!devicesQ.isError && filteredDevices.length === 0 && !devicesQ.isPending && (
                  <div className="py-8 text-center text-xs text-muted-foreground">暂无匹配设备</div>
                )}
              </div>
            </CardContent>
          </Card>

          {/* Right: Action Configuration & Execution Results */}
          <div className="min-w-0 space-y-4">
            <Card>
              <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 border-b border-border-seam py-3">
                <CardTitle>执行任务</CardTitle>
                <SegmentedControl<BatchMode>
                  ariaLabel="批量执行类型"
                  value={mode}
                  onChange={setMode}
                  options={[
                    { value: 'power', label: '电源操作' },
                    { value: 'exec', label: '批量命令' },
                    { value: 'schedule', label: '定时调度' },
                    { value: 'wallpaper', label: '统一壁纸' },
                  ]}
                />
              </CardHeader>
              <CardContent className="space-y-4 p-4">
                {mode === 'power' ? (
                  <>
                    {!canBatchPower && (
                      <AlertBanner tone="warning" icon={<Icon name="alert" size={14} />}>
                        当前账号没有批量电源操作权限（POST:/opsDevice/batchPower）。
                      </AlertBanner>
                    )}
                    <SegmentedControl<BatchPowerAction>
                      ariaLabel="电源操作类型"
                      value={action}
                      onChange={setAction}
                      options={[
                        { value: 'wol', label: '网络唤醒 (WOL)' },
                        { value: 'reboot', label: '批量重启' },
                        { value: 'shutdown', label: '批量关机' },
                      ]}
                    />
                    <p className="text-xs text-muted-foreground">{ACTION_META[action].description}</p>
                    <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                      <span className="text-xs text-muted-foreground">
                        当前目标：{selectedIds.length} 台设备（
                        {selectedIds.filter((id) => byId.get(id)?.online).length} 台在线）
                      </span>
                      <Button
                        kind={ACTION_META[action].destructive ? 'destructive' : 'primary'}
                        disabled={!canBatchPower || selectedIds.length === 0 || running}
                        onClick={() => setConfirmOpen(true)}
                      >
                        {powerMutation.isPending ? '正在并发下发…' : `执行${ACTION_META[action].label}`}
                      </Button>
                    </div>
                  </>
                ) : mode === 'exec' ? (
                  <>
                    {!canBatchExec && (
                      <AlertBanner tone="warning" icon={<Icon name="alert" size={14} />}>
                        当前账号没有批量命令执行权限（POST:/opsDevice/batchExec）。
                      </AlertBanner>
                    )}
                    <div className="space-y-2">
                      <label htmlFor="batch-exec-cmd" className="block text-xs font-medium text-foreground">
                        命令内容（Linux/macOS 使用 bash/sh，Windows 使用 PowerShell）
                      </label>
                      <textarea
                        id="batch-exec-cmd"
                        rows={4}
                        value={command}
                        onChange={(e) => setCommand(e.target.value)}
                        placeholder="例如：uname -a && df -h"
                        className="w-full rounded-md border border-border-seam bg-background p-2.5 font-mono text-xs text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring"
                      />
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <label className="inline-flex items-center gap-2 text-xs text-muted-foreground">
                        <span>单机超时（秒）</span>
                        <Input
                          type="number"
                          min={5}
                          max={300}
                          value={timeoutSec}
                          onChange={(e) => setTimeoutSec(Math.min(300, Math.max(5, Number(e.target.value) || 30)))}
                          className="h-7 w-20 text-xs tabular-nums"
                        />
                      </label>
                      <Button
                        kind="primary"
                        disabled={!canBatchExec || selectedIds.length === 0 || !command.trim() || running}
                        onClick={() => setConfirmOpen(true)}
                      >
                        {execMutation.isPending ? '正在并发执行…' : `在 ${selectedIds.length} 台设备上执行`}
                      </Button>
                    </div>
                  </>
                ) : mode === 'schedule' ? (
                  <BatchSchedulePanel token={token} selectedIds={selectedIds} />
                ) : (
                  <BatchWallpaperPanel token={token} selectedIds={selectedIds} />
                )}
              </CardContent>
            </Card>

            {mode === 'power' && lastPowerRun && (
              <DataTable
                data={lastPowerRun.results}
                columns={powerColumns}
                getRowId={(r) => String(r.deviceId)}
                ariaLabel="批量电源执行结果"
                storageKey="batch-power-results"
                searchable
                searchPlaceholder="搜索设备或结果…"
                toolbar={
                  <div className="flex items-center gap-2 text-xs">
                    <Badge tone="positive">成功 {lastPowerRun.succeeded}</Badge>
                    {lastPowerRun.failed > 0 && <Badge tone="warning">未完成 {lastPowerRun.failed}</Badge>}
                  </div>
                }
              />
            )}

            {mode === 'exec' && lastExecRun && (
              <DataTable
                data={lastExecRun.results}
                columns={execColumns}
                getRowId={(r) => String(r.deviceId)}
                ariaLabel="批量命令执行结果"
                storageKey="batch-exec-results"
                searchable
                searchPlaceholder="搜索设备或输出…"
                toolbar={
                  <div className="flex items-center gap-2 text-xs">
                    <Badge tone="positive">成功 {lastExecRun.succeeded}</Badge>
                    {lastExecRun.failed > 0 && <Badge tone="destructive">失败 {lastExecRun.failed}</Badge>}
                  </div>
                }
              />
            )}
          </div>
        </div>
      </PageContent>

      <ConfirmDialog
        open={confirmOpen}
        title={mode === 'power' ? `确认执行${ACTION_META[action].label}` : '确认批量执行命令'}
        description={
          mode === 'power'
            ? `将向 ${selectedIds.length} 台目标设备下发「${ACTION_META[action].label}」，是否继续？`
            : `将在 ${selectedIds.length} 台目标设备上并发执行命令：${command.trim().slice(0, 120)}`
        }
        confirmText={mode === 'power' ? '确认下发' : '开始执行'}
        destructive={mode === 'power' ? ACTION_META[action].destructive : false}
        pending={running}
        onCancel={() => setConfirmOpen(false)}
        onConfirm={() => {
          if (mode === 'power') powerMutation.mutate();
          else execMutation.mutate();
        }}
      />
    </PageShell>
  );
}
