import { DeviceDepartmentFilter, useDeviceDepartments } from '../devices/DeviceDepartment';
import { useId, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { AlertBanner, Button, Icon, Input, Textarea } from '../../components/ui';
import { DataTable, FilterBar, FilterDropdown, FormField, SearchField, type DataTableColumn } from '../../components/patterns';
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

export function DeptAdminPage() {
  const { session } = useSession();
  const { can } = useAccess();
  const allowed = can('/dept/list');
  const edit = allowed && can('/dept/edit', 'POST');
  const [editing, setEditing] = useState<api.DeptRecord | null>(null);
  const [saved, setSaved] = useState(false);
  const query = useQueryClient();
  const token = session?.token;
  const records = useQuery({
    queryKey: ['admin-depts', session?.id],
    enabled: Boolean(token && allowed),
    queryFn: ({ signal }) => api.deptRecords({ token: token!, signal }),
  });
  useExpired(records.error);
  const rows = useMemo(() => api.departmentRows(records.data?.list ?? []), [records.data?.list]);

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
    if (edit) {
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
              <Button onClick={() => { setSaved(false); setEditing(dept); }}>编辑</Button>
              {!orphan && dept.status === 1 && depth < 10 && (
                <Button onClick={() => {
                  setSaved(false);
                  setEditing({ ...newDept, pid: dept.id, tree: `${dept.tree}tr_${dept.id} `, level: dept.level + 1 });
                }}>新增子部门</Button>
              )}
            </div>
          );
        },
      });
    }
    return base;
  }, [edit]);

  return (
    <Panel
      title="部门管理"
      subtitle="维护部门层级、代码和联系人。"
      actions={edit && <Button kind="primary" onClick={() => { setSaved(false); setEditing(newDept); }}>新建根部门</Button>}
    >
      {!allowed ? (
        <Unavailable />
      ) : (
        <>
          {saved && <AlertBanner tone="success" icon={<Icon name="check" size={14} />}>部门已保存。</AlertBanner>}
          {editing && edit && token && (
            <DeptEditor
              key={editing.id + ':' + editing.pid}
              value={editing}
              token={token}
              cancel={() => setEditing(null)}
              done={() => {
                setEditing(null);
                setSaved(true);
                void query.invalidateQueries({ queryKey: ['admin-account-departments'] });
                void records.refetch();
              }}
            />
          )}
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
        </>
      )}
    </Panel>
  );
}

export function DeptEditor({ value, token, cancel, done }: { value: api.DeptRecord; token: string; cancel(): void; done(): void }) {
  const [draft, setDraft] = useState(value);
  const [validation, setValidation] = useState('');
  const action = useMutation({ mutationFn: () => api.saveDept(token, { ...draft, name: draft.name.trim(), code: draft.code.trim() }), onSuccess: done });
  useExpired(action.error);
  return (
    <AdminDialog title={draft.id ? '编辑部门' : draft.pid ? '新增子部门' : '新建根部门'} onClose={cancel} pending={action.isPending} dirty={areDraftsDifferent(value, draft)}>
      <form className="admin-editor" onSubmit={(event) => {
        event.preventDefault();
        if (action.isPending) return;
        if (!draft.name.trim()) return setValidation('部门名称不能只有空格。');
        setValidation('');
        action.mutate();
      }}>
        {validation && <p className="ao-admin-error" role="alert">{validation}</p>}
        {action.error && <Failed error={action.error} />}
        <fieldset className="admin-fields" disabled={action.isPending}>
          <label>部门名称<input required maxLength={64} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></label>
          <label>部门编码<input maxLength={64} value={draft.code} onChange={(e) => setDraft({ ...draft, code: e.target.value })} /></label>
          <label>负责人<input maxLength={64} value={draft.leader} onChange={(e) => setDraft({ ...draft, leader: e.target.value })} /></label>
          <label>联系电话<input type="tel" maxLength={32} value={draft.phone} onChange={(e) => setDraft({ ...draft, phone: e.target.value })} /></label>
          <label>联系邮箱<input type="email" maxLength={128} value={draft.email} onChange={(e) => setDraft({ ...draft, email: e.target.value })} /></label>
          <label>排序<input type="number" required value={draft.sort} onChange={(e) => setDraft({ ...draft, sort: Number(e.target.value) })} /></label>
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
  const [editing, setEditing] = useState<api.PostRecord | null>(null);
  const [page, setPage] = useState(1);
  const [saved, setSaved] = useState(false);
  const token = session?.token;
  const records = useQuery({
    queryKey: ['admin-posts', session?.id, page],
    enabled: Boolean(token && allowed),
    queryFn: ({ signal }) => api.postRecords({ token: token!, signal }, page),
  });
  useExpired(records.error);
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
    if (edit) {
      base.push({
        id: 'actions',
        header: '操作',
        enableSorting: false,
        enableHiding: false,
        meta: { label: '操作', align: 'right', pin: 'right', excludeFromExport: true },
        cell: ({ row }) => (
          <div className="admin-actions justify-end">
            <Button onClick={() => { setSaved(false); setEditing(row.original); }}>编辑</Button>
          </div>
        ),
      });
    }
    return base;
  }, [edit]);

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

  return (
    <Panel title="硬件管理" subtitle="查看服务端已登记的硬件信息。">
      {!allowed ? (
        <Unavailable />
      ) : (
        <div className="space-y-4">
          {(canFilterLocation || departments.allowed || selectedDevice) && <AssetScopeTree
            scopes={{
              location: { allowed: canFilterLocation, tree: locations.data?.list, selected: effectiveLocationId, set: (id) => { setLocationId(id ? String(id) : ''); setPage(1); }, failed: locations.isError, loading: locations.isPending, retry: () => void locations.refetch() },
              department: { allowed: departments.allowed, tree: departments.query.data?.list, selected: effectiveDepartmentId, set: (id) => { setDepartmentId(id ? String(id) : ''); setPage(1); }, failed: departments.query.isError, loading: departments.query.isPending, retry: () => void departments.query.refetch() },
            }}
            rows={rows} page={page} pageCount={records.data?.pageCount} waiting={records.isPending} failed={records.isError}
            device={selectedDevice} selectDevice={(value) => { setSelectedDevice(value); setPage(1); }}
          />}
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
      )}
    </Panel>
  );
}
