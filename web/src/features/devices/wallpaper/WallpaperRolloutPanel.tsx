import type { DeviceRow } from '../../../api/contracts';
import { DeliveryTargets } from '../../../components/patterns/delivery';
import { SearchField, SingleSelect } from '../../../components/patterns';
import {
  Badge,
  Button,
  Feedback,
  SegmentedControl,
} from '../../../components/ui';
import type {
  WallpaperDeviceStatus,
  WallpaperReceipt,
} from './wallpaper-helpers';

export interface WallpaperRolloutPanelProps {
  mode: 'select' | 'receipt';
  onModeChange: (mode: 'select' | 'receipt') => void;
  // Target selection
  devices: DeviceRow[];
  rolloutDevices: DeviceRow[];
  selectedIds: number[];
  onChangeSelectedIds: (ids: number[]) => void;
  onlineSelectedCount: number;
  deviceSearch: string;
  onDeviceSearchChange: (v: string) => void;
  osFilter: 'all' | 'windows' | 'linux';
  onOsFilterChange: (v: 'all' | 'windows' | 'linux') => void;
  driftFilter: 'all' | 'drifted' | 'matched' | 'online';
  onDriftFilterChange: (v: 'all' | 'drifted' | 'matched' | 'online') => void;
  statusByDeviceId: Map<number, WallpaperDeviceStatus>;
  devicesLoading: boolean;
  devicesError: boolean;
  onReloadDevices: () => void;
  onInspectDevice: (device: DeviceRow) => void;
  // Inline receipt
  jobId: string | null;
  receipt?: WallpaperReceipt;
  receiptLoading: boolean;
  receiptError?: Error | null;
  onRetryReceiptQuery: () => void;
  resultFilter: 'all' | 'failed';
  onResultFilterChange: (v: 'all' | 'failed') => void;
  retryCount: number;
  pushPending: boolean;
  onTriggerRetry: () => void;
}

