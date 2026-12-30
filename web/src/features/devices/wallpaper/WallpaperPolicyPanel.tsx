import { SingleSelect } from '../../../components/patterns';
import { Button, Feedback, cn } from '../../../components/ui';
import { FIT_MODES, type WallpaperPolicy } from './wallpaper-helpers';

export interface WallpaperPolicyPanelProps {
  policy?: WallpaperPolicy;
  policyPending: boolean;
  policyError: boolean;
  onRetryPolicy: () => void;
  sourceReady: boolean;
  loadingLocal: boolean;
  savingPolicy: boolean;
  currentSourceName: string;
  useStudioForPolicy: boolean;
  onUseStudioForPolicyChange: (v: boolean) => void;
  autoOnEnroll: boolean;
  onToggleAutoOnEnroll: () => void;
  autoOnOnline: boolean;
  onToggleAutoOnOnline: () => void;
  enforceEnabled: boolean;
  onToggleEnforceEnabled: () => void;
  enforceIntervalMin: number;
  onEnforceIntervalMinChange: (v: number) => void;
  // Compliance check
  statusError: boolean;
  onRetryStatus: () => void;
  matchedCount: number;
  driftedCount: number;
  onlineCount: number;
  onlineSelectedCount: number;
  checkScope: 'all' | 'selected';
  onCheckScopeChange: (v: 'all' | 'selected') => void;
  devicesPending: boolean;
  devicesError: boolean;
  checkPending: boolean;
  onTriggerCheck: (autoRestore: boolean) => void;
}

