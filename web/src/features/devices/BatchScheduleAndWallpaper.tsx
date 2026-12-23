import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createApiClient } from '../../api/client';
import { SingleSelect } from '../../components/patterns';
import { Badge, Button, Checkbox, Icon, Input, appToast } from '../../components/ui';
import { ServerFilePickerDialog } from '../serverfiles/ServerFilePickerDialog';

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

const ACTION_LABELS: Record<ScheduledTask['action'], string> = {
  wol: '定时开机 (WOL)',
  shutdown: '定时关机',
  reboot: '定时重启',
  exec: '定时执行命令',
};

const WEEKDAY_ITEMS = [
  { val: '1', label: '周一' },
  { val: '2', label: '周二' },
  { val: '3', label: '周三' },
  { val: '4', label: '周四' },
  { val: '5', label: '周五' },
  { val: '6', label: '周六' },
  { val: '0', label: '周日' },
];

export function BatchSchedulePanel({
  token,
  selectedIds,
}: {
  token: string;
  selectedIds: number[];
}) {
  const api = createApiClient(window.location.href);
  const queryClient = useQueryClient();

  const [name, setName] = useState('');
  const [action, setAction] = useState<ScheduledTask['action']>('shutdown');
  const [scheduleType, setScheduleType] = useState<ScheduledTask['scheduleType']>('daily');
  const [runTime, setRunTime] = useState('22:00');
  const [weekdays, setWeekdays] = useState<string[]>(['1', '2', '3', '4', '5']);
  const [runAt, setRunAt] = useState('');
  const [command, setCommand] = useState('');
  const [runsTaskId, setRunsTaskId] = useState<number | null>(null);

  const listQ = useQuery({
    queryKey: ['ops-scheduled-tasks'],
    enabled: Boolean(token),
    queryFn: () => api<{ list: ScheduledTask[] }>('/opsSchedule/list', { token }),
  });

  const runsQ = useQuery({
    queryKey: ['ops-scheduled-runs', runsTaskId],
    enabled: Boolean(token && runsTaskId),
    queryFn: () => api<{ list: ScheduledRun[] }>(`/opsSchedule/${runsTaskId}/runs`, { token }),
  });

  const saveMutation = useMutation({
    mutationFn: () =>
      api<ScheduledTask>('/opsSchedule/save', {
        method: 'POST',
        token,
        body: {
          name: name.trim(),
          action,
          scheduleType,
          runTime,
          weekdays: weekdays.join(','),
          runAt: scheduleType === 'once' ? runAt : '',
          deviceIds: selectedIds,
          command: action === 'exec' ? command.trim() : '',
          enabled: true,
        },
      }),
    onSuccess: async (t) => {
      appToast.success(`已创建定时任务「${t.name}」`);
      setName('');
      setCommand('');
      await queryClient.invalidateQueries({ queryKey: ['ops-scheduled-tasks'] });
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '创建定时任务失败'),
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
      appToast.success(`已触发执行：成功 ${run.succeeded}/${run.total}，失败 ${run.failed}`);
      setRunsTaskId(run.taskId);
      await queryClient.invalidateQueries({ queryKey: ['ops-scheduled-tasks'] });
      await queryClient.invalidateQueries({ queryKey: ['ops-scheduled-runs', run.taskId] });
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '执行失败'),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: number) => api(`/opsSchedule/${id}/delete`, { method: 'POST', token }),
    onSuccess: async () => {
      appToast.success('已删除定时任务');
      await queryClient.invalidateQueries({ queryKey: ['ops-scheduled-tasks'] });
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '删除失败'),
  });

  const tasks = listQ.data?.list ?? [];

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-border-seam bg-surface-recessed p-3.5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs font-medium text-foreground">新建定时任务（绑定左侧已选 {selectedIds.length} 台设备）</p>
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          <div className="space-y-1">
            <label className="block text-[11px] text-muted-foreground">任务名称</label>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：工作日 22:00 统一关机"
            />
          </div>
          <SingleSelect
            id="sched-action"
            label="执行动作"
            value={action}
            options={[
              { value: 'wol', label: '定时开机 (WOL)' },
              { value: 'shutdown', label: '定时关机' },
              { value: 'reboot', label: '定时重启' },
              { value: 'exec', label: '定时执行命令' },
            ]}
            onValueChange={(v) => setAction(v as ScheduledTask['action'])}
          />
          <SingleSelect
            id="sched-type"
            label="触发频率"
            value={scheduleType}
            options={[
              { value: 'daily', label: '每日定时' },
              { value: 'weekly', label: '按星期定时' },
              { value: 'once', label: '单次定时' },
            ]}
            onValueChange={(v) => setScheduleType(v as ScheduledTask['scheduleType'])}
          />
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          {scheduleType === 'once' ? (
            <div className="space-y-1 sm:col-span-2">
              <label className="block text-[11px] text-muted-foreground">执行时间</label>
              <Input
                type="datetime-local"
                value={runAt}
                onChange={(e) => setRunAt(e.target.value)}
              />
            </div>
          ) : (
            <div className="space-y-1">
              <label className="block text-[11px] text-muted-foreground">执行时刻（24小时制）</label>
              <Input type="time" value={runTime} onChange={(e) => setRunTime(e.target.value)} />
            </div>
          )}

          {scheduleType === 'weekly' && (
            <div className="space-y-1 sm:col-span-2">
              <label className="block text-[11px] text-muted-foreground">执行星期</label>
              <div className="flex flex-wrap gap-2 pt-1 text-xs">
                {WEEKDAY_ITEMS.map((w) => {
                  const active = weekdays.includes(w.val);
                  return (
                    <label key={w.val} className="inline-flex cursor-pointer items-center gap-1">
                      <Checkbox
                        checked={active}
                        onCheckedChange={(v) =>
                          setWeekdays((prev) =>
                            v ? [...prev, w.val] : prev.filter((x) => x !== w.val),
                          )
                        }
                      />
                      <span>{w.label}</span>
                    </label>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {action === 'exec' && (
          <div className="space-y-1">
            <label className="block text-[11px] text-muted-foreground">定时执行命令</label>
            <Input
              value={command}
              onChange={(e) => setCommand(e.target.value)}
              placeholder="输入 Shell 或 PowerShell 命令"
            />
          </div>
        )}

        <div className="flex justify-end">
          <Button
            kind="primary"
            disabled={
              !name.trim() ||
              selectedIds.length === 0 ||
              (action === 'exec' && !command.trim()) ||
              (scheduleType === 'once' && !runAt) ||
              saveMutation.isPending
            }
            onClick={() => saveMutation.mutate()}
          >
            <Icon name="plus" size={14} />
            <span>{saveMutation.isPending ? '保存中…' : '创建定时任务'}</span>
          </Button>
        </div>
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between text-xs text-muted-foreground">
          <span>已配置定时任务 ({tasks.length})</span>
          <Button kind="quiet" className="h-7 px-2 text-xs" onClick={() => void listQ.refetch()}>
            <Icon name="refresh" size={12} />
          </Button>
        </div>
        {tasks.length === 0 ? (
          <p className="rounded-lg border border-border-seam py-6 text-center text-xs text-muted-foreground">
            暂无定时任务，请在上方配置并绑定左侧目标设备。
          </p>
        ) : (
          <div className="space-y-2">
            {tasks.map((t) => (
              <div
                key={t.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border-seam bg-card px-3 py-2.5 text-xs"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium text-foreground">{t.name}</span>
                    <Badge pill tone="info">{ACTION_LABELS[t.action]}</Badge>
                    <Badge pill tone={t.enabled ? 'positive' : 'neutral'}>
                      {t.enabled ? '已启用' : '已停用'}
                    </Badge>
                    <Badge pill tone="neutral">{t.deviceIds.length} 台设备</Badge>
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    {t.scheduleType === 'once'
                      ? `单次：${t.runAt ? new Date(t.runAt).toLocaleString('zh-CN') : '—'}`
                      : `${t.scheduleType === 'daily' ? '每日' : `每周(${t.weekdays})`} ${t.runTime}`}
                    {t.nextRunAt ? ` · 下次执行：${new Date(t.nextRunAt).toLocaleString('zh-CN')}` : ''}
                    {t.lastSummary ? ` · 上次：${t.lastSummary}` : ''}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    kind="quiet"
                    className="h-7 px-2 text-xs"
                    onClick={() => toggleMutation.mutate(t.id)}
                  >
                    {t.enabled ? '停用' : '启用'}
                  </Button>
                  <Button
                    kind="secondary"
                    className="h-7 px-2 text-xs"
                    disabled={runNowMutation.isPending}
                    onClick={() => runNowMutation.mutate(t.id)}
                  >
                    立即执行
                  </Button>
                  <Button
                    kind="quiet"
                    className="h-7 px-2 text-xs"
                    onClick={() => setRunsTaskId(runsTaskId === t.id ? null : t.id)}
                  >
                    日志
                  </Button>
                  <Button
                    kind="quiet"
                    className="h-7 px-2 text-xs text-destructive"
                    onClick={() => deleteMutation.mutate(t.id)}
                  >
                    <Icon name="delete" size={12} />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {runsTaskId && (
        <div className="space-y-1.5 rounded-lg border border-border-seam bg-surface-recessed p-3 text-xs">
          <div className="flex items-center justify-between">
            <span className="font-medium text-foreground">任务 #{runsTaskId} 最近执行日志</span>
            <Button kind="quiet" className="h-6 px-2 text-xs" onClick={() => setRunsTaskId(null)}>
              收起
            </Button>
          </div>
          {(runsQ.data?.list ?? []).length === 0 ? (
            <p className="text-muted-foreground">暂无执行记录</p>
          ) : (
            (runsQ.data?.list ?? []).map((r) => (
              <div key={r.id} className="flex items-center justify-between border-t border-border-seam pt-1.5">
                <span className="text-muted-foreground">
                  {new Date(r.createdAt).toLocaleString('zh-CN')} ({r.trigger === 'manual' ? '手动' : '定时'})
                </span>
                <Badge pill tone={r.failed === 0 ? 'positive' : 'warning'}>
                  成功 {r.succeeded} / {r.total}
                </Badge>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}

export function BatchWallpaperPanel({
  token,
  selectedIds,
}: {
  token: string;
  selectedIds: number[];
}) {
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState('');
  const [serverFilePath, setServerFilePath] = useState('');
  const [fit, setFit] = useState('fill');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [results, setResults] = useState<Array<{ deviceId: number; deviceName: string; ok: boolean; message: string }>>([]);
  const inputRef = useRef<HTMLInputElement>(null);

  const pushMutation = useMutation({
    mutationFn: async () => {
      const form = new FormData();
      form.set('deviceIds', JSON.stringify(selectedIds));
      form.set('fit', fit);
      if (file) {
        form.set('file', file);
      } else if (serverFilePath) {
        form.set('serverFilePath', serverFilePath);
      } else {
        throw new Error('请先选择壁纸图片');
      }
      const res = await fetch('/admin/opsDevice/batchWallpaper', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: form,
        credentials: 'same-origin',
      });
      const json = (await res.json()) as {
        code: number;
        message?: string;
        data?: {
          total: number;
          succeeded: number;
          failed: number;
          results: Array<{ deviceId: number; deviceName: string; ok: boolean; message: string }>;
        };
      };
      if (!res.ok || json.code !== 0 || !json.data) {
        throw new Error(json.message || '下发壁纸失败');
      }
      return json.data;
    },
    onSuccess: (d) => {
      setResults(d.results);
      if (d.failed === 0) {
        appToast.success(`壁纸下发完成，共成功 ${d.succeeded} 台`);
      } else {
        appToast.warning(`壁纸下发结束：成功 ${d.succeeded} 台，失败 ${d.failed} 台`);
      }
    },
    onError: (err) => appToast.error(err instanceof Error ? err.message : '下发壁纸失败'),
  });

  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-[200px_minmax(0,1fr)]">
        <div className="flex h-32 items-center justify-center overflow-hidden rounded-lg border border-border-seam bg-surface-recessed">
          {previewUrl ? (
            <img src={previewUrl} alt="壁纸预览" className="size-full object-cover" />
          ) : (
            <div className="text-center text-xs text-muted-foreground">
              <Icon name="monitor" size={22} className="mx-auto mb-1 opacity-60" />
              <span>{serverFilePath ? serverFilePath.split('/').pop() : '暂无壁纸预览'}</span>
            </div>
          )}
        </div>

        <div className="space-y-3">
          <p className="text-xs text-muted-foreground">
            支持统一更换 Windows 桌面壁纸及银河麒麟（UKUI / MATE / GNOME / XFCE）桌面壁纸，下发后即时生效。
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={inputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp,image/bmp"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                setFile(f);
                setServerFilePath('');
                setPreviewUrl(URL.createObjectURL(f));
                e.currentTarget.value = '';
              }}
            />
            <Button kind="secondary" onClick={() => inputRef.current?.click()}>
              <Icon name="plus" size={14} />
              <span>上传本地壁纸</span>
            </Button>
            <Button kind="secondary" onClick={() => setPickerOpen(true)}>
              <Icon name="folder" size={14} />
              <span>从服务端文件选择</span>
            </Button>
            <div className="w-40">
              <SingleSelect
                id="wallpaper-fit"
                label="显示模式"
                value={fit}
                options={[
                  { value: 'fill', label: '填充（推荐）' },
                  { value: 'fit', label: '适应屏幕' },
                  { value: 'stretch', label: '拉伸铺满' },
                  { value: 'center', label: '居中显示' },
                  { value: 'tile', label: '平铺' },
                ]}
                onValueChange={(v) => setFit(String(v))}
              />
            </div>
          </div>

          <div className="flex items-center justify-between pt-1">
            <span className="text-xs text-muted-foreground">
              已选 {selectedIds.length} 台设备
              {file ? ` · 本地文件：${file.name}` : serverFilePath ? ` · 服务端文件：${serverFilePath}` : ''}
            </span>
            <Button
              kind="primary"
              disabled={selectedIds.length === 0 || (!file && !serverFilePath) || pushMutation.isPending}
              onClick={() => pushMutation.mutate()}
            >
              <Icon name="monitor" size={14} />
              <span>{pushMutation.isPending ? '下发中…' : '批量更换壁纸'}</span>
            </Button>
          </div>
        </div>
      </div>

      {results.length > 0 && (
        <div className="space-y-1.5 rounded-lg border border-border-seam bg-surface-recessed p-3 text-xs">
          <p className="font-medium text-foreground">下发结果</p>
          {results.map((r) => (
            <div key={r.deviceId} className="flex items-center justify-between gap-2 border-t border-border-seam pt-1.5">
              <span>#{r.deviceId} {r.deviceName || '未知设备'}</span>
              <Badge pill tone={r.ok ? 'positive' : 'destructive'}>{r.message}</Badge>
            </div>
          ))}
        </div>
      )}

      {pickerOpen && (
        <ServerFilePickerDialog
          token={token}
          title="从服务端文件库选择壁纸"
          onClose={() => setPickerOpen(false)}
          onSelect={(entry) => {
            setServerFilePath(entry.path);
            setFile(null);
            setPreviewUrl('');
            setPickerOpen(false);
          }}
        />
      )}
    </div>
  );
}
