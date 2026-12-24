/* RDev-style searchable & tree-grouped (Location / Department / Flat) device rail shared by device workspaces. */
import { useMemo, useRef, useState, type ReactNode } from 'react';
import type { DeviceRow, LocationChoice } from '../../api/contracts';
import type { Department } from '../admin/data';
import { Icon, Input, SegmentedControl, cn } from '../../components/ui';
import { CatalogIcon, defaultDeptIcon, defaultLocationIcon } from '../../components/icon-library';
import { OsIcon } from '../../components/bb/os-icon';
import { StatusDot } from './monitor-primitives';

export const DEVICE_DRAG_MIME = 'application/x-auroraops-device';
const GROUP_MODE_STORAGE_KEY = 'auroraops.device-rail.group.v1';

export type RailGroupMode = 'location' | 'department' | 'flat';

interface RawTreeNode {
  id: number;
  label: string;
  icon?: string;
  type?: string;
  children: RawTreeNode[];
}

export type DeviceRailItem = Pick<
  DeviceRow,
  'id' | 'name' | 'hostname' | 'ip' | 'osName' | 'online' |
  'locationId' | 'locationName' | 'locationPath' | 'departmentId'
> & Partial<Pick<DeviceRow, 'location'>>;

interface ResolvedTreeNode {
  id: number;
  label: string;
  icon?: string;
  type?: string;
  children: ResolvedTreeNode[];
  directDevices: DeviceRailItem[];
  totalCount: number;
  onlineCount: number;
  containsSelected: boolean;
}

function toLocationTree(items: LocationChoice[] | null | undefined): RawTreeNode[] {
  return (items ?? []).map((item) => ({
    id: Number(item.value),
    label: item.label || item.name,
    icon: item.icon,
    type: item.type,
    children: toLocationTree(item.children),
  }));
}

function toDeptTree(items: Department[] | null | undefined): RawTreeNode[] {
  return (items ?? []).map((item) => ({
    id: Number(item.value),
    label: item.label,
    icon: item.icon,
    children: toDeptTree(item.children),
  }));
}

function loadGroupMode(fallback: RailGroupMode): RailGroupMode {
  try {
    const raw = window.localStorage.getItem(GROUP_MODE_STORAGE_KEY);
    if (raw === 'location' || raw === 'department' || raw === 'flat') return raw;
  } catch {
    /* ignore */
  }
  return fallback;
}

function saveGroupMode(mode: RailGroupMode) {
  try {
    window.localStorage.setItem(GROUP_MODE_STORAGE_KEY, mode);
  } catch {
    /* ignore */
  }
}

export interface DeviceRailProps {
  devices: DeviceRailItem[];
  selectedId?: string;
  selectedIds?: readonly number[];
  allowDrag?: boolean;
  onSelect: (deviceId: string) => void;
  loading?: boolean;
  error?: string | null;
  onRefresh?: () => void;
  title?: string;
  locations?: LocationChoice[] | null;
  departments?: Department[] | null;
  canLocation?: boolean;
  canDepartment?: boolean;
  actions?: ReactNode;
  renderDetails?: (device: DeviceRailItem) => ReactNode;
  className?: string;
}