export function WallpaperPolicyPanel({
  policy,
  policyPending,
  policyError,
  onRetryPolicy,
  sourceReady,
  loadingLocal,
  savingPolicy,
  currentSourceName,
  useStudioForPolicy,
  onUseStudioForPolicyChange,
  autoOnEnroll,
  onToggleAutoOnEnroll,
  autoOnOnline,
  onToggleAutoOnOnline,
  enforceEnabled,
  onToggleEnforceEnabled,
  enforceIntervalMin,
  onEnforceIntervalMinChange,
  statusError,
  onRetryStatus,
  matchedCount,
  driftedCount,
  onlineCount,
  onlineSelectedCount,
  checkScope,
  onCheckScopeChange,
  devicesPending,
  devicesError,
  checkPending,
  onTriggerCheck,
}: WallpaperPolicyPanelProps) {
  return (
    <div className="space-y-4">
      {policyPending && (
        <p role="status" className="text-xs text-muted-foreground">
          正在加载已保存策略…
        </p>
      )}
      {policyError && (
        <Feedback tone="destructive" title="策略加载失败" retry={onRetryPolicy} />
      )}

      {/* Saved Global Policy Summary */}
      <div className="space-y-2.5 rounded-xl border border-border-seam bg-surface-recessed p-3">
        <div className="space-y-0.5">
          <p className="break-all text-xs font-semibold text-foreground">
            已保存壁纸 · {policy?.serverFilePath?.split('/').pop() || '未设置'}
          </p>
          {policy?.serverFilePath && (
            <p className="text-[11px] text-muted-foreground">
              {FIT_MODES.find((mode) => mode.value === policy.fit)?.label}
              {policy.autoOnEnroll ? ' · 注册自动应用' : ''}
              {policy.autoOnOnline ? ' · 上线自动应用' : ''}
              {policy.enforceEnabled ? ` · 每 ${policy.enforceIntervalMin} 分钟巡检` : ''}
            </p>
          )}
          {policy?.lastEnforceSummary && (
            <p className="text-[11px] text-muted-foreground">
              上次巡检：{policy.lastEnforceSummary}
            </p>
          )}
        </div>

        <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-border-seam bg-card px-2.5 py-2 text-xs">
          <input
            type="checkbox"
            className="size-4 shrink-0 accent-primary"
            disabled={!sourceReady || loadingLocal || savingPolicy}
            checked={useStudioForPolicy}
            onChange={(e) => onUseStudioForPolicyChange(e.target.checked)}
          />
          <span className="truncate">
            保存时使用当前画布配置{currentSourceName ? ` · ${currentSourceName}` : ''}
          </span>
        </label>
      </div>

      {/* Automation Switches */}
      <div className="space-y-2">
        <h3 className="text-xs font-semibold text-foreground">自动应用规则</h3>

        <button
          type="button"
          role="switch"
          aria-checked={autoOnEnroll}
          onClick={onToggleAutoOnEnroll}
          className={cn(
            'flex w-full cursor-pointer items-center justify-between gap-3 rounded-lg border px-3 py-2.5 text-left transition-colors',
            autoOnEnroll
              ? 'border-primary/45 bg-primary/[0.06]'
              : 'border-border-seam bg-card hover:bg-state-hover',
          )}
        >
          <div className="min-w-0">
            <p className="text-xs font-medium text-foreground">注册后自动设置壁纸</p>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              新终端完成注册接入后自动下发当前壁纸
            </p>
          </div>
          <span
            className={cn(
              'relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors',
              autoOnEnroll ? 'bg-emerald-500' : 'bg-muted-foreground/30',
            )}
          >
            <span
              className={cn(
                'inline-block size-3 rounded-full bg-white shadow transition-transform',
                autoOnEnroll ? 'translate-x-3.5' : 'translate-x-0.5',
              )}
            />
          </span>
        </button>

        <button
          type="button"
          role="switch"
          aria-checked={autoOnOnline}
          onClick={onToggleAutoOnOnline}
          className={cn(
            'flex w-full cursor-pointer items-center justify-between gap-3 rounded-lg border px-3 py-2.5 text-left transition-colors',
            autoOnOnline
              ? 'border-primary/45 bg-primary/[0.06]'
              : 'border-border-seam bg-card hover:bg-state-hover',
          )}
        >
          <div className="min-w-0">
            <p className="text-xs font-medium text-foreground">上线后自动设置壁纸</p>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              离线终端恢复上线建立通道后自动补发壁纸
            </p>
          </div>
          <span
            className={cn(
              'relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors',
              autoOnOnline ? 'bg-emerald-500' : 'bg-muted-foreground/30',
            )}
          >
            <span
              className={cn(
                'inline-block size-3 rounded-full bg-white shadow transition-transform',
                autoOnOnline ? 'translate-x-3.5' : 'translate-x-0.5',
              )}
            />
          </span>
        </button>

        <div className="space-y-2.5 rounded-lg border border-border-seam bg-card p-3">
          <button
            type="button"
            role="switch"
            aria-checked={enforceEnabled}
            onClick={onToggleEnforceEnabled}
            className="flex w-full cursor-pointer items-center justify-between gap-3 text-left"
          >
            <div className="min-w-0">
              <p className="text-xs font-medium text-foreground">定时检查并自动恢复</p>
              <p className="mt-0.5 text-[11px] text-muted-foreground">
                若壁纸被用户手动修改则按周期自动恢复
              </p>
            </div>
            <span
              className={cn(
                'relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors',
                enforceEnabled ? 'bg-emerald-500' : 'bg-muted-foreground/30',
              )}
            >
              <span
                className={cn(
                  'inline-block size-3 rounded-full bg-white shadow transition-transform',
                  enforceEnabled ? 'translate-x-3.5' : 'translate-x-0.5',
                )}
              />
            </span>
          </button>

          <SingleSelect<number>
            id="wp-enforce-interval"
            label="巡检周期"
            layout="inline"
            size="compact"
            value={enforceIntervalMin}
            options={[
              { value: 5, label: '每 5 分钟' },
              { value: 15, label: '每 15 分钟' },
              { value: 30, label: '每 30 分钟' },
              { value: 60, label: '每 1 小时' },
              { value: 180, label: '每 3 小时' },
              { value: 360, label: '每 6 小时' },
            ]}
            onValueChange={onEnforceIntervalMinChange}
          />
        </div>
      </div>

      {/* Compliance Inspection Section */}
      <section className="space-y-2.5 border-t border-border-seam pt-3.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-semibold text-foreground">终端壁纸巡检</h3>
          {!statusError && (
            <span className="text-[11px] text-muted-foreground">
              合规 <strong className="text-emerald-600 dark:text-emerald-400">{matchedCount}</strong> · 漂移{' '}
              <strong className={driftedCount > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-foreground'}>
                {driftedCount}
              </strong>
            </span>
          )}
        </div>

        {statusError && (
          <Feedback title="终端合规状态加载失败" tone="destructive" retry={onRetryStatus} />
        )}

        <SingleSelect
          id="wallpaper-check-scope"
          label="巡检范围"
          size="compact"
          value={checkScope}
          options={[
            { value: 'all', label: `全部在线终端（${onlineCount} 台）` },
            { value: 'selected', label: `已选在线终端（${onlineSelectedCount} 台）` },
          ]}
          onValueChange={(value) => onCheckScopeChange(value as typeof checkScope)}
        />

        <div className="grid grid-cols-2 gap-2">
          <Button
            kind="quiet"
            className="h-8 text-xs"
            disabled={
              devicesPending ||
              devicesError ||
              checkPending ||
              (checkScope === 'selected' ? !onlineSelectedCount : !onlineCount)
            }
            onClick={() => onTriggerCheck(false)}
          >
            只读检查
          </Button>
          <Button
            kind="secondary"
            className="h-8 text-xs"
            disabled={
              devicesPending ||
              devicesError ||
              checkPending ||
              (checkScope === 'selected' ? !onlineSelectedCount : !onlineCount) ||
              !policy?.serverFilePath
            }
            onClick={() => onTriggerCheck(true)}
          >
            巡检并恢复
          </Button>
        </div>
      </section>
    </div>
  );
}
