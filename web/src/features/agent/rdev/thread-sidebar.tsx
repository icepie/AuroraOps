/* Adapted from rdev/web/ui/components/agent/thread-sidebar.tsx (get-bb/bb ThreadSidebar). */
import { useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { Link } from 'react-router-dom';
import type { AgentThread } from '../../../api/agent';
import type { DeviceRow } from '../../../api/contracts';
import { DeviceRail, type useDeviceRailGroups } from '../../../components/patterns/device-rail';
import { OsIcon } from '../../../components/bb/os-icon';
import { Tooltip, TooltipContent, TooltipTrigger } from '../../../components/bb/tooltip';
import {
  Button,
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  Icon,
  Input,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '../../../components/ui';
import { cn } from './compat';
import { ThreadRenameInput } from './thread-rename-input';
import { useThreadUnread } from './use-thread-unread';
import {
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  SIDEBAR_ROW_CLASS,
  clampSidebarWidth,
} from './workspace-sidebar';

const SIDEBAR_VIEW_KEY = 'auroraops.agent.sidebar.view.v1';

interface SidebarView {
  sort: 'updated' | 'created' | 'alpha';
  dir: 'asc' | 'desc';
  organize: 'device' | 'flat';
  /* bb: "All" / "Running" filter checkboxes; at least one stays checked.
   * Running-only applies when showAll is off (mirrors rdev). */
  showAll: boolean;
  showRunning: boolean;
  hiddenGroups: string[];
  collapsedGroups: string[];
  pinnedIds: string[];
}

const DEFAULT_SIDEBAR_VIEW: SidebarView = {
  sort: 'updated',
  dir: 'desc',
  organize: 'device',
  showAll: true,
  showRunning: true,
  hiddenGroups: [],
  collapsedGroups: [],
  pinnedIds: [],
};

function parseStringArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

function loadSidebarView(): SidebarView {
  try {
    const raw = localStorage.getItem(SIDEBAR_VIEW_KEY);
    if (!raw) return DEFAULT_SIDEBAR_VIEW;
    const o = JSON.parse(raw) as Record<string, unknown>;
    return {
      sort: o.sort === 'created' || o.sort === 'alpha' ? o.sort : 'updated',
      dir: o.dir === 'asc' ? 'asc' : 'desc',
      organize: o.organize === 'flat' ? 'flat' : 'device',
      showAll: o.showAll !== false,
      showRunning:
        typeof o.showRunning === 'boolean' ? o.showRunning : o.showRunningOnly !== false,
      hiddenGroups: parseStringArray(o.hiddenGroups),
      collapsedGroups: parseStringArray(o.collapsedGroups),
      pinnedIds: parseStringArray(o.pinnedIds),
    };
  } catch {
    return DEFAULT_SIDEBAR_VIEW;
  }
}

const SIDEBAR_SORTS: Array<{ id: SidebarView['sort']; label: string }> = [
  { id: 'updated', label: '最近更新' },
  { id: 'created', label: '创建时间' },
  { id: 'alpha', label: '会话名称' },
];

function threadTimestamp(value?: string): number {
  if (!value) return 0;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : 0;
}

function formatRelativeThreadTime(value?: string): string {
  const ms = threadTimestamp(value);
  if (!ms) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h`;
  const days = Math.floor(diffSec / 86400);
  if (days === 1) return '昨天';
  if (days < 7) return `${days}天`;
  const d = new Date(ms);
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export interface ThreadGroup {
  key: string;
  label: string;
  online: boolean;
  osName?: string;
  threads: AgentThread[];
}

export interface AgentThreadSidebarProps {
  open: boolean;
  narrow: boolean;
  width: number;
  onWidthChange: (width: number) => void;
  onWidthCommit: (width: number) => void;
  onClose: () => void;

  threads: AgentThread[];
  activeThreadId: number | null;
  streaming: boolean;
  creating: boolean;
  renamingId: number | null;
  managementError: string;
  isSuper: boolean;
  serviceEnabled: boolean;

  devices: DeviceRow[];
  devicesLoading: boolean;
  deviceListError: string | null;
  deviceGroups: Omit<ReturnType<typeof useDeviceRailGroups>, 'refresh'>;
  selectedDeviceIds: number[];
  selectedDeviceLabel: string;
  onlineCount: number;
  devicePickerOpen: boolean;
  onDevicePickerOpenChange: (open: boolean) => void;
  onToggleDeviceId: (id: number) => void;
  onSelectDevices: (ids: number[]) => void;
  onRefreshDevices: () => void;

  onNewThread: () => void;
  /** Quick-create a thread scoped directly to one device from its group header. */
  onNewThreadForDevice?: (deviceId: number) => void;
  onSelectThread: (threadId: number) => void;
  onRenameStart: (threadId: number) => void;
  onRenameCommit: (threadId: number, title: string) => boolean;
  onRenameFinish: () => void;
  onDeleteRequest: (target: { id: number; title: string }) => void;
  onRefreshThreads: () => void;
  /* Persist pin/unpin on the server (falls back to local-only when absent). */
  onTogglePin?: (threadId: number, pinned: boolean) => void;
}

export function AgentThreadSidebar({
  open,
  narrow,
  width,
  onWidthChange,
  onWidthCommit,
  onClose,
  threads,
  activeThreadId,
  streaming,
  creating,
  renamingId,
  managementError,
  isSuper,
  serviceEnabled,
  devices,
  devicesLoading,
  deviceListError,
  deviceGroups,
  selectedDeviceIds,
  selectedDeviceLabel,
  onlineCount,
  devicePickerOpen,
  onDevicePickerOpenChange,
  onToggleDeviceId,
  onSelectDevices,
  onRefreshDevices,
  onNewThread,
  onNewThreadForDevice,
  onSelectThread,
  onRenameStart,
  onRenameCommit,
  onRenameFinish,
  onDeleteRequest,
  onRefreshThreads,
  onTogglePin,
}: AgentThreadSidebarProps) {
  const [sidebarView, setSidebarView] = useState<SidebarView>(loadSidebarView);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [dragging, setDragging] = useState(false);
  const resizeOriginRef = useRef<{ startX: number; startW: number } | null>(null);

  const updateView = (patch: Partial<SidebarView>) => {
    setSidebarView((prev) => {
      const next = { ...prev, ...patch };
      try {
        localStorage.setItem(SIDEBAR_VIEW_KEY, JSON.stringify(next));
      } catch {
        // ignore quota errors
      }
      return next;
    });
  };

  const deviceMap = useMemo(() => {
    const map = new Map<number, DeviceRow>();
    for (const d of devices) map.set(d.id, d);
    return map;
  }, [devices]);

  const runningThreadCount = useMemo(
    () =>
      threads.filter((t) => (t.id === activeThreadId && streaming) || Boolean(t.running)).length,
    [threads, activeThreadId, streaming],
  );

  const filteredAndSortedThreads = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = threads.filter((t) => {
      const isRunning = (t.id === activeThreadId && streaming) || Boolean(t.running);
      if (!sidebarView.showAll && sidebarView.showRunning && !isRunning) return false;
      if (!q) return true;
      const title = (t.title || '新对话').toLowerCase();
      if (title.includes(q)) return true;
      const ids = t.deviceIds?.length ? t.deviceIds : t.deviceId ? [t.deviceId] : [];
      if (ids.length === 0 && '全部设备'.includes(q)) return true;
      return ids.some((id) => {
        const d = deviceMap.get(id);
        return (
          String(id).includes(q) ||
          (d?.name ?? '').toLowerCase().includes(q) ||
          (d?.ip ?? '').toLowerCase().includes(q)
        );
      });
    });

    const dir = sidebarView.dir === 'asc' ? 1 : -1;
    list.sort((a, b) => {
      if (sidebarView.sort === 'alpha') {
        return (a.title || '新对话').localeCompare(b.title || '新对话', 'zh-CN') * dir;
      }
      if (sidebarView.sort === 'created') {
        return (threadTimestamp(a.createdAt) - threadTimestamp(b.createdAt)) * dir;
      }
      return (threadTimestamp(a.updatedAt) - threadTimestamp(b.updatedAt)) * dir;
    });
    return list;
  }, [
    threads,
    searchQuery,
    activeThreadId,
    streaming,
    sidebarView.showAll,
    sidebarView.showRunning,
    sidebarView.sort,
    sidebarView.dir,
    deviceMap,
  ]);

  const pinnedSet = useMemo(() => new Set(sidebarView.pinnedIds), [sidebarView.pinnedIds]);
  const isPinnedThread = (t: AgentThread) =>
    pinnedSet.has(String(t.id)) || (t.pinnedAt ?? 0) > 0;

  const unreadThreads = useThreadUnread(threads, activeThreadId);

  const pinnedThreads = useMemo(
    () =>
      filteredAndSortedThreads.filter(
        (t) => pinnedSet.has(String(t.id)) || (t.pinnedAt ?? 0) > 0,
      ),
    [filteredAndSortedThreads, pinnedSet],
  );
  const unpinnedThreads = useMemo(
    () =>
      filteredAndSortedThreads.filter(
        (t) => !pinnedSet.has(String(t.id)) && !((t.pinnedAt ?? 0) > 0),
      ),
    [filteredAndSortedThreads, pinnedSet],
  );

  const allGroups = useMemo<ThreadGroup[]>(() => {
    const buckets = new Map<string, ThreadGroup>();
    for (const t of unpinnedThreads) {
      const ids = t.deviceIds?.length ? t.deviceIds : t.deviceId ? [t.deviceId] : [];
      let key = 'all';
      let label = '全部设备';
      let online = devices.some((d) => d.online);
      let osName: string | undefined;

      if (ids.length === 1) {
        const d = deviceMap.get(ids[0]);
        key = `dev:${ids[0]}`;
        label = d?.name ?? `设备 #${ids[0]}`;
        online = Boolean(d?.online);
        osName = d?.osName;
      } else if (ids.length > 1) {
        key = `multi:${ids.slice().sort((a, b) => a - b).join(',')}`;
        label = `多台设备 (${ids.length})`;
        online = ids.some((id) => deviceMap.get(id)?.online);
      }

      const existing = buckets.get(key);
      if (existing) existing.threads.push(t);
      else buckets.set(key, { key, label, online, osName, threads: [t] });
    }
    /* bb: with "All" checked and no search query, device groups render even
     * when they have no threads yet. */
    if (!searchQuery.trim() && sidebarView.showAll) {
      for (const d of devices) {
        const key = `dev:${d.id}`;
        if (!buckets.has(key)) {
          buckets.set(key, {
            key,
            label: d.name || `设备 #${d.id}`,
            online: Boolean(d.online),
            osName: d.osName,
            threads: [],
          });
        }
      }
    }
    return Array.from(buckets.values());
  }, [unpinnedThreads, devices, deviceMap, searchQuery, sidebarView.showAll]);

  const hiddenSet = useMemo(() => new Set(sidebarView.hiddenGroups), [sidebarView.hiddenGroups]);
  const visibleGroups = useMemo(
    () => allGroups.filter((g) => !hiddenSet.has(g.key)),
    [allGroups, hiddenSet],
  );
  const hiddenExistingGroups = useMemo(
    () => allGroups.filter((g) => hiddenSet.has(g.key)),
    [allGroups, hiddenSet],
  );

  const togglePin = (thread: AgentThread) => {
    const key = String(thread.id);
    const pinned = isPinnedThread(thread);
    const next = pinned
      ? sidebarView.pinnedIds.filter((id) => id !== key)
      : [key, ...sidebarView.pinnedIds];
    updateView({ pinnedIds: next });
    onTogglePin?.(thread.id, !pinned);
  };

  const onResizeDown = (event: ReactPointerEvent<HTMLSpanElement>) => {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    resizeOriginRef.current = { startX: event.clientX, startW: width };
    setDragging(true);
  };

  const onResizeMove = (event: ReactPointerEvent<HTMLSpanElement>) => {
    const origin = resizeOriginRef.current;
    if (!origin) return;
    onWidthChange(clampSidebarWidth(origin.startW + (event.clientX - origin.startX)));
  };

  const onResizeUp = (event: ReactPointerEvent<HTMLSpanElement>) => {
    const origin = resizeOriginRef.current;
    if (!origin) return;
    const finalWidth = clampSidebarWidth(origin.startW + (event.clientX - origin.startX));
    resizeOriginRef.current = null;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    onWidthCommit(finalWidth);
  };

  const renderThreadRow = (thread: AgentThread) => {
    const ids = thread.deviceIds?.length
      ? thread.deviceIds
      : thread.deviceId
        ? [thread.deviceId]
        : [];
    const active = thread.id === activeThreadId;
    const scope =
      ids.length === 0
        ? '全部设备'
        : ids.length === 1
          ? (deviceMap.get(ids[0])?.name ?? `#${ids[0]}`)
          : `${ids.length} 台设备`;
    const running = (active && streaming) || Boolean(thread.running);
    const isPinned = pinnedSet.has(String(thread.id)) || (thread.pinnedAt ?? 0) > 0;
    const relTime = formatRelativeThreadTime(thread.updatedAt || thread.createdAt);
    const showScopeSubline = sidebarView.organize === 'flat' || ids.length > 1;

    return (
      <div
        key={thread.id}
        title={`${scope} · ${thread.title || '新对话'}`}
        className={cn(
          'group/thread relative',
          SIDEBAR_ROW_CLASS,
          showScopeSubline && 'h-auto min-h-9 py-1.5',
          active &&
            'bg-primary/[0.08] font-medium text-foreground before:absolute before:inset-y-1.5 before:left-0 before:w-0.5 before:rounded-full before:bg-primary',
        )}
        onClick={() => {
          onSelectThread(thread.id);
          if (narrow) onClose();
        }}
      >
        {renamingId === thread.id ? (
          <ThreadRenameInput
            title={thread.title || '新对话'}
            label="重命名会话"
            onCommit={(title) => onRenameCommit(thread.id, title)}
            onFinish={onRenameFinish}
          />
        ) : (
          <button
            type="button"
            aria-pressed={active}
            onDoubleClick={(e) => {
              e.stopPropagation();
              onRenameStart(thread.id);
            }}
            className="flex h-full min-w-0 flex-1 flex-col justify-center text-left font-inherit focus-visible:outline focus-visible:outline-ring"
          >
            <span className="flex min-w-0 items-center gap-1">
              {isPinned && (
                <Icon
                  name="pin"
                  className="size-3 shrink-0 text-muted-foreground/80"
                  aria-hidden="true"
                />
              )}
              <span className="min-w-0 flex-1 truncate">{thread.title || '新对话'}</span>
            </span>
            {showScopeSubline && (
              <span className="mt-0.5 truncate text-[11px] font-normal text-subtle-foreground">
                {scope}
              </span>
            )}
          </button>
        )}
        {!running && unreadThreads.has(thread.id) && (
          <span
            title="有新完成的消息"
            aria-label="未读"
            className="size-1.5 shrink-0 rounded-full bg-timeline-accent"
          />
        )}
        {thread.waiting ? (
          <span
            title="等待审批或回复"
            className="inline-flex shrink-0 items-center gap-1 rounded bg-warning/15 px-1 py-0.5 text-[10px] font-medium text-warning-text"
          >
            <span className="size-1.5 animate-pulse rounded-full bg-warning" />
            审批
          </span>
        ) : running ? (
          <span
            className="size-3 shrink-0 animate-spin rounded-full border-2 border-timeline-accent border-r-transparent"
            aria-label="执行中"
          />
        ) : relTime && renamingId !== thread.id ? (
          <span className="shrink-0 font-mono text-[11px] tabular-nums text-subtle-foreground/80 group-hover/thread:hidden group-focus-within/thread:hidden">
            {relTime}
          </span>
        ) : null}
        {renamingId !== thread.id && (
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label="会话操作"
                className="hidden size-6 shrink-0 items-center justify-center rounded-md text-subtle-foreground transition-colors group-hover/thread:flex group-focus-within/thread:flex max-md:flex data-[state=open]:flex data-[state=open]:bg-state-active hover:bg-state-hover hover:text-muted-foreground"
                onClick={(e) => e.stopPropagation()}
                onPointerDown={(e) => e.stopPropagation()}
              >
                <Icon name="more" className="size-3.5" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent side="right" align="start" sideOffset={8}>
              <DropdownMenuItem onSelect={() => togglePin(thread)}>
                <Icon name="pin" className="size-4" />
                {isPinned ? '取消置顶' : '置顶会话'}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => onRenameStart(thread.id)}>
                <Icon name="edit" className="size-4" />
                重命名
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                variant="destructive"
                onSelect={() => onDeleteRequest({ id: thread.id, title: thread.title || '新对话' })}
              >
                <Icon name="delete" className="size-4" />
                删除会话
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    );
  };

  if (!open) return null;

  const emptyState = (
    <div className="flex items-center gap-2 px-2 py-2">
      <Icon
        name={searchQuery.trim() ? 'search' : 'messageSquare'}
        className="size-3.5 shrink-0 text-subtle-foreground/50"
      />
      <span className="text-xs leading-4 text-muted-foreground">
        {searchQuery.trim()
          ? '未找到匹配的会话'
          : !sidebarView.showAll && sidebarView.showRunning
            ? '当前无运行中的会话'
            : '暂无历史对话'}
      </span>
    </div>
  );

  return (
    <>
      {narrow && (
        <button
          type="button"
          aria-label="关闭会话列表"
          className="absolute inset-0 z-10 border-0 bg-background/60 p-0 md:hidden"
          onClick={onClose}
        />
      )}
      <aside
        aria-label="会话列表"
        style={{ width: narrow ? 'min(calc(100% - 48px), 360px)' : width }}
        className="flex shrink-0 flex-col overflow-hidden border-r border-border-seam bg-sidebar text-sidebar-foreground select-none max-md:absolute max-md:inset-y-0 max-md:left-0 max-md:z-20"
      >
        {/* Top chrome row: exact h-12 to align flush with center header & right panel */}
        <div className="flex shrink-0 flex-col border-b border-border-seam">
          <div className="flex h-12 items-center gap-1 px-2">
          <button
            type="button"
            disabled={creating}
            onClick={onNewThread}
            className="flex h-7 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-lg pr-1 pl-2 text-sm font-medium text-foreground transition-colors hover:bg-card hover:shadow-2xs focus-visible:ring-2 focus-visible:ring-sidebar-ring disabled:cursor-default disabled:opacity-70"
          >
            <Icon name="messagePlus" className="size-3.5 shrink-0 text-primary" />
            <span className="min-w-0 flex-1 truncate text-left">新对话</span>
          </button>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label="搜索会话"
                aria-expanded={searchOpen}
                onClick={() => {
                  setSearchOpen((prev) => {
                    if (prev) setSearchQuery('');
                    return !prev;
                  });
                }}
                className={cn(
                  'flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-sm transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring',
                  searchOpen && 'bg-state-active',
                )}
              >
                <Icon name="search" className="size-3.5 shrink-0 text-muted-foreground" />
              </button>
            </TooltipTrigger>
            <TooltipContent>搜索会话</TooltipContent>
          </Tooltip>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                kind="quiet"
                size="icon"
                aria-label="会话列表操作"
                className="text-subtle-foreground hover:text-muted-foreground data-[state=open]:text-muted-foreground"
              >
                <Icon name="more" size={15} />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent side="right" align="start" sideOffset={8} className="w-44">
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>
                  <Icon name="sort" className="size-3.5" />
                  排序方式
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent>
                  <DropdownMenuLabel>按字段</DropdownMenuLabel>
                  {SIDEBAR_SORTS.map((item) => (
                    <DropdownMenuCheckboxItem
                      key={item.id}
                      checked={sidebarView.sort === item.id}
                      onCheckedChange={() => updateView({ sort: item.id })}
                    >
                      {item.label}
                    </DropdownMenuCheckboxItem>
                  ))}
                  <DropdownMenuSeparator />
                  <DropdownMenuLabel>方向</DropdownMenuLabel>
                  <DropdownMenuCheckboxItem
                    checked={sidebarView.dir === 'desc'}
                    onCheckedChange={() => updateView({ dir: 'desc' })}
                  >
                    降序（最新优先）
                  </DropdownMenuCheckboxItem>
                  <DropdownMenuCheckboxItem
                    checked={sidebarView.dir === 'asc'}
                    onCheckedChange={() => updateView({ dir: 'asc' })}
                  >
                    升序
                  </DropdownMenuCheckboxItem>
                </DropdownMenuSubContent>
              </DropdownMenuSub>

              <DropdownMenuSub>
                <DropdownMenuSubTrigger>
                  <Icon name="layers" className="size-3.5" />
                  分组视图
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent>
                  <DropdownMenuCheckboxItem
                    checked={sidebarView.organize === 'device'}
                    onCheckedChange={() => updateView({ organize: 'device' })}
                  >
                    按设备分组
                  </DropdownMenuCheckboxItem>
                  <DropdownMenuCheckboxItem
                    checked={sidebarView.organize === 'flat'}
                    onCheckedChange={() => updateView({ organize: 'flat' })}
                  >
                    平铺列表
                  </DropdownMenuCheckboxItem>
                </DropdownMenuSubContent>
              </DropdownMenuSub>

              <DropdownMenuCheckboxItem
                checked={sidebarView.showAll}
                onCheckedChange={(checked) => {
                  if (!checked && !sidebarView.showRunning) return;
                  updateView({ showAll: Boolean(checked) });
                }}
              >
                全部
              </DropdownMenuCheckboxItem>
              <DropdownMenuCheckboxItem
                checked={sidebarView.showRunning}
                onCheckedChange={(checked) => {
                  if (!checked && !sidebarView.showAll) return;
                  updateView({ showRunning: Boolean(checked) });
                }}
              >
                运行中
              </DropdownMenuCheckboxItem>

              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={onRefreshThreads}>
                <Icon name="refresh" className="size-3.5" />
                刷新会话
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => {
                  updateView({ collapsedGroups: [], hiddenGroups: [] });
                  setSearchQuery('');
                  setSearchOpen(false);
                }}
              >
                <Icon name="eye" className="size-3.5" />
                展开并显示全部
              </DropdownMenuItem>
              {isSuper && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem asChild>
                    <Link to="/settings/agent" className="flex items-center gap-2">
                      <Icon name="settings" className="size-3.5" />
                      模型与工具配置
                    </Link>
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>

          </div>

          {searchOpen && (
            <div className="w-full px-2 pb-2">
              <Input
                autoFocus
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
                    e.stopPropagation();
                    setSearchQuery('');
                    setSearchOpen(false);
                  }
                }}
                aria-label="搜索会话"
                placeholder="搜索会话 / 设备..."
                className="h-8 bg-background text-xs"
              />
            </div>
          )}
        </div>

        {managementError && (
          <p role="alert" className="px-3 py-2 text-xs text-destructive-text">
            {managementError}
          </p>
        )}

        {/* Compact quick-filter & view strip below the flush h-12 header */}
        <div className="flex shrink-0 items-center justify-between gap-1.5 border-b border-border-seam/70 px-2 py-1.5">
          <div
            role="group"
            aria-label="会话筛选"
            className="inline-flex items-center rounded-md bg-surface-recessed p-0.5 text-[11px]"
          >
            <button
              type="button"
              aria-pressed={sidebarView.showAll}
              onClick={() => updateView({ showAll: true, showRunning: true })}
              className={cn(
                'cursor-pointer rounded px-2 py-0.5 font-medium transition-colors',
                sidebarView.showAll
                  ? 'bg-card text-foreground shadow-2xs'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              全部
            </button>
            <button
              type="button"
              aria-pressed={!sidebarView.showAll && sidebarView.showRunning}
              onClick={() => updateView({ showAll: false, showRunning: true })}
              className={cn(
                'inline-flex cursor-pointer items-center gap-1 rounded px-2 py-0.5 font-medium transition-colors',
                !sidebarView.showAll && sidebarView.showRunning
                  ? 'bg-card text-foreground shadow-2xs'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <span>运行中</span>
              {runningThreadCount > 0 && (
                <span className="rounded-full bg-timeline-accent/15 px-1 text-[10px] tabular-nums text-timeline-accent">
                  {runningThreadCount}
                </span>
              )}
            </button>
          </div>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label={sidebarView.organize === 'device' ? '切换为平铺列表' : '切换为按设备分组'}
                onClick={() =>
                  updateView({
                    organize: sidebarView.organize === 'device' ? 'flat' : 'device',
                  })
                }
                className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground"
              >
                <Icon
                  name={sidebarView.organize === 'device' ? 'layers' : 'rows2'}
                  className="size-3.5"
                />
              </button>
            </TooltipTrigger>
            <TooltipContent>
              {sidebarView.organize === 'device' ? '当前：按设备分组（点击切为平铺）' : '当前：平铺列表（点击按设备分组）'}
            </TooltipContent>
          </Tooltip>
        </div>

        {/* Thread list body */}
        <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-2 py-2">
          {pinnedThreads.length > 0 && (
            <section aria-label="已置顶" className="mb-2 flex flex-col gap-0.5">
              <div className="flex h-7 items-center gap-1.5 px-2 text-2xs font-medium text-muted-foreground">
                <Icon name="pin" className="size-3" />
                已置顶
              </div>
              {pinnedThreads.map(renderThreadRow)}
            </section>
          )}

          {sidebarView.organize === 'flat' ? (
            unpinnedThreads.length === 0 ? (
              pinnedThreads.length > 0 ? null : emptyState
            ) : (
              unpinnedThreads.map(renderThreadRow)
            )
          ) : visibleGroups.length === 0 ? (
            pinnedThreads.length > 0 ? null : emptyState
          ) : (
            visibleGroups.map((group) => {
              const collapsed = !searchQuery.trim() && sidebarView.collapsedGroups.includes(group.key);
              return (
                <div key={group.key} className="mb-2 flex flex-col gap-0.5">
                  <div className="group/devhead sticky top-0 z-10 flex min-h-8 items-center gap-1 bg-sidebar px-1 text-xs text-muted-foreground select-none">
                    <button
                      type="button"
                      aria-expanded={!collapsed}
                      title={group.label}
                      onClick={() =>
                        updateView({
                          collapsedGroups: collapsed
                            ? sidebarView.collapsedGroups.filter((id) => id !== group.key)
                            : [...sidebarView.collapsedGroups, group.key],
                        })
                      }
                      className="flex min-h-8 min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md px-1 text-left hover:bg-state-hover hover:text-foreground"
                    >
                      <Icon
                        name="chevronRight"
                        className={cn(
                          'size-3 shrink-0 transition-transform',
                          !collapsed && 'rotate-90',
                        )}
                      />
                      <OsIcon osName={group.osName} className="size-3.5 shrink-0" />
                      <span className="min-w-0 flex-1 truncate font-medium">{group.label}</span>
                      <span className="shrink-0 text-2xs tabular-nums text-subtle-foreground">
                        {group.threads.length}
                      </span>
                      <span
                        className={cn(
                          'size-1.5 shrink-0 rounded-full',
                          group.online ? 'bg-success' : 'bg-muted-foreground/40',
                        )}
                      />
                    </button>
                    {onNewThreadForDevice && group.key.startsWith('dev:') && (
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <button
                            type="button"
                            disabled={creating}
                            aria-label={`在 ${group.label} 上新建对话`}
                            onClick={(e) => {
                              e.stopPropagation();
                              const devId = Number(group.key.slice(4));
                              if (Number.isSafeInteger(devId) && devId > 0) {
                                onNewThreadForDevice(devId);
                              }
                            }}
                            className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-subtle-foreground opacity-0 transition-opacity group-hover/devhead:opacity-100 group-focus-within/devhead:opacity-100 hover:bg-state-hover hover:text-foreground disabled:opacity-40"
                          >
                            <Icon name="plus" className="size-3.5" />
                          </button>
                        </TooltipTrigger>
                        <TooltipContent>在此设备上新建对话</TooltipContent>
                      </Tooltip>
                    )}
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <button
                          type="button"
                          aria-label="分组操作"
                          className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-subtle-foreground opacity-0 transition-opacity group-hover/devhead:opacity-100 group-focus-within/devhead:opacity-100 hover:bg-state-hover hover:text-muted-foreground data-[state=open]:bg-state-active data-[state=open]:opacity-100"
                        >
                          <Icon name="more" className="size-3.5" />
                        </button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent side="right" align="start" sideOffset={8}>
                        <DropdownMenuItem
                          onSelect={() =>
                            updateView({
                              hiddenGroups: [...sidebarView.hiddenGroups, group.key],
                            })
                          }
                        >
                          <Icon name="eyeOff" className="size-3.5" />
                          从列表隐藏
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                  {!collapsed && (
                    <div className="ml-3 flex flex-col gap-0.5 border-l border-border-seam pl-1">
                      {group.threads.map(renderThreadRow)}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>

        {/* Restore hidden groups row (bb More row) */}
        {sidebarView.organize === 'device' && hiddenExistingGroups.length > 0 && (
          <div className="shrink-0 px-2 pb-1">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  className="flex h-7 w-full cursor-pointer items-center gap-2 rounded-md pl-2 pr-1 text-xs text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
                >
                  <Icon name="more" className="size-3.5 shrink-0 text-subtle-foreground" />
                  已隐藏分组 ({hiddenExistingGroups.length})
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent side="right" align="start" sideOffset={8}>
                {hiddenExistingGroups.map((g) => (
                  <DropdownMenuItem
                    key={g.key}
                    onSelect={() =>
                      updateView({
                        hiddenGroups: sidebarView.hiddenGroups.filter((x) => x !== g.key),
                      })
                    }
                  >
                    <Icon name="eye" className="size-3.5 shrink-0" />
                    <span className="min-w-0 flex-1 truncate">{g.label}</span>
                    <span className="ml-auto pl-2 text-2xs text-muted-foreground">恢复显示</span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}

        {/* Sidebar footer: concise fleet status summary + Portal device scope picker */}
        <div className="flex shrink-0 items-center gap-1.5 border-t border-border-seam px-2.5 py-2 text-xs text-muted-foreground select-none">
          <span
            className={cn(
              'size-1.5 shrink-0 rounded-full',
              serviceEnabled ? 'bg-success' : 'bg-muted-foreground/40',
            )}
          />
          <Popover open={devicePickerOpen} onOpenChange={onDevicePickerOpenChange}>
            <PopoverTrigger asChild>
              <button
                type="button"
                title={`当前范围：${selectedDeviceLabel}（点击调整设备范围）`}
                className="flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-1.5 rounded-md px-1.5 py-1 text-left transition-colors hover:bg-state-hover hover:text-foreground"
              >
                <span className="truncate text-[11px] tabular-nums">
                  在线设备 {onlineCount}/{devices.length} · {serviceEnabled ? '就绪' : '未启用'}
                </span>
                <Icon name="down" className="size-3 shrink-0 opacity-70" />
              </button>
            </PopoverTrigger>
            <PopoverContent
              side="top"
              align="start"
              sideOffset={10}
              className="w-80 max-w-[calc(100vw-24px)] p-3"
            >
              <div className="flex items-center justify-between gap-2 pb-2.5">
                <span className="text-xs font-semibold text-foreground">目标设备范围</span>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => onSelectDevices([])}
                    className={cn(
                      'cursor-pointer rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors',
                      selectedDeviceIds.length === 0
                        ? 'bg-primary text-primary-foreground'
                        : 'bg-surface-recessed text-muted-foreground hover:text-foreground',
                    )}
                  >
                    全部设备
                  </button>
                  <button
                    type="button"
                    disabled={onlineCount === 0}
                    onClick={() =>
                      onSelectDevices(devices.filter((d) => d.online).map((d) => d.id))
                    }
                    className="cursor-pointer rounded-md bg-surface-recessed px-2 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    仅选在线 ({onlineCount})
                  </button>
                </div>
              </div>
              <div className="h-[min(52vh,22rem)]">
                <DeviceRail
                  devices={devices}
                  selectedIds={selectedDeviceIds}
                  allowDrag={false}
                  onSelect={(id) => onToggleDeviceId(Number(id))}
                  loading={devicesLoading}
                  error={deviceListError}
                  onRefresh={onRefreshDevices}
                  className="lg:w-full xl:w-full"
                  {...deviceGroups}
                />
              </div>
            </PopoverContent>
          </Popover>
        </div>
      </aside>

      {/* Desktop accessible resize handle (bb SidebarResizeHandle) */}
      {!narrow && (
        <div className="group relative z-20 w-0 shrink-0 overflow-visible max-md:hidden">
          <span
            role="separator"
            aria-orientation="vertical"
            aria-label="调整会话侧栏宽度"
            tabIndex={0}
            aria-valuemin={SIDEBAR_MIN_WIDTH}
            aria-valuemax={SIDEBAR_MAX_WIDTH}
            aria-valuenow={Math.round(width)}
            onKeyDown={(e) => {
              if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
              e.preventDefault();
              const next =
                e.key === 'Home'
                  ? SIDEBAR_MIN_WIDTH
                  : e.key === 'End'
                    ? SIDEBAR_MAX_WIDTH
                    : clampSidebarWidth(width + (e.key === 'ArrowRight' ? 16 : -16));
              onWidthChange(next);
              onWidthCommit(next);
            }}
            onPointerDown={onResizeDown}
            onPointerMove={onResizeMove}
            onPointerUp={onResizeUp}
            onPointerCancel={onResizeUp}
            className="absolute inset-y-0 left-0 w-3 -translate-x-1/2 cursor-col-resize touch-none"
          />
          <span
            aria-hidden
            className={cn(
              'pointer-events-none absolute inset-y-0 left-0 z-10 w-px -translate-x-1/2 transition-colors',
              dragging ? 'bg-sidebar-border' : 'bg-transparent group-hover:bg-sidebar-border',
            )}
          />
        </div>
      )}
    </>
  );
}
