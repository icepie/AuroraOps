import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import type { DeviceRow } from '../api/contracts';
import { getDevices } from '../api/operations';
import { Badge, Icon, type IconName, cn } from './ui';
import { useWorkspace } from '../state/workspace';
import { overlayDeviceStatuses } from '../features/devices/status-stream';
import { useDeviceStatus } from '../features/devices/use-device-status';

export interface CommandRouteItem {
  path: string;
  title: string;
  sectionTitle: string;
  icon: IconName;
}

interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  token?: string;
  sessionId?: string | number;
  canSeeDevices: boolean;
  canDeviceDetail: boolean;
  routes: CommandRouteItem[];
  onOpenSettings: () => void;
  onLockScreen: () => void;
}

type PaletteEntry =
  | { kind: 'device'; key: string; device: DeviceRow; id: number; name: string; ip: string; os: string; online: boolean }
  | { kind: 'route'; key: string; route: CommandRouteItem }
  | { kind: 'action'; key: string; title: string; subtitle: string; icon: IconName; run: () => void };

function deviceNumericId(d: DeviceRow): number {
  return Number(d.id ?? 0);
}

export function CommandPalette({
  open,
  onOpenChange,
  token,
  sessionId,
  canSeeDevices,
  canDeviceDetail,
  routes,
  onOpenSettings,
  onLockScreen,
}: CommandPaletteProps) {
  const navigate = useNavigate();
  const { setTheme } = useWorkspace();
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const devicesQ = useQuery({
    queryKey: ['cmd-palette-devices', sessionId],
    queryFn: ({ signal }) => getDevices(token!, { name: '', status: '', groupId: '', page: 1, pageSize: 100 }, signal),
    enabled: Boolean(open && token && canSeeDevices),
    staleTime: 30_000,
  });

  const baselineDevices = devicesQ.data?.list ?? [];
  const liveStatuses = useDeviceStatus(
    open && token && canSeeDevices ? token : undefined,
    'cmd-palette',
    baselineDevices.map((d) => d.id),
  );
  const liveDevices = useMemo(
    () => overlayDeviceStatuses(baselineDevices, liveStatuses),
    [baselineDevices, liveStatuses],
  );

  useEffect(() => {
    if (!open) {
      setQuery('');
      setActiveIndex(0);
      return;
    }
    const raf = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(raf);
  }, [open]);

  const entries = useMemo<PaletteEntry[]>(() => {
    const q = query.trim().toLowerCase();
    const list: PaletteEntry[] = [];

    const rawDevices = liveDevices;
    const matchedDevices = rawDevices
      .filter((d) => {
        if (!q) return true;
        const hay = `${d.name ?? ''} ${d.ip ?? ''} ${d.osName ?? ''} ${d.hostname ?? ''} #${d.id ?? ''}`.toLowerCase();
        return hay.includes(q);
      })
      .sort((a, b) => Number(Boolean(b.online)) - Number(Boolean(a.online)))
      .slice(0, q ? 8 : 5);

    for (const d of matchedDevices) {
      const id = deviceNumericId(d);
      if (!id) continue;
      list.push({
        kind: 'device',
        key: `dev-${id}`,
        device: d,
        id,
        name: String(d.name || d.hostname || `设备 #${id}`),
        ip: String(d.ip || '—'),
        os: String(d.osName || ''),
        online: Boolean(d.online),
      });
    }

    const matchedRoutes = routes
      .filter((r) => {
        if (!q) return true;
        return `${r.title} ${r.sectionTitle} ${r.path}`.toLowerCase().includes(q);
      })
      .slice(0, q ? 10 : 8);

    for (const r of matchedRoutes) {
      list.push({ kind: 'route', key: `route-${r.path}`, route: r });
    }

    const quickActions: Extract<PaletteEntry, { kind: 'action' }>[] = [
      {
        kind: 'action',
        key: 'act-dark',
        title: '切换为深色主题',
        subtitle: '外观设置',
        icon: 'moon',
        run: () => setTheme('dark'),
      },
      {
        kind: 'action',
        key: 'act-light',
        title: '切换为浅色主题',
        subtitle: '外观设置',
        icon: 'sun',
        run: () => setTheme('light'),
      },
      {
        kind: 'action',
        key: 'act-settings',
        title: '打开外观与布局设置',
        subtitle: '侧栏、主题色、密度偏好',
        icon: 'columns',
        run: onOpenSettings,
      },
      {
        kind: 'action',
        key: 'act-lock',
        title: '锁定当前控制台屏幕',
        subtitle: '快捷键 Alt+L',
        icon: 'shield',
        run: onLockScreen,
      },
    ];

    for (const act of quickActions) {
      if (!q || `${act.title} ${act.subtitle}`.toLowerCase().includes(q)) {
        list.push(act);
      }
    }

    return list;
  }, [liveDevices, onLockScreen, onOpenSettings, query, routes, setTheme]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const activeEl = listRef.current?.querySelector<HTMLElement>('[data-palette-active="true"]');
    activeEl?.scrollIntoView?.({ block: 'nearest' });
  }, [activeIndex, open, query]);

  if (!open) return null;

  const clampedIndex = Math.min(activeIndex, Math.max(0, entries.length - 1));

  const runEntry = (entry: PaletteEntry) => {
    onOpenChange(false);
    if (entry.kind === 'device') {
      navigate(`/ops/desktop?deviceId=${entry.id}`);
    } else if (entry.kind === 'route') {
      navigate(entry.route.path);
    } else {
      entry.run();
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/55 px-3 pt-[8vh] backdrop-blur-[2px] sm:px-4 sm:pt-[12vh]"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onOpenChange(false);
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="全局检索与命令面板"
        className="w-full max-w-[600px] overflow-hidden rounded-xl border border-border-hairline bg-card shadow-2xl"
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            onOpenChange(false);
          } else if (e.key === 'ArrowDown') {
            e.preventDefault();
            setActiveIndex((i) => (entries.length ? (i + 1) % entries.length : 0));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActiveIndex((i) => (entries.length ? (i - 1 + entries.length) % entries.length : 0));
          } else if (e.key === 'Enter' && entries[clampedIndex]) {
            e.preventDefault();
            runEntry(entries[clampedIndex]);
          }
        }}
      >
        <div className="flex items-center gap-2.5 border-b border-border-seam px-3.5 py-2.5">
          <Icon name="search" size={15} className="shrink-0 text-muted-foreground" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索受管设备（名称 / IP）、页面路由或快捷命令…"
            className="h-7 flex-1 bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus:outline-none"
          />
          <kbd className="rounded border border-border-seam bg-surface-recessed px-1.5 py-0.5 font-mono text-2xs text-muted-foreground">
            ESC
          </kbd>
        </div>

        <div ref={listRef} className="max-h-[60dvh] overflow-y-auto p-1.5 sm:max-h-[54vh]">
          {entries.length === 0 ? (
            <div className="px-4 py-8 text-center text-xs text-muted-foreground">
              未找到与「{query}」匹配的设备或命令
            </div>
          ) : (
            entries.map((entry, idx) => {
              const selected = idx === clampedIndex;
              if (entry.kind === 'device') {
                return (
                  <div
                    key={entry.key}
                    data-palette-active={selected ? 'true' : undefined}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => runEntry(entry)}
                    className={cn(
                      'flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-xs transition-colors',
                      selected ? 'bg-state-hover text-foreground' : 'text-foreground/90',
                    )}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span
                        className={cn(
                          'size-2 shrink-0 rounded-full',
                          entry.online ? 'bg-success' : 'bg-muted-foreground/40',
                        )}
                      />
                      <span className="truncate font-medium">{entry.name}</span>
                      <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
                        {entry.ip}
                      </span>
                      {entry.os && (
                        <span className="hidden truncate text-2xs text-subtle-foreground sm:inline">
                          {entry.os}
                        </span>
                      )}
                    </div>
                    <div
                      className="flex shrink-0 items-center gap-1"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          onOpenChange(false);
                          navigate(`/ops/desktop?deviceId=${entry.id}`);
                        }}
                        className="rounded px-1.5 py-0.5 text-2xs text-muted-foreground hover:bg-surface-recessed hover:text-foreground"
                      >
                        桌面
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          onOpenChange(false);
                          navigate(`/ops/terminal?deviceId=${entry.id}`);
                        }}
                        className="rounded px-1.5 py-0.5 text-2xs text-muted-foreground hover:bg-surface-recessed hover:text-foreground"
                      >
                        终端
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          onOpenChange(false);
                          navigate(`/ops/files?deviceId=${entry.id}`);
                        }}
                        className="rounded px-1.5 py-0.5 text-2xs text-muted-foreground hover:bg-surface-recessed hover:text-foreground"
                      >
                        文件
                      </button>
                      {canDeviceDetail && (
                        <button
                          type="button"
                          onClick={() => {
                            onOpenChange(false);
                            navigate(`/devices/${entry.id}`);
                          }}
                          className="rounded px-1.5 py-0.5 text-2xs text-muted-foreground hover:bg-surface-recessed hover:text-foreground"
                        >
                          详情
                        </button>
                      )}
                    </div>
                  </div>
                );
              }
              if (entry.kind === 'route') {
                return (
                  <button
                    key={entry.key}
                    type="button"
                    data-palette-active={selected ? 'true' : undefined}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => runEntry(entry)}
                    className={cn(
                      'flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors',
                      selected ? 'bg-state-hover text-foreground' : 'text-foreground/90',
                    )}
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      <Icon name={entry.route.icon} size={14} className="shrink-0 text-muted-foreground" />
                      <span className="truncate font-medium">{entry.route.title}</span>
                    </span>
                    <Badge pill>{entry.route.sectionTitle}</Badge>
                  </button>
                );
              }
              return (
                <button
                  key={entry.key}
                  type="button"
                  data-palette-active={selected ? 'true' : undefined}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => runEntry(entry)}
                  className={cn(
                    'flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors',
                    selected ? 'bg-state-hover text-foreground' : 'text-foreground/90',
                  )}
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <Icon name={entry.icon} size={14} className="shrink-0 text-muted-foreground" />
                    <span className="truncate font-medium">{entry.title}</span>
                  </span>
                  <span className="shrink-0 text-2xs text-muted-foreground">{entry.subtitle}</span>
                </button>
              );
            })
          )}
        </div>

        <div className="flex items-center justify-between border-t border-border-seam bg-surface-recessed/50 px-3.5 py-1.5 text-2xs text-muted-foreground">
          <span>↑↓ 选择 · Enter 直达</span>
          <span className="font-mono">⌘K 检索 · ⌘B 侧栏</span>
        </div>
      </div>
    </div>
  );
}
