import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '../../api/client';
import { Badge, Button, Empty, Feedback, PendingRows } from '../../components/ui';
import { useSession } from '../../state/session';
import { useAccess } from '../../state/access';
import * as api from './data';
import './admin.css';

const stateLabel = (status: number) => status === 1 ? '启用' : status === 2 ? '停用' : '未知';
const menuType = (type: number) => ({ 1: '目录', 2: '菜单', 3: '按钮' })[type as 1 | 2 | 3] ?? '未知';
const newRole: api.Role = { id: 0, name: '', key: '', dataScope: 1, customDept: '', pid: 0, remark: '', sort: 10, status: 1 };
const newAccount: api.Account = { id: 0, username: '', realName: '', roleId: 0, deptId: 0, status: 1, avatar: '', sex: 3, email: '', mobile: '', remark: '' };

export function Panel({ title, subtitle, actions, children }: { title: string; subtitle: string; actions?: ReactNode; children: ReactNode }) {
  return <section className="admin-panel">
    <header className="admin-heading"><div><h1>{title}</h1><p>{subtitle}</p></div>{actions}</header>
    {children}
  </section>;
}
export function Table({ headers, children }: { headers: string[]; children: ReactNode }) {
  return <div className="admin-table-scroll" tabIndex={0} role="region" aria-label="管理数据表（可横向滚动）"><table className="admin-table">
    <thead><tr>{headers.map((name) => <th key={name} scope="col">{name}</th>)}</tr></thead>
    <tbody>{children}</tbody>
  </table></div>;
}
export function Status({ status }: {status: number}) {
  return <Badge tone={status === 1 ? 'positive' : 'neutral'}>{stateLabel(status)}</Badge>;
}
export function Pager({ page, count, total, setPage }: { page: number; count: number; total: number; setPage(value: number): void }) {
  return <nav className="admin-pager" aria-label="分页">
    <span>共 {total} 条 · 第 {page} / {Math.max(count, 1)} 页</span>
    <Button onClick={() => setPage(page - 1)} disabled={page <= 1}>上一页</Button>
    <Button onClick={() => setPage(page + 1)} disabled={page >= count}>下一页</Button>
  </nav>;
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
export function StateField({ value, onChange, disabled = false }: { value: number; onChange(value: number): void; disabled?: boolean }) {
  return <label>状态<select value={value} onChange={(event) => onChange(Number(event.target.value))} disabled={disabled}>
    <option value={1}>启用</option><option value={2}>停用</option>
  </select></label>;
}

export function MenuAdminPage() {
  const { session } = useSession();
  const access = useAccess();
  const { can } = access;
  const { editMenu } = api.adminCapabilities(access);
  const [editing, setEditing] = useState<api.Menu | null>(null);
  const [notice, setNotice] = useState('');
  const allowed = can('/menu/list');
  const result = useQuery({
    queryKey: ['admin-menu-list', session?.id], enabled: Boolean(session && allowed),
    queryFn: ({ signal }) => api.menus({ token: session!.token, signal }),
  });
  useExpired(result.error);
  const rows = api.flatten(result.data?.list);
  return <Panel title="菜单管理" subtitle="查看菜单层级、路由和对应权限。">
    {notice && <p role="status">{notice}</p>}
    {editing && editMenu && <MenuEditor key={editing.id} value={editing} token={session!.token} cancel={() => setEditing(null)}
      done={() => { setEditing(null); setNotice('菜单已保存。'); void result.refetch(); }} />}
    {!allowed ? <Unavailable /> : result.isPending ? <PendingRows /> : result.error ? <Failed error={result.error} retry={() => void result.refetch()} /> :
      rows.length === 0 ? <Empty title="暂无菜单" text="系统尚未配置菜单。" /> :
      <Table headers={['菜单名称', '类型', '路径', '权限标识', '状态', ...(editMenu ? ['操作'] : [])]}>
        {rows.map(({ item, depth }) => <tr key={item.id}><td style={{ paddingInlineStart: 16 + depth * 18 }}>{item.title}</td>
          <td>{menuType(item.type)}</td><td><code>{item.path || '—'}</code></td>
          <td className="admin-long"><code>{item.permissions || '—'}</code></td><td><Status status={item.status} /></td>
          {editMenu && <td><Button onClick={() => { setNotice(''); setEditing(item); }}>编辑</Button></td>}</tr>)}
      </Table>}
  </Panel>;
}

function MenuEditor({ value, token, cancel, done }: { value: api.Menu; token: string; cancel(): void; done(): void }) {
  const [draft, setDraft] = useState({ title: value.title, sort: value.sort, remark: value.remark ?? '', status: value.status });
  const query = useQueryClient();
  const save = useMutation({ mutationFn: () => api.saveMenu(token, value, draft), onSuccess: () => {
    void query.invalidateQueries({ queryKey: ['workspace-access'] });
    void query.invalidateQueries({ queryKey: ['admin-grant-menu-tree'] });
    done();
  } });
  useExpired(save.error);
  return <form className="admin-editor" onSubmit={(event) => { event.preventDefault(); if (!save.isPending && draft.title.trim()) save.mutate(); }}>
    <h2>编辑菜单</h2><p>仅修改显示信息及状态。关闭菜单也会撤销它授予的权限，不更改路由或权限规则。</p>
    {save.error && <Failed error={save.error} />}
    <fieldset className="admin-fields" disabled={save.isPending}>
      <label>菜单名称<input value={draft.title} required maxLength={64} onChange={(e) => setDraft({ ...draft, title: e.target.value })} /></label>
      <label>排序<input type="number" value={draft.sort} required onChange={(e) => setDraft({ ...draft, sort: Number(e.target.value) })} /></label>
      <StateField value={draft.status} onChange={(status) => setDraft({ ...draft, status })} />
      <label>备注<input value={draft.remark} maxLength={255} onChange={(e) => setDraft({ ...draft, remark: e.target.value })} /></label>
    </fieldset>
    <div className="admin-actions"><Button kind="primary" type="submit" disabled={save.isPending}>保存菜单</Button>
      <Button onClick={cancel} disabled={save.isPending}>取消</Button></div>
  </form>;
}

export function DeleteConfirmation({ kind, label, action, cancel, done }: {
  kind: '用户' | '角色'; label: string; action(): Promise<unknown>; cancel(): void; done(): void;
}) {
  const mutation = useMutation({ mutationFn: action, onSuccess: done });
  useExpired(mutation.error);
  return <section className="admin-editor" aria-label={`确认删除${kind}`}>
    <h2>删除{kind}：{label}</h2>
    <p>此操作无法撤回。{kind === '角色' && '仍有用户绑定该角色时，服务端会拒绝删除。'}</p>
    {mutation.error && <Failed error={mutation.error} />}
    <div className="admin-actions">
      <Button kind="primary" disabled={mutation.isPending} onClick={() => mutation.mutate()}>确认删除</Button>
      <Button onClick={cancel} disabled={mutation.isPending} autoFocus>取消</Button>
    </div>
  </section>;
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
  return <Panel title="角色管理" subtitle="维护角色，按菜单检查或分配操作权限。"
    actions={allowed && canEdit && <Button kind="primary" onClick={() => { setGranting(null); setDeleting(null); setEditing(newRole); setNotice(''); }}>新建角色</Button>}>
    {!allowed ? <Unavailable /> : <>
      {notice && <p role="status" className="admin-notice">{notice}</p>}
      {editing && canEdit && <RoleEditor key={editing.id} value={editing} token={session!.token}
        cancel={() => setEditing(null)} done={() => complete('角色已保存。')} />}
      {granting && canReview && <GrantEditor key={granting.id} role={granting} token={session!.token}
        writable={writeGrants}
        cancel={() => setGranting(null)} done={() => complete('角色权限已保存。')} />}
      {deleting && canDelete && roleId !== null && deleting.id !== roleId && <DeleteConfirmation key={deleting.id} kind="角色" label={deleting.name}
        action={() => api.deleteRole(session!.token, deleting.id)} cancel={() => setDeleting(null)} done={() => complete('角色已删除。', rows.length === 1)} />}
      {result.isPending ? <PendingRows /> : result.error ? <Failed error={result.error} retry={() => void result.refetch()} /> :
        rows.length === 0 ? <Empty title="暂无角色" text="没有符合条件的角色。" /> :
          <Table headers={['角色名称', '权限标识', '状态', '备注', '操作']}>
            {rows.map((role) => <tr key={role.id}>
              <td>{role.name}</td><td><code>{role.key}</code></td><td><Status status={role.status} /></td><td>{role.remark || '—'}</td>
              <td><div className="admin-actions">
                {canEdit && role.id !== roleId && <Button onClick={() => { setGranting(null); setDeleting(null); setEditing(role); setNotice(''); }}>编辑</Button>}
                {access.isSuper && role.id === roleId ? <Badge tone="positive">全部权限</Badge> :
                  canReview && <Button onClick={() => { setEditing(null); setDeleting(null); setGranting(role); setNotice(''); }}>权限</Button>}
                {canDelete && roleId !== null && role.id !== roleId && <Button onClick={() => {
                  setEditing(null); setGranting(null); setDeleting(role); setNotice('');
                }}>删除</Button>}
              </div></td></tr>)}
          </Table>}
      {result.data && <Pager page={page} count={result.data.pageCount} total={result.data.totalCount} setPage={setPage} />}
    </>}
  </Panel>;
}

function RoleEditor({ value, token, cancel, done }: { value: api.Role; token: string; cancel(): void; done(): void }) {
  const [draft, setDraft] = useState(value);
  const save = useMutation({ mutationFn: (next: api.Role) => api.saveRole(token, next), onSuccess: done });
  useExpired(save.error);
  function submit(event: FormEvent) {
    event.preventDefault();
    if (save.isPending || !draft.name.trim() || !draft.key.trim()) return;
    save.mutate({ ...draft, name: draft.name.trim(), key: draft.key.trim() });
  }
  return <form className="admin-editor" onSubmit={submit}>
    <h2>{value.id ? '编辑角色' : '新建角色'}</h2>
    {save.error && <Failed error={save.error} />}
    <fieldset disabled={save.isPending} className="admin-fields">
      <label>角色名称<input required value={draft.name} maxLength={64} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></label>
      <label>权限标识<input required value={draft.key} readOnly={Boolean(value.id)} maxLength={64} pattern="[a-zA-Z0-9_-]+" onChange={(e) => setDraft({ ...draft, key: e.target.value })} /></label>
      <StateField value={draft.status} onChange={(status) => setDraft({ ...draft, status })} />
      <label>排序<input type="number" required value={draft.sort} onChange={(e) => setDraft({ ...draft, sort: Number(e.target.value) })} /></label>
      <label>备注<input value={draft.remark} maxLength={255} onChange={(e) => setDraft({ ...draft, remark: e.target.value })} /></label>
    </fieldset>
    <div className="admin-actions"><Button kind="primary" type="submit" disabled={save.isPending}>保存角色</Button>
      <Button onClick={cancel} disabled={save.isPending}>取消</Button></div>
  </form>;
}

function GrantEditor({ role, token, writable, cancel, done }: { role: api.Role; token: string; writable: boolean; cancel(): void; done(): void }) {
  const { session } = useSession();
  const available = useQuery({ queryKey: ['admin-grant-menu-tree', session?.id], queryFn: ({ signal }) => api.menus({ token, signal }) });
  const granted = useQuery({ queryKey: ['admin-role-grants', session?.id, role.id], queryFn: ({ signal }) => api.grants({ token, signal }, role.id), staleTime: 0, refetchOnWindowFocus: false });
  const [draft, setDraft] = useState<Set<number> | null>(null);
  const save = useMutation({ mutationFn: (ids: number[]) => api.saveGrants(token, role.id, ids), onSuccess: () => { void granted.refetch(); done(); } });
  useExpired(available.error, granted.error, save.error);
  const rows = api.flatten(available.data?.list);
  const current = new Set(granted.data?.menuIds ?? []);
  const selected = draft ?? current;
  const modified = selected.size !== current.size || [...selected].some((id) => !current.has(id));
  const error = available.error ?? granted.error;
  const loaded = available.isSuccess && granted.isSuccess && !granted.isFetching && !available.isFetching;
  function update(id: number, checked: boolean) {
    setDraft((existing) => { return api.toggleGrant(existing ?? current, id, checked); });
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (writable && loaded && modified && !save.isPending) save.mutate([...selected].sort((a, b) => a - b));
  }
  return <form className="admin-editor" onSubmit={submit}>
    <h2>{role.name} · 菜单权限</h2>
    <p>{writable ? '逐项勾选，保存后才会生效。子菜单授权不会给父目录额外操作权限。' : '当前为只读查看。'}</p>
    {error ? <Failed error={error} retry={() => { void available.refetch(); void granted.refetch(); }} /> : !loaded ? <PendingRows /> :
      <fieldset className="admin-tree" disabled={!writable || save.isPending}><legend>菜单权限清单</legend>
        {rows.length === 0 && <p>没有可选菜单。</p>}
        {rows.map(({item, depth}) => <label key={item.id} style={{ paddingInlineStart: depth * 18 }}>
          <input type="checkbox" checked={selected.has(item.id)} onChange={(e) => update(item.id, e.target.checked)} />
          {item.title} <small>{menuType(item.type)}{item.status === 2 ? ' · 停用' : ''}</small>
          {item.permissions && <code className="admin-long">{item.permissions}</code>}
        </label>)}
      </fieldset>}
    {save.error && <Failed error={save.error} />}
    <div className="admin-actions">{writable && <Button kind="primary" type="submit" disabled={!modified || !loaded || save.isPending}>保存权限</Button>}
      <Button onClick={cancel} disabled={save.isPending}>{writable ? '取消' : '关闭'}</Button></div>
  </form>;
}

export function UserAdminPage() {
  const { session } = useSession();
  const access = useAccess();
  const { can } = access;
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState(0);
  const [deptFilter, setDeptFilter] = useState(0);
  const [filters, setFilters] = useState<api.AccountFilters>({ username: '', roleId: 0, deptId: 0 });
  const [editing, setEditing] = useState<api.Account | null>(null);
  const [deleting, setDeleting] = useState<api.Account | null>(null);
  const [notice, setNotice] = useState('');
  const allowed = can('/member/list');
  const { editAccount: canEdit, deleteAccount: canDelete } = api.adminCapabilities(access);
  const canReadDepartments = can('/dept/option');
  const permitted = {
    ...filters, roleId: can('/role/list') ? filters.roleId : 0, deptId: canReadDepartments ? filters.deptId : 0,
  };
  const result = useQuery({
    queryKey: ['admin-account-list', session?.id, page, permitted], enabled: Boolean(session && allowed),
    queryFn: ({ signal }) => api.accounts({ token: session!.token, signal }, page, permitted),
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
  return <Panel title="用户管理" subtitle="查看组织账户、状态和所属角色。"
    actions={allowed && canEdit && <Button kind="primary" onClick={() => { setDeleting(null); setEditing(newAccount); setNotice(''); }}>新建用户</Button>}>
    {!allowed ? <Unavailable /> : <>
      {notice && <p role="status" className="admin-notice">{notice}</p>}
      {editing && canEdit && (roles.error ? <Failed error={roles.error} retry={() => void roles.refetch()} /> :
        !roles.data ? <PendingRows /> : <AccountEditor key={editing.id} value={editing} token={session!.token} self={editing.id === session!.id}
          roles={roles.data} departments={departments.data?.list} cancel={() => setEditing(null)} done={() => {
            setEditing(null); setNotice('用户已保存。'); void result.refetch();
          }} />)}
      {deleting && canDelete && session && deleting.id !== session.id && <DeleteConfirmation key={deleting.id} kind="用户" label={deleting.username}
        action={() => api.deleteAccount(session.token, deleting.id)} cancel={() => setDeleting(null)} done={() => {
          setDeleting(null); setNotice('用户已删除。');
          if (page > 1 && rows.length === 1) setPage(page - 1); else void result.refetch();
        }} />}
      <form className="admin-search" onSubmit={(event) => { event.preventDefault(); setPage(1); setFilters({ username: search.trim(), roleId: roleFilter, deptId: deptFilter }); }}>
        <label>按用户名或姓名查找<input type="search" value={search} maxLength={64} onChange={(e) => setSearch(e.target.value)} /></label>
        {can('/role/list') && roles.data && <label>角色<select value={roleFilter} onChange={(e) => setRoleFilter(Number(e.target.value))}>
          <option value={0}>全部角色</option>{roles.data.map((role) => <option key={role.id} value={role.id}>{role.name}</option>)}
        </select></label>}
        {canReadDepartments && departments.data && <label>部门<select value={deptFilter} onChange={(e) => setDeptFilter(Number(e.target.value))}>
          <option value={0}>全部部门</option>{api.flatten(departments.data.list).map(({ item, depth }) =>
            <option key={item.value} value={item.value}>{'　'.repeat(depth)}{item.label}</option>)}
        </select></label>}
        <Button type="submit">查询</Button>
      </form>
      {result.isPending ? <PendingRows /> : result.error ? <Failed error={result.error} retry={() => void result.refetch()} /> :
        rows.length === 0 ? <Empty title="暂无用户" text="没有符合条件的用户。" /> :
          <Table headers={['用户名', '姓名', '角色', '部门', '状态', '操作']}>
            {rows.map((row) => <tr key={row.id}><td>{row.username}</td><td>{row.realName || '—'}</td>
              <td>{roleNames.get(row.roleId) ?? (row.roleId || '—')}</td><td>{deptNames.get(row.deptId) ?? (row.deptId || '—')}</td>
              <td><Status status={row.status} /></td><td><div className="admin-actions">
                {canEdit && <Button onClick={() => { setDeleting(null); setEditing(row); setNotice(''); }}>编辑</Button>}
                {canDelete && row.id !== session?.id && <Button onClick={() => { setEditing(null); setDeleting(row); setNotice(''); }}>删除</Button>}
              </div></td></tr>)}
          </Table>}
      {result.data && <Pager page={page} count={result.data.pageCount} total={result.data.totalCount} setPage={setPage} />}
    </>}
  </Panel>;
}

export function AccountEditor({ value, token, self, roles, departments, cancel, done }: {
  value: api.Account; token: string; self: boolean; roles: api.Role[];
  departments?: api.Department[] | null; cancel(): void; done(): void;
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
  return <form className="admin-editor" onSubmit={submit} autoComplete="off">
    <h2>{value.id ? '编辑用户' : '新建用户'}</h2>
    {validation && <Feedback title="请检查输入">{validation}</Feedback>}
    {save.error && <Failed error={save.error} />}
    <fieldset disabled={save.isPending} className="admin-fields">
      <label>用户名<input required maxLength={64} readOnly={Boolean(value.id)} value={draft.username} onChange={(e) => setDraft({ ...draft, username: e.target.value })} /></label>
      <label>姓名<input maxLength={64} value={draft.realName} onChange={(e) => setDraft({ ...draft, realName: e.target.value })} /></label>
      <label>角色<select required disabled={self} value={draft.roleId || ''} onChange={(e) => setDraft({ ...draft, roleId: Number(e.target.value) })}>
        <option value="" disabled>选择角色</option>
        {!choices.some((role) => role.id === value.roleId) && value.roleId > 0 && <option value={value.roleId}>当前角色（#{value.roleId}）</option>}
        {choices.map((role) => <option key={role.id} value={role.id}>{role.name}{role.status !== 1 ? '（停用）' : ''}</option>)}
      </select></label>
      {departments !== undefined && <label>部门<select value={draft.deptId} onChange={(e) => setDraft({ ...draft, deptId: Number(e.target.value) })}>
        <option value={0}>不指定</option>
        {value.deptId > 0 && !deptRows.some(({ item }) => item.value === value.deptId) && <option value={value.deptId}>当前部门（#{value.deptId}）</option>}
        {deptRows.map(({ item, depth }) => <option key={item.value} value={item.value}>{'　'.repeat(depth)}{item.label}</option>)}
      </select></label>}
      <StateField value={draft.status} onChange={(status) => setDraft({ ...draft, status })} disabled={self} />
      <label>{value.id ? '新密码（留空则不改）' : '初始密码'}<input type="password" autoComplete="new-password" required={!value.id}
        value={password} onChange={(e) => setPassword(e.target.value)} /></label>
      <label>邮箱<input type="email" maxLength={128} value={draft.email} onChange={(e) => setDraft({ ...draft, email: e.target.value })} /></label>
      <label>手机<input type="tel" maxLength={32} value={draft.mobile} onChange={(e) => setDraft({ ...draft, mobile: e.target.value })} /></label>
      <label>备注<input maxLength={255} value={draft.remark} onChange={(e) => setDraft({ ...draft, remark: e.target.value })} /></label>
    </fieldset>
    <div className="admin-actions"><Button kind="primary" type="submit" disabled={save.isPending}>保存用户</Button>
      <Button onClick={cancel} disabled={save.isPending}>取消</Button></div>
  </form>;
}
