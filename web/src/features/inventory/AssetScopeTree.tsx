import { useId, useMemo, useState } from 'react';
import { Button, Icon, cn } from '../../components/ui';
import type { HardwareRecord } from '../admin/data';

type View = 'location' | 'department';
type Node = { value: number; label: string; children?: Node[] | null };
type Scope = {
  allowed: boolean;
  tree?: Node[] | null;
  selected: number;
  set(id: number): void;
  failed: boolean;
  loading: boolean;
  retry(): void;
};
type Leaf = { id: number; label: string };

const VIEW_META = {
  location: {
    tabLabel: '按位置',
    noun: '位置',
    icon: 'pin' as const,
    branchIcon: 'folder' as const,
    clearLabel: '取消位置范围',
    uncategorizedLabel: '未归类位置',
  },
  department: {
    tabLabel: '按部门',
    noun: '部门',
    icon: 'users' as const,
    branchIcon: 'users' as const,
    clearLabel: '取消部门范围',
    uncategorizedLabel: '未归类部门',
  },
} as const;

function buildPathMap(tree: Node[] | null | undefined): Map<number, string> {
  const paths = new Map<number, string>();
  function visit(nodes: Node[], trail: string[]) {
    for (const node of nodes) {
      const next = [...trail, node.label];
      paths.set(node.value, next.join(' / '));
      visit(node.children ?? [], next);
    }
  }
  visit(tree ?? [], []);
  return paths;
}

