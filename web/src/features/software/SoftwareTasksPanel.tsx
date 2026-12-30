import { useState } from 'react';
import { TerminalLogViewer } from '../../components/bb/TerminalLogViewer';
import {
  DeliverySplitWorkspace,
  DeliveryStickyPane,
} from '../../components/patterns/delivery';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Empty,
  Feedback,
  Icon,
  SegmentedControl,
  cn,
} from '../../components/ui';
import type { SoftwarePackage } from './SoftwareEditorDialog';
import type { SoftwareTask, SoftwareTaskItem } from './SoftwareDeployPage';

const STAGE_LABELS: Record<string, string> = {
  queued: '排队等待设备上线',
  running: '等待终端回报',
  matching: '匹配安装包',
  downloading: '正在下载并校验安装包',
  installing: '正在执行安装脚本',
  succeeded: '安装完成',
  failed: '安装失败',
};

export interface SoftwareTasksPanelProps {
  tasks: SoftwareTask[];
  tasksPending: boolean;
  tasksError: boolean;
  onRefetchTasks: () => void;
  activeTaskId: number | null;
  onSelectTask: (id: number) => void;
  activeTask?: { task: SoftwareTask; items: SoftwareTaskItem[] };
  taskPending: boolean;
  taskError: boolean;
  onRefetchTask: () => void;
  retryPackage?: SoftwarePackage;
  retryDevicesCount: number;
  deployPending: boolean;
  onConfirmRetry: () => void;
  onGoToCatalog: () => void;
}

