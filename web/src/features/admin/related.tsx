import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Button, Empty, PendingRows } from '../../components/ui';
import { useAccess } from '../../state/access';
import { useSession } from '../../state/session';
import { deviceId } from '../devices/device-model';
import { AdminDialog, areDraftsDifferent, FormActions } from './AdminDialog';
import * as api from './data';
import { Failed, Pager, Panel, StateField, Status, Table, Unavailable, useExpired } from './index';

const newDept: api.DeptRecord = { id: 0, pid: 0, name: '', code: '', type: '', leader: '', phone: '', email: '', level: 1, tree: '', sort: 10, status: 1 };
const newPost: api.PostRecord = { id: 0, name: '', code: '', remark: '', sort: 10, status: 1 };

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
    queryKey: ['admin-depts', session?.id], enabled: Boolean(token && allowed),
    queryFn: ({ signal }) => api.deptRecords({ token: token!, signal }),
  });
  useExpired(records.error);
  const rows = api.departmentRows(records.data?.list ?? []);
  return <Panel title="部门管理" subtitle="维护部门层级、代码和联系人。"
    actions={edit && <Button kind="primary" onClick={() => { setSaved(false); setEditing(newDept); }}>新建根部门</Button>}>
    {!allowed ? <Unavailable /> : <>
      {saved && <p role="status">部门已保存。</p>}
      {editing && edit && token && <DeptEditor key={editing.id + ':' + editing.pid} value={editing} token={token}
        cancel={() => setEditing(null)} done={() => {
          setEditing(null); setSaved(true);
          void query.invalidateQueries({ queryKey: ['admin-account-departments'] });
          void records.refetch();
        }} />}
      {records.isPending ? <PendingRows /> : records.error ? <Failed error={records.error} retry={() => void records.refetch()} /> :
        !rows.length ? <Empty title="暂无部门" /> :
          <Table headers={['部门名称', '编码', '负责人', '联系电话', '状态', ...(edit ? ['操作'] : [])]}>
            {rows.map(({row, depth, orphan}) => <tr key={row.id}>
              <td style={{ paddingInlineStart: 16 + Math.min(depth, 10) * 16 }}>{row.name}{orphan && '（上级异常）'}</td>
              <td>{row.code || '—'}</td><td>{row.leader || '—'}</td><td>{row.phone || '—'}</td><td><Status status={row.status} /></td>
              {edit && <td><div className="admin-actions">
                <Button onClick={() => { setSaved(false); setEditing(row); }}>编辑</Button>
                {!orphan && row.status === 1 && depth < 10 && <Button onClick={() => {
                  setSaved(false);
                  setEditing({ ...newDept, pid: row.id, tree: `${row.tree}tr_${row.id} `, level: row.level + 1 });
                }}>新增子部门</Button>}
              </div></td>}
            </tr>)}
          </Table>}
    </>}
  </Panel>;
}

function DeptEditor({ value, token, cancel, done }: { value: api.DeptRecord; token: string; cancel(): void; done(): void }) {
  const [draft, setDraft] = useState(value);
  const [validation, setValidation] = useState('');
  const action = useMutation({ mutationFn: () => api.saveDept(token, { ...draft, name: draft.name.trim(), code: draft.code.trim() }), onSuccess: done });
  useExpired(action.error);
  return <AdminDialog title={draft.id ? '编辑部门' : draft.pid ? '新增子部门' : '新建根部门'} onClose={cancel} pending={action.isPending} dirty={areDraftsDifferent(value, draft)}>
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
      <StateField value={draft.status} onChange={(status) => setDraft({ ...draft, status })} />
    </fieldset>
    <FormActions saving={action.isPending} cancel={cancel} text="保存部门" />
  </form></AdminDialog>;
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
    queryKey: ['admin-posts', session?.id, page], enabled: Boolean(token && allowed),
    queryFn: ({ signal }) => api.postRecords({ token: token!, signal }, page),
  });
  useExpired(records.error);
  const rows = records.data?.list ?? [];
  return <Panel title="岗位管理" subtitle="维护岗位编码、状态和备注。"
    actions={edit && <Button kind="primary" onClick={() => { setSaved(false); setEditing(newPost); }}>新建岗位</Button>}>
    {!allowed ? <Unavailable /> : <>
      {saved && <p role="status">岗位已保存。</p>}
      {editing && edit && token && <PostEditor key={editing.id} value={editing} token={token}
        cancel={() => setEditing(null)} done={() => { setEditing(null); setSaved(true); void records.refetch(); }} />}
      {records.isPending ? <PendingRows /> : records.error ? <Failed error={records.error} retry={() => void records.refetch()} /> :
        !rows.length ? <Empty title="暂无岗位" /> :
          <Table headers={['岗位名称', '编码', '排序', '状态', '备注', ...(edit ? ['操作'] : [])]}>
            {rows.map((row) => <tr key={row.id}><td>{row.name}</td><td>{row.code}</td><td>{row.sort}</td>
              <td><Status status={row.status} /></td><td>{row.remark || '—'}</td>
              {edit && <td><Button onClick={() => { setSaved(false); setEditing(row); }}>编辑</Button></td>}</tr>)}
          </Table>}
      {records.data && <Pager page={page} count={records.data.pageCount} total={records.data.totalCount} setPage={setPage} />}
    </>}
  </Panel>;
}

