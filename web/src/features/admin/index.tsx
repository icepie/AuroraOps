import { useEffect, useId, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '../../api/client';
import { AccountAvatar } from '../../components/AccountAvatar';
import {
  AlertBanner,
  Badge,
  Button,
  Card,
  Checkbox,
  DataTableWrap,
  DialogFooter,
  Feedback,
  Icon,
  Input,
  PendingRows,
  Table as BBTable,
  TableBody,
  TableHead,
  TableHeader,
  TableRow,
  Textarea,
  cn,
} from '../../components/ui';
import {
  DataTable,
  FilterBar,
  FormField,
  PageContent,
  PageHeader,
  PageShell,
  PaginationBar,
  SearchField,
  SingleSelect,
  type DataTableColumn,
  type SingleSelectOption,
} from '../../components/patterns';
import { useSession } from '../../state/session';
import { useAccess } from '../../state/access';
import * as api from './data';
import { AdminDialog, areDraftsDifferent, FormActions } from './AdminDialog';
import './admin.css';

const stateLabel = (status: number) => status === 1 ? '启用' : status === 2 ? '停用' : '未知';
const menuType = (type: number) => ({ 1: '目录', 2: '菜单', 3: '按钮' })[type as 1 | 2 | 3] ?? '未知';
const newRole: api.Role = { id: 0, name: '', key: '', dataScope: 1, customDept: '', pid: 0, remark: '', sort: 10, status: 1 };
const newAccount: api.Account = { id: 0, username: '', realName: '', roleId: 0, deptId: 0, status: 1, avatar: '', sex: 3, email: '', mobile: '', remark: '' };

export function Panel({ title, subtitle, actions, children }: { title: string; subtitle: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <PageShell>
      <PageHeader title={title} subtitle={subtitle} actions={actions} />
      <PageContent size="wide">{children}</PageContent>
    </PageShell>
  );
}
export function Table({ headers, children }: { headers: string[]; children: ReactNode }) {
  return (
    <Card className="overflow-hidden">
      <DataTableWrap label="管理数据表（可横向滚动）">
        <BBTable>
          <TableHeader>
            <TableRow>
              {headers.map((name) => (
                <TableHead key={name}>{name}</TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody className="[&_td]:border-b [&_td]:border-border-seam [&_td]:px-3 [&_td]:py-2.5 [&_td]:align-middle [&_td]:text-muted-foreground [&_td:first-child]:pl-4 [&_td:last-child]:pr-4 [&_th]:border-b [&_th]:border-border-seam [&_th]:px-3 [&_th]:py-2.5 [&_th]:align-middle [&_th:first-child]:pl-4 [&_tr]:transition-colors [&_tr:hover]:bg-surface-raised">
            {children}
          </TableBody>
        </BBTable>
      </DataTableWrap>
    </Card>
  );
}
export function Status({ status }: { status: number }) {
  return (
    <Badge dot pill tone={status === 1 ? 'positive' : 'neutral'}>
      {stateLabel(status)}
    </Badge>
  );
}
export function Pager({ page, count, total, setPage }: { page: number; count: number; total: number; setPage(value: number): void }) {
  return (
    <PaginationBar
      page={page}
      pageCount={count}
      totalCount={total}
      onPageChange={setPage}
      className="rounded-lg border border-border bg-card"
    />
  );
}
export function Unavailable() {
  return <Feedback title="没有访问权限">如需操作此页面，请联系管理员。</Feedback>;
}
export function Failed({ error, retry }: { error: unknown; retry?: () => void }) {
  return <Feedback title="操作未完成" retry={retry}>{api.message(error, '请求失败，请稍后重试。')}</Feedback>;
}
export function useExpired(...errors: unknown[]) {
  const { invalidate } = useSession();
  const expired = errors.some((error) => error instanceof ApiError && error.code === 401);
  useEffect(() => { if (expired) invalidate(); }, [expired, invalidate]);
}
const STATUS_OPTIONS: readonly SingleSelectOption<number>[] = [
  { value: 1, label: '启用' },
  { value: 2, label: '停用' },
];
const FILTER_STATUS_OPTIONS: readonly SingleSelectOption<number>[] = [
  { value: 0, label: '全部状态' },
  { value: 1, label: '启用' },
  { value: 2, label: '停用' },
];
const PAGE_SIZE_OPTIONS: readonly SingleSelectOption<number>[] = [
  { value: 10, label: '10' },
  { value: 20, label: '20' },
  { value: 50, label: '50' },
  { value: 100, label: '100' },
];

export function StateField({ value, onChange, disabled = false }: { value: number; onChange(value: number): void; disabled?: boolean }) {
  return (
    <SingleSelect
      label="状态"
      value={value}
      options={STATUS_OPTIONS}
      onValueChange={onChange}
      disabled={disabled}
    />
  );
}

export { MenuAdminPage } from './MenuAdminPage';

export function DeleteConfirmation({ kind, label, action, cancel, done }: {
  kind: '用户' | '角色'; label: string; action(): Promise<unknown>; cancel(): void; done(): void;
}) {
  const mutation = useMutation({ mutationFn: action, onSuccess: done });
  useExpired(mutation.error);
  return <AdminDialog title={`删除${kind}：${label}`} caption={kind === '角色' ? '删除前请确认已解除关联用户。' : '删除后将移除该组织账号。'} onClose={cancel} pending={mutation.isPending}>
    <section className="admin-editor" aria-label={`确认删除${kind}`}>
      <div className="ao-confirm-body">
        <p className="ao-confirm-copy">确定要删除{kind}「{label}」吗？</p>
        <p className="ao-confirm-hint">此操作无法撤回。{kind === '角色' && '仍有用户绑定该角色时，服务端会拒绝删除。'}</p>
      </div>
      {mutation.error && <Failed error={mutation.error} />}
      <DialogFooter className="admin-actions ao-dialog-footer">
        <Button onClick={cancel} disabled={mutation.isPending} data-dialog-focus>取消</Button>
        <Button kind="destructive" disabled={mutation.isPending} onClick={() => mutation.mutate()}>
          {mutation.isPending ? '正在删除…' : '确认删除'}
        </Button>
      </DialogFooter>
    </section>
  </AdminDialog>;
}

export function RoleAdminPage() {
  const { session } = useSession();
  const access = useAccess();
  const { can, roleId } = access;
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<api.Role | null>(null);
  const [granting, setGranting] = useState<api.Role | null>(null);
  const [deleting, setDeleting] = useState<api.Role | null>(null);
  const query = useQueryClient();
  const [notice, setNotice] = useState('');
  const allowed = can('/role/list');
  const { editRole: canEdit, readGrants: canReview, writeGrants, deleteRole: canDelete } = api.adminCapabilities(access, granting?.id);
  const result = useQuery({
    queryKey: ['admin-role-list', session?.id, page], enabled: Boolean(session && allowed),
    queryFn: ({ signal }) => api.roles({ token: session!.token, signal }, page),
  });
  useExpired(result.error);
  const complete = (label: string, deletedLast = false) => {
    setEditing(null); setGranting(null); setDeleting(null); setNotice(label);
    void query.invalidateQueries({ queryKey: ['admin-account-roles'] });
    if (deletedLast && page > 1) setPage(page - 1); else void result.refetch();
  };
  const rows = result.data?.list ?? [];
  const roleColumns = useMemo<DataTableColumn<api.Role>[]>(
    () => [
      {
        id: 'name',
        accessorFn: (r) => r.name,
        header: '角色名称',
        enableHiding: false,
        meta: { label: '角色名称', cellClassName: 'font-medium text-foreground' },
      },
      {
        id: 'key',
        accessorFn: (r) => r.key,
        header: '权限标识',
        meta: { label: '权限标识', mono: true },
        cell: ({ row }) => <code>{row.original.key}</code>,
      },
      {
        id: 'status',
        accessorFn: (r) => r.status,
        header: '状态',
        meta: { label: '状态', exportValue: (r) => stateLabel(r.status) },
        cell: ({ row }) => <Status status={row.original.status} />,
      },
      {
        id: 'remark',
        accessorFn: (r) => r.remark || '',
        header: '备注',
        meta: { label: '备注', exportValue: (r) => r.remark || '' },
        cell: ({ row }) => row.original.remark || '—',
      },
      {
        id: 'actions',
        header: '操作',
        enableSorting: false,
        enableHiding: false,
        meta: { label: '操作', align: 'right', pin: 'right', excludeFromExport: true },
        cell: ({ row }) => {
          const role = row.original;
          return (
            <div className="admin-actions justify-end">
              {canEdit && role.id !== roleId && (
                <Button onClick={() => { setGranting(null); setDeleting(null); setEditing(role); setNotice(''); }}>编辑</Button>
              )}
              {access.isSuper && role.id === roleId ? (
                <Badge pill tone="positive">全部权限</Badge>
              ) : (
                canReview && <Button onClick={() => { setEditing(null); setDeleting(null); setGranting(role); setNotice(''); }}>权限</Button>
              )}
              {canDelete && roleId !== null && role.id !== roleId && (
                <Button kind="destructive" onClick={() => { setEditing(null); setGranting(null); setDeleting(role); setNotice(''); }}>删除</Button>
              )}
            </div>
          );
        },
      },
    ],
    [access.isSuper, canDelete, canEdit, canReview, roleId],
  );
  return <Panel title="角色管理" subtitle="维护角色，按菜单检查或分配操作权限。"
    actions={allowed && canEdit && <Button kind="primary" onClick={() => { setGranting(null); setDeleting(null); setEditing(newRole); setNotice(''); }}>新建角色</Button>}>
    {!allowed ? <Unavailable /> : <>
      {notice && <AlertBanner tone="success" icon={<Icon name="check" size={14} />}>{notice}</AlertBanner>}
      {editing && canEdit && <RoleEditor key={editing.id} value={editing} token={session!.token}
        cancel={() => setEditing(null)} done={() => complete('角色已保存。')} />}
      {granting && canReview && <GrantEditor key={granting.id} role={granting} token={session!.token}
        writable={writeGrants}
        cancel={() => setGranting(null)} done={() => complete('角色权限已保存。')} />}
      {deleting && canDelete && roleId !== null && deleting.id !== roleId && <DeleteConfirmation key={deleting.id} kind="角色" label={deleting.name}
        action={() => api.deleteRole(session!.token, deleting.id)} cancel={() => setDeleting(null)} done={() => complete('角色已删除。', rows.length === 1)} />}
      <DataTable
        data={rows}
        columns={roleColumns}
        getRowId={(r) => String(r.id)}
        ariaLabel="角色列表"
        storageKey="admin-roles-table"
        searchable
        searchPlaceholder="搜索当前页角色名称或标识…"
        exportFileName="auroraops-roles"
        loading={result.isPending}
        refreshing={result.isFetching}
        onRefresh={() => void result.refetch()}
        error={result.error ? <Failed error={result.error} retry={() => void result.refetch()} /> : undefined}
        empty={{ title: '暂无角色', description: '没有符合条件的角色。' }}
        pagination={result.data ? { page, pageCount: result.data.pageCount, totalCount: result.data.totalCount, onPageChange: setPage } : undefined}
      />
    </>}
  </Panel>;
}

export function RoleEditor({ value, token, cancel, done }: { value: api.Role; token: string; cancel(): void; done(): void }) {
  const formId = useId();
  const [draft, setDraft] = useState(value);
  const [validation, setValidation] = useState('');
  const save = useMutation({ mutationFn: (next: api.Role) => api.saveRole(token, next), onSuccess: done });
  useExpired(save.error);
  function updateField<K extends keyof api.Role>(field: K, next: api.Role[K]) {
    setValidation('');
    setDraft((prev) => ({ ...prev, [field]: next }));
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (save.isPending) return;
    const name = draft.name.trim();
    const key = draft.key.trim();
    if (!name || !key) return setValidation('角色名称和权限标识不能为空。');
    if (!/^[a-zA-Z0-9_-]+$/.test(key)) return setValidation('权限标识仅支持英文字母、数字、下划线或短横线。');
    setValidation('');
    save.mutate({ ...draft, name, key });
  }
  return <AdminDialog
    title={value.id ? '编辑角色' : '新建角色'}
    caption={value.id ? '调整角色基本信息与状态；菜单权限请在角色列表中点击「权限」配置。' : '创建业务角色后，可在角色列表中为其分配菜单与操作权限。'}
    onClose={cancel}
    pending={save.isPending}
    dirty={areDraftsDifferent(value, draft)}
  >
    <form className="admin-editor" onSubmit={submit}>
      {validation && (
        <AlertBanner tone="destructive" icon={<Icon name="alert" size={14} />}>
          {validation}
        </AlertBanner>
      )}
      {save.error && <Failed error={save.error} />}
      <fieldset disabled={save.isPending} className="ao-form-grid">
        <FormField label="角色名称" htmlFor={`${formId}-name`} required>
          <Input
            id={`${formId}-name`}
            required
            value={draft.name}
            maxLength={64}
            placeholder="如：值班运维"
            onChange={(e) => updateField('name', e.target.value)}
          />
        </FormField>
        <FormField
          label="权限标识"
          htmlFor={`${formId}-key`}
          required
          hint={value.id ? '权限标识创建后不可修改' : '支持字母、数字、下划线或短横线'}
        >
          <Input
            id={`${formId}-key`}
            className="font-mono"
            required
            value={draft.key}
            readOnly={Boolean(value.id)}
            maxLength={64}
            pattern="[a-zA-Z0-9_-]+"
            placeholder="如：ops_oncall"
            onChange={(e) => updateField('key', e.target.value)}
          />
        </FormField>
        <StateField value={draft.status} onChange={(status) => updateField('status', status)} disabled={save.isPending} />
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
        <FormField label="备注" htmlFor={`${formId}-remark`} className="ao-form-full-row">
          <Textarea
            id={`${formId}-remark`}
            rows={2}
            value={draft.remark}
            maxLength={255}
            placeholder="补充角色职责或适用范围（选填）"
            onChange={(e) => updateField('remark', e.target.value)}
          />
        </FormField>
      </fieldset>
      <FormActions saving={save.isPending} cancel={cancel} text="保存角色" />
    </form>
  </AdminDialog>;
}

function GrantEditor({ role, token, writable, cancel, done }: { role: api.Role; token: string; writable: boolean; cancel(): void; done(): void }) {
  const { session } = useSession();
  const available = useQuery({ queryKey: ['admin-grant-menu-tree', session?.id], queryFn: ({ signal }) => api.menus({ token, signal }) });
  const granted = useQuery({ queryKey: ['admin-role-grants', session?.id, role.id], queryFn: ({ signal }) => api.grants({ token, signal }, role.id), staleTime: 0, refetchOnWindowFocus: false });
  const [draft, setDraft] = useState<{ base: Set<number>; selection: Set<number> } | null>(null);
  const [keyword, setKeyword] = useState('');
  const save = useMutation({
    mutationFn: async (value: { base: Set<number>; selection: Set<number> }) => {
      const latest = new Set((await api.grants({ token }, role.id)).menuIds ?? []);
      if (!api.sameGrantSet(value.base, latest)) throw new ApiError(409, '其他管理员已修改权限。重新读取后再编辑，系统没有覆盖任何授权。');
      return api.saveGrants(token, role.id, [...value.selection].sort((a, b) => a - b), [...value.base].sort((a, b) => a - b));
    },
    onSuccess: () => { void granted.refetch(); done(); },
  });
  useExpired(available.error, granted.error, save.error);
  const fullRows = api.flatten(available.data?.list);
  const labels = new Map(fullRows.map(({ item }) => [item.id, item.title]));
  const term = keyword.trim().toLocaleLowerCase();
  const rows = !term ? fullRows : fullRows.filter(({ item }) => [item.title, item.name, item.path, item.permissions].some((text) => text?.toLocaleLowerCase().includes(term)));
  const current = new Set(granted.data?.menuIds ?? []);
  const selected = draft?.selection ?? current;
  const changes = api.grantDiff(draft?.base ?? current, selected);
  const modified = changes.added.length + changes.removed.length > 0;
  const error = available.error ?? granted.error;
  const loaded = available.isSuccess && granted.isSuccess && !granted.isFetching && !available.isFetching;
  function update(id: number, checked: boolean) {
    setDraft((previous) => ({
      base: previous?.base ?? current,
      selection: api.toggleGrant(previous?.selection ?? current, id, checked),
    }));
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (draft && writable && loaded && modified && !save.isPending) save.mutate(draft);
  }
  return <AdminDialog title={`${role.name} · 菜单权限`} wide onClose={cancel} pending={save.isPending} dirty={modified}
    caption={writable ? '勾选需要开放的菜单或按钮权限并核对变更；勾选子项不会自动授予父目录权限。' : '当前为只读视图，仅可查看该角色的已授权范围。'}>
    <form className="admin-editor" onSubmit={submit}>
      <div className="ao-grant-toolbar">
        <SearchField
          className="ao-grant-search"
          value={keyword}
          onChange={setKeyword}
          onClear={() => setKeyword('')}
          placeholder="搜索菜单名称、路径或接口…"
          ariaLabel="搜索权限"
        />
        {loaded && (
          <span className="ao-form-section-meta">
            {term ? `匹配 ${rows.length} / ${fullRows.length} 项` : `共 ${fullRows.length} 项`}
          </span>
        )}
      </div>
      {error ? <Failed error={error} retry={() => { void available.refetch(); void granted.refetch(); }} /> : !loaded ? <PendingRows /> :
        <div className="ao-form-section">
          <div className="ao-form-section-head">
            <h3 className="ao-form-section-title">菜单权限清单</h3>
            {!writable && <Badge pill tone="neutral">只读</Badge>}
          </div>
          <fieldset className="admin-tree" aria-label="菜单权限清单" disabled={!writable || save.isPending}>
            {rows.length === 0 && (
              <p className="ao-grant-empty">{term ? '没有匹配的菜单或接口权限' : '当前没有可分配的菜单'}</p>
            )}
            {rows.map(({ item, depth }) => (
              <label
                key={item.id}
                className="ao-grant-row"
                data-disabled={!writable || save.isPending ? 'true' : undefined}
                style={{ paddingInlineStart: 8 + Math.min(depth, 7) * 16 }}
              >
                <Checkbox
                  className="ao-grant-row-check"
                  checked={selected.has(item.id)}
                  disabled={!writable || save.isPending}
                  onCheckedChange={(checked) => update(item.id, checked)}
                />
                <span className="ao-grant-row-main">
                  <span className="ao-grant-row-title">{item.title}</span>
                  <Badge pill tone="neutral">{menuType(item.type)}</Badge>
                  {item.status === 2 && <Badge pill tone="warning">停用</Badge>}
                  {item.permissions && <code className="ao-grant-row-perm">{item.permissions}</code>}
                </span>
              </label>
            ))}
          </fieldset>
        </div>}
      <div className="ao-grant-summary" aria-live="polite">
        <div className="ao-grant-summary-row">
          <div className="ao-grant-summary-stats">
            <span>已授权 {selected.size} 项</span>
            {changes.added.length > 0 && <Badge pill tone="positive">+{changes.added.length} 新增</Badge>}
            {changes.removed.length > 0 && <Badge pill tone="destructive">-{changes.removed.length} 移除</Badge>}
            {!modified && <span>· 暂无待保存变更</span>}
          </div>
        </div>
        {modified && (
          <details>
            <summary>查看变更明细（共 {changes.added.length + changes.removed.length} 项）</summary>
            <ul>
              {changes.added.map((id) => <li key={id}>＋ {labels.get(id) ?? `菜单 #${id}`}</li>)}
              {changes.removed.map((id) => <li key={id}>－ {labels.get(id) ?? `菜单 #${id}`}</li>)}
            </ul>
          </details>
        )}
      </div>
      {save.error && <Failed error={save.error} retry={save.error instanceof ApiError && save.error.code === 409 ? () => {
        save.reset(); setDraft(null); void granted.refetch();
      } : undefined} />}
      {writable ? (
        <FormActions saving={save.isPending} cancel={cancel} disabled={!modified || !loaded} text="保存权限" />
      ) : (
        <DialogFooter className="admin-actions ao-dialog-footer">
          <Button onClick={cancel}>关闭</Button>
        </DialogFooter>
      )}
    </form>
  </AdminDialog>;
}

export function UserAdminPage() {
  const { session } = useSession();
  const access = useAccess();
  const { can } = access;
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [draftFilters, setDraftFilters] = useState<api.AccountFilters>({ username: '', roleId: 0, deptId: 0 });
  const [filters, setFilters] = useState<api.AccountFilters>({ username: '', roleId: 0, deptId: 0 });
  const [editing, setEditing] = useState<api.Account | null>(null);
  const [deleting, setDeleting] = useState<api.Account | null>(null);
  const [statusTarget, setStatusTarget] = useState<api.Account | null>(null);
  const [notice, setNotice] = useState('');
  const allowed = can('/member/list');
  const { editAccount: canEdit, deleteAccount: canDelete } = api.adminCapabilities(access);
  const canReadDepartments = can('/dept/option');
  const permitted = {
    ...filters, roleId: can('/role/list') ? filters.roleId : 0, deptId: canReadDepartments ? filters.deptId : 0,
  };
  const result = useQuery({
    queryKey: pageSize === 20 ? ['admin-account-list', session?.id, page, permitted] : ['admin-account-list', session?.id, page, permitted, pageSize], enabled: Boolean(session && allowed),
    queryFn: ({ signal }) => api.accounts({ token: session!.token, signal }, page, permitted, pageSize),
  });
  const roles = useQuery({
    queryKey: ['admin-account-roles', session?.id], enabled: Boolean(session && allowed && can('/role/list')),
    queryFn: ({ signal }) => api.listAllRoles({ token: session!.token, signal }),
  });
  const departments = useQuery({
    queryKey: ['admin-account-departments', session?.id], enabled: Boolean(session && allowed && canReadDepartments),
    queryFn: ({ signal }) => api.departments({ token: session!.token, signal }),
  });
  useExpired(result.error, roles.error, departments.error);
  const rows = result.data?.list ?? [];
  const roleNames = new Map(roles.data?.map((role) => [role.id, role.name]) ?? []);
  const deptNames = new Map(api.flatten(departments.data?.list).map(({ item }) => [item.value, item.label]));
  const hasFilters = Boolean(permitted.username || permitted.email || permitted.mobile || permitted.status || permitted.roleId || permitted.deptId);
  const canToggle = Boolean(session && access.isSuper && can('/member/status', 'POST'));
  const hasActions = canEdit || canDelete || canToggle;
  const [deptTreeOpen, setDeptTreeOpen] = useState(true);
  const deptTreeNodes = departments.data?.list ?? [];
  const hasDeptSidebar = canReadDepartments && deptTreeNodes.length > 0;
  function updateFilter<K extends keyof api.AccountFilters>(key: K, value: api.AccountFilters[K]) {
    setDraftFilters((prev) => ({ ...prev, [key]: value }));
  }
  function applyFilterNow<K extends keyof api.AccountFilters>(key: K, value: api.AccountFilters[K]) {
    setDraftFilters((prev) => {
      const next = { ...prev, [key]: value };
      setFilters({
        ...next,
        username: next.username.trim(),
        email: next.email?.trim(),
        mobile: next.mobile?.trim(),
      });
      return next;
    });
    setPage(1);
  }
  function clearAllFilters() {
    const clean = { username: '', roleId: 0, deptId: 0 };
    setDraftFilters(clean);
    setPage(1);
    setFilters(clean);
  }
  function completeStatus(target: api.AccountStatus) {
    setStatusTarget(null);
    setNotice(target === 1 ? '用户已启用。' : '用户已停用。');
    if (page > 1 && rows.length === 1 && permitted.status) setPage(page - 1);
    else void result.refetch();
  }
  const roleSelectOptions: SingleSelectOption<number>[] = [
    { value: 0, label: '全部角色' },
    ...(roles.data ?? []).map((role) => ({ value: role.id, label: role.name })),
  ];
  const deptSelectOptions: SingleSelectOption<number>[] = [
    { value: 0, label: '全部部门' },
    ...api.flatten(deptTreeNodes).map(({ item, depth }) => ({
      value: item.value,
      label: `${'　'.repeat(depth)}${item.label}`,
    })),
  ];
  const renderDeptBranch = (nodes: api.Department[], depth = 0) =>
    nodes.map((node) => {
      const selected = filters.deptId === node.value;
      return (
        <div key={node.value}>
          <button
            type="button"
            onClick={() => applyFilterNow('deptId', selected ? 0 : node.value)}
            style={{ paddingLeft: `${8 + Math.min(depth, 5) * 14}px` }}
            className={cn(
              'flex w-full cursor-pointer items-center gap-1.5 rounded-md py-1.5 pr-2 text-left text-xs transition-colors',
              selected
                ? 'bg-state-active font-medium text-foreground'
                : 'text-muted-foreground hover:bg-state-hover hover:text-foreground',
            )}
          >
            <Icon name="folder" size={13} className="shrink-0 opacity-75" />
            <span className="min-w-0 flex-1 truncate">{node.label}</span>
            {selected && <Icon name="check" size={12} className="shrink-0" />}
          </button>
          {node.children && node.children.length > 0 && renderDeptBranch(node.children, depth + 1)}
        </div>
      );
    });

  return <Panel title="用户管理" subtitle="查看组织账户、状态和所属角色。"
    actions={allowed && canEdit && <Button kind="primary" onClick={() => { setDeleting(null); setStatusTarget(null); setEditing(newAccount); setNotice(''); }}><Icon name="plus" size={14} />新建用户</Button>}>
    {!allowed ? <Unavailable /> : <>
      {notice && <AlertBanner tone="success" icon={<Icon name="check" size={14} />}>{notice}</AlertBanner>}
      {editing && canEdit && (roles.error || !roles.data ?
        <AdminDialog title={editing.id ? '编辑用户' : '新建用户'} onClose={() => setEditing(null)}>
          <div className="admin-editor">{roles.error ? <Failed error={roles.error} retry={() => void roles.refetch()} /> : <PendingRows />}
            <Button onClick={() => setEditing(null)}>取消</Button></div>
        </AdminDialog> :
        <AccountEditor key={editing.id} value={editing} token={session!.token} self={editing.id === session!.id}
          roles={roles.data} departments={departments.data?.list} departmentError={canReadDepartments ? departments.error : null}
          retryDepartments={() => void departments.refetch()} cancel={() => setEditing(null)} done={() => {
            setEditing(null); setNotice('用户已保存。'); void result.refetch();
          }} />)}
      {deleting && canDelete && session && deleting.id !== session.id && <DeleteConfirmation key={deleting.id} kind="用户" label={deleting.username}
        action={() => api.deleteAccount(session.token, deleting.id)} cancel={() => setDeleting(null)} done={() => {
          setDeleting(null); setNotice('用户已删除。');
          if (page > 1 && rows.length === 1) setPage(page - 1); else void result.refetch();
        }} />}
      {statusTarget && session && api.mayToggleAccountStatus(access, session.id, statusTarget) &&
        <AccountStatusDialog key={statusTarget.id} member={statusTarget} token={session.token}
          cancel={() => setStatusTarget(null)} done={completeStatus} />}
      {canReadDepartments && departments.error && (
        <AlertBanner tone="warning" icon={<Icon name="alert" size={14} />}
          action={<Button kind="quiet" onClick={() => void departments.refetch()}>重试</Button>}>
          暂时无法获取部门选项。
        </AlertBanner>
      )}
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
        {hasDeptSidebar && deptTreeOpen && (
          <aside className="w-full shrink-0 overflow-hidden rounded-lg border border-border bg-card lg:sticky lg:top-4 lg:w-60 xl:w-64">
            <div className="flex items-center justify-between gap-2 border-b border-border-seam px-3 py-2.5">
              <div className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
                <Icon name="users" size={14} className="text-muted-foreground" />
                <span>部门筛选</span>
              </div>
              <button
                type="button"
                onClick={() => setDeptTreeOpen(false)}
                className="cursor-pointer rounded px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-state-hover hover:text-foreground"
              >
                收起
              </button>
            </div>
            <div className="max-h-[calc(100vh-20rem)] space-y-0.5 overflow-y-auto p-2">
              <button
                type="button"
                onClick={() => applyFilterNow('deptId', 0)}
                className={cn(
                  'flex w-full cursor-pointer items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-xs transition-colors',
                  filters.deptId === 0
                    ? 'bg-state-active font-medium text-foreground'
                    : 'text-muted-foreground hover:bg-state-hover hover:text-foreground',
                )}
              >
                <Icon name="overview" size={13} className="shrink-0 opacity-75" />
                <span className="flex-1">全部部门</span>
                {filters.deptId === 0 && <Icon name="check" size={12} className="shrink-0" />}
              </button>
              {renderDeptBranch(deptTreeNodes)}
            </div>
          </aside>
        )}
        <div className="min-w-0 flex-1">
      <DataTable
        data={rows}
        columns={(() => {
          const cols: DataTableColumn<api.Account>[] = [
            {
              id: 'user',
              accessorFn: (r) => `${r.realName} ${r.username}`.trim(),
              header: '用户',
              enableHiding: false,
              meta: {
                label: '用户',
                cellClassName: 'ao-account-profile',
                exportValue: (r) => (r.realName ? `${r.realName} (${r.username})` : r.username),
              },
              cell: ({ row }) => {
                const r = row.original;
                return (
                  <div className="flex items-center gap-2.5">
                    <AccountAvatar memberID={r.id} avatar={r.avatar} />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate font-medium text-foreground">
                          {r.realName || r.username}
                        </span>
                        {r.id === session?.id && (
                          <Badge pill tone="info">当前账号</Badge>
                        )}
                      </div>
                      {r.realName && (
                        <div className="truncate font-mono text-[11px] text-subtle-foreground">
                          {r.username}
                        </div>
                      )}
                    </div>
                  </div>
                );
              },
            },
            {
              id: 'contact',
              accessorFn: (r) => [r.email, r.mobile].filter(Boolean).join(' / '),
              header: '联系方式',
              meta: { label: '联系方式', cellClassName: 'ao-account-contact' },
              cell: ({ row }) => {
                const r = row.original;
                return r.email || r.mobile ? (
                  <div className="space-y-0.5 text-xs">
                    {r.email && <div className="truncate text-foreground">{r.email}</div>}
                    {r.mobile && <div className="truncate font-mono text-[11px] text-muted-foreground">{r.mobile}</div>}
                  </div>
                ) : (
                  <span className="text-muted-foreground">—</span>
                );
              },
            },
            {
              id: 'role',
              accessorFn: (r) => roleNames.get(r.roleId) ?? String(r.roleId || ''),
              header: '角色',
              meta: { label: '角色' },
              cell: ({ row }) => {
                const roleLabel = roleNames.get(row.original.roleId) ?? (row.original.roleId ? `#${row.original.roleId}` : '');
                return roleLabel ? <Badge tone="neutral">{roleLabel}</Badge> : <span className="text-muted-foreground">—</span>;
              },
            },
            {
              id: 'dept',
              accessorFn: (r) => deptNames.get(r.deptId) ?? String(r.deptId || ''),
              header: '部门',
              meta: { label: '部门' },
              cell: ({ row }) => deptNames.get(row.original.deptId) ?? (row.original.deptId || '—'),
            },
            {
              id: 'status',
              accessorFn: (r) => r.status,
              header: '状态',
              meta: { label: '状态', exportValue: (r) => stateLabel(r.status) },
              cell: ({ row }) => <Status status={row.original.status} />,
            },
          ];
          if (hasActions) {
            cols.push({
              id: 'actions',
              header: '操作',
              enableSorting: false,
              enableHiding: false,
              meta: { label: '操作', align: 'right', pin: 'right', excludeFromExport: true },
              cell: ({ row }) => {
                const r = row.original;
                return (
                  <div className="admin-actions justify-end">
                    {canEdit && <Button onClick={() => { setDeleting(null); setStatusTarget(null); setEditing(r); setNotice(''); }}>编辑</Button>}
                    {session && api.mayToggleAccountStatus(access, session.id, r) && (
                      <Button onClick={() => { setEditing(null); setDeleting(null); setStatusTarget(r); setNotice(''); }}>
                        {r.status === 1 ? '停用' : '启用'}
                      </Button>
                    )}
                    {canDelete && r.id !== session?.id && (
                      <Button kind="destructive" onClick={() => { setEditing(null); setStatusTarget(null); setDeleting(r); setNotice(''); }}>删除</Button>
                    )}
                  </div>
                );
              },
            });
          }
          return cols;
        })()}
        getRowId={(r) => String(r.id)}
        ariaLabel="用户列表"
        storageKey="admin-users-table"
        enableColumnResizing
        exportFileName="auroraops-users"
        loading={result.isPending}
        refreshing={result.isFetching}
        onRefresh={() => void result.refetch()}
        error={result.error ? <Failed error={result.error} retry={() => void result.refetch()} /> : undefined}
        empty={{ title: '暂无用户', filtered: hasFilters, description: hasFilters ? '没有符合当前筛选条件的用户。' : '点击右上角「新建用户」创建首个组织账号。' }}
        toolbar={
          <FilterBar
            aria-label="筛选用户"
            onSubmit={(event) => {
              event.preventDefault();
              setPage(1);
              setFilters({
                ...draftFilters,
                username: draftFilters.username.trim(),
                email: draftFilters.email?.trim(),
                mobile: draftFilters.mobile?.trim(),
              });
            }}
          >
            {hasDeptSidebar && !deptTreeOpen && (
              <Button
                type="button"
                kind="secondary"
                onClick={() => setDeptTreeOpen(true)}
                aria-expanded={false}
              >
                <Icon name="filter" size={14} />
                <span>部门树</span>
                {filters.deptId > 0 && <Badge pill tone="info">1</Badge>}
              </Button>
            )}
            <SearchField
              value={draftFilters.username}
              onChange={(value) => updateFilter('username', value)}
              onClear={() => applyFilterNow('username', '')}
              placeholder="用户名或姓名…"
              ariaLabel="用户名或姓名"
              className="w-44 sm:w-48"
            />
            <Input
              type="search"
              value={draftFilters.email ?? ''}
              maxLength={128}
              onChange={(e) => updateFilter('email', e.target.value)}
              placeholder="邮箱"
              aria-label="邮箱"
              className="h-8 w-36 text-xs"
            />
            <Input
              type="search"
              inputMode="tel"
              value={draftFilters.mobile ?? ''}
              maxLength={32}
              onChange={(e) => updateFilter('mobile', e.target.value)}
              placeholder="手机号"
              aria-label="手机号"
              className="h-8 w-32 text-xs"
            />
            <SingleSelect
              label="账号状态"
              layout="inline"
              size="compact"
              value={draftFilters.status ?? 0}
              options={FILTER_STATUS_OPTIONS}
              onValueChange={(selected) =>
                applyFilterNow('status', selected === 1 || selected === 2 ? selected : undefined)
              }
            />
            {can('/role/list') && roles.data && (
              <SingleSelect
                label="角色"
                layout="inline"
                size="compact"
                value={draftFilters.roleId}
                options={roleSelectOptions}
                onValueChange={(roleId) => applyFilterNow('roleId', roleId)}
              />
            )}
            {canReadDepartments && departments.data && (
              <SingleSelect
                label="部门"
                layout="inline"
                size="compact"
                value={draftFilters.deptId}
                options={deptSelectOptions}
                onValueChange={(deptId) => applyFilterNow('deptId', deptId)}
              />
            )}
            <Button type="submit">查询</Button>
            {hasFilters && (
              <Button type="button" kind="quiet" onClick={clearAllFilters}>
                清除筛选
              </Button>
            )}
          </FilterBar>
        }
        toolbarActions={
          <SingleSelect
            label="每页条数"
            layout="inline"
            size="compact"
            align="end"
            value={pageSize}
            options={PAGE_SIZE_OPTIONS}
            onValueChange={(nextSize) => {
              setPageSize(nextSize);
              setPage(1);
            }}
          />
        }
        pagination={
          result.data
            ? {
                page,
                pageCount: result.data.pageCount,
                totalCount: result.data.totalCount,
                onPageChange: setPage,
              }
            : undefined
        }
      />
        </div>
      </div>
    </>}
  </Panel>;
}

export function AccountStatusDialog({ member, token, cancel, done }: {
  member: api.Account; token: string; cancel(): void; done(status: api.AccountStatus): void;
}) {
  const status = member.status === 1 ? 2 : 1;
  const action = status === 1 ? '启用' : '停用';
  const save = useMutation({ mutationFn: () => api.setAccountStatus(token, member.id, status), onSuccess: () => done(status) });
  useExpired(save.error);
  return <AdminDialog title={`${action}用户：${member.username}`} onClose={cancel} pending={save.isPending}>
    <section className="admin-editor">
      <p>{status === 2 ? '停用后，此用户无法登录，停用期间现有管理会话也会被拒绝。可以随时重新启用。' : '启用后，此用户可以使用现有密码登录，角色和部门不会改变。'}</p>
      {save.error && <Failed error={save.error} />}
      <div className="admin-actions ao-dialog-footer">
        <Button data-dialog-focus onClick={cancel} disabled={save.isPending}>取消</Button>
        <Button kind="primary" onClick={() => save.mutate()} disabled={save.isPending}>{save.isPending ? '正在处理…' : `确认${action}`}</Button>
      </div>
    </section>
  </AdminDialog>;
}

export function AccountEditor({ value, token, self, roles, departments, departmentError, retryDepartments, cancel, done }: {
  value: api.Account; token: string; self: boolean; roles: api.Role[];
  departments?: api.Department[] | null; departmentError?: unknown; retryDepartments?: () => void; cancel(): void; done(): void;
}) {
  const [draft, setDraft] = useState(value);
  const [password, setPassword] = useState('');
  const [validation, setValidation] = useState('');
  const save = useMutation({ mutationFn: () => api.saveAccount(token, { ...draft, username: draft.username.trim() }, password), onSuccess: done });
  useExpired(save.error);
  function submit(event: FormEvent) {
    event.preventDefault();
    if (save.isPending) return;
    if (!draft.username.trim() || !draft.roleId) return setValidation('请填写用户名并选择角色。');
    if ((!value.id || password) && (password.trim().length < 12 || new TextEncoder().encode(password).length > 72)) {
      return setValidation('密码至少需要 12 个字符，且不能超过 72 字节。');
    }
    setValidation('');
    save.mutate();
  }
  const choices = roles.filter((role) => role.status === 1 || role.id === value.roleId);
  const deptRows = api.flatten(departments);
  return <AdminDialog title={value.id ? '编辑用户' : '新建用户'} onClose={cancel} pending={save.isPending} dirty={areDraftsDifferent(value, draft) || Boolean(password)}>
    <form className="admin-editor" onSubmit={submit} autoComplete="off">
    {validation && <Feedback title="请检查输入">{validation}</Feedback>}
    {Boolean(departmentError) && <div className="admin-actions" role="status">部门选项加载失败，保存将保留原部门。
      {retryDepartments && <Button onClick={retryDepartments}>重试部门选项</Button>}</div>}
    {save.error && <Failed error={save.error} />}
    <fieldset disabled={save.isPending} className="ao-form-grid">
      <FormField label="用户名" htmlFor="user-editor-username" required>
        <Input id="user-editor-username" required maxLength={64} readOnly={Boolean(value.id)} value={draft.username} onChange={(e) => setDraft({ ...draft, username: e.target.value })} />
      </FormField>
      <FormField label="姓名" htmlFor="user-editor-realname">
        <Input id="user-editor-realname" data-dialog-focus={value.id ? true : undefined} maxLength={64} value={draft.realName} onChange={(e) => setDraft({ ...draft, realName: e.target.value })} />
      </FormField>
      <SingleSelect
        label="角色"
        required
        disabled={self || save.isPending}
        placeholder="选择角色"
        value={draft.roleId > 0 ? draft.roleId : undefined}
        options={[
          ...(!choices.some((role) => role.id === value.roleId) && value.roleId > 0
            ? [{ value: value.roleId, label: `当前角色（#${value.roleId}）` }]
            : []),
          ...choices.map((role) => ({
            value: role.id,
            label: `${role.name}${role.status !== 1 ? '（停用）' : ''}`,
          })),
        ]}
        onValueChange={(roleId) => setDraft({ ...draft, roleId })}
      />
      {departments !== undefined && (
        <SingleSelect
          label="部门"
          disabled={save.isPending}
          value={draft.deptId}
          options={[
            { value: 0, label: '不指定' },
            ...(value.deptId > 0 && !deptRows.some(({ item }) => item.value === value.deptId)
              ? [{ value: value.deptId, label: `当前部门（#${value.deptId}）` }]
              : []),
            ...deptRows.map(({ item, depth }) => ({
              value: item.value,
              label: `${'　'.repeat(depth)}${item.label}`,
            })),
          ]}
          onValueChange={(deptId) => setDraft({ ...draft, deptId })}
        />
      )}
      <StateField value={draft.status} onChange={(status) => setDraft({ ...draft, status })} disabled={self || save.isPending} />
      <FormField label={value.id ? '新密码（留空则不改）' : '初始密码'} htmlFor="user-editor-password" required={!value.id}>
        <Input id="user-editor-password" type="password" autoComplete="new-password" required={!value.id}
          value={password} onChange={(e) => setPassword(e.target.value)} />
      </FormField>
      <FormField label="邮箱" htmlFor="user-editor-email">
        <Input id="user-editor-email" type="email" maxLength={128} value={draft.email} onChange={(e) => setDraft({ ...draft, email: e.target.value })} />
      </FormField>
      <FormField label="手机" htmlFor="user-editor-mobile">
        <Input id="user-editor-mobile" type="tel" maxLength={32} value={draft.mobile} onChange={(e) => setDraft({ ...draft, mobile: e.target.value })} />
      </FormField>
      <FormField label="备注" htmlFor="user-editor-remark" className="ao-form-full-row">
        <Input id="user-editor-remark" maxLength={255} value={draft.remark} onChange={(e) => setDraft({ ...draft, remark: e.target.value })} />
      </FormField>
    </fieldset>
    <FormActions saving={save.isPending} cancel={cancel} text="保存用户" />
  </form></AdminDialog>;
}
