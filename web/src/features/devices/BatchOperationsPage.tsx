/* Batch execution workspace (/ops/batch) accepting ?deviceIds=... from DevicesPage multi-select. */
import { useMemo, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import {
  batchDevicePower,
  getDevices,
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
  Icon,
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
  const [action, setAction] = useState<BatchPowerAction>('wol');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [lastRun, setLastRun] = useState<BatchPowerResponse | null>(null);

  const selectedIds = useMemo(() => parseDeviceIds(params.get('deviceIds')), [params]);
  const canBatchPower = can('/opsDevice/batchPower', 'POST');

  const devicesQ = useQuery({
    queryKey: ['batch-device-candidates', session?.id],
    enabled: Boolean(token),
    queryFn: ({ signal }) =>
      getDevices(token, { name: '', status: '', groupId: '', page: 1, pageSize: 200 }, signal),
  });

  const allDevices = devicesQ.data?.list ?? [];
  const byId = useMemo(() => new Map(allDevices.map((d) => [d.id, d])), [allDevices]);

  function updateIds(next: number[]) {
    if (next.length === 0) {
      setParams({});
    } else {
      setParams({ deviceIds: next.join(',') });
    }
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

  const runMutation = useMutation({
    mutationFn: () => batchDevicePower(token, action, selectedIds),
    onSuccess: (res) => {
      setConfirmOpen(false);
      setLastRun(res);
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
      appToast.error(err instanceof Error ? err.message : '批量执行请求失败。');
    },
  });

  const resultColumns = useMemo<DataTableColumn<BatchPowerItemResult>[]>(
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
            {row.original.targets?.length ? ` (${row.original.targets.join(', ')})` : ''}
          </span>
        ),
      },
    ],
    [],
  );

  const meta = ACTION_META[action];

  return (
    <PageShell>
      <PageHeader
        title="批量执行"
        subtitle="对已选多台受管设备统一执行网络唤醒、重启或关机任务，并逐台返回真实执行状态。"
        actions={
          <Link
            to="/devices"
            className="button button--secondary button--standard inline-flex items-center gap-1.5 no-underline"
          >
            <Icon name="left" size={14} />
            返回设备管理
          </Link>
        }
      />

      <PageContent size="wide" className="space-y-4">
        <Card>
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 space-y-0 border-b border-border-seam pb-3">
            <CardTitle className="text-sm">
              已选目标设备（{selectedIds.length} 台）
            </CardTitle>
            {selectedIds.length > 0 && (
              <Button kind="quiet" onClick={() => updateIds([])}>
                清空已选
              </Button>
            )}
          </CardHeader>
          <CardContent className="space-y-3 pt-3">
            {selectedIds.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {selectedIds.map((id) => {
                  const dev = byId.get(id);
                  return (
                    <span
                      key={id}
                      className="inline-flex items-center gap-1.5 rounded-md border border-border-seam bg-surface-recessed px-2.5 py-1 text-xs text-foreground"
                    >
                      <StatusDot online={Boolean(dev?.online)} className="size-1.5" />
                      <span>{dev ? `${dev.name} (#${id})` : `设备 #${id}`}</span>
                      <button
                        type="button"
                        aria-label={`移除设备 #${id}`}
                        onClick={() => toggleDevice(id)}
                        className="cursor-pointer text-muted-foreground hover:text-foreground"
                      >
                        <Icon name="close" size={11} />
                      </button>
                    </span>
                  );
                })}
              </div>
            ) : (
              <div className="text-xs text-muted-foreground">
                暂未选择设备，可从下方列表勾选或从设备管理页多选后跳转。
              </div>
            )}

            {allDevices.length > 0 && (
              <div className="space-y-1.5 border-t border-border-seam/70 pt-3">
                <div className="text-xs font-medium text-muted-foreground">快速增减设备</div>
                <div className="flex max-h-40 flex-wrap gap-1.5 overflow-y-auto">
                  {allDevices.map((d) => {
                    const checked = selectedIds.includes(d.id);
                    return (
                      <button
                        key={d.id}
                        type="button"
                        onClick={() => toggleDevice(d.id)}
                        className={cn(
                          'inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-2 py-1 text-xs transition-colors',
                          checked
                            ? 'border-primary/50 bg-state-active font-medium text-foreground'
                            : 'border-border-seam bg-card text-muted-foreground hover:bg-state-hover hover:text-foreground',
                        )}
                      >
                        <StatusDot online={Boolean(d.online)} className="size-1.5" />
                        <span className="max-w-44 truncate">{d.name}</span>
                        <Icon name={checked ? 'check' : 'plus'} size={11} />
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardContent className="flex flex-wrap items-center justify-between gap-4 p-4">
            <div className="space-y-2">
              <SegmentedControl<BatchPowerAction>
                value={action}
                onChange={setAction}
                ariaLabel="批量电源操作类型"
                options={[
                  { value: 'wol', label: '批量唤醒 (WOL)' },
                  { value: 'reboot', label: '批量重启' },
                  { value: 'shutdown', label: '批量关机' },
                ]}
              />
              <p className="text-xs text-muted-foreground">{meta.description}</p>
            </div>

            <Button
              kind={meta.destructive ? 'destructive' : 'primary'}
              disabled={!canBatchPower || selectedIds.length === 0 || runMutation.isPending}
              onClick={() => setConfirmOpen(true)}
            >
              {runMutation.isPending ? '正在执行…' : `执行${meta.label}`}
            </Button>
          </CardContent>
        </Card>

        {!canBatchPower && (
          <AlertBanner tone="warning" icon={<Icon name="alert" size={14} />}>
            当前账号暂无批量电源操作权限（POST /opsDevice/batchPower）。
          </AlertBanner>
        )}

        {lastRun && (
          <div className="space-y-3">
            <AlertBanner
              tone={lastRun.failed === 0 ? 'success' : 'warning'}
              icon={<Icon name={lastRun.failed === 0 ? 'check' : 'alert'} size={14} />}
            >
              最近一次执行：{ACTION_META[lastRun.action].label} · 共 {lastRun.total} 台，成功{' '}
              {lastRun.succeeded} 台，未完成 {lastRun.failed} 台。
            </AlertBanner>
            <DataTable
              data={lastRun.results}
              columns={resultColumns}
              getRowId={(r) => String(r.deviceId)}
              ariaLabel="批量执行结果"
              hideToolbar
              empty={{ title: '暂无执行结果' }}
            />
          </div>
        )}
      </PageContent>

      <ConfirmDialog
        open={confirmOpen}
        title={`确认执行${meta.label}`}
        description={`将对 ${selectedIds.length} 台已选设备执行「${meta.label}」。${meta.description}`}
        confirmText={`确认${meta.label}`}
        destructive={meta.destructive}
        pending={runMutation.isPending}
        onCancel={() => setConfirmOpen(false)}
        onConfirm={() => runMutation.mutate()}
      />
    </PageShell>
  );
}
