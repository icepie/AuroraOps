/* Collapsible Location / Department dual-tree filter sidebar for DevicesPage. */
import { useMemo, useState } from 'react';
import type { LocationChoice } from '../../api/contracts';
import type { Department } from '../admin/data';
import { Badge, Button, Card, Icon, Input, SegmentedControl, cn } from '../../components/ui';

type ScopeTab = 'location' | 'department';

interface TreeNode {
  id: string;
  label: string;
  children: TreeNode[];
}

function toLocationTree(items: LocationChoice[] | null | undefined): TreeNode[] {
  return (items ?? []).map((item) => ({
    id: String(item.value),
    label: item.label || item.name,
    children: toLocationTree(item.children),
  }));
}

function toDeptTree(items: Department[] | null | undefined): TreeNode[] {
  return (items ?? []).map((item) => ({
    id: String(item.value),
    label: item.label,
    children: toDeptTree(item.children),
  }));
}

function filterTree(nodes: TreeNode[], keyword: string): TreeNode[] {
  const q = keyword.trim().toLocaleLowerCase();
  if (!q) return nodes;
  return nodes.flatMap((node) => {
    const matchedChildren = filterTree(node.children, q);
    if (node.label.toLocaleLowerCase().includes(q) || matchedChildren.length > 0) {
      return [{ ...node, children: matchedChildren }];
    }
    return [];
  });
}

function findLabel(nodes: TreeNode[], targetId: string): string {
  for (const node of nodes) {
    if (node.id === targetId) return node.label;
    const hit = findLabel(node.children, targetId);
    if (hit) return hit;
  }
  return '';
}

export interface DeviceScopeSidebarProps {
  open: boolean;
  onToggleOpen: () => void;
  canLocation: boolean;
  canDepartment: boolean;
  locations: LocationChoice[] | null | undefined;
  departments: Department[] | null | undefined;
  locationId: string;
  departmentId: string;
  onSelectLocation: (id: string) => void;
  onSelectDepartment: (id: string) => void;
}

