/* RDev-style collapsible searchable device rail shared by Desktop, Terminal, Files, and Telemetry views. */
import { useRef, useState } from 'react';
import type { DeviceRow } from '../../api/contracts';
import { Icon, Input, cn } from '../../components/ui';
import { OsIcon } from '../../components/bb/os-icon';
import { StatusDot } from './monitor-primitives';

export const DEVICE_DRAG_MIME = 'application/x-auroraops-device';

export interface DeviceRailProps {
  devices: DeviceRow[];
  selectedId: string;
  onSelect: (deviceId: string) => void;
  loading?: boolean;
  error?: string | null;
  onRefresh?: () => void;
  title?: string;
}

export function DeviceRail({
  devices,
  selectedId,
  onSelect,
  loading = false,
  error = null,
  onRefresh,
  title = '受管设备',
}: DeviceRailProps) {
  const searchTriggerRef = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const search = query.trim().toLocaleLowerCase();

  const visibleDevices = devices.filter((device) => {
    if (!search) return true;
    return (
      String(device.id).includes(search) ||
      device.name.toLocaleLowerCase().includes(search) ||
      (device.hostname ?? '').toLocaleLowerCase().includes(search) ||
      (device.ip ?? '').toLocaleLowerCase().includes(search) ||
      (device.location ?? '').toLocaleLowerCase().includes(search)
    );
  });

  const onlineCount = devices.filter((d) => d.online).length;

  return (
    <aside
      aria-label="设备选择器"
      data-device-rail=""
      className="flex h-full min-h-0 w-full flex-col rounded-lg border border-border-seam bg-sidebar lg:w-64 lg:shrink-0"
    >
      <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-1 border-b border-border-seam px-2.5 py-2">
        <span className="min-w-0 flex-1 px-1 text-xs font-semibold text-foreground">{title}</span>
        <span className="text-2xs tabular-nums text-muted-foreground">
          {onlineCount}/{devices.length}
        </span>
        <button
          type="button"
          ref={searchTriggerRef}
          aria-label="搜索设备"
          aria-expanded={searchOpen}
          onClick={() => {
            setSearchOpen((open) => !open);
            setQuery('');
          }}
          className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          <Icon name="search" size={14} />
        </button>
        {onRefresh && (
          <button
            type="button"
            aria-label="刷新设备列表"
            disabled={loading}
            onClick={onRefresh}
            className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-45"
          >
            <Icon name="refresh" size={14} />
          </button>
        )}
        {searchOpen && (
          <div className="mt-1.5 w-full px-1">
            <Input
              autoFocus
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  setQuery('');
                  setSearchOpen(false);
                  searchTriggerRef.current?.focus();
                }
              }}
              aria-label="按名称、主机名、IP 或位置筛选设备"
              placeholder="筛选名称、主机名、IP…"
            />
          </div>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {error && (
          <div className="flex items-start gap-2 px-2 py-2 text-xs text-destructive-text">
            <p role="alert" className="min-w-0 flex-1 break-words">
              {error}
            </p>
            {onRefresh && (
              <button
                type="button"
                onClick={onRefresh}
                disabled={loading}
                className="shrink-0 cursor-pointer underline underline-offset-2 hover:no-underline"
              >
                重试
              </button>
            )}
          </div>
        )}
        {loading && devices.length === 0 && !error && (
          <div role="status" className="px-2 py-3 text-xs text-muted-foreground">
            正在加载设备…
          </div>
        )}
        {visibleDevices.map((d, index) => {
          const idStr = String(d.id);
          const selected = idStr === selectedId;
          const subtitle = [d.ip || d.hostname, d.location].filter(Boolean).join(' · ');
          return (
            <button
              key={d.id}
              type="button"
              draggable
              aria-pressed={selected}
              title={subtitle ? `#${d.id} ${d.name} (${subtitle})` : `#${d.id} ${d.name}`}
              onDragStart={(e) => {
                e.dataTransfer.setData(DEVICE_DRAG_MIME, idStr);
                e.dataTransfer.effectAllowed = 'copy';
              }}
              onClick={() => onSelect(idStr)}
              ref={(node) => {
                itemRefs.current[index] = node;
              }}
              onKeyDown={(event) => {
                if (!visibleDevices.length) return;
                let next = -1;
                if (event.key === 'ArrowDown') next = (index + 1) % visibleDevices.length;
                else if (event.key === 'ArrowUp')
                  next = (index - 1 + visibleDevices.length) % visibleDevices.length;
                else if (event.key === 'Home') next = 0;
                else if (event.key === 'End') next = visibleDevices.length - 1;
                if (next >= 0) {
                  event.preventDefault();
                  itemRefs.current[next]?.focus();
                }
              }}
              className={cn(
                'mb-0.5 flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
                selected
                  ? 'bg-state-active font-medium text-foreground'
                  : 'text-muted-foreground hover:bg-state-hover hover:text-foreground',
              )}
            >
              <OsIcon osName={d.osName} className="size-3.5 shrink-0" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-foreground">{d.name}</span>
                {subtitle && (
                  <span className="block truncate text-[11px] font-normal text-muted-foreground">
                    {subtitle}
                  </span>
                )}
              </span>
              <StatusDot online={Boolean(d.online)} className="size-1.5 shrink-0" />
            </button>
          );
        })}
        {visibleDevices.length === 0 && !error && !loading && (
          <div className="px-2 py-6 text-center text-xs text-muted-foreground">
            {search ? '未找到匹配的设备' : '暂无已授权设备'}
          </div>
        )}
      </div>
    </aside>
  );
}