export function SoftwareTasksPanel({
  tasks,
  tasksPending,
  tasksError,
  onRefetchTasks,
  activeTaskId,
  onSelectTask,
  activeTask,
  taskPending,
  taskError,
  onRefetchTask,
  retryPackage,
  retryDevicesCount,
  deployPending,
  onConfirmRetry,
  onGoToCatalog,
}: SoftwareTasksPanelProps) {
  const [taskListFilter, setTaskListFilter] = useState<'all' | 'active' | 'failed'>('all');
  const [itemFilter, setItemFilter] = useState<'all' | 'failed' | 'running' | 'queued'>('all');

  const filteredTasks = tasks.filter((t) => {
    if (taskListFilter === 'active') return t.status === 'running' || t.status === 'queued' || Boolean(t.running) || (t.queued ?? 0) > 0;
    if (taskListFilter === 'failed') return t.failed > 0;
    return true;
  });

  if (tasksPending && tasks.length === 0) {
    return (
      <p role="status" className="py-8 text-center text-sm text-muted-foreground">
        正在加载下发任务…
      </p>
    );
  }

  if (tasksError) {
    return (
      <div className="flex items-center gap-2">
        <Feedback tone="destructive" title="任务列表加载失败。" retry={onRefetchTasks} />
      </div>
    );
  }

  if (!tasksPending && tasks.length === 0 && !activeTaskId) {
    return (
      <Card className="p-8">
        <Empty
          title="暂无软件下发任务"
          text="在「软件分发」选择软件包并提交下发后，可在此查看任务进度与逐台安装日志。"
          action={
            <Button kind="primary" onClick={onGoToCatalog}>
              前往软件分发
            </Button>
          }
        />
      </Card>
    );
  }

  const runningItemsCount =
    activeTask?.items.filter((item) => item.status === 'running').length ?? 0;
  const visibleItems = (activeTask?.items ?? []).filter((it) => {
    if (itemFilter === 'all') return true;
    return it.status === itemFilter;
  });

  const leftListPane = (
    <DeliveryStickyPane
      stickyAt="lg"
      header={
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <span className="text-sm font-semibold text-foreground">历史任务</span>
              <span className="rounded bg-surface-recessed px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                {filteredTasks.length}
              </span>
            </div>
            <Button kind="quiet" size="icon" aria-label="刷新任务列表" onClick={onRefetchTasks}>
              <Icon name="refresh" size={14} />
            </Button>
          </div>
          <SegmentedControl<'all' | 'active' | 'failed'>
            ariaLabel="任务状态筛选"
            className="w-full"
            value={taskListFilter}
            onChange={setTaskListFilter}
            options={[
              { value: 'all', label: '全部' },
              { value: 'active', label: '进行中' },
              { value: 'failed', label: '有失败' },
            ]}
          />
        </div>
      }
      bodyClassName="p-2"
    >
      {filteredTasks.length === 0 ? (
        <p className="py-8 text-center text-xs text-muted-foreground">暂无符合筛选条件的任务</p>
      ) : (
        <div className="space-y-1.5">
          {filteredTasks.map((t) => {
            const active = activeTaskId === t.id;
            const doneCount = t.succeeded + t.failed;
            const pct = t.total > 0 ? Math.round((doneCount / t.total) * 100) : 0;
            return (
              <button
                key={t.id}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  onSelectTask(t.id);
                  setItemFilter('all');
                }}
                className={cn(
                  'w-full cursor-pointer rounded-xl border p-3 text-left transition-colors',
                  active
                    ? 'border-primary bg-primary/[0.06] shadow-xs'
                    : 'border-border-seam bg-card hover:border-border-strong hover:bg-state-hover/50',
                )}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="font-mono text-[11px] text-muted-foreground">#{t.id}</span>
                      <span className="truncate text-xs font-semibold text-foreground">
                        {t.packageName}
                      </span>
                    </div>
                    {t.filename && (
                      <p className="mt-0.5 truncate font-mono text-[10.5px] text-muted-foreground">
                        {t.filename}
                      </p>
                    )}
                  </div>
                  <Badge pill tone={t.failed > 0 ? 'destructive' : t.succeeded === t.total && t.total > 0 ? 'positive' : 'info'}>
                    {t.succeeded}/{t.total}
                  </Badge>
                </div>

                {t.total > 0 && (
                  <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-surface-recessed">
                    <div
                      className={cn(
                        'h-full rounded-full transition-all',
                        t.failed > 0 ? 'bg-amber-500' : 'bg-emerald-500',
                      )}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                )}

                <div className="mt-2 flex flex-wrap items-center justify-between gap-1 text-[10.5px] text-muted-foreground">
                  <div className="flex flex-wrap items-center gap-1">
                    {Boolean(t.running) && (
                      <span className="text-primary">执行中 {t.running}</span>
                    )}
                    {(t.queued ?? 0) > 0 && (
                      <span className="text-amber-600 dark:text-amber-400">待上线 {t.queued}</span>
                    )}
                    {t.failed > 0 && (
                      <span className="text-destructive-text">失败 {t.failed}</span>
                    )}
                  </div>
                  <span className="truncate">
                    {t.createdBy ? `${t.createdBy} · ` : ''}
                    {t.createdAt}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </DeliveryStickyPane>
  );

  const rightDetailPane = (
    <Card className="overflow-hidden">
      {!activeTaskId ? (
        <CardContent className="py-12">
          <Empty
            title="选择左侧任务查看执行详情"
            text="可实时查看每台终端的安装阶段、耗时与完整标准输出/错误日志。"
          />
        </CardContent>
      ) : taskPending && !activeTask ? (
        <CardContent className="py-12">
          <p role="status" className="text-center text-sm text-muted-foreground">
            正在加载任务 #{activeTaskId}…
          </p>
        </CardContent>
      ) : taskError ? (
        <CardContent className="py-6">
          <Feedback tone="destructive" title="任务详情刷新失败。" retry={onRefetchTask} />
        </CardContent>
      ) : activeTask ? (
        <>
          <CardHeader className="space-y-3 border-b border-border-seam py-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <CardTitle className="text-sm">
                  #{activeTask.task.id} · {activeTask.task.packageName}
                </CardTitle>
                {activeTask.items.some(
                  (it) => it.status === 'running' || it.status === 'queued',
                ) && <Badge pill tone="info">实时刷新</Badge>}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {activeTask.task.failed > 0 && (
                  <Button
                    kind="secondary"
                    className="h-8 text-xs"
                    disabled={!retryPackage || !retryDevicesCount || deployPending}
                    onClick={onConfirmRetry}
                  >
                    {!retryPackage
                      ? '软件包已不可用'
                      : retryDevicesCount
                        ? `重试失败终端（${retryDevicesCount}）`
                        : '没有可重试的终端'}
                  </Button>
                )}
                <Button kind="quiet" size="icon" aria-label="刷新任务详情" onClick={onRefetchTask}>
                  <Icon name="refresh" size={14} />
                </Button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <div className="rounded-lg border border-border-seam bg-surface-recessed px-3 py-2">
                <div className="text-[11px] text-muted-foreground">成功</div>
                <div className="mt-0.5 text-base font-semibold text-emerald-600 dark:text-emerald-400">
                  {activeTask.task.succeeded}
                </div>
              </div>
              <div className="rounded-lg border border-border-seam bg-surface-recessed px-3 py-2">
                <div className="text-[11px] text-muted-foreground">执行中</div>
                <div className="mt-0.5 text-base font-semibold text-primary">
                  {runningItemsCount}
                </div>
              </div>
              <div className="rounded-lg border border-border-seam bg-surface-recessed px-3 py-2">
                <div className="text-[11px] text-muted-foreground">待上线</div>
                <div className="mt-0.5 text-base font-semibold text-amber-600 dark:text-amber-400">
                  {activeTask.task.queued}
                </div>
              </div>
              <div className="rounded-lg border border-border-seam bg-surface-recessed px-3 py-2">
                <div className="text-[11px] text-muted-foreground">失败</div>
                <div className="mt-0.5 text-base font-semibold text-destructive-text">
                  {activeTask.task.failed}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <SegmentedControl<'all' | 'failed' | 'running' | 'queued'>
                ariaLabel="终端结果筛选"
                value={itemFilter}
                onChange={setItemFilter}
                options={[
                  { value: 'all', label: `全部 (${activeTask.items.length})` },
                  { value: 'failed', label: `失败 (${activeTask.task.failed})` },
                  { value: 'running', label: `执行中 (${runningItemsCount})` },
                  { value: 'queued', label: `待上线 (${activeTask.task.queued})` },
                ]}
              />
              {activeTask.task.filename && (
                <span className="truncate font-mono text-[11px] text-muted-foreground">
                  {activeTask.task.filename}
                </span>
              )}
            </div>
          </CardHeader>

          <CardContent className="space-y-2.5 p-4">
            {visibleItems.length === 0 ? (
              <p className="py-6 text-center text-xs text-muted-foreground">
                当前筛选条件下无终端记录
              </p>
            ) : (
              visibleItems.map((it) => {
                const stageText = STAGE_LABELS[it.stage || it.status] || '';
                const hasLogs = Boolean(it.command || it.stdout || it.stderr || it.status === 'running');
                return (
                  <div
                    key={`${it.taskId}-${it.deviceId}`}
                    className={cn(
                      'rounded-xl border p-3 text-xs',
                      it.status === 'failed'
                        ? 'border-destructive/30 bg-destructive/[0.03]'
                        : 'border-border-seam bg-card',
                    )}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-foreground">
                          #{it.deviceId} {it.deviceName}
                        </span>
                        {it.durationMs > 0 && (
                          <span className="font-mono text-[11px] text-muted-foreground">
                            {(it.durationMs / 1000).toFixed(1)}s
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        {stageText && (
                          <span className="text-[11px] text-muted-foreground">{stageText}</span>
                        )}
                        <Badge
                          pill
                          tone={
                            it.status === 'succeeded'
                              ? 'positive'
                              : it.status === 'running'
                                ? 'info'
                                : it.status === 'queued'
                                  ? 'warning'
                                  : 'destructive'
                          }
                        >
                          {it.status === 'succeeded'
                            ? '成功'
                            : it.status === 'running'
                              ? '执行中…'
                              : it.status === 'queued'
                                ? '待上线执行'
                                : `失败 (${it.code})`}
                        </Badge>
                      </div>
                    </div>

                    {it.message && (
                      <p className="mt-1.5 break-words text-muted-foreground">{it.message}</p>
                    )}

                    {hasLogs && (
                      <details className="mt-2" open={it.status === 'failed' || it.status === 'running'}>
                        <summary className="cursor-pointer text-xs font-medium text-foreground">
                          查看安装日志
                        </summary>
                        <div className="mt-2">
                          <TerminalLogViewer
                            title={`#${it.deviceId} ${it.deviceName} · 安装终端`}
                            command={it.command}
                            stdout={it.stdout}
                            stderr={it.stderr}
                            running={it.status === 'running'}
                            height={190}
                          />
                        </div>
                      </details>
                    )}
                  </div>
                );
              })
            )}
          </CardContent>
        </>
      ) : null}
    </Card>
  );

  return (
    <DeliverySplitWorkspace
      ratio="master-detail"
      primary={leftListPane}
      secondary={rightDetailPane}
    />
  );
}