export function DeviceScopeSidebar({
  open,
  onToggleOpen,
  canLocation,
  canDepartment,
  locations,
  departments,
  locationId,
  departmentId,
  onSelectLocation,
  onSelectDepartment,
}: DeviceScopeSidebarProps) {
  const defaultTab: ScopeTab = canLocation ? 'location' : 'department';
  const [tab, setTab] = useState<ScopeTab>(defaultTab);
  const [query, setQuery] = useState('');
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());

  const activeTab: ScopeTab =
    tab === 'location' && !canLocation
      ? 'department'
      : tab === 'department' && !canDepartment
        ? 'location'
        : tab;

  const locationTree = useMemo(() => toLocationTree(locations), [locations]);
  const deptTree = useMemo(() => toDeptTree(departments), [departments]);
  const currentTree = activeTab === 'location' ? locationTree : deptTree;
  const visibleTree = useMemo(() => filterTree(currentTree, query), [currentTree, query]);
  const selectedId = activeTab === 'location' ? locationId : departmentId;

  const activeLocationName = useMemo(
    () => (locationId ? findLabel(locationTree, locationId) || `#${locationId}` : ''),
    [locationTree, locationId],
  );
  const activeDeptName = useMemo(
    () => (departmentId ? findLabel(deptTree, departmentId) || `#${departmentId}` : ''),
    [deptTree, departmentId],
  );

  if (!canLocation && !canDepartment) return null;

  if (!open) {
    return (
      <div className="shrink-0">
        <Button
          kind="secondary"
          onClick={onToggleOpen}
          aria-expanded={false}
          aria-label="展开位置与部门树筛选器"
        >
          <Icon name="filter" size={14} />
          <span>树形筛选</span>
          {(locationId || departmentId) && (
            <Badge pill tone="info">
              {(locationId ? 1 : 0) + (departmentId ? 1 : 0)}
            </Badge>
          )}
        </Button>
      </div>
    );
  }

  const toggleCollapse = (key: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const renderBranch = (nodes: TreeNode[], depth = 0) =>
    nodes.map((node) => {
      const hasChildren = node.children.length > 0;
      const key = `${activeTab}:${node.id}`;
      const expanded = Boolean(query.trim()) || !collapsed.has(key);
      const selected = node.id === selectedId;
      return (
        <div key={key}>
          <div
            className={cn(
              'flex items-center gap-1 rounded-md px-1.5 py-1 text-xs transition-colors',
              selected
                ? 'bg-state-active font-medium text-foreground'
                : 'text-muted-foreground hover:bg-state-hover hover:text-foreground',
            )}
            style={{ paddingLeft: `${6 + Math.min(depth, 6) * 14}px` }}
          >
            {hasChildren ? (
              <button
                type="button"
                aria-label={`${expanded ? '折叠' : '展开'} ${node.label}`}
                aria-expanded={expanded}
                onClick={() => toggleCollapse(key)}
                className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded hover:bg-background/60"
              >
                <Icon name={expanded ? 'down' : 'next'} size={11} />
              </button>
            ) : (
              <span className="inline-block size-5 shrink-0" aria-hidden="true" />
            )}
            <button
              type="button"
              onClick={() => {
                const next = selected ? '' : node.id;
                if (activeTab === 'location') onSelectLocation(next);
                else onSelectDepartment(next);
              }}
              aria-pressed={selected}
              className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 py-0.5 text-left"
            >
              <Icon
                name={activeTab === 'location' ? 'pin' : 'folder'}
                size={13}
                className="shrink-0 opacity-75"
              />
              <span className="truncate">{node.label}</span>
            </button>
          </div>
          {hasChildren && expanded && renderBranch(node.children, depth + 1)}
        </div>
      );
    });

  return (
    <Card
      aria-label="位置与部门树筛选器"
      data-device-scope-sidebar=""
      className="flex w-full shrink-0 flex-col overflow-hidden bg-sidebar lg:w-64"
    >
      <div className="space-y-2 border-b border-border-seam p-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-foreground">树形筛选</span>
          <Button
            kind="quiet"
            size="icon"
            aria-label="折叠位置与部门树筛选器"
            aria-expanded={true}
            onClick={onToggleOpen}
          >
            <Icon name="left" size={14} />
          </Button>
        </div>

        {canLocation && canDepartment && (
          <SegmentedControl<ScopeTab>
            value={activeTab}
            onChange={(next) => {
              setTab(next);
              setQuery('');
            }}
            ariaLabel="切换位置树与部门树"
            className="w-full"
            itemClassName="flex-1"
            options={[
              { value: 'location', label: '位置树' },
              { value: 'department', label: '部门树' },
            ]}
          />
        )}

        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={activeTab === 'location' ? '筛选位置节点…' : '筛选部门节点…'}
          aria-label={activeTab === 'location' ? '筛选位置节点' : '筛选部门节点'}
        />

        {(locationId || departmentId) && (
          <div className="flex flex-wrap items-center gap-1 pt-0.5">
            {locationId && (
              <button
                type="button"
                onClick={() => onSelectLocation('')}
                className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-border-seam bg-background px-2 py-0.5 text-[11px] text-foreground hover:bg-state-hover"
              >
                <span>位置: {activeLocationName}</span>
                <Icon name="close" size={10} />
              </button>
            )}
            {departmentId && (
              <button
                type="button"
                onClick={() => onSelectDepartment('')}
                className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-border-seam bg-background px-2 py-0.5 text-[11px] text-foreground hover:bg-state-hover"
              >
                <span>部门: {activeDeptName}</span>
                <Icon name="close" size={10} />
              </button>
            )}
          </div>
        )}
      </div>

      <div className="max-h-[540px] min-h-[240px] flex-1 overflow-y-auto p-1.5">
        <button
          type="button"
          onClick={() => {
            if (activeTab === 'location') onSelectLocation('');
            else onSelectDepartment('');
          }}
          className={cn(
            'mb-1 flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors',
            !selectedId
              ? 'bg-state-active font-medium text-foreground'
              : 'text-muted-foreground hover:bg-state-hover hover:text-foreground',
          )}
        >
          <Icon name="rows" size={13} className="shrink-0 opacity-75" />
          <span>{activeTab === 'location' ? '全部位置' : '全部部门'}</span>
        </button>
        {visibleTree.length === 0 ? (
          <div className="px-2 py-6 text-center text-xs text-muted-foreground">
            {query.trim() ? '未找到匹配节点' : activeTab === 'location' ? '暂无位置节点' : '暂无部门节点'}
          </div>
        ) : (
          renderBranch(visibleTree)
        )}
      </div>
    </Card>
  );
}
