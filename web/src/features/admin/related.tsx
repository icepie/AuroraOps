import { DeviceDepartmentFilter, useDeviceDepartments } from '../devices/DeviceDepartment';
import { useEffect, useId, useMemo, useState } from 'react';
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
  cn,
} from '../../components/ui';
import {
  ConfirmDialog,
  DataTable,
  FilterBar,
  FilterDropdown,
  FormField,
  SearchField,
  SingleSelect,
  type DataTableColumn,
} from '../../components/patterns';
import { StatusDot } from '../devices/monitor-primitives';
import { getLocationOptions } from '../../api/operations';
import { useAccess } from '../../state/access';
import { useSession } from '../../state/session';
import { deviceId } from '../devices/device-model';
import { flattenLocationChoices } from '../locations/data';
import { AssetScopeTree } from '../inventory/AssetScopeTree';
import { HardwareObservedChangesSection } from '../inventory/ObservedInventoryPanel';
import { AdminDialog, areDraftsDifferent, FormActions } from './AdminDialog';
import * as api from './data';
import { Failed, Panel, StateField, Status, Unavailable, useExpired } from './index';

const newDept: api.DeptRecord = { id: 0, pid: 0, name: '', code: '', type: '', leader: '', phone: '', email: '', level: 1, tree: '', sort: 10, status: 1 };
const newPost: api.PostRecord = { id: 0, name: '', code: '', remark: '', sort: 10, status: 1 };

type DeptDisplayRow = { row: api.DeptRecord; depth: number; orphan: boolean };

interface DeptTreeNode {
  dept: api.DeptRecord;
  depth: number;
  orphan: boolean;
  path: string;
  children: DeptTreeNode[];
}

function buildDeptTree(records: api.DeptRecord[]): DeptTreeNode[] {
  const byParent = new Map<number, api.DeptRecord[]>();
  const seen = new Set<number>();
  for (const row of records) {
    byParent.set(row.pid, [...(byParent.get(row.pid) ?? []), row]);
  }
  const makeNode = (dept: api.DeptRecord, depth: number, orphan: boolean, parentPath: string): DeptTreeNode | null => {
    if (seen.has(dept.id)) return null;
    seen.add(dept.id);
    const path = parentPath ? `${parentPath} / ${dept.name}` : dept.name;
    const children = (byParent.get(dept.id) ?? [])
      .map((child) => makeNode(child, depth + 1, orphan, path))
      .filter((item): item is DeptTreeNode => item !== null);
    return { dept, depth, orphan, path, children };
  };
  const roots: DeptTreeNode[] = [];
  for (const root of byParent.get(0) ?? []) {
    const node = makeNode(root, 0, false, '');
    if (node) roots.push(node);
  }
  for (const row of records) {
    if (!seen.has(row.id)) {
      const node = makeNode(row, 0, true, '');
      if (node) roots.push(node);
    }
  }
  return roots;
}

function filterDeptTree(nodes: DeptTreeNode[], keyword: string): DeptTreeNode[] {
  const q = keyword.trim().toLocaleLowerCase();
  if (!q) return nodes;
  const walk = (list: DeptTreeNode[]): DeptTreeNode[] =>
    list.flatMap((node) => {
      const matchedChildren = walk(node.children);
      const selfHit =
        node.dept.name.toLocaleLowerCase().includes(q) ||
        (node.dept.code || '').toLocaleLowerCase().includes(q) ||
        (node.dept.leader || '').toLocaleLowerCase().includes(q) ||
        (node.dept.phone || '').toLocaleLowerCase().includes(q);
      if (selfHit || matchedChildren.length > 0) {
        return [{ ...node, children: matchedChildren }];
      }
      return [];
    });
  return walk(nodes);
}

function collectDeptBranchIds(nodes: DeptTreeNode[]): number[] {
  const ids: number[] = [];
  const walk = (list: DeptTreeNode[]) => {
    for (const node of list) {
      if (node.children.length > 0) {
        ids.push(node.dept.id);
        walk(node.children);
      }
    }
  };
  walk(nodes);
  return ids;
}

function findDeptNode(nodes: DeptTreeNode[], id: number): DeptTreeNode | null {
  for (const node of nodes) {
    if (node.dept.id === id) return node;
    const hit = findDeptNode(node.children, id);
    if (hit) return hit;
  }
  return null;
}