export function AssetScopeTree({ scopes, rows, page, pageCount, waiting, failed, device, selectDevice, open, onOpenChange }: {
  scopes: Record<View, Scope>;
  rows: HardwareRecord[];
  page: number;
  pageCount?: number;
  waiting: boolean;
  failed: boolean;
  device: Leaf | null;
  selectDevice(v: Leaf | null): void;
  open?: boolean;
  onOpenChange?(next: boolean): void;
}) {
  const [view, setView] = useState<View>('location');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const viewName = useId();
  const [internalOpen, setInternalOpen] = useState(true);
  const panelOpen = open ?? internalOpen;
  const togglePanelOpen = () => {
    const next = !panelOpen;
    if (onOpenChange) onOpenChange(next);
    else setInternalOpen(next);
  };

  const allowedViews = (['location', 'department'] as const).filter((v) => scopes[v].allowed);
  const active: View = scopes[view].allowed ? view : view === 'location' ? 'department' : 'location';
  const scope = scopes[active];
  const meta = VIEW_META[active];

  const locationPaths = useMemo(() => buildPathMap(scopes.location.tree), [scopes.location.tree]);
  const departmentPaths = useMemo(() => buildPathMap(scopes.department.tree), [scopes.department.tree]);

  const indexed = useMemo(() => {
    const ancestors = new Map<number, number[]>();
    function visit(tree: Node[], path: number[]) {
      for (const node of tree) {
        const branch = [...path, node.value];
        ancestors.set(node.value, branch);
        visit(node.children ?? [], branch);
      }
    }
    visit(scope.tree ?? [], []);

    const byNode = new Map<number, Leaf[]>();
    const visible = new Set<number>();
    const counts = new Map<number, number>();
    let hidden = 0;

    for (const row of rows) {
      const parent = active === 'location' ? row.locationId ?? 0 : row.departmentId ?? 0;
      const path = ancestors.get(parent);
      if (parent !== 0 && !path) {
        hidden++;
        continue;
      }
      for (const id of path ?? [0]) {
        visible.add(id);
        counts.set(id, (counts.get(id) ?? 0) + 1);
      }
      const bucket = byNode.get(parent) ?? [];
      bucket.push({ id: row.deviceId, label: row.deviceName || row.hostname || `设备 #${row.deviceId}` });
      byNode.set(parent, bucket);
    }

    // Ensure the currently selected branch's ancestors stay expanded by default.
    const selectedAncestors = scope.selected > 0 ? ancestors.get(scope.selected) : undefined;
    if (selectedAncestors) {
      for (const id of selectedAncestors.slice(0, -1)) visible.add(id);
    }

    return { byNode, visible, counts, hidden };
  }, [active, scope.tree, scope.selected, rows]);

  const activeChips = useMemo(() => {
    const chips: Array<{
      key: string;
      icon: 'pin' | 'users' | 'device';
      prefix: string;
      text: string;
      clearLabel: string;
      onClear: () => void;
    }> = [];

    if (scopes.location.allowed && scopes.location.selected > 0) {
      chips.push({
        key: 'location',
        icon: 'pin',
        prefix: '位置',
        text: locationPaths.get(scopes.location.selected) ?? (scopes.location.loading ? '正在加载…' : '已选位置分支'),
        clearLabel: VIEW_META.location.clearLabel,
        onClear: () => scopes.location.set(0),
      });
    }
    if (scopes.department.allowed && scopes.department.selected > 0) {
      chips.push({
        key: 'department',
        icon: 'users',
        prefix: '部门',
        text: departmentPaths.get(scopes.department.selected) ?? (scopes.department.loading ? '正在加载…' : '已选部门分支'),
        clearLabel: VIEW_META.department.clearLabel,
        onClear: () => scopes.department.set(0),
      });
    }
    if (device) {
      chips.push({
        key: 'device',
        icon: 'device',
        prefix: '设备',
        text: device.label,
        clearLabel: '清除设备筛选',
        onClear: () => selectDevice(null),
      });
    }
    return chips;
  }, [scopes, locationPaths, departmentPaths, device, selectDevice]);

  const hasAnyFilter = activeChips.length > 0;
  const uncategorized = indexed.byNode.get(0) ?? [];
  const hasTreeContent = Boolean((scope.tree?.length ?? 0) > 0 || uncategorized.length > 0);

  function leaves(id: number) {
    return indexed.byNode.get(id)?.map((item) => {
      const isSelected = device?.id === item.id;
      return (
        <li key={item.id} className="min-w-0">
          <button
            type="button"
            aria-pressed={isSelected}
            onClick={() => selectDevice(item)}
            className={cn(
              'flex min-h-7 w-full min-w-0 items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs leading-5 transition-colors motion-reduce:transition-none',
              'max-md:pointer-coarse:min-h-9 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring',
              isSelected
                ? 'bg-surface-selected font-medium text-foreground'
                : 'text-muted-foreground hover:bg-state-hover hover:text-foreground',
            )}
          >
            <Icon
              name="device"
              size={13}
              className={cn('shrink-0', isSelected ? 'text-foreground' : 'text-subtle-foreground')}
            />
            <span className="min-w-0 flex-1 break-words">{item.label}</span>
            {isSelected && <Icon name="check" size={13} className="shrink-0 text-foreground" />}
          </button>
        </li>
      );
    });
  }

  function branch(node: Node) {
    const key = `${active}:${node.value}`;
    const hasChildren = Boolean(node.children?.length || indexed.byNode.has(node.value));
    const isOpen = expanded[key] ?? indexed.visible.has(node.value);
    const isSelected = scope.selected === node.value;
    const branchCount = indexed.counts.get(node.value) ?? 0;

    return (
      <li key={node.value} className="min-w-0">
        <div
          className={cn(
            'flex min-w-0 items-center gap-0.5 rounded-md transition-colors motion-reduce:transition-none',
            isSelected ? 'bg-surface-selected' : 'hover:bg-state-hover',
          )}
        >
          {hasChildren ? (
            <button
              type="button"
              className={cn(
                'flex size-6 shrink-0 items-center justify-center rounded-md text-subtle-foreground transition-colors hover:bg-state-hover hover:text-foreground motion-reduce:transition-none',
                'max-md:pointer-coarse:size-8 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring',
              )}
              aria-label={`${isOpen ? '折叠' : '展开'}${node.label}`}
              aria-expanded={isOpen}
              onClick={() => setExpanded((prev) => ({ ...prev, [key]: !isOpen }))}
            >
              <Icon
                name="right"
                size={12}
                className={cn(
                  'transition-transform duration-150 motion-reduce:transition-none',
                  isOpen && 'rotate-90',
                )}
              />
            </button>
          ) : (
            <span aria-hidden="true" className="size-6 shrink-0 max-md:pointer-coarse:size-8" />
          )}
          <button
            type="button"
            aria-pressed={isSelected}
            onClick={() => scope.set(node.value)}
            className={cn(
              'flex min-h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-sm leading-5 transition-colors motion-reduce:transition-none',
              'max-md:pointer-coarse:min-h-9 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring',
              isSelected ? 'font-medium text-foreground' : 'text-foreground/90',
            )}
          >
            <Icon
              name={meta.branchIcon}
              size={14}
              className={cn('shrink-0', isSelected ? 'text-foreground' : 'text-subtle-foreground')}
            />
            <span className="min-w-0 flex-1 break-words">{node.label}</span>
            {branchCount > 0 && (
              <span
                aria-hidden="true"
                className={cn(
                  'shrink-0 rounded px-1.5 py-0.5 text-[11px] leading-none tabular-nums',
                  isSelected ? 'bg-card/80 text-foreground' : 'bg-surface-recessed text-subtle-foreground',
                )}
                title={`当前页含 ${branchCount} 台设备`}
              >
                {branchCount}
              </span>
            )}
            {isSelected && <Icon name="check" size={13} className="shrink-0 text-foreground" />}
          </button>
        </div>
        {hasChildren && isOpen && (
          <ul className="mt-0.5 ml-3 space-y-0.5 border-l border-border-seam pl-2">
            {(node.children ?? []).map(branch)}
            {leaves(node.value)}
          </ul>
        )}
      </li>
    );
  }

  const pageLabel = `第 ${page}${pageCount ? ` / ${pageCount}` : ''} 页`;
  let statusText: string;
  if (failed) {
    statusText = '设备列表加载失败，暂无法在目录中展示设备，请稍后刷新下方表格。';
  } else if (waiting) {
    statusText = '正在同步当前页设备列表…';
  } else if (rows.length === 0) {
    statusText = hasAnyFilter
      ? `当前筛选条件下${pageLabel}暂无匹配设备，可切换分支或清除筛选查看其他设备。`
      : `当前${pageLabel}暂无可展示的设备记录。`;
  } else {
    const moreHint = pageCount && pageCount > 1 ? '换页查看更多。' : '';
    const hiddenHint =
      indexed.hidden && scope.allowed
        ? `另有 ${indexed.hidden} 台目录范围外的设备仅在表格显示。`
        : '';
    statusText = `目录中仅展示当前结果${pageLabel}的 ${rows.length} 台设备。${moreHint}${hiddenHint}`;
  }

  return (
    <aside
      aria-label="设备范围树"
      className={cn(
        'shrink-0 overflow-hidden rounded-lg border border-border bg-card text-card-foreground lg:sticky lg:top-4',
        panelOpen ? 'w-full lg:w-64 xl:w-72' : 'w-full lg:w-44',
      )}
    >
      <button
        type="button"
        aria-expanded={panelOpen}
        aria-controls={`${viewName}-tree`}
        className={cn(
          'flex w-full min-w-0 items-center justify-between gap-2 px-3 py-2.5 text-left transition-colors hover:bg-state-hover motion-reduce:transition-none',
          'focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring',
        )}
        onClick={togglePanelOpen}
      >
        <span className="flex min-w-0 items-center gap-1.5">
          <Icon
            name="right"
            size={14}
            className={cn(
              'shrink-0 text-subtle-foreground transition-transform duration-150 motion-reduce:transition-none',
              panelOpen && 'rotate-90',
            )}
          />
          <span className="truncate text-sm font-semibold tracking-tight text-foreground">设备范围树</span>
          <span
            className={cn(
              'shrink-0 rounded-full px-1.5 py-0.5 text-[11px] leading-4',
              hasAnyFilter
                ? 'bg-surface-selected font-medium text-foreground'
                : 'bg-surface-recessed font-normal text-muted-foreground',
            )}
          >
            {hasAnyFilter ? `已筛 ${activeChips.length} 项` : '全部范围'}
          </span>
        </span>
        <span className="shrink-0 text-xs text-subtle-foreground">{panelOpen ? '收起' : '展开'}</span>
      </button>

      {hasAnyFilter && (
        <div
          aria-label="当前已选范围"
          className="flex flex-wrap items-center gap-1.5 border-t border-border-seam bg-surface-raised px-3 py-2"
        >
          <span className="shrink-0 text-xs text-subtle-foreground">已选范围</span>
          {activeChips.map((chip) => (
            <span
              key={chip.key}
              className="inline-flex max-w-full min-w-0 items-center gap-1 rounded-md border border-border bg-card py-0.5 pr-1 pl-2 text-xs text-foreground"
            >
              <Icon name={chip.icon} size={12} className="shrink-0 text-subtle-foreground" />
              <span className="shrink-0 text-muted-foreground">{chip.prefix}：</span>
              <span className="min-w-0 break-words font-medium">{chip.text}</span>
              <button
                type="button"
                aria-label={chip.clearLabel}
                title={chip.clearLabel}
                onClick={chip.onClear}
                className={cn(
                  'ml-0.5 flex size-5 shrink-0 items-center justify-center rounded text-subtle-foreground transition-colors hover:bg-state-hover hover:text-foreground motion-reduce:transition-none',
                  'max-md:pointer-coarse:size-7 focus-visible:outline-2 focus-visible:outline-ring',
                )}
              >
                <Icon name="close" size={11} />
              </button>
            </span>
          ))}
        </div>
      )}

      <div id={`${viewName}-tree`} hidden={!panelOpen} className="border-t border-border-seam">
        {(allowedViews.length > 0 || (scope.allowed && scope.selected > 0)) && (
          <div className="flex flex-col gap-2 border-b border-border-seam bg-surface-raised/60 px-3 py-2">
            {allowedViews.length > 0 && (
              <fieldset className="m-0 grid w-full grid-cols-2 items-center gap-0.5 rounded-md border border-border-seam bg-surface-recessed p-0.5">
                <legend className="sr-only">切换设备树视角</legend>
                {allowedViews.map((v) => {
                  const itemMeta = VIEW_META[v];
                  const checked = active === v;
                  const hasScopeSelection = scopes[v].selected > 0;
                  return (
                    <label
                      key={v}
                      className={cn(
                        'relative inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-[5px] px-2 py-1 text-xs leading-4 transition-colors motion-reduce:transition-none',
                        'has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-1 has-[:focus-visible]:outline-ring',
                        checked
                          ? 'bg-card font-medium text-foreground shadow-[0_1px_2px_rgba(0,0,0,0.06)]'
                          : 'text-muted-foreground hover:text-foreground',
                      )}
                    >
                      <input
                        type="radio"
                        name={viewName}
                        checked={checked}
                        onChange={() => setView(v)}
                        className="sr-only"
                      />
                      <Icon name={itemMeta.icon} size={13} className="shrink-0" />
                      <span>{itemMeta.tabLabel}</span>
                      {hasScopeSelection && !checked && (
                        <span
                          aria-hidden="true"
                          className="size-1.5 rounded-full bg-foreground/70"
                        />
                      )}
                    </label>
                  );
                })}
              </fieldset>
            )}
            {scope.allowed && scope.selected > 0 && (
              <Button kind="quiet" className="self-start" onClick={() => scope.set(0)}>
                {meta.clearLabel}
              </Button>
            )}
          </div>
        )}

        {scope.allowed && (
          <div className="p-2.5">
            {scope.failed ? (
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-surface-destructive-border bg-surface-destructive px-3 py-2.5 text-xs text-destructive-text"
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <Icon name="alert" size={14} className="shrink-0" />
                  <span>{meta.noun}目录加载失败，暂时无法按{meta.noun}筛选。</span>
                </span>
                <Button onClick={scope.retry}>重新加载</Button>
              </div>
            ) : scope.loading ? (
              <div role="status" className="space-y-2 px-1 py-2">
                <p className="text-xs text-muted-foreground">正在加载{meta.noun}目录…</p>
                <div aria-hidden="true" className="space-y-1.5">
                  <div className="h-6 w-2/5 animate-pulse rounded bg-surface-recessed motion-reduce:animate-none" />
                  <div className="ml-4 h-6 w-3/5 animate-pulse rounded bg-surface-recessed motion-reduce:animate-none" />
                  <div className="ml-4 h-6 w-1/2 animate-pulse rounded bg-surface-recessed motion-reduce:animate-none" />
                </div>
              </div>
            ) : !hasTreeContent ? (
              <div className="rounded-md border border-dashed border-border-seam bg-surface-raised/50 px-3 py-5 text-center">
                <p className="text-xs font-medium text-foreground">暂无可用{meta.noun}目录</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  当前账号下还没有可筛选的{meta.noun}分组，可直接使用右侧表格查找设备。
                </p>
              </div>
            ) : (
              <ul className="max-h-[calc(100vh-22rem)] min-h-40 space-y-0.5 overflow-x-hidden overflow-y-auto pr-0.5">
                {(scope.tree ?? []).map(branch)}
                {uncategorized.length > 0 && (
                  <li className="mt-1.5 min-w-0 border-t border-border-seam pt-1.5">
                    <div className="flex items-center justify-between gap-2 px-2 py-1 text-xs font-medium text-subtle-foreground">
                      <span className="flex items-center gap-1.5">
                        <Icon name="info" size={13} className="shrink-0" />
                        <span>{meta.uncategorizedLabel}</span>
                      </span>
                      <span
                        className="rounded bg-surface-recessed px-1.5 py-0.5 text-[11px] leading-none tabular-nums"
                        title={`当前页含 ${uncategorized.length} 台设备`}
                      >
                        {uncategorized.length}
                      </span>
                    </div>
                    <ul className="mt-0.5 ml-3 space-y-0.5 border-l border-border-seam pl-2">
                      {leaves(0)}
                    </ul>
                  </li>
                )}
              </ul>
            )}
          </div>
        )}

        <div className="border-t border-border-seam bg-surface-raised/60 px-3 py-2">
          <p
            role="status"
            className={cn(
              'flex items-start gap-1.5 text-xs leading-5',
              failed ? 'text-destructive-text' : 'text-muted-foreground',
            )}
          >
            <Icon name={failed ? 'alert' : 'info'} size={13} className="mt-0.5 shrink-0" />
            <span className="min-w-0 break-words">{statusText}</span>
          </p>
        </div>
      </div>
    </aside>
  );
}
