import { useEffect, useId, useMemo, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import {
  AlertBanner,
  appToast,
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  DescriptionGrid,
  DescriptionItem,
  Empty,
  Icon,
  Input,
  PendingRows,
  SegmentedControl,
  Textarea,
  Tooltip,
  cn,
} from '../../components/ui';
import {
  DataTable,
  FilterBar,
  FilterDropdown,
  FormField,
  IconPicker,
  SearchField,
  SingleSelect,
  type DataTableColumn,
} from '../../components/patterns';
import { CatalogIcon, defaultLocationIcon } from '../../components/icon-library';
import { StatusDot } from '../../components/bb/status-dot';
import { useAccess } from '../../state/access';
import { useSession } from '../../state/session';
import { AdminDialog, areDraftsDifferent, FormActions } from '../../components/patterns/FormDialog';
import { Failed, Panel, StateField, Status, Unavailable, useExpired } from '../admin';
import * as api from './data';

const typeFilterOptions = [
  { value: '', label: '全部类型' },
  ...api.locationTypeOptions.filter((opt) => opt.value !== ''),
];

const statusFilterOptions = [
  { value: '', label: '全部状态' },
  { value: '1', label: '启用' },
  { value: '2', label: '停用' },
];

type LocationViewMode = 'tree' | 'table';

function collectBranchIds(nodes: api.LocationNode[]): number[] {
  const ids: number[] = [];
  const walk = (list: api.LocationNode[]) => {
    for (const node of list) {
      if (node.children && node.children.length > 0) {
        ids.push(node.id);
        walk(node.children);
      }
    }
  };
  walk(nodes);
  return ids;
}

function findNodeAndDepth(
  nodes: api.LocationNode[],
  id: number,
  depth = 0,
): { node: api.LocationNode; depth: number } | null {
  for (const node of nodes) {
    if (node.id === id) return { node, depth };
    if (node.children?.length) {
      const hit = findNodeAndDepth(node.children, id, depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

export function LocationAdminPage() {
  const { session } = useSession();
  const { can } = useAccess();
  const query = useQueryClient();
  const token = session?.token;
  const allowed = can('/opsLocation/list');
  const canEdit = allowed && can('/opsLocation/edit', 'POST');
  const canDelete = allowed && can('/opsLocation/delete', 'POST');

  const [viewMode, setViewMode] = useState<LocationViewMode>('tree');
  const [selectedId, setSelectedId] = useState<number>(0);
  const [collapsed, setCollapsed] = useState<Set<number>>(() => new Set());
  const [editing, setEditing] = useState<api.LocationDraft | null>(null);
  const [deleting, setDeleting] = useState<api.LocationNode | null>(null);
  const [notice, setNotice] = useState('');
  const [filter, setFilter] = useState<api.LocationFilterState>({
    keyword: '',
    type: '',
    status: '',
  });

  const records = useQuery({
    queryKey: ['ops-locations', session?.id],
    enabled: Boolean(token && allowed),
    queryFn: ({ signal }) => api.locationTree({ token: token!, signal }),
  });
  useExpired(records.error);

  const tree = records.data?.list ?? [];
  const totalCount = useMemo(() => api.countLocationNodes(tree), [tree]);
  const filteredTree = useMemo(() => api.filterLocationTree(tree, filter), [tree, filter]);
  const hasFilter = Boolean(filter.keyword.trim() || filter.type || filter.status);
  const flatFiltered = useMemo(() => api.flattenLocationTree(filteredTree), [filteredTree]);

  const effectiveSelected = useMemo(() => {
    if (selectedId > 0) {
      const hit = findNodeAndDepth(filteredTree, selectedId);
      if (hit) return hit;
    }
    return flatFiltered[0] ? { node: flatFiltered[0].node, depth: flatFiltered[0].depth } : null;
  }, [filteredTree, flatFiltered, selectedId]);

  useEffect(() => {
    if (effectiveSelected && effectiveSelected.node.id !== selectedId) {
      setSelectedId(effectiveSelected.node.id);
    }
  }, [effectiveSelected, selectedId]);

  function invalidateLocationQueries(message: string) {
    setEditing(null);
    setDeleting(null);
    setNotice(message);
    appToast.success(message);
    void query.invalidateQueries({ queryKey: ['ops-locations'] });
    void query.invalidateQueries({ queryKey: ['ops-location-options'] });
    void query.invalidateQueries({ queryKey: ['devices'] });
    void query.invalidateQueries({ queryKey: ['device'] });
    void query.invalidateQueries({ queryKey: ['admin-hardware'] });
  }

  const quickIconMutation = useMutation({
    mutationFn: ({ node, icon }: { node: api.LocationNode; icon: string }) =>
      api.saveLocation(token!, { ...api.toLocationDraft(node), icon }),
    onSuccess: () => {
      appToast.success('位置图标已更新');
      void query.invalidateQueries({ queryKey: ['ops-locations'] });
      void query.invalidateQueries({ queryKey: ['ops-location-options'] });
    },
    onError: () => {
      appToast.error('更新位置图标失败');
    },
  });
  useExpired(quickIconMutation.error);

  function expandAll() {
    setCollapsed(new Set());
  }

  function collapseAll() {
    setCollapsed(new Set(collectBranchIds(filteredTree)));
  }

  function toggleNode(id: number) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const columns = useMemo<DataTableColumn<api.LocationNode>[]>(() => {
    const base: DataTableColumn<api.LocationNode>[] = [
      {
        id: 'name',
        accessorFn: (item) => item.name,
        header: '位置名称',
        size: 260,
        enableHiding: false,
        enableSorting: false,
        meta: { label: '位置名称', cellClassName: 'text-foreground' },
        cell: ({ row }) => {
          const loc = row.original;
          const canExpand = row.getCanExpand();
          const expanded = row.getIsExpanded();
          return (
            <span
              className="ao-menu-name"
              style={{ paddingInlineStart: Math.min(row.depth, 8) * 18 }}
            >
              {canExpand ? (
                <Button
                  className="ao-menu-disclosure"
                  size="icon"
                  kind="quiet"
                  aria-label={`${expanded ? '折叠' : '展开'} ${loc.name}`}
                  aria-expanded={expanded}
                  onClick={row.getToggleExpandedHandler()}
                >
                  <Icon name={expanded ? 'down' : 'next'} size={13} />
                </Button>
              ) : (
                <span className="ao-menu-indent" aria-hidden="true" />
              )}
              <CatalogIcon
                name={loc.icon}
                fallback={defaultLocationIcon(loc.type)}
                size={14}
                className="shrink-0 text-muted-foreground"
              />
              <span className="font-medium">{loc.name}</span>
              {loc.orphan && (
                <Badge pill tone="warning">
                  上级异常
                </Badge>
              )}
            </span>
          );
        },
      },
      {
        id: 'code',
        accessorFn: (item) => item.code || '',
        header: '编码',
        size: 130,
        meta: { label: '编码', mono: true },
        cell: ({ row }) => <code>{row.original.code || '—'}</code>,
      },
      {
        id: 'type',
        accessorFn: (item) => api.locationTypeLabel(item.type),
        header: '类型',
        size: 110,
        meta: { label: '类型' },
        cell: ({ row }) => {
          const label = api.locationTypeLabel(row.original.type);
          return label === '—' ? (
            '—'
          ) : (
            <Badge pill tone="neutral">
              {label}
            </Badge>
          );
        },
      },
      {
        id: 'address',
        accessorFn: (item) => item.address || '',
        header: '物理地址',
        size: 200,
        meta: { label: '物理地址', cellClassName: 'admin-long' },
        cell: ({ row }) => row.original.address || '—',
      },
      {
        id: 'references',
        accessorFn: (item) => item.deviceCount + item.assetCount,
        header: '关联资源',
        size: 150,
        meta: {
          label: '关联资源',
          tabular: true,
          exportValue: (item) => {
            const parts: string[] = [];
            if (item.deviceCount > 0) parts.push(`${item.deviceCount} 台设备`);
            if (item.assetCount > 0) parts.push(`${item.assetCount} 项资产`);
            return parts.join(' / ') || '无';
          },
        },
        cell: ({ row }) => {
          const { deviceCount, assetCount } = row.original;
          if (!deviceCount && !assetCount) return '—';
          return (
            <span className="whitespace-nowrap tabular-nums">
              {[
                deviceCount > 0 ? `${deviceCount} 台设备` : '',
                assetCount > 0 ? `${assetCount} 项资产` : '',
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
          );
        },
      },
      {
        id: 'sort',
        accessorFn: (item) => item.sort,
        header: '排序',
        size: 80,
        meta: { label: '排序', tabular: true },
      },
      {
        id: 'status',
        accessorFn: (item) => item.status,
        header: '状态',
        size: 96,
        meta: { label: '状态', exportValue: (item) => (item.status === 1 ? '启用' : '停用') },
        cell: ({ row }) => <Status status={row.original.status} />,
      },
    ];

    if (canEdit || canDelete) {
      base.push({
        id: 'actions',
        header: '操作',
        size: 220,
        enableSorting: false,
        enableHiding: false,
        meta: { label: '操作', align: 'right', pin: 'right', excludeFromExport: true },
        cell: ({ row }) => {
          const loc = row.original;
          return (
            <div className="admin-actions justify-end">
              {canEdit && (
                <Button
                  onClick={() => {
                    setNotice('');
                    setDeleting(null);
                    setEditing(api.toLocationDraft(loc));
                  }}
                >
                  编辑
                </Button>
              )}
              {canEdit && !loc.orphan && row.depth < api.maxLocationDepth - 1 && (
                <Button
                  onClick={() => {
                    setNotice('');
                    setDeleting(null);
                    setEditing(api.newLocationDraft(loc.id));
                  }}
                >
                  新增子位置
                </Button>
              )}
              {canDelete && (
                <Button
                  kind="destructive"
                  onClick={() => {
                    setNotice('');
                    setEditing(null);
                    setDeleting(loc);
                  }}
                >
                  删除
                </Button>
              )}
            </div>
          );
        },
      });
    }
    return base;
  }, [canDelete, canEdit]);

  const hasAnyBranch = useMemo(
    () => collectBranchIds(filteredTree).length > 0,
    [filteredTree],
  );

  function renderTreeBranch(nodes: api.LocationNode[], depth = 0) {
    return nodes.map((loc) => {
      const children = loc.children ?? [];
      const hasChildren = children.length > 0;
      const expanded = hasFilter || !collapsed.has(loc.id);
      const isSelected = effectiveSelected?.node.id === loc.id;
      const typeText = api.locationTypeLabel(loc.type);
      const resourceText = [
        loc.deviceCount > 0 ? `${loc.deviceCount} 台设备` : '',
        loc.assetCount > 0 ? `${loc.assetCount} 项资产` : '',
      ]
        .filter(Boolean)
        .join(' · ');

      return (
        <div key={loc.id} className="select-none">
          <div
            className={cn(
              'group flex items-center gap-1 rounded-md px-2 py-1.5 text-xs transition-colors',
              isSelected
                ? 'bg-state-active text-foreground font-medium'
                : 'text-muted-foreground hover:bg-state-hover hover:text-foreground',
            )}
            style={{ paddingLeft: `${8 + Math.min(depth, 7) * 16}px` }}
          >
            {hasChildren ? (
              <button
                type="button"
                aria-label={`${expanded ? '折叠' : '展开'} ${loc.name}`}
                aria-expanded={expanded}
                onClick={(e) => {
                  e.stopPropagation();
                  toggleNode(loc.id);
                }}
                className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-background/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                <Icon name={expanded ? 'down' : 'next'} size={12} />
              </button>
            ) : hasAnyBranch ? (
              <span className="inline-block size-5 shrink-0" aria-hidden="true" />
            ) : null}
            <button
              type="button"
              onClick={() => setSelectedId(loc.id)}
              aria-current={isSelected ? 'true' : undefined}
              className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left focus-visible:outline-none"
            >
              <CatalogIcon
                name={loc.icon}
                fallback={defaultLocationIcon(loc.type)}
                size={14}
                className="shrink-0 opacity-75"
              />
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5">
                  <span className="truncate text-foreground">{loc.name}</span>
                  {typeText !== '—' && (
                    <span className="shrink-0 rounded bg-surface-recessed px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground">
                      {typeText}
                    </span>
                  )}
                  {loc.orphan && (
                    <Badge pill tone="warning">
                      上级异常
                    </Badge>
                  )}
                </span>
                {(loc.code || resourceText) && (
                  <span className="mt-0.5 flex items-center gap-1.5 truncate text-[11px] font-normal text-subtle-foreground">
                    {loc.code && <code className="font-mono">{loc.code}</code>}
                    {loc.code && resourceText && <span>·</span>}
                    {resourceText && <span className="tabular-nums">{resourceText}</span>}
                  </span>
                )}
              </span>
              <StatusDot
                online={loc.status === 1}
                tone={loc.status === 1 ? 'success' : 'warning'}
                className="size-1.5 shrink-0"
              />
            </button>
            {canEdit && !loc.orphan && depth < api.maxLocationDepth - 1 && (
              <button
                type="button"
                title={`在「${loc.name}」下新增子位置`}
                aria-label={`在 ${loc.name} 下新增子位置`}
                onClick={(e) => {
                  e.stopPropagation();
                  setNotice('');
                  setDeleting(null);
                  setEditing(api.newLocationDraft(loc.id));
                }}
                className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity hover:bg-background hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"
              >
                <Icon name="plus" size={13} />
              </button>
            )}
          </div>
          {hasChildren && expanded && (
            <div className="relative">
              <div
                aria-hidden="true"
                className="pointer-events-none absolute top-0 bottom-0 border-l border-border-seam/70"
                style={{ left: `${17 + Math.min(depth, 7) * 16}px` }}
              />
              {renderTreeBranch(children, depth + 1)}
            </div>
          )}
        </div>
      );
    });
  }

  const selectedNode = effectiveSelected?.node ?? null;
  const selectedDepth = effectiveSelected?.depth ?? 0;

  return (
    <Panel
      title="位置管理"
      subtitle={`维护园区、楼宇、楼层、机房与机柜等物理位置层级。${totalCount > 0 ? `共 ${totalCount} 个位置节点。` : ''}`}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl<LocationViewMode>
            value={viewMode}
            onChange={setViewMode}
            ariaLabel="位置管理视图切换"
            options={[
              { value: 'tree', label: '层级视图' },
              { value: 'table', label: '表格视图' },
            ]}
          />
          {canEdit && (
            <Button
              kind="primary"
              onClick={() => {
                setNotice('');
                setDeleting(null);
                setEditing(api.newLocationDraft(0));
              }}
            >
              <Icon name="plus" size={14} />
              新建位置
            </Button>
          )}
        </div>
      }
    >
      {!allowed ? (
        <Unavailable />
      ) : (
        <div className="space-y-4">
          {notice && (
            <AlertBanner tone="success" icon={<Icon name="check" size={14} />}>
              {notice}
            </AlertBanner>
          )}
          {editing && canEdit && token && (
            <LocationEditor
              key={`${editing.id}:${editing.pid}`}
              value={editing}
              tree={tree}
              token={token}
              cancel={() => setEditing(null)}
              done={() => invalidateLocationQueries('位置已保存。')}
            />
          )}
          {deleting && canDelete && token && (
            <LocationDeleteDialog
              key={deleting.id}
              location={deleting}
              token={token}
              cancel={() => setDeleting(null)}
              done={() => invalidateLocationQueries('位置已删除。')}
            />
          )}

          {viewMode === 'tree' ? (
            records.error ? (
              <Failed error={records.error} retry={() => void records.refetch()} />
            ) : records.isPending ? (
              <Card className="p-4">
                <PendingRows label="正在加载位置目录" />
              </Card>
            ) : (
              <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[280px_minmax(0,1fr)]">
                <Card className="flex flex-col overflow-hidden bg-card">
                  <div className="space-y-2 border-b border-border-seam p-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs font-semibold text-foreground">位置目录</span>
                        <span className="rounded-full bg-surface-recessed px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-muted-foreground">
                          {totalCount}
                        </span>
                      </div>
                      <div className="flex items-center gap-0.5">
                        <Tooltip label="全部展开">
                          <Button kind="quiet" size="icon" aria-label="全部展开" onClick={expandAll}>
                            <Icon name="arrowDown" size={14} />
                          </Button>
                        </Tooltip>
                        <Tooltip label="全部折叠">
                          <Button kind="quiet" size="icon" aria-label="全部折叠" onClick={collapseAll}>
                            <Icon name="arrowUp" size={14} />
                          </Button>
                        </Tooltip>
                      </div>
                    </div>
                    <SearchField
                      value={filter.keyword}
                      onChange={(keyword) => setFilter((prev) => ({ ...prev, keyword }))}
                      onClear={() => setFilter((prev) => ({ ...prev, keyword: '' }))}
                      placeholder="搜索名称、编码或地址…"
                      ariaLabel="搜索位置名称、编码或地址"
                      className="w-full min-w-0 sm:max-w-none"
                    />
                    <div className="grid grid-cols-2 gap-1.5">
                      <FilterDropdown
                        label="位置类型"
                        value={filter.type}
                        options={typeFilterOptions}
                        className="w-full max-w-none"
                        onSelect={(value) =>
                          setFilter((prev) => ({
                            ...prev,
                            type: value as api.LocationFilterState['type'],
                          }))
                        }
                      />
                      <FilterDropdown
                        label="位置状态"
                        value={filter.status}
                        options={statusFilterOptions}
                        className="w-full max-w-none"
                        onSelect={(value) => {
                          if (value === '' || value === '1' || value === '2') {
                            setFilter((prev) => ({ ...prev, status: value }));
                          }
                        }}
                      />
                    </div>
                    {hasFilter && (
                      <Button
                        kind="quiet"
                        className="w-full"
                        onClick={() => setFilter({ keyword: '', type: '', status: '' })}
                      >
                        清除筛选条件
                      </Button>
                    )}
                  </div>

                  <div
                    className="max-h-[calc(100dvh-280px)] min-h-[160px] flex-1 overflow-y-auto p-2"
                    role="tree"
                    aria-label="位置目录"
                  >
                    {filteredTree.length === 0 ? (
                      <Empty
                        title={hasFilter ? '没有匹配的位置' : '暂无位置'}
                        text={
                          hasFilter
                            ? '请调整筛选关键词或状态条件。'
                            : '点击右上角「新建位置」创建首个园区或机房节点。'
                        }
                      />
                    ) : (
                      renderTreeBranch(filteredTree)
                    )}
                  </div>
                </Card>

                <div className="min-w-0 space-y-4">
                  {selectedNode ? (
                    <>
                      <Card>
                        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0 border-b border-border-seam pb-3">
                          <div className="flex min-w-0 items-center gap-3">
                            {canEdit && token ? (
                              <IconPicker
                                variant="hero"
                                defaultCategory="place"
                                ariaLabel={`更换「${selectedNode.name}」的图标`}
                                value={selectedNode.icon ?? ''}
                                fallbackIcon={defaultLocationIcon(selectedNode.type)}
                                disabled={quickIconMutation.isPending}
                                onChange={(icon) =>
                                  quickIconMutation.mutate({ node: selectedNode, icon })
                                }
                              />
                            ) : (
                              <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-xl border border-border-seam bg-surface-recessed/70 text-foreground">
                                <CatalogIcon
                                  name={selectedNode.icon}
                                  fallback={defaultLocationIcon(selectedNode.type)}
                                  size={20}
                                />
                              </span>
                            )}
                            <div className="min-w-0 space-y-0.5">
                              {selectedNode.path && selectedNode.path !== selectedNode.name && (
                                <div className="truncate text-xs text-muted-foreground">
                                  {selectedNode.path}
                                </div>
                              )}
                              <div className="flex flex-wrap items-center gap-2">
                                <CardTitle className="text-base">{selectedNode.name}</CardTitle>
                                {api.locationTypeLabel(selectedNode.type) !== '—' && (
                                  <Badge pill tone="neutral">
                                    {api.locationTypeLabel(selectedNode.type)}
                                  </Badge>
                                )}
                                <Status status={selectedNode.status} />
                                {selectedNode.code && (
                                  <code className="rounded bg-surface-recessed px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
                                    {selectedNode.code}
                                  </code>
                                )}
                              </div>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-2">
                            <Link
                              to={`/devices?location=${selectedNode.id}`}
                              className="button button--secondary button--standard inline-flex items-center gap-1.5 no-underline"
                            >
                              <Icon name="device" size={14} />
                              查看设备
                            </Link>
                            {canEdit && (
                              <Button
                                onClick={() => {
                                  setNotice('');
                                  setDeleting(null);
                                  setEditing(api.toLocationDraft(selectedNode));
                                }}
                              >
                                <Icon name="edit" size={14} />
                                编辑
                              </Button>
                            )}
                            {canEdit &&
                              !selectedNode.orphan &&
                              selectedDepth < api.maxLocationDepth - 1 && (
                                <Button
                                  kind="primary"
                                  onClick={() => {
                                    setNotice('');
                                    setDeleting(null);
                                    setEditing(api.newLocationDraft(selectedNode.id));
                                  }}
                                >
                                  <Icon name="plus" size={14} />
                                  新增子位置
                                </Button>
                              )}
                            {canDelete && (
                              <Button
                                kind="destructive"
                                onClick={() => {
                                  setNotice('');
                                  setEditing(null);
                                  setDeleting(selectedNode);
                                }}
                              >
                                删除
                              </Button>
                            )}
                          </div>
                        </CardHeader>
                        <CardContent className="space-y-4 pt-4">
                          <div className="grid grid-cols-1 divide-y divide-border-seam overflow-hidden rounded-lg border border-border-seam bg-surface-recessed/40 sm:grid-cols-3 sm:divide-x sm:divide-y-0">
                            <div className="px-4 py-2.5">
                              <div className="text-[11px] text-muted-foreground">直属下级位置</div>
                              <div className="mt-0.5 text-base font-semibold tabular-nums text-foreground">
                                {selectedNode.children?.length ?? selectedNode.childCount ?? 0}
                              </div>
                            </div>
                            <div className="px-4 py-2.5">
                              <div className="text-[11px] text-muted-foreground">关联设备</div>
                              <div className="mt-0.5 text-base font-semibold tabular-nums text-foreground">
                                {selectedNode.deviceCount} 台
                              </div>
                            </div>
                            <div className="px-4 py-2.5">
                              <div className="text-[11px] text-muted-foreground">关联资产</div>
                              <div className="mt-0.5 text-base font-semibold tabular-nums text-foreground">
                                {selectedNode.assetCount} 项
                              </div>
                            </div>
                          </div>

                          <DescriptionGrid
                            columns={2}
                            className="overflow-hidden rounded-lg border border-border-seam"
                          >
                            <DescriptionItem label="位置编码" value={selectedNode.code || '未填写'} />
                            <DescriptionItem
                              label="位置类型"
                              value={api.locationTypeLabel(selectedNode.type)}
                            />
                            <DescriptionItem
                              label="物理地址"
                              value={selectedNode.address || '未填写'}
                            />
                            <DescriptionItem
                              label="排序序号"
                              value={String(selectedNode.sort)}
                            />
                            <DescriptionItem
                              span={2}
                              label="备注说明"
                              value={selectedNode.remark || '—'}
                            />
                          </DescriptionGrid>
                        </CardContent>
                      </Card>

                      <Card>
                        <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0 border-b border-border-seam pb-3">
                          <CardTitle className="text-sm">
                            下级位置（{selectedNode.children?.length ?? 0}）
                          </CardTitle>
                          {canEdit &&
                            !selectedNode.orphan &&
                            selectedDepth < api.maxLocationDepth - 1 && (
                              <Button
                                kind="quiet"
                                onClick={() => {
                                  setNotice('');
                                  setDeleting(null);
                                  setEditing(api.newLocationDraft(selectedNode.id));
                                }}
                              >
                                <Icon name="plus" size={14} />
                                添加子位置
                              </Button>
                            )}
                        </CardHeader>
                        <CardContent className="pt-3">
                          {selectedNode.children && selectedNode.children.length > 0 ? (
                            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                              {selectedNode.children.map((child) => (
                                <button
                                  key={child.id}
                                  type="button"
                                  onClick={() => {
                                    setCollapsed((prev) => {
                                      const next = new Set(prev);
                                      next.delete(selectedNode.id);
                                      return next;
                                    });
                                    setSelectedId(child.id);
                                  }}
                                  className="flex cursor-pointer items-start justify-between gap-3 rounded-lg border border-border-seam bg-card p-3 text-left transition-colors hover:border-border hover:bg-state-hover"
                                >
                                  <div className="min-w-0 space-y-1">
                                    <div className="flex items-center gap-1.5">
                                      <CatalogIcon
                                        name={child.icon}
                                        fallback={defaultLocationIcon(child.type)}
                                        size={13}
                                        className="shrink-0 text-muted-foreground"
                                      />
                                      <span className="truncate text-sm font-medium text-foreground">
                                        {child.name}
                                      </span>
                                    </div>
                                    <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                                      {api.locationTypeLabel(child.type) !== '—' && (
                                        <span>{api.locationTypeLabel(child.type)}</span>
                                      )}
                                      {child.code && <code className="font-mono">{child.code}</code>}
                                      <span>
                                        {child.deviceCount} 台设备 · {child.assetCount} 项资产
                                      </span>
                                    </div>
                                  </div>
                                  <StatusDot
                                    online={child.status === 1}
                                    tone={child.status === 1 ? 'success' : 'warning'}
                                    className="mt-1 size-2 shrink-0"
                                  />
                                </button>
                              ))}
                            </div>
                          ) : (
                            <div className="py-6 text-center text-xs text-muted-foreground">
                              当前节点暂无下级位置。
                            </div>
                          )}
                        </CardContent>
                      </Card>
                    </>
                  ) : (
                    <Card className="p-8">
                      <Empty
                        title="请选择左侧位置节点"
                        text="选择任意园区、楼宇或机房节点即可查看详情、下级结构及关联设备。"
                      />
                    </Card>
                  )}
                </div>
              </div>
            )
          ) : (
            <DataTable
              data={filteredTree}
              columns={columns}
              getRowId={(item) => String(item.id)}
              getSubRows={(item) =>
                item.children && item.children.length > 0 ? item.children : undefined
              }
              defaultExpanded
              ariaLabel="位置层级列表"
              storageKey="ops-locations-table"
              enableColumnResizing
              exportFileName="auroraops-locations"
              minWidthClassName="min-w-[820px]"
              loading={records.isPending}
              loadingLabel="正在加载位置目录"
              refreshing={records.isFetching}
              onRefresh={() => void records.refetch()}
              error={
                records.error ? (
                  <Failed error={records.error} retry={() => void records.refetch()} />
                ) : undefined
              }
              empty={{
                title: hasFilter ? '没有匹配的位置' : '暂无位置',
                description: hasFilter
                  ? '请调整关键词或筛选条件后重试。'
                  : '可先新建园区、楼宇或机房作为顶级位置，再逐级维护下级节点。',
                filtered: hasFilter,
                action: hasFilter ? (
                  <Button
                    kind="quiet"
                    onClick={() => setFilter({ keyword: '', type: '', status: '' })}
                  >
                    清除筛选
                  </Button>
                ) : undefined,
              }}
              toolbar={
                <FilterBar aria-label="筛选位置" onSubmit={(e) => e.preventDefault()}>
                  <SearchField
                    value={filter.keyword}
                    onChange={(keyword) => setFilter((prev) => ({ ...prev, keyword }))}
                    onClear={() => setFilter((prev) => ({ ...prev, keyword: '' }))}
                    placeholder="搜索位置名称、编码或地址…"
                    ariaLabel="搜索位置名称、编码或地址"
                  />
                  <FilterDropdown
                    label="位置类型"
                    value={filter.type}
                    options={typeFilterOptions}
                    onSelect={(value) =>
                      setFilter((prev) => ({
                        ...prev,
                        type: value as api.LocationFilterState['type'],
                      }))
                    }
                  />
                  <FilterDropdown
                    label="位置状态"
                    value={filter.status}
                    options={statusFilterOptions}
                    onSelect={(value) => {
                      if (value === '' || value === '1' || value === '2') {
                        setFilter((prev) => ({ ...prev, status: value }));
                      }
                    }}
                  />
                  {hasFilter && (
                    <Button
                      kind="quiet"
                      onClick={() => setFilter({ keyword: '', type: '', status: '' })}
                    >
                      清除筛选
                    </Button>
                  )}
                </FilterBar>
              }
            />
          )}
        </div>
      )}
    </Panel>
  );
}

export function LocationEditor({
  value,
  tree,
  token,
  cancel,
  done,
}: {
  value: api.LocationDraft;
  tree: api.LocationNode[];
  token: string;
  cancel(): void;
  done(): void;
}) {
  const formId = useId();
  const [draft, setDraft] = useState<api.LocationDraft>(value);
  const [validation, setValidation] = useState('');
  const parentOptions = useMemo(
    () => api.parentOptionsForLocation(tree, value.id),
    [tree, value.id],
  );
  const hasCurrentParent =
    draft.pid === 0 || parentOptions.some((option) => option.id === draft.pid);

  const action = useMutation({
    mutationFn: () =>
      api.saveLocation(token, {
        ...draft,
        name: draft.name.trim(),
        code: draft.code.trim(),
        address: draft.address.trim(),
        remark: draft.remark.trim(),
      }),
    onSuccess: done,
  });
  useExpired(action.error);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (action.isPending) return;
    const message = api.validateLocationDraft(draft, tree);
    if (message) {
      setValidation(message);
      return;
    }
    setValidation('');
    action.mutate();
  }

  return (
    <AdminDialog
      title={value.id ? '编辑位置' : value.pid ? '新增子位置' : '新建位置'}
      caption="位置层级独立于组织部门，不允许选择自身或下级作为上级位置。"
      onClose={cancel}
      pending={action.isPending}
      dirty={areDraftsDifferent(value, draft)}
    >
      <form className="admin-editor" onSubmit={submit}>
        {validation && (
          <AlertBanner tone="destructive" icon={<Icon name="alert" size={14} />}>
            {validation}
          </AlertBanner>
        )}
        {action.error && <Failed error={action.error} />}
        <fieldset className="ao-form-grid" disabled={action.isPending}>
          <FormField label="位置名称" htmlFor={`${formId}-name`} required>
            <div className="flex items-center gap-2">
              <IconPicker
                variant="tile"
                defaultCategory="place"
                ariaLabel="选择位置图标"
                value={draft.icon}
                fallbackIcon={defaultLocationIcon(draft.type)}
                disabled={action.isPending}
                onChange={(icon) => setDraft({ ...draft, icon })}
              />
              <Input
                id={`${formId}-name`}
                required
                maxLength={64}
                value={draft.name}
                onChange={(e) => {
                  setValidation('');
                  setDraft({ ...draft, name: e.target.value });
                }}
                placeholder="例如：华东数据中心 / A 栋 / 3F 机房"
              />
            </div>
          </FormField>
          <SingleSelect
            id={`${formId}-pid`}
            label="上级位置"
            value={String(draft.pid)}
            disabled={action.isPending}
            options={[
              { value: '0', label: '顶级位置（无上级）' },
              ...(!hasCurrentParent && draft.pid > 0
                ? [{ value: String(draft.pid), label: `当前上级（#${draft.pid}）` }]
                : []),
              ...parentOptions.map((opt) => ({
                value: String(opt.id),
                label: opt.label,
              })),
            ]}
            onValueChange={(next) => {
              setValidation('');
              setDraft({ ...draft, pid: Number(next) });
            }}
          />
          <SingleSelect
            id={`${formId}-type`}
            label="位置类型"
            value={draft.type}
            disabled={action.isPending}
            options={api.locationTypeOptions.map((opt) => ({
              value: opt.value,
              label: opt.label,
            }))}
            onValueChange={(next) =>
              setDraft({ ...draft, type: api.normalizeLocationType(next) })
            }
          />
          <FormField label="位置编码" htmlFor={`${formId}-code`}>
            <Input
              id={`${formId}-code`}
              className="font-mono"
              maxLength={64}
              value={draft.code}
              onChange={(e) => setDraft({ ...draft, code: e.target.value })}
              placeholder="例如：DC-EAST-A3"
            />
          </FormField>
          <FormField label="物理地址" htmlFor={`${formId}-address`} className="ao-form-full-row">
            <Input
              id={`${formId}-address`}
              maxLength={255}
              value={draft.address}
              onChange={(e) => setDraft({ ...draft, address: e.target.value })}
              placeholder="楼宇地址、楼层或机柜排位"
            />
          </FormField>
          <FormField label="排序" htmlFor={`${formId}-sort`} required>
            <Input
              id={`${formId}-sort`}
              className="tabular-nums"
              type="number"
              min={0}
              max={999999}
              required
              value={draft.sort}
              onChange={(e) => setDraft({ ...draft, sort: Number(e.target.value) })}
            />
          </FormField>
          <StateField
            value={draft.status}
            onChange={(status) => setDraft({ ...draft, status })}
            disabled={action.isPending}
          />
          <FormField label="备注" htmlFor={`${formId}-remark`} className="ao-form-full-row">
            <Textarea
              id={`${formId}-remark`}
              rows={2}
              maxLength={255}
              value={draft.remark}
              onChange={(e) => setDraft({ ...draft, remark: e.target.value })}
              placeholder="补充机房、楼层或机柜说明（选填）"
            />
          </FormField>
        </fieldset>
        <FormActions saving={action.isPending} cancel={cancel} text="保存位置" />
      </form>
    </AdminDialog>
  );
}

export function LocationDeleteDialog({
  location,
  token,
  cancel,
  done,
}: {
  location: api.LocationNode;
  token: string;
  cancel(): void;
  done(): void;
}) {
  const blockers = api.locationDeleteBlockers(location);
  const blocked = blockers.length > 0;
  const action = useMutation({
    mutationFn: () => api.deleteLocation(token, location.id),
    onSuccess: done,
  });
  useExpired(action.error);

  return (
    <AdminDialog
      title={`删除位置：${location.name}`}
      caption={location.path ? `路径：${location.path}` : undefined}
      onClose={cancel}
      pending={action.isPending}
    >
      <section className="admin-editor" aria-label="确认删除位置">
        {blocked ? (
          <AlertBanner tone="warning" title="当前位置暂不能删除">
            存在 {blockers.join('、')}，请先移动或解除关联后再执行删除。
          </AlertBanner>
        ) : (
          <p className="text-sm text-muted-foreground">
            此操作无法撤回。若该位置包含下级位置或仍被设备/资产引用，服务端会拒绝删除。
          </p>
        )}
        {action.error && <Failed error={action.error} />}
        <div className="admin-actions ao-dialog-footer">
          <Button data-dialog-focus onClick={cancel} disabled={action.isPending}>
            取消
          </Button>
          <Button
            kind="destructive"
            onClick={() => action.mutate()}
            disabled={action.isPending || blocked}
          >
            {action.isPending ? '正在删除…' : '确认删除'}
          </Button>
        </div>
      </section>
    </AdminDialog>
  );
}