function PostEditor({ value, token, cancel, done }: { value: api.PostRecord; token: string; cancel(): void; done(): void }) {
  const [draft, setDraft] = useState(value);
  const [validation, setValidation] = useState('');
  const action = useMutation({ mutationFn: () => api.savePost(token, { ...draft, name: draft.name.trim(), code: draft.code.trim() }), onSuccess: done });
  useExpired(action.error);
  return <AdminDialog title={draft.id ? '编辑岗位' : '新建岗位'} onClose={cancel} pending={action.isPending} dirty={areDraftsDifferent(value, draft)}>
    <form className="admin-editor" onSubmit={(event) => {
      event.preventDefault();
      if (action.isPending) return;
      if (!draft.name.trim() || !draft.code.trim()) return setValidation('岗位名称和编码不能只有空格。');
      setValidation('');
      action.mutate();
    }}>
    {validation && <p className="ao-admin-error" role="alert">{validation}</p>}
    {action.error && <Failed error={action.error} />}
    <fieldset className="admin-fields" disabled={action.isPending}>
      <label>岗位名称<input required maxLength={64} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></label>
      <label>岗位编码<input required maxLength={64} value={draft.code} onChange={(e) => setDraft({ ...draft, code: e.target.value })} /></label>
      <label>排序<input type="number" required value={draft.sort} onChange={(e) => setDraft({ ...draft, sort: Number(e.target.value) })} /></label>
      <StateField value={draft.status} onChange={(status) => setDraft({ ...draft, status })} />
      <label>备注<input maxLength={255} value={draft.remark} onChange={(e) => setDraft({ ...draft, remark: e.target.value })} /></label>
    </fieldset>
    <FormActions saving={action.isPending} cancel={cancel} text="保存岗位" />
  </form></AdminDialog>;
}

export function HardwarePage() {
  const { session } = useSession();
  const { can, canDeviceDetail } = useAccess();
  const [name, setName] = useState('');
  const [keyword, setKeyword] = useState('');
  const [page, setPage] = useState(1);
  const allowed = can('/opsHardware/overview');
  const records = useQuery({
    queryKey: ['admin-hardware', session?.id, page, keyword], enabled: Boolean(session && allowed),
    queryFn: ({ signal }) => api.hardwareRecords({ token: session!.token, signal }, page, keyword),
  });
  useExpired(records.error);
  const rows = records.data?.list ?? [];
  return <Panel title="硬件管理" subtitle="查看服务端已登记的硬件信息。">
    {!allowed ? <Unavailable /> : <>
      <form className="admin-search" onSubmit={(e) => { e.preventDefault(); setPage(1); setKeyword(name.trim()); }}>
        <label>按设备名、主机名或 IP 查找<input type="search" maxLength={128} value={name} onChange={(e) => setName(e.target.value)} /></label>
        <Button type="submit">查询</Button>
      </form>
      {records.isPending ? <PendingRows /> : records.error ? <Failed error={records.error} retry={() => void records.refetch()} /> :
        !rows.length ? <Empty title="暂无匹配设备" /> :
          <Table headers={['设备', 'IP', '平台', 'CPU', 'GPU', '内存', '磁盘']}>
            {rows.map((row) => {
              const id = deviceId(String(row.deviceId));
              const title = row.deviceName || row.hostname || `#${row.deviceId}`;
              return <tr key={row.deviceId}><td>{id && canDeviceDetail() ? <Link to={`/devices/${id}`}>{title}</Link> : title}</td>
                <td><code>{row.ip || '—'}</code></td><td>{[row.osName, row.architecture].filter(Boolean).join(' · ') || '—'}</td>
                {[row.cpu, row.gpu, row.memory, row.disk].map((summary, index) => <td key={index} className="admin-long">{summary || '—'}</td>)}
              </tr>;
            })}
          </Table>}
      {records.data && <Pager page={page} count={records.data.pageCount} total={records.data.totalCount} setPage={setPage} />}
    </>}
  </Panel>;
}