export function WallpaperRolloutPanel({
  mode,
  onModeChange,
  devices,
  rolloutDevices,
  selectedIds,
  onChangeSelectedIds,
  onlineSelectedCount,
  deviceSearch,
  onDeviceSearchChange,
  osFilter,
  onOsFilterChange,
  driftFilter,
  onDriftFilterChange,
  statusByDeviceId,
  devicesLoading,
  devicesError,
  onReloadDevices,
  onInspectDevice,
  jobId,
  receipt,
  receiptLoading,
  receiptError,
  onRetryReceiptQuery,
  resultFilter,
  onResultFilterChange,
  retryCount,
  pushPending,
  onTriggerRetry,
}: WallpaperRolloutPanelProps) {
  const results = receipt?.results ?? [];

  return (
    <div className="space-y-3">
      {jobId && (
        <div className="flex items-center justify-between gap-2">
          <SegmentedControl<'select' | 'receipt'>
            ariaLabel="下发视图切换"
            className="w-full"
            value={mode}
            onChange={onModeChange}
            options={[
              { value: 'select', label: '目标终端' },
              {
                value: 'receipt',
                label: receipt
                  ? `下发回执 (${receipt.succeeded}/${receipt.total})`
                  : '下发回执',
              },
            ]}
          />
        </div>
      )}

      {mode === 'select' ? (
        <div className="space-y-3">
          <SearchField
            value={deviceSearch}
            onChange={onDeviceSearchChange}
            onClear={() => onDeviceSearchChange('')}
            ariaLabel="筛选目标终端"
            placeholder="设备名、主机名或 IP"
          />
          <div className="grid grid-cols-2 gap-2">
            <SingleSelect
              id="wallpaper-os"
              label="系统"
              size="compact"
              value={osFilter}
              options={[
                { value: 'all', label: '全部系统' },
                { value: 'windows', label: 'Windows' },
                { value: 'linux', label: '信创 / Linux' },
              ]}
              onValueChange={(v) => onOsFilterChange(v as typeof osFilter)}
            />
            <SingleSelect
              id="wallpaper-status"
              label="状态"
              size="compact"
              value={driftFilter}
              options={[
                { value: 'all', label: '全部状态' },
                { value: 'online', label: '仅在线' },
                { value: 'drifted', label: '已漂移' },
                { value: 'matched', label: '已合规' },
              ]}
              onValueChange={(v) => onDriftFilterChange(v as typeof driftFilter)}
            />
          </div>

          <DeliveryTargets
            compact
            scrollClassName="max-h-[340px] overflow-y-auto"
            devices={devices}
            filtered={rolloutDevices}
            selected={selectedIds}
            onChange={onChangeSelectedIds}
            eligible={(device) => device.online}
            onInspectDevice={onInspectDevice}
            details={(device) => {
              const status = statusByDeviceId.get(device.id)?.driftStatus;
              return status === 'drifted' ? (
                <Badge pill tone="warning">已漂移</Badge>
              ) : status === 'matched' ? (
                <Badge pill tone="positive">已合规</Badge>
              ) : null;
            }}
            loading={devicesLoading}
            error={devicesError}
            reload={onReloadDevices}
          />

          {selectedIds.length !== onlineSelectedCount && (
            <Feedback
              tone="warning"
              title={`有 ${selectedIds.length - onlineSelectedCount} 台已选终端离线或不可用，本次仅下发给在线终端。`}
            />
          )}
        </div>
      ) : (
        <div className="space-y-3">
          {!jobId && (
            <p className="py-6 text-center text-xs text-muted-foreground">
              提交下发后可在这里查看实时进度和逐台结果。
            </p>
          )}
          {jobId && receiptLoading && (
            <p role="status" className="text-xs text-muted-foreground">
              正在读取回执…
            </p>
          )}
          {receiptError && (
            <Feedback
              tone="destructive"
              title={receiptError.message}
              retry={onRetryReceiptQuery}
            />
          )}
          {receipt && (
            <>
              <div className="flex flex-wrap items-center gap-1.5" role="status">
                {receipt.status === 'running' && (
                  <Badge pill tone="info">
                    执行中 {receipt.total - receipt.succeeded - receipt.failed}
                  </Badge>
                )}
                <Badge pill tone="positive">成功 {receipt.succeeded}</Badge>
                <Badge pill tone={receipt.failed ? 'destructive' : 'neutral'}>
                  失败 {receipt.failed}
                </Badge>
                <span className="ml-auto text-[11px] text-muted-foreground">
                  共 {receipt.total} 台
                </span>
              </div>

              {receipt.total > 0 && (
                <progress
                  className="h-2 w-full accent-primary"
                  aria-label="壁纸下发进度"
                  max={receipt.total}
                  value={receipt.succeeded + receipt.failed}
                />
              )}

              {receipt.failed > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <SegmentedControl<'all' | 'failed'>
                    ariaLabel="回执筛选"
                    value={resultFilter}
                    onChange={onResultFilterChange}
                    options={[
                      { value: 'all', label: '全部' },
                      { value: 'failed', label: '仅失败' },
                    ]}
                  />
                  {receipt.status === 'completed' && (
                    <Button
                      kind="secondary"
                      className="h-7 px-2 text-xs"
                      disabled={!retryCount || pushPending}
                      onClick={onTriggerRetry}
                    >
                      {retryCount ? `重试失败（${retryCount} 台）` : '等待失败终端上线'}
                    </Button>
                  )}
                </div>
              )}

              <div className="max-h-[360px] divide-y divide-border-seam overflow-y-auto rounded-lg border border-border-seam">
                {results
                  .filter((result) => resultFilter === 'all' || !result.ok)
                  .map((result) => (
                    <div
                      key={result.deviceId}
                      className="flex items-start justify-between gap-2.5 px-3 py-2"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-xs font-medium text-foreground">
                          {result.deviceName || `终端 #${result.deviceId}`}
                        </p>
                        <p className="break-words text-[11px] text-muted-foreground">
                          {result.message}
                        </p>
                      </div>
                      <Badge pill tone={result.ok ? 'positive' : 'destructive'} className="shrink-0">
                        {result.ok ? '成功' : '失败'}
                      </Badge>
                    </div>
                  ))}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