export function DeptAdminPage() {
  const { session } = useSession();
  const { can } = useAccess();
  const allowed = can('/dept/list');
  const edit = allowed && can('/dept/edit', 'POST');
  const canDelete = allowed && can('/dept/delete', 'POST');
  const [viewMode, setViewMode] = useState<'tree' | 'table'>('tree');
  const [keyword, setKeyword] = useState('');
  const [selectedId, setSelectedId] = useState<number>(0);
  const [collapsed, setCollapsed] = useState<Set<number>>(() => new Set());
  const [editing, setEditing] = useState<api.DeptRecord | null>(null);
  const [deleting, setDeleting] = useState<DeptTreeNode | null>(null);
  const [notice, setNotice] = useState('');
  const query = useQueryClient();
  const token = session?.token;
  const records = useQuery({
    queryKey: ['admin-depts', session?.id],
    enabled: Boolean(token && allowed),
    queryFn: ({ signal }) => api.deptRecords({ token: token!, signal }),
  });
  useExpired(records.error);

  const rawList = records.data?.list ?? [];
  const rows = useMemo(() => api.departmentRows(rawList), [rawList]);
  const tree = useMemo(() => buildDeptTree(rawList), [rawList]);
  const filteredTree = useMemo(() => filterDeptTree(tree, keyword), [tree, keyword]);
  const hasFilter = Boolean(keyword.trim());

  const selectedNode = useMemo(() => {
    if (selectedId > 0) {
      const hit = findDeptNode(filteredTree, selectedId);
      if (hit) return hit;
    }
    return filteredTree[0] ?? null;
  }, [filteredTree, selectedId]);

  useEffect(() => {
    if (selectedNode && selectedNode.dept.id !== selectedId) {
      setSelectedId(selectedNode.dept.id);
    }
  }, [selectedNode, selectedId]);

  const deleteMutation = useMutation({
    mutationFn: (id: number) => api.deleteDept(token!, id),
    onSuccess: () => {
      setDeleting(null);
      setNotice('部门已删除。');
      void query.invalidateQueries({ queryKey: ['admin-account-departments'] });
      void query.invalidateQueries({ queryKey: ['device-department-options'] });
      void records.refetch();
    },
    onError: () => {
      setDeleting(null);
    },
  });
  useExpired(deleteMutation.error);

  function toggleNode(id: number) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const columns = useMemo<DataTableColumn<DeptDisplayRow>[]>(() => {
    const base: DataTableColumn<DeptDisplayRow>[] = [
      {
        id: 'name',
        accessorFn: (item) => item.row.name,
        header: '部门名称',
        enableHiding: false,
        enableSorting: false,
        meta: { label: '部门名称', cellClassName: 'font-medium text-foreground' },
        cell: ({ row }) => {
          const { row: dept, depth, orphan } = row.original;
          return (
            <span style={{ paddingInlineStart: Math.min(depth, 10) * 16 }}>
              {depth > 0 && <span className="mr-1.5 text-subtle-foreground">└</span>}
              {dept.name}
              {orphan && <span className="ml-1 text-warning-text">（上级异常）</span>}
            </span>
          );
        },
      },
      {
        id: 'code',
        accessorFn: (item) => item.row.code || '',
        header: '编码',
        meta: { label: '编码', mono: true },
        cell: ({ row }) => row.original.row.code || '—',
      },
      {
        id: 'leader',
        accessorFn: (item) => item.row.leader || '',
        header: '负责人',
        meta: { label: '负责人' },
        cell: ({ row }) => row.original.row.leader || '—',
      },
      {
        id: 'phone',
        accessorFn: (item) => item.row.phone || '',
        header: '联系电话',
        meta: { label: '联系电话', tabular: true },
        cell: ({ row }) => row.original.row.phone || '—',
      },
      {
        id: 'status',
        accessorFn: (item) => item.row.status,
        header: '状态',
        meta: { label: '状态', exportValue: (item) => (item.row.status === 1 ? '启用' : '停用') },
        cell: ({ row }) => <Status status={row.original.row.status} />,
      },
    ];
    if (edit || canDelete) {
      base.push({
        id: 'actions',
        header: '操作',
        enableSorting: false,
        enableHiding: false,
        meta: { label: '操作', align: 'right', pin: 'right', excludeFromExport: true },
        cell: ({ row }) => {
          const { row: dept, depth, orphan } = row.original;
          return (
            <div className="admin-actions justify-end">
              {edit && <Button onClick={() => { setNotice(''); setEditing(dept); }}>编辑</Button>}
              {edit && !orphan && dept.status === 1 && depth < 10 && (
                <Button onClick={() => {
                  setNotice('');
                  setEditing({ ...newDept, pid: dept.id, tree: `${dept.tree}tr_${dept.id} `, level: dept.level + 1 });
                }}>新增子部门</Button>
              )}
              {canDelete && (
                <Button
                  kind="destructive"
                  onClick={() => {
                    const node = findDeptNode(tree, dept.id);
                    if (node) setDeleting(node);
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
  }, [edit, canDelete, tree]);

  function renderDeptTree(nodes: DeptTreeNode[]) {
    return nodes.map((node) => {
      const { dept, depth, orphan, children } = node;
      const hasChildren = children.length > 0;
      const expanded = hasFilter || !collapsed.has(dept.id);
      const isSelected = selectedNode?.dept.id === dept.id;

      return (
        <div key={dept.id} className="select-none">
          <div
            className={cn(
              'group flex items-center gap-1 rounded-md px-2 py-1.5 text-xs transition-colors',
              isSelected
                ? 'bg-state-active font-medium text-foreground'
                : 'text-muted-foreground hover:bg-state-hover hover:text-foreground',
            )}
            style={{ paddingLeft: `${8 + Math.min(depth, 7) * 16}px` }}
          >
            {hasChildren ? (
              <button
                type="button"
                aria-label={`${expanded ? '折叠' : '展开'} ${dept.name}`}
                aria-expanded={expanded}
                onClick={(e) => {
                  e.stopPropagation();
                  toggleNode(dept.id);
                }}
                className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-background/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                <Icon name={expanded ? 'down' : 'next'} size={12} />
              </button>
            ) : (
              <span className="inline-block size-5 shrink-0" aria-hidden="true" />
            )}
            <button
              type="button"
              onClick={() => setSelectedId(dept.id)}
              aria-current={isSelected ? 'true' : undefined}
              className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left focus-visible:outline-none"
            >
              <Icon name="folder" size={14} className="shrink-0 opacity-75" />
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5">
                  <span className="truncate text-foreground">{dept.name}</span>
                  {orphan && (
                    <Badge pill tone="warning">
                      上级异常
                    </Badge>
                  )}
                </span>
                {(dept.code || dept.leader) && (
                  <span className="mt-0.5 flex items-center gap-1.5 truncate text-[11px] font-normal text-subtle-foreground">
                    {dept.code && <code className="font-mono">{dept.code}</code>}
                    {dept.code && dept.leader && <span>·</span>}
                    {dept.leader && <span>{dept.leader}</span>}
                  </span>
                )}
              </span>
              {hasChildren && (
                <span className="shrink-0 rounded bg-surface-recessed px-1.5 py-0.5 text-[10px] tabular-nums text-muted-foreground">
                  {children.length}
                </span>
              )}
              <StatusDot
                online={dept.status === 1}
                tone={dept.status === 1 ? 'success' : 'warning'}
                className="size-1.5 shrink-0"
              />
            </button>
            {edit && !orphan && dept.status === 1 && depth < 10 && (
              <button
                type="button"
                title={`在「${dept.name}」下新增子部门`}
                aria-label={`在 ${dept.name} 下新增子部门`}
                onClick={(e) => {
                  e.stopPropagation();
                  setNotice('');
                  setEditing({
                    ...newDept,
                    pid: dept.id,
                    tree: `${dept.tree}tr_${dept.id} `,
                    level: dept.level + 1,
                  });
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
              {renderDeptTree(children)}
            </div>
          )}
        </div>
      );
    });
  }

  return (
    <Panel
      title="部门管理"
      subtitle={`维护组织部门架构、编码与负责人信息。${rawList.length > 0 ? `共 ${rawList.length} 个部门。` : ''}`}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl<'tree' | 'table'>
            value={viewMode}
            onChange={setViewMode}
            ariaLabel="部门管理视图切换"
            options={[
              { value: 'tree', label: '架构视图' },
              { value: 'table', label: '表格视图' },
            ]}
          />
          {edit && (
            <Button kind="primary" onClick={() => { setNotice(''); setEditing(newDept); }}>
              <Icon name="plus" size={14} />
              新建根部门
            </Button>
          )}
        </div>
      }
    >
      {!allowed ? (
        <Unavailable />
      ) : (
        <div className="space-y-4">
          {notice && <AlertBanner tone="success" icon={<Icon name="check" size={14} />}>{notice}</AlertBanner>}
          {deleteMutation.error && <Failed error={deleteMutation.error} />}
          {editing && edit && token && (
            <DeptEditor
              key={editing.id + ':' + editing.pid}
              value={editing}
              allDepts={rawList}
              token={token}
              cancel={() => setEditing(null)}
              done={() => {
                setEditing(null);
                setNotice('部门已保存。');
                void query.invalidateQueries({ queryKey: ['admin-account-departments'] });
                void query.invalidateQueries({ queryKey: ['device-department-options'] });
                void records.refetch();
              }}
            />
          )}
          <ConfirmDialog
            open={Boolean(deleting)}
            title={deleting ? `删除部门：${deleting.dept.name}` : '删除部门'}
            description={
              deleting && deleting.children.length > 0
                ? `该部门下仍有 ${deleting.children.length} 个直属子部门，删除前请先移除或调整子部门。`
                : '此操作无法撤回，确认删除该部门吗？'
            }
            confirmText="确认删除"
            destructive
            pending={deleteMutation.isPending}
            onCancel={() => setDeleting(null)}
            onConfirm={() => {
              if (deleting) deleteMutation.mutate(deleting.dept.id);
            }}
          />

          {viewMode === 'tree' ? (
            records.error ? (
              <Failed error={records.error} retry={() => void records.refetch()} />
            ) : records.isPending ? (
              <Card className="p-4">
                <PendingRows label="正在加载部门架构" />
              </Card>
            ) : (
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-[340px_minmax(0,1fr)]">
                <Card className="flex flex-col overflow-hidden bg-sidebar">
                  <div className="space-y-2.5 border-b border-border-seam p-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-foreground">组织部门树</span>
                      <div className="flex items-center gap-1">
                        <Button kind="quiet" onClick={() => setCollapsed(new Set())}>
                          <Icon name="arrowDown" size={13} />
                          全部展开
                        </Button>
                        <Button kind="quiet" onClick={() => setCollapsed(new Set(collectDeptBranchIds(filteredTree)))}>
                          <Icon name="arrowUp" size={13} />
                          全部折叠
                        </Button>
                      </div>
                    </div>
                    <SearchField
                      value={keyword}
                      onChange={setKeyword}
                      onClear={() => setKeyword('')}
                      placeholder="搜索部门名称、编码或负责人…"
                      ariaLabel="搜索部门名称、编码或负责人"
                      className="w-full"
                    />
                  </div>
                  <div
                    className="max-h-[620px] min-h-[320px] flex-1 overflow-y-auto p-2"
                    role="tree"
                    aria-label="组织部门树"
                  >
                    {filteredTree.length === 0 ? (
                      <Empty
                        title={hasFilter ? '没有匹配的部门' : '暂无部门'}
                        text={
                          hasFilter
                            ? '请调整关键词后重试。'
                            : '点击右上角「新建根部门」开始建立组织架构。'
                        }
                      />
                    ) : (
                      renderDeptTree(filteredTree)
                    )}
                  </div>
                </Card>

                <div className="min-w-0 space-y-4">
                  {selectedNode ? (
                    <>
                      <Card>
                        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0 border-b border-border-seam pb-3">
                          <div className="min-w-0 space-y-1">
                            <div className="truncate text-xs text-muted-foreground">
                              {selectedNode.path}
                            </div>
                            <div className="flex flex-wrap items-center gap-2">
                              <CardTitle className="text-base">{selectedNode.dept.name}</CardTitle>
                              <Status status={selectedNode.dept.status} />
                              {selectedNode.dept.code && (
                                <code className="rounded bg-surface-recessed px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
                                  {selectedNode.dept.code}
                                </code>
                              )}
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-2">
                            <Link
                              to={`/devices?department=${selectedNode.dept.id}`}
                              className="button button--secondary button--standard inline-flex items-center gap-1.5 no-underline"
                            >
                              <Icon name="device" size={14} />
                              查看设备
                            </Link>
                            {edit && (
                              <Button onClick={() => { setNotice(''); setEditing(selectedNode.dept); }}>
                                <Icon name="edit" size={14} />
                                编辑
                              </Button>
                            )}
                            {edit && !selectedNode.orphan && selectedNode.dept.status === 1 && selectedNode.depth < 10 && (
                              <Button
                                kind="primary"
                                onClick={() => {
                                  setNotice('');
                                  setEditing({
                                    ...newDept,
                                    pid: selectedNode.dept.id,
                                    tree: `${selectedNode.dept.tree}tr_${selectedNode.dept.id} `,
                                    level: selectedNode.dept.level + 1,
                                  });
                                }}
                              >
                                <Icon name="plus" size={14} />
                                新增子部门
                              </Button>
                            )}
                            {canDelete && (
                              <Button
                                kind="destructive"
                                disabled={selectedNode.children.length > 0}
                                onClick={() => { setNotice(''); setDeleting(selectedNode); }}
                              >
                                删除
                              </Button>
                            )}
                          </div>
                        </CardHeader>
                        <CardContent className="space-y-4 pt-4">
                          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                            <div className="rounded-lg border border-border-seam bg-surface-recessed/50 px-3.5 py-2.5">
                              <div className="text-xs text-muted-foreground">直属子部门</div>
                              <div className="mt-1 text-lg font-semibold tabular-nums text-foreground">
                                {selectedNode.children.length}
                              </div>
                            </div>
                            <div className="rounded-lg border border-border-seam bg-surface-recessed/50 px-3.5 py-2.5">
                              <div className="text-xs text-muted-foreground">负责人</div>
                              <div className="mt-1 truncate text-base font-semibold text-foreground">
                                {selectedNode.dept.leader || '未指定'}
                              </div>
                            </div>
                            <div className="rounded-lg border border-border-seam bg-surface-recessed/50 px-3.5 py-2.5">
                              <div className="text-xs text-muted-foreground">层级深度</div>
                              <div className="mt-1 text-lg font-semibold tabular-nums text-foreground">
                                第 {selectedNode.depth + 1} 级
                              </div>
                            </div>
                          </div>

                          <DescriptionGrid columns={2}>
                            <DescriptionItem label="部门编码" value={selectedNode.dept.code || '未填写'} />
                            <DescriptionItem label="联系电话" value={selectedNode.dept.phone || '未填写'} />
                            <DescriptionItem label="联系邮箱" value={selectedNode.dept.email || '未填写'} />
                            <DescriptionItem label="排序序号" value={String(selectedNode.dept.sort)} />
                          </DescriptionGrid>
                        </CardContent>
                      </Card>

                      <Card>
                        <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0 border-b border-border-seam pb-3">
                          <CardTitle className="text-sm">
                            下级部门（{selectedNode.children.length}）
                          </CardTitle>
                          {edit && !selectedNode.orphan && selectedNode.dept.status === 1 && selectedNode.depth < 10 && (
                            <Button
                              kind="quiet"
                              onClick={() => {
                                setNotice('');
                                setEditing({
                                  ...newDept,
                                  pid: selectedNode.dept.id,
                                  tree: `${selectedNode.dept.tree}tr_${selectedNode.dept.id} `,
                                  level: selectedNode.dept.level + 1,
                                });
                              }}
                            >
                              <Icon name="plus" size={14} />
                              添加子部门
                            </Button>
                          )}
                        </CardHeader>
                        <CardContent className="pt-3">
                          {selectedNode.children.length > 0 ? (
                            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                              {selectedNode.children.map((child) => (
                                <button
                                  key={child.dept.id}
                                  type="button"
                                  onClick={() => {
                                    setCollapsed((prev) => {
                                      const next = new Set(prev);
                                      next.delete(selectedNode.dept.id);
                                      return next;
                                    });
                                    setSelectedId(child.dept.id);
                                  }}
                                  className="flex cursor-pointer items-start justify-between gap-3 rounded-lg border border-border-seam bg-card p-3 text-left transition-colors hover:border-border hover:bg-state-hover"
                                >
                                  <div className="min-w-0 space-y-1">
                                    <div className="flex items-center gap-1.5">
                                      <Icon name="folder" size={13} className="shrink-0 text-muted-foreground" />
                                      <span className="truncate text-sm font-medium text-foreground">
                                        {child.dept.name}
                                      </span>
                                    </div>
                                    <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                                      {child.dept.code && <code className="font-mono">{child.dept.code}</code>}
                                      {child.dept.leader && <span>负责人：{child.dept.leader}</span>}
                                      {child.children.length > 0 && <span>{child.children.length} 个下级</span>}
                                    </div>
                                  </div>
                                  <StatusDot
                                    online={child.dept.status === 1}
                                    tone={child.dept.status === 1 ? 'success' : 'warning'}
                                    className="mt-1 size-2 shrink-0"
                                  />
                                </button>
                              ))}
                            </div>
                          ) : (
                            <div className="py-6 text-center text-xs text-muted-foreground">
                              当前部门暂无直属子部门。
                            </div>
                          )}
                        </CardContent>
                      </Card>
                    </>
                  ) : (
                    <Card className="p-8">
                      <Empty
                        title="请选择左侧部门节点"
                        text="选择任意部门节点即可查看部门详情、负责人与下级架构。"
                      />
                    </Card>
                  )}
                </div>
              </div>
            )
          ) : (
            <DataTable
              data={rows}
              columns={columns}
              getRowId={(item) => String(item.row.id)}
              ariaLabel="部门列表"
              storageKey="admin-depts-table"
              searchable
              searchPlaceholder="搜索部门名称、编码或负责人…"
              exportFileName="auroraops-departments"
              loading={records.isPending}
              refreshing={records.isFetching}
              onRefresh={() => void records.refetch()}
              error={records.error ? <Failed error={records.error} retry={() => void records.refetch()} /> : undefined}
              empty={{ title: '暂无部门' }}
            />
          )}
        </div>
      )}
    </Panel>
  );
}

export function DeptEditor({
  value,
  allDepts = [],
  token,
  cancel,
  done,
}: {
  value: api.DeptRecord;
  allDepts?: api.DeptRecord[];
  token: string;
  cancel(): void;
  done(): void;
}) {
  const formId = useId();
  const [draft, setDraft] = useState(value);
  const [validation, setValidation] = useState('');
  const action = useMutation({ mutationFn: () => api.saveDept(token, { ...draft, name: draft.name.trim(), code: draft.code.trim() }), onSuccess: done });
  useExpired(action.error);

  const parentOptions = useMemo(() => {
    const excluded = new Set<number>();
    if (value.id > 0) {
      excluded.add(value.id);
      // Exclude descendants to prevent cycle selection.
      let added = true;
      while (added) {
        added = false;
        for (const d of allDepts) {
          if (!excluded.has(d.id) && excluded.has(d.pid)) {
            excluded.add(d.id);
            added = true;
          }
        }
      }
    }
    const ordered = api.departmentRows(allDepts).filter(({ row }) => !excluded.has(row.id));
    return [
      { value: 0, label: '作为根部门（无上级）' },
      ...ordered.map(({ row, depth }) => ({
        value: row.id,
        label: `${'　'.repeat(depth)}${row.name}`,
      })),
    ];
  }, [allDepts, value.id]);

  return (
    <AdminDialog title={draft.id ? '编辑部门' : draft.pid ? '新增子部门' : '新建根部门'} onClose={cancel} pending={action.isPending} dirty={areDraftsDifferent(value, draft)}>
      <form className="admin-editor" onSubmit={(event) => {
        event.preventDefault();
        if (action.isPending) return;
        if (!draft.name.trim()) return setValidation('部门名称不能只有空格。');
        setValidation('');
        action.mutate();
      }}>
        {validation && (
          <AlertBanner tone="destructive" icon={<Icon name="alert" size={14} />}>
            {validation}
          </AlertBanner>
        )}
        {action.error && <Failed error={action.error} />}
        <fieldset className="ao-form-grid" disabled={action.isPending}>
          {allDepts.length > 0 && (
            <SingleSelect
              id={`${formId}-pid`}
              label="上级部门"
              value={draft.pid}
              options={parentOptions}
              onValueChange={(pid) => setDraft({ ...draft, pid })}
            />
          )}
          <FormField label="部门名称" htmlFor={`${formId}-name`} required>
            <Input
              id={`${formId}-name`}
              required
              maxLength={64}
              placeholder="例如：基础架构部"
              value={draft.name}
              onChange={(e) => {
                setValidation('');
                setDraft({ ...draft, name: e.target.value });
              }}
            />
          </FormField>
          <FormField label="部门编码" htmlFor={`${formId}-code`}>
            <Input
              id={`${formId}-code`}
              className="font-mono"
              maxLength={64}
              placeholder="例如：INFRA"
              value={draft.code}
              onChange={(e) => setDraft({ ...draft, code: e.target.value })}
            />
          </FormField>
          <FormField label="负责人" htmlFor={`${formId}-leader`}>
            <Input
              id={`${formId}-leader`}
              maxLength={64}
              placeholder="部门负责人姓名"
              value={draft.leader}
              onChange={(e) => setDraft({ ...draft, leader: e.target.value })}
            />
          </FormField>
          <FormField label="联系电话" htmlFor={`${formId}-phone`}>
            <Input
              id={`${formId}-phone`}
              type="tel"
              maxLength={32}
              placeholder="联系电话"
              value={draft.phone}
              onChange={(e) => setDraft({ ...draft, phone: e.target.value })}
            />
          </FormField>
          <FormField label="联系邮箱" htmlFor={`${formId}-email`}>
            <Input
              id={`${formId}-email`}
              type="email"
              maxLength={128}
              placeholder="dept@example.com"
              value={draft.email}
              onChange={(e) => setDraft({ ...draft, email: e.target.value })}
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
          <StateField value={draft.status} onChange={(status) => setDraft({ ...draft, status })} disabled={action.isPending} />
        </fieldset>
        <FormActions saving={action.isPending} cancel={cancel} text="保存部门" />
      </form>
    </AdminDialog>
  );
}

export function PostAdminPage() {
  const { session } = useSession();
  const { can } = useAccess();
  const allowed = can('/post/list');
  const edit = allowed && can('/post/edit', 'POST');
  const remove = allowed && can('/post/delete', 'POST');
  const [editing, setEditing] = useState<api.PostRecord | null>(null);
  const [deleting, setDeleting] = useState<api.PostRecord | null>(null);
  const [page, setPage] = useState(1);
  const [saved, setSaved] = useState(false);
  const token = session?.token;
  const records = useQuery({
    queryKey: ['admin-posts', session?.id, page],
    enabled: Boolean(token && allowed),
    queryFn: ({ signal }) => api.postRecords({ token: token!, signal }, page),
  });
  useExpired(records.error);
  const deleteMut = useMutation({
    mutationFn: (id: number) => api.deletePost(token!, id),
    onSuccess: () => {
      setDeleting(null);
      appToast.success('岗位已删除');
      void records.refetch();
    },
    onError: (err) => {
      appToast.error(api.message(err, '删除岗位失败'));
    },
  });
  const rows = records.data?.list ?? [];

  const columns = useMemo<DataTableColumn<api.PostRecord>[]>(() => {
    const base: DataTableColumn<api.PostRecord>[] = [
      { id: 'name', accessorFn: (r) => r.name, header: '岗位名称', enableHiding: false, meta: { label: '岗位名称', cellClassName: 'font-medium text-foreground' } },
      { id: 'code', accessorFn: (r) => r.code, header: '编码', meta: { label: '编码', mono: true } },
      { id: 'sort', accessorFn: (r) => r.sort, header: '排序', meta: { label: '排序', tabular: true } },
      {
        id: 'status',
        accessorFn: (r) => r.status,
        header: '状态',
        meta: { label: '状态', exportValue: (r) => (r.status === 1 ? '启用' : '停用') },
        cell: ({ row }) => <Status status={row.original.status} />,
      },
      {
        id: 'remark',
        accessorFn: (r) => r.remark || '',
        header: '备注',
        meta: { label: '备注' },
        cell: ({ row }) => row.original.remark || '—',
      },
    ];
    if (edit || remove) {
      base.push({
        id: 'actions',
        header: '操作',
        enableSorting: false,
        enableHiding: false,
        meta: { label: '操作', align: 'right', pin: 'right', excludeFromExport: true },
        cell: ({ row }) => (
          <div className="admin-actions justify-end">
            {edit && <Button onClick={() => { setSaved(false); setEditing(row.original); }}>编辑</Button>}
            {remove && <Button kind="destructive" onClick={() => setDeleting(row.original)}>删除</Button>}
          </div>
        ),
      });
    }
    return base;
  }, [edit, remove]);

  return (
    <Panel
      title="岗位管理"
      subtitle="维护岗位编码、状态和备注。"
      actions={edit && <Button kind="primary" onClick={() => { setSaved(false); setEditing(newPost); }}>新建岗位</Button>}
    >
      {!allowed ? (
        <Unavailable />
      ) : (
        <>
          {saved && <AlertBanner tone="success" icon={<Icon name="check" size={14} />}>岗位已保存。</AlertBanner>}
          {editing && edit && token && (
            <PostEditor
              key={editing.id}
              value={editing}
              token={token}
              cancel={() => setEditing(null)}
              done={() => { setEditing(null); setSaved(true); void records.refetch(); }}
            />
          )}
          <ConfirmDialog
            open={Boolean(deleting)}
            title="删除岗位"
            description={deleting ? `确定删除岗位「${deleting.name}」吗？该操作不可撤销。` : ''}
            confirmText="确认删除"
            destructive
            pending={deleteMut.isPending}
            onCancel={() => setDeleting(null)}
            onConfirm={() => deleting && deleteMut.mutate(deleting.id)}
          />
          <DataTable
            data={rows}
            columns={columns}
            getRowId={(r) => String(r.id)}
            ariaLabel="岗位列表"
            storageKey="admin-posts-table"
            searchable
            searchPlaceholder="搜索当前页岗位名称或编码…"
            exportFileName="auroraops-posts"
            loading={records.isPending}
            refreshing={records.isFetching}
            onRefresh={() => void records.refetch()}
            error={records.error ? <Failed error={records.error} retry={() => void records.refetch()} /> : undefined}
            empty={{ title: '暂无岗位' }}
            pagination={records.data ? { page, pageCount: records.data.pageCount, totalCount: records.data.totalCount, onPageChange: setPage } : undefined}
          />
        </>
      )}
    </Panel>
  );
}

export function PostEditor({ value, token, cancel, done }: { value: api.PostRecord; token: string; cancel(): void; done(): void }) {
  const formId = useId();
  const [draft, setDraft] = useState(value);
  const [validation, setValidation] = useState('');
  const action = useMutation({ mutationFn: () => api.savePost(token, { ...draft, name: draft.name.trim(), code: draft.code.trim() }), onSuccess: done });
  useExpired(action.error);
  function updateField<K extends keyof api.PostRecord>(field: K, next: api.PostRecord[K]) {
    setValidation('');
    setDraft((prev) => ({ ...prev, [field]: next }));
  }
  return (
    <AdminDialog
      title={draft.id ? '编辑岗位' : '新建岗位'}
      caption={draft.id ? '更新岗位名称、编码、排序或启用状态。' : '创建组织岗位，用于标识人员职级或业务分工。'}
      onClose={cancel}
      pending={action.isPending}
      dirty={areDraftsDifferent(value, draft)}
    >
      <form className="admin-editor" onSubmit={(event) => {
        event.preventDefault();
        if (action.isPending) return;
        if (!draft.name.trim() || !draft.code.trim()) return setValidation('岗位名称和编码不能为空。');
        setValidation('');
        action.mutate();
      }}>
        {validation && (
          <AlertBanner tone="destructive" icon={<Icon name="alert" size={14} />}>
            {validation}
          </AlertBanner>
        )}
        {action.error && <Failed error={action.error} />}
        <fieldset className="ao-form-grid" disabled={action.isPending}>
          <FormField label="岗位名称" htmlFor={`${formId}-name`} required>
            <Input
              id={`${formId}-name`}
              required
              maxLength={64}
              placeholder="如：值班工程师"
              value={draft.name}
              onChange={(e) => updateField('name', e.target.value)}
            />
          </FormField>
          <FormField label="岗位编码" htmlFor={`${formId}-code`} required hint="建议使用简洁英文或数字编码">
            <Input
              id={`${formId}-code`}
              className="font-mono"
              required
              maxLength={64}
              placeholder="如：ops-oncall"
              value={draft.code}
              onChange={(e) => updateField('code', e.target.value)}
            />
          </FormField>
          <FormField label="排序" htmlFor={`${formId}-sort`} required hint="数值越小排序越靠前">
            <Input
              id={`${formId}-sort`}
              className="tabular-nums"
              type="number"
              min={0}
              max={999999}
              step={1}
              required
              value={draft.sort}
              onChange={(e) => updateField('sort', Number(e.target.value))}
            />
          </FormField>
          <StateField value={draft.status} onChange={(status) => updateField('status', status)} disabled={action.isPending} />
          <FormField label="备注" htmlFor={`${formId}-remark`} className="ao-form-full-row">
            <Textarea
              id={`${formId}-remark`}
              rows={2}
              maxLength={255}
              placeholder="补充岗位职责或说明（选填）"
              value={draft.remark}
              onChange={(e) => updateField('remark', e.target.value)}
            />
          </FormField>
        </fieldset>
        <FormActions saving={action.isPending} cancel={cancel} text="保存岗位" />
      </form>
    </AdminDialog>
  );
}

export function HardwarePage() {
  const { session } = useSession();
  const { can, canDeviceDetail } = useAccess();
  const [name, setName] = useState('');
  const [keyword, setKeyword] = useState('');
  const [locationId, setLocationId] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [selectedDevice, setSelectedDevice] = useState<{id: number; label: string} | null>(null);
  const [treeOpen, setTreeOpen] = useState(true);
  const exactId = selectedDevice?.id ?? 0;
  const effectiveDepartmentId = can('/dept/option') ? Number(departmentId) : 0;
  const [page, setPage] = useState(1);
  const allowed = can('/opsHardware/overview');
  const canFilterLocation = can('/opsLocation/option');
  const effectiveLocationId = canFilterLocation && locationId ? Number(locationId) : 0;
  const records = useQuery({
    queryKey: ['admin-hardware', session?.id, page, keyword, effectiveLocationId, effectiveDepartmentId, exactId],
    enabled: Boolean(session && allowed),
    queryFn: ({ signal }) => api.hardwareRecords({ token: session!.token, signal }, page, keyword, effectiveLocationId, effectiveDepartmentId, exactId),
  });
  const locations = useQuery({
    queryKey: ['ops-location-options', session?.id],
    enabled: Boolean(session && allowed && canFilterLocation),
    queryFn: ({ signal }) => getLocationOptions(session!.token, signal),
    staleTime: 90_000,
  });
  const departments = useDeviceDepartments(allowed);
  useExpired(records.error);
  const rows = records.data?.list ?? [];
  const canDetail = canDeviceDetail();
  const locationOptions = [
    { label: '全部位置', value: '' },
    ...flattenLocationChoices(locations.data?.list).map(({ item, depth }) => ({
      label: `${'　'.repeat(depth)}${item.label}`,
      value: String(item.value),
    })),
  ];

  const columns = useMemo<DataTableColumn<api.HardwareRecord>[]>(
    () => [
      {
        id: 'device',
        accessorFn: (r) => r.deviceName || r.hostname || `#${r.deviceId}`,
        header: '设备',
        size: 180,
        enableHiding: false,
        meta: { label: '设备', cellClassName: 'font-medium text-foreground' },
        cell: ({ row }) => {
          const r = row.original;
          const id = deviceId(String(r.deviceId));
          const title = r.deviceName || r.hostname || `#${r.deviceId}`;
          return id && canDetail ? <Link to={`/devices/${id}`} className="hover:underline">{title}</Link> : title;
        },
      },
      {
        id: 'ip',
        accessorFn: (r) => r.ip || '',
        header: 'IP',
        size: 130,
        meta: { label: 'IP 地址', mono: true },
        cell: ({ row }) => <code>{row.original.ip || '—'}</code>,
      },
      {
        id: 'location',
        accessorFn: (r) => r.locationPath || r.locationName || '',
        header: '位置',
        size: 170,
        meta: { label: '位置' },
        cell: ({ row }) => row.original.locationPath || row.original.locationName || '—',
      },
      {
        id: 'platform',
        accessorFn: (r) => [r.osName, r.architecture].filter(Boolean).join(' · ') || '—',
        header: '平台',
        size: 150,
        meta: { label: '平台' },
      },
      {
        id: 'cpu',
        accessorFn: (r) => r.cpu || '',
        header: 'CPU',
        size: 200,
        meta: { label: 'CPU', cellClassName: 'admin-long' },
        cell: ({ row }) => row.original.cpu || '—',
      },
      {
        id: 'gpu',
        accessorFn: (r) => r.gpu || '',
        header: 'GPU',
        size: 180,
        meta: { label: 'GPU', cellClassName: 'admin-long' },
        cell: ({ row }) => row.original.gpu || '—',
      },
      {
        id: 'memory',
        accessorFn: (r) => r.memory || '',
        header: '内存',
        size: 150,
        meta: { label: '内存', cellClassName: 'admin-long' },
        cell: ({ row }) => row.original.memory || '—',
      },
      {
        id: 'disk',
        accessorFn: (r) => r.disk || '',
        header: '磁盘',
        size: 180,
        meta: { label: '磁盘', cellClassName: 'admin-long' },
        cell: ({ row }) => row.original.disk || '—',
      },
    ],
    [canDetail],
  );

  const showScopeTree = canFilterLocation || departments.allowed || Boolean(selectedDevice);
  const activeScopeFilters =
    (effectiveLocationId > 0 ? 1 : 0) +
    (effectiveDepartmentId > 0 ? 1 : 0) +
    (exactId > 0 ? 1 : 0);

  return (
    <Panel title="硬件管理" subtitle="查看服务端已登记的硬件信息。">
      {!allowed ? (
        <Unavailable />
      ) : (
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
          {showScopeTree && treeOpen && <AssetScopeTree
            open={treeOpen}
            onOpenChange={setTreeOpen}
            scopes={{
              location: { allowed: canFilterLocation, tree: locations.data?.list, selected: effectiveLocationId, set: (id) => { setLocationId(id ? String(id) : ''); setPage(1); }, failed: locations.isError, loading: locations.isPending, retry: () => void locations.refetch() },
              department: { allowed: departments.allowed, tree: departments.query.data?.list, selected: effectiveDepartmentId, set: (id) => { setDepartmentId(id ? String(id) : ''); setPage(1); }, failed: departments.query.isError, loading: departments.query.isPending, retry: () => void departments.query.refetch() },
            }}
            rows={rows} page={page} pageCount={records.data?.pageCount} waiting={records.isPending} failed={records.isError}
            device={selectedDevice} selectDevice={(value) => { setSelectedDevice(value); setPage(1); }}
          />}
          <div className="min-w-0 flex-1 space-y-4">
            <DataTable
              data={rows}
              columns={columns}
              getRowId={(r) => String(r.deviceId)}
              ariaLabel="硬件资产表格"
              storageKey="admin-hardware-table"
              enableColumnResizing
              exportFileName="auroraops-hardware"
              minWidthClassName="min-w-[820px]"
              loading={records.isPending}
              refreshing={records.isFetching}
              onRefresh={() => void records.refetch()}
              error={records.error ? <Failed error={records.error} retry={() => void records.refetch()} /> : undefined}
              empty={{ title: '暂无匹配设备', filtered: Boolean(keyword || effectiveLocationId || effectiveDepartmentId || exactId) }}
              toolbar={
                <FilterBar onSubmit={(e) => { e.preventDefault(); setPage(1); setKeyword(name.trim()); }}>
                  {showScopeTree && !treeOpen && (
                    <Button
                      type="button"
                      kind="secondary"
                      onClick={() => setTreeOpen(true)}
                      aria-expanded={false}
                      aria-label="展开设备范围树"
                    >
                      <Icon name="filter" size={14} />
                      <span>设备范围树</span>
                      {activeScopeFilters > 0 && (
                        <Badge pill tone="info">
                          {activeScopeFilters}
                        </Badge>
                      )}
                    </Button>
                  )}
                  <SearchField
                    value={name}
                    onChange={setName}
                    onClear={() => { setName(''); setKeyword(''); setPage(1); }}
                    placeholder="按设备名、主机名或 IP 查找…"
                    ariaLabel="按设备名、主机名或 IP 查找"
                  />
                  {canFilterLocation && locationOptions.length > 1 && (
                    <FilterDropdown
                      label="设备位置"
                      value={locationId}
                      options={locationOptions}
                      onSelect={(value) => { setLocationId(value); setPage(1); }}
                    />
                  )}
                  <DeviceDepartmentFilter value={departmentId} onSelect={(value) => { setDepartmentId(value); setPage(1); }} />
                  <Button type="submit">查询</Button>
                  {(keyword || effectiveLocationId > 0 || effectiveDepartmentId > 0 || exactId > 0) && (
                    <Button kind="quiet" onClick={() => { setName(''); setKeyword(''); setLocationId(''); setDepartmentId(''); setSelectedDevice(null); setPage(1); }}>
                      清除筛选
                    </Button>
                  )}
                </FilterBar>
              }
              pagination={records.data ? { page, pageCount: records.data.pageCount, totalCount: records.data.totalCount, onPageChange: setPage } : undefined}
            />
            <HardwareObservedChangesSection locationId={effectiveLocationId} departmentId={effectiveDepartmentId} deviceId={exactId} keyword={keyword} />
          </div>
        </div>
      )}
    </Panel>
  );
}
