import { useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { DeviceFilters, DeviceRow, Session } from '../../../api/contracts';
import { getDevices } from '../../../api/operations';
import { OsIcon } from '../../bb/os-icon';
import { PaginationBar } from '../PaginationBar';
import { Badge, Button, Feedback, cn } from '../../ui';

export async function loadDeliveryDevices(
  token: string,
  signal?: AbortSignal,
  fetchPage = getDevices,
): Promise<DeviceRow[]> {
  const filters: DeviceFilters = {
    name: '',
    status: '',
    groupId: '',
    delivery: true,
    page: 1,
    pageSize: 200,
  };
  const devices = new Map<number, DeviceRow>();
  let pageCount = 1;
  for (let page = 1; page <= pageCount; page++) {
    const data = await fetchPage(token, { ...filters, page }, signal);
    pageCount = data.pageCount;
    for (const device of data.list ?? []) devices.set(device.id, device);
  }
  return [...devices.values()];
}

export function useDeliveryDevices(session: Session | null | undefined, refresh: boolean) {
  const token = session?.token;
  const query = useQuery({
    queryKey: ['delivery-devices', session?.id],
    queryFn: ({ signal }) => loadDeliveryDevices(token!, signal),
    enabled: Boolean(token),
    refetchInterval: refresh ? 15_000 : false,
  });
  return { devices: query.data ?? [], query };
}

export function appendTargets(
  selected: readonly number[],
  additions: readonly number[],
  limit = Infinity,
) {
  const combined = [...new Set([...selected, ...additions])];
  return combined.length > limit ? null : combined;
}

const pageSize = 20;

export interface DeliveryTargetsProps {
  devices: DeviceRow[];
  filtered: DeviceRow[];
  selected: number[];
  onChange(ids: number[]): void;
  eligible(device: DeviceRow): boolean;
  details?(device: DeviceRow): ReactNode;
  loading: boolean;
  error: boolean;
  reload(): void;
  limit?: number;
  disabled?: boolean;
  /** Compact high-density layout suited for docked split-pane sidebars. */
  compact?: boolean;
  /** Optional scroll container classes for the device list box. */
  scrollClassName?: string;
  /** Optional callback invoked when user inspects/previews a specific device row. */
  onInspectDevice?(device: DeviceRow): void;
}

export function DeliveryTargets({
  devices,
  filtered,
  selected,
  onChange,
  eligible,
  details,
  loading,
  error,
  reload,
  limit,
  disabled,
  compact = false,
  scrollClassName,
  onInspectDevice,
}: DeliveryTargetsProps) {
  const [showSelected, setShowSelected] = useState(false);
  const [page, setPage] = useState(1);
  const [limitError, setLimitError] = useState(false);
  const selectedSet = new Set(selected);
  const displayed = showSelected ? devices.filter((d) => selectedSet.has(d.id)) : filtered;
  const visibleIds = new Set(filtered.map((d) => d.id));
  const hidden = selected.filter((id) => !visibleIds.has(id)).length;
  const pageCount = Math.max(1, Math.ceil(displayed.length / pageSize));
  const currentPage = Math.min(page, pageCount);

  function add(ids: number[]) {
    const next = appendTargets(selected, ids, limit);
    setLimitError(next === null);
    if (next) onChange(next);
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground" aria-live="polite">
          已选 {selected.length}
          {limit !== undefined ? ` / ${limit}` : ''} 台
          {hidden > 0 ? ` · ${hidden} 台不在当前筛选结果` : ''}
        </p>
        <div className="flex flex-wrap gap-1">
          <Button
            kind="quiet"
            className="h-8"
            aria-pressed={showSelected}
            disabled={disabled}
            onClick={() => {
              setShowSelected(!showSelected);
              setPage(1);
            }}
          >
            {showSelected ? '返回筛选结果' : '查看已选'}
          </Button>
          {!showSelected && (
            <Button
              kind="secondary"
              className="h-8"
              disabled={disabled || loading || !filtered.some(eligible)}
              onClick={() => add(filtered.filter(eligible).map((d) => d.id))}
            >
              选择筛选结果
            </Button>
          )}
          <Button
            kind="quiet"
            className="h-8"
            disabled={disabled || !selected.length}
            onClick={() => {
              onChange([]);
              setLimitError(false);
            }}
          >
            清空
          </Button>
        </div>
      </div>
      {limitError && (
        <Feedback tone="warning" title={`每批最多 ${limit} 台，请缩小筛选范围或减少已选终端。`} />
      )}
      {error && <Feedback tone="destructive" title="终端列表加载失败" retry={reload} />}
      {loading && (
        <p className="py-5 text-center text-sm text-muted-foreground" role="status">
          正在加载终端…
        </p>
      )}
      {!loading && !error && displayed.length === 0 && (
        <p className="py-5 text-center text-sm text-muted-foreground">
          {showSelected ? '尚未选择可见终端' : '没有符合条件的终端'}
        </p>
      )}
      {displayed.length > 0 && (
        <div className="overflow-hidden rounded-lg border border-border-seam">
          <div className={cn(scrollClassName)}>
            {displayed.slice((currentPage - 1) * pageSize, currentPage * pageSize).map((device) => {
              const checked = selectedSet.has(device.id);
              const selectable = eligible(device);
              return (
                <label
                  key={device.id}
                  onMouseEnter={onInspectDevice ? () => onInspectDevice(device) : undefined}
                  className={cn(
                    'flex items-center border-b border-border-seam last:border-b-0 transition-colors',
                    compact ? 'min-h-10 gap-2.5 px-2.5 py-1.5' : 'min-h-12 gap-3 px-3 py-2',
                    selectable && !disabled ? 'cursor-pointer hover:bg-state-hover/60' : '',
                    checked && 'bg-primary/10',
                  )}
                >
                  <input
                    type="checkbox"
                    className="size-4 shrink-0 accent-primary"
                    checked={checked}
                    disabled={disabled || (!checked && !selectable)}
                    onChange={() => {
                      if (checked) {
                        onChange(selected.filter((id) => id !== device.id));
                        setLimitError(false);
                      } else {
                        add([device.id]);
                      }
                    }}
                  />
                  <OsIcon osName={device.osName} className="size-4 shrink-0" />
                  <span className="min-w-0 flex-1">
                    <span className={cn('block truncate', compact ? 'text-xs font-medium' : 'text-sm')}>
                      {device.name || device.hostname || `终端 #${device.id}`}
                    </span>
                    <span className={cn('block truncate text-muted-foreground', compact ? 'text-[11px]' : 'text-xs')}>
                      {[device.ip, device.osName, device.architecture].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                  <span className="flex shrink-0 flex-wrap justify-end gap-1">
                    {details?.(device)}
                    <Badge pill tone={device.online ? 'positive' : 'neutral'}>
                      {device.online ? '在线' : '离线'}
                    </Badge>
                  </span>
                </label>
              );
            })}
          </div>
          {pageCount > 1 && (
            <PaginationBar
              page={currentPage}
              pageCount={pageCount}
              totalCount={displayed.length}
              onPageChange={setPage}
            />
          )}
        </div>
      )}
    </div>
  );
}
