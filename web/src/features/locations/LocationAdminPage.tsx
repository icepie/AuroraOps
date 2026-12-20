import { useMemo, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertBanner, Badge, Button, Icon } from '../../components/ui';
import {
  DataTable,
  FilterBar,
  FilterDropdown,
  SearchField,
  type DataTableColumn,
} from '../../components/patterns';
import { useAccess } from '../../state/access';
import { useSession } from '../../state/session';
import { AdminDialog, areDraftsDifferent, FormActions } from '../admin/AdminDialog';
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

export function LocationAdminPage() {
  const { session } = useSession();
  const { can } = useAccess();
  const query = useQueryClient();
  const token = session?.token;
  const allowed = can('/opsLocation/list');
  const canEdit = allowed && can('/opsLocation/edit', 'POST');
  const canDelete = allowed && can('/opsLocation/delete', 'POST');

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

  function invalidateLocationQueries(message: string) {
    setEditing(null);
    setDeleting(null);
    setNotice(message);
    void query.invalidateQueries({ queryKey: ['ops-locations'] });
    void query.invalidateQueries({ queryKey: ['ops-location-options'] });
    void query.invalidateQueries({ queryKey: ['devices'] });
    void query.invalidateQueries({ queryKey: ['device'] });
    void query.invalidateQueries({ queryKey: ['admin-hardware'] });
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
              <Icon name="pin" size={14} className="text-muted-foreground" />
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

  return (
    <Panel
      title="位置管理"
      subtitle={`维护独立的物理位置层级（园区、楼宇、楼层、机房、机柜），用于设备与资产定位。${totalCount > 0 ? `共 ${totalCount} 个位置节点。` : ''}`}
      actions={
        canEdit && (
          <Button
            kind="primary"
            onClick={() => {
              setNotice('');
              setDeleting(null);
              setEditing(api.newLocationDraft(0));
            }}
          >
            新建位置
          </Button>
        )
      }
    >
      {!allowed ? (
        <Unavailable />
      ) : (
        <>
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
          <DataTable
            data={filteredTree}
            columns={columns}
            getRowId={(item) => String(item.id)}
            getSubRows={(item) => (item.children && item.children.length > 0 ? item.children : undefined)}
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
        </>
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
          <p className="ao-admin-error" role="alert">
            {validation}
          </p>
        )}
        {action.error && <Failed error={action.error} />}
        <fieldset className="admin-fields" disabled={action.isPending}>
          <label>
            位置名称
            <input
              required
              maxLength={64}
              value={draft.name}
              onChange={(e) => {
                setValidation('');
                setDraft({ ...draft, name: e.target.value });
              }}
              placeholder="例如：华东数据中心 / A 栋 / 3F 机房"
            />
          </label>
          <label>
            上级位置
            <select
              value={draft.pid}
              onChange={(e) => {
                setValidation('');
                setDraft({ ...draft, pid: Number(e.target.value) });
              }}
            >
              <option value={0}>顶级位置（无上级）</option>
              {!hasCurrentParent && draft.pid > 0 && (
                <option value={draft.pid}>当前上级（#{draft.pid}）</option>
              )}
              {parentOptions.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            位置类型
            <select
              value={draft.type}
              onChange={(e) =>
                setDraft({ ...draft, type: api.normalizeLocationType(e.target.value) })
              }
            >
              {api.locationTypeOptions.map((opt) => (
                <option key={opt.value || 'none'} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            位置编码
            <input
              maxLength={64}
              value={draft.code}
              onChange={(e) => setDraft({ ...draft, code: e.target.value })}
              placeholder="例如：DC-EAST-A3"
            />
          </label>
          <label>
            物理地址
            <input
              maxLength={255}
              value={draft.address}
              onChange={(e) => setDraft({ ...draft, address: e.target.value })}
              placeholder="楼宇地址、楼层或机柜排位"
            />
          </label>
          <label>
            排序
            <input
              type="number"
              min={0}
              max={999999}
              required
              value={draft.sort}
              onChange={(e) => setDraft({ ...draft, sort: Number(e.target.value) })}
            />
          </label>
          <StateField
            value={draft.status}
            onChange={(status) => setDraft({ ...draft, status })}
          />
          <label>
            备注
            <input
              maxLength={255}
              value={draft.remark}
              onChange={(e) => setDraft({ ...draft, remark: e.target.value })}
            />
          </label>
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
          <p>此操作无法撤回。若该位置包含下级位置或仍被设备/资产引用，服务端会拒绝删除。</p>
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