export function DeviceRail({
  devices,
  selectedId,
  selectedIds,
  allowDrag = true,
  onSelect,
  loading = false,
  error = null,
  onRefresh,
  title = '受管设备',
  locations,
  departments,
  canLocation = true,
  canDepartment = true,
  actions,
  renderDetails,
  className,
}: DeviceRailProps) {
  const searchTriggerRef = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [collapsedKeys, setCollapsedKeys] = useState<Set<string>>(() => new Set());
  const search = query.trim().toLocaleLowerCase();
  const multiSelection = useMemo(() => selectedIds && new Set(selectedIds), [selectedIds]);

  const hasTreeData =
    locations !== undefined || departments !== undefined;
  const defaultMode: RailGroupMode = hasTreeData
    ? canLocation
      ? 'location'
      : canDepartment
        ? 'department'
        : 'flat'
    : 'flat';

  const [groupMode, setGroupMode] = useState<RailGroupMode>(() => loadGroupMode(defaultMode));

  const effectiveMode: RailGroupMode =
    !hasTreeData
      ? 'flat'
      : groupMode === 'location' && !canLocation
        ? canDepartment
          ? 'department'
          : 'flat'
        : groupMode === 'department' && !canDepartment
          ? canLocation
            ? 'location'
            : 'flat'
          : groupMode;

  const matchingLocationIds = useMemo(() => {
    const ids = new Set<number>();
    function visit(items: LocationChoice[], ancestorMatched: boolean) {
      for (const item of items) {
        const matched = ancestorMatched || (item.path || item.label || item.name).toLocaleLowerCase().includes(search);
        if (matched) ids.add(Number(item.value));
        visit(item.children ?? [], matched);
      }
    }
    if (search && canLocation) visit(locations ?? [], false);
    return ids;
  }, [canLocation, locations, search]);

  const visibleDevices = useMemo(() => {
    if (!search) return devices;
    return devices.filter(
      (device) =>
        String(device.id).includes(search) ||
        device.name.toLocaleLowerCase().includes(search) ||
        (device.hostname ?? '').toLocaleLowerCase().includes(search) ||
        (device.ip ?? '').toLocaleLowerCase().includes(search) ||
        (device.locationPath ?? device.locationName ?? device.location ?? '').toLocaleLowerCase().includes(search) ||
        matchingLocationIds.has(Number(device.locationId)),
    );
  }, [devices, matchingLocationIds, search]);

  const treeData = useMemo(() => {
    if (effectiveMode === 'flat') return { nodes: [] as ResolvedTreeNode[], unassigned: [] as DeviceRailItem[] };
    const rawTree = effectiveMode === 'location' ? toLocationTree(locations) : toDeptTree(departments);
    const knownIds = new Set<number>();
    const collectIDs = (list: RawTreeNode[]) => {
      for (const n of list) {
        knownIds.add(n.id);
        collectIDs(n.children);
      }
    };
    collectIDs(rawTree);

    const byNode = new Map<number, DeviceRailItem[]>();
    const unassigned: DeviceRailItem[] = [];
    for (const d of visibleDevices) {
      const targetId = effectiveMode === 'location' ? Number(d.locationId ?? 0) : Number(d.departmentId ?? 0);
      if (targetId > 0 && knownIds.has(targetId)) {
        const list = byNode.get(targetId) ?? [];
        list.push(d);
        byNode.set(targetId, list);
      } else {
        unassigned.push(d);
      }
    }

    const resolve = (list: RawTreeNode[]): ResolvedTreeNode[] => {
      const out: ResolvedTreeNode[] = [];
      for (const n of list) {
        const children = resolve(n.children);
        const directDevices = byNode.get(n.id) ?? [];
        const nodeLabelMatched = Boolean(search && n.label.toLocaleLowerCase().includes(search));
        let totalCount = directDevices.length;
        let onlineCount = directDevices.filter((d) => d.online).length;
        let containsSelected = directDevices.some((d) => String(d.id) === selectedId);
        for (const ch of children) {
          totalCount += ch.totalCount;
          onlineCount += ch.onlineCount;
          if (ch.containsSelected) containsSelected = true;
        }
        // When searching, hide branches with no matching devices unless node label itself matched.
        if (search && totalCount === 0 && !nodeLabelMatched) {
          continue;
        }
        out.push({
          id: n.id,
          label: n.label,
          icon: n.icon,
          type: n.type,
          children,
          directDevices,
          totalCount,
          onlineCount,
          containsSelected,
        });
      }
      return out;
    };

    return { nodes: resolve(rawTree), unassigned };
  }, [effectiveMode, locations, departments, visibleDevices, search, selectedId]);

  const onlineCount = devices.filter((d) => d.online).length;

  const toggleCollapse = (key: string) => {
    setCollapsedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const renderDeviceButton = (d: DeviceRailItem, index: number, indentPx = 0) => {
    const idStr = String(d.id);
    const selected = multiSelection?.has(d.id) ?? idStr === selectedId;
    const subtitle = [d.ip || d.hostname, effectiveMode === 'flat' ? (d.locationName || d.location) : '']
      .filter(Boolean)
      .join(' · ');
    return (
      <button
        key={d.id}
        type="button"
        draggable={allowDrag}
        aria-pressed={selected}
        title={subtitle ? `#${d.id} ${d.name} (${subtitle})` : `#${d.id} ${d.name}`}
        style={indentPx > 0 ? { paddingLeft: `${indentPx}px` } : undefined}
        onDragStart={(e) => {
          e.dataTransfer.setData(DEVICE_DRAG_MIME, idStr);
          e.dataTransfer.effectAllowed = 'copy';
        }}
        onClick={() => onSelect(idStr)}
        ref={(node) => {
          if (effectiveMode === 'flat') itemRefs.current[index] = node;
        }}
        onKeyDown={(event) => {
          if (effectiveMode !== 'flat' || !visibleDevices.length) return;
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
          {renderDetails?.(d) ?? (subtitle && (
            <span className="block truncate text-[11px] font-normal text-muted-foreground">
              {subtitle}
            </span>
          ))}
        </span>
        <StatusDot online={Boolean(d.online)} className="size-1.5 shrink-0" />
        {multiSelection && (
          <Icon name="check" className={cn('size-3 shrink-0', !selected && 'invisible')} />
        )}
      </button>
    );
  };

  const renderTreeNodes = (nodes: ResolvedTreeNode[], depth: number) =>
    nodes.map((node) => {
      const nodeKey = `${effectiveMode}:${node.id}`;
      const isCollapsed = !search && !node.containsSelected && collapsedKeys.has(nodeKey);
      const hasChildren = node.children.length > 0 || node.directDevices.length > 0;
      const padLeft = 8 + depth * 14;
      return (
        <div key={nodeKey} className="mb-0.5">
          <button
            type="button"
            onClick={() => hasChildren && toggleCollapse(nodeKey)}
            style={{ paddingLeft: `${padLeft}px` }}
            className="flex w-full cursor-pointer items-center gap-1.5 rounded-md py-1 pr-2 text-left text-xs font-medium text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground"
          >
            <Icon
              name={isCollapsed ? 'right' : 'down'}
              size={11}
              className={cn('shrink-0 opacity-70', !hasChildren && 'opacity-25')}
            />
            <CatalogIcon
              name={node.icon}
              fallback={
                effectiveMode === 'location'
                  ? defaultLocationIcon(node.type)
                  : defaultDeptIcon(depth + 1)
              }
              size={12}
              className="shrink-0 opacity-75"
            />
            <span className="min-w-0 flex-1 truncate">{node.label}</span>
            <span className="shrink-0 text-[10px] font-normal tabular-nums text-muted-foreground">
              {node.onlineCount}/{node.totalCount}
            </span>
          </button>
          {!isCollapsed && (
            <div>
              {renderTreeNodes(node.children, depth + 1)}
              {node.directDevices.map((d, idx) => renderDeviceButton(d, idx, padLeft + 16))}
            </div>
          )}
        </div>
      );
    });

  const switcherOptions = useMemo(() => {
    const opts: { value: RailGroupMode; label: string }[] = [];
    if (canLocation) opts.push({ value: 'location', label: '位置' });
    if (canDepartment) opts.push({ value: 'department', label: '部门' });
    opts.push({ value: 'flat', label: '全部' });
    return opts;
  }, [canLocation, canDepartment]);

  const unassignedKey = `${effectiveMode}:unassigned`;
  const unassignedSelected = treeData.unassigned.some((d) => String(d.id) === selectedId);
  const unassignedCollapsed = !search && !unassignedSelected && collapsedKeys.has(unassignedKey);

  return (
    <aside
      aria-label="设备选择器"
      data-device-rail=""
      className={cn(
        'flex h-full min-h-0 w-full flex-col rounded-lg border border-border-seam bg-sidebar lg:w-48 xl:w-56 lg:shrink-0',
        className,
      )}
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
        {actions}
        {hasTreeData && switcherOptions.length > 1 && (
          <div className="mt-1.5 w-full px-0.5">
            <SegmentedControl<RailGroupMode>
              ariaLabel="设备树分组方式"
              value={effectiveMode}
              options={switcherOptions}
              onChange={(next) => {
                setGroupMode(next);
                saveGroupMode(next);
              }}
              className="w-full"
            />
          </div>
        )}
        {searchOpen && (
          <div className="mt-1.5 w-full px-0.5">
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

        {effectiveMode === 'flat' ? (
          visibleDevices.map((d, index) => renderDeviceButton(d, index))
        ) : (
          <>
            {renderTreeNodes(treeData.nodes, 0)}
            {treeData.unassigned.length > 0 && (
              <div className="mb-0.5">
                <button
                  type="button"
                  onClick={() => toggleCollapse(unassignedKey)}
                  className="flex w-full cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs font-medium text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground"
                >
                  <Icon
                    name={unassignedCollapsed ? 'right' : 'down'}
                    size={11}
                    className="shrink-0 opacity-70"
                  />
                  <Icon name="folder" size={12} className="shrink-0 opacity-60" />
                  <span className="min-w-0 flex-1 truncate">
                    {effectiveMode === 'location' ? '未归类位置' : '未分配部门'}
                  </span>
                  <span className="shrink-0 text-[10px] font-normal tabular-nums text-muted-foreground">
                    {treeData.unassigned.filter((d) => d.online).length}/{treeData.unassigned.length}
                  </span>
                </button>
                {!unassignedCollapsed &&
                  treeData.unassigned.map((d, idx) => renderDeviceButton(d, idx, 22))}
              </div>
            )}
          </>
        )}

        {visibleDevices.length === 0 && !error && !loading && (
          <div className="px-2 py-6 text-center text-xs text-muted-foreground">
            {search ? '未找到匹配的设备' : '暂无已授权设备'}
          </div>
        )}
      </div>
    </aside>
  );
}
