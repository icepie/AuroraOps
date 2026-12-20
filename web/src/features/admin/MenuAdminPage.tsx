import { useMemo, useRef, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertBanner, Badge, Button, cn, Icon } from '../../components/ui';
import { DataTable, FilterBar, SearchField, SingleSelect, type DataTableColumn, type SingleSelectOption } from '../../components/patterns';
import { FilePicker } from '../../components/bb';
import { useSession } from '../../state/session';
import { useAccess } from '../../state/access';
import { AdminDialog, areDraftsDifferent, FormActions } from './AdminDialog';
import { Failed, Panel, StateField, Status, Unavailable, useExpired } from './index';
import * as api from './data';
import { menuDraft, menuIcons, menuPayload, readMenuIcon, visibleMenus, type MenuDraft } from './menu-model';

type Target = { value: api.Menu | null; pid?: number; parent?: string; buttonOnly?: boolean };
const types: Record<number, string> = { 1: '目录', 2: '页面', 3: '按钮权限' };
const iconFor = (key?: string) => menuIcons[key as keyof typeof menuIcons];

function MenuIcon({ item }: { item: { icon?: string; iconData?: string } }) {
  const icon = iconFor(item.icon);
  if (item.iconData && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(item.iconData)) {
    return <img className="ao-menu-icon-preview" src={item.iconData} alt="" width={20} height={20} />;
  }
  return <Icon name={icon?.icon ?? 'rows'} />;
}

export function MenuAdminPage() {
  const { session } = useSession();
  const access = useAccess();
  const query = useQueryClient();
  const allowed = access.can('/menu/list');
  const { editMenu } = api.adminCapabilities(access);
  const canDelete = access.isSuper && access.can('/menu/delete', 'POST');
  const [target, setTarget] = useState<Target | null>(null);
  const [deleting, setDeleting] = useState<api.Menu | null>(null);
  const [notice, setNotice] = useState('');
  const [keyword, setKeyword] = useState('');
  const [collapsed, setCollapsed] = useState(new Set<number>());
  const result = useQuery({
    queryKey: ['admin-menu-list', session?.id], enabled: Boolean(session && allowed),
    queryFn: ({ signal }) => api.menus({ token: session!.token, signal }),
  });
  useExpired(result.error);
  const data = result.data?.list ?? [];
  const rows = useMemo(() => visibleMenus(data, keyword, collapsed), [data, keyword, collapsed]);
  function changed(message: string) {
    setTarget(null); setDeleting(null); setNotice(message);
    void query.invalidateQueries({ queryKey: ['admin-menu-list'] });
    void query.invalidateQueries({ queryKey: ['admin-grant-menu-tree'] });
    void query.invalidateQueries({ queryKey: ['workspace-access'] });
  }

  type MenuRowItem = ReturnType<typeof visibleMenus>[number];
  const columns = useMemo<DataTableColumn<MenuRowItem>[]>(() => {
    const base: DataTableColumn<MenuRowItem>[] = [
      {
        id: 'title',
        accessorFn: (r) => r.item.title,
        header: '菜单名称',
        size: 240,
        enableHiding: false,
        enableSorting: false,
        meta: { label: '菜单名称', cellClassName: 'text-foreground' },
        cell: ({ row }) => {
          const { item, depth, hasChildren } = row.original;
          const open = !collapsed.has(item.id) || Boolean(keyword.trim());
          return (
            <span className="ao-menu-name" style={{ paddingInlineStart: Math.min(depth, 6) * 14 }}>
              {hasChildren ? (
                <Button
                  className="ao-menu-disclosure"
                  size="icon"
                  kind="quiet"
                  disabled={Boolean(keyword.trim())}
                  aria-label={`${open ? '折叠' : '展开'}${item.title}`}
                  aria-expanded={open}
                  onClick={() =>
                    setCollapsed((previous) => {
                      const next = new Set(previous);
                      if (next.has(item.id)) next.delete(item.id);
                      else next.add(item.id);
                      return next;
                    })
                  }
                >
                  <Icon name={open ? 'down' : 'next'} size={13} />
                </Button>
              ) : (
                <span className="ao-menu-indent" />
              )}
              <MenuIcon item={item} />
              <span className="font-medium">{item.title}</span>
              {item.builtin && <Badge pill tone="neutral">内置</Badge>}
            </span>
          );
        },
      },
      {
        id: 'type',
        accessorFn: (r) => (r.item.frameSrc ? (r.item.isFrame ? '嵌入页面' : '新窗口') : types[r.item.type] ?? '未知'),
        header: '类型',
        size: 96,
        enableSorting: false,
        meta: { label: '类型' },
      },
      {
        id: 'path',
        accessorFn: (r) => r.item.frameSrc || r.item.path || '',
        header: '路径或地址',
        size: 200,
        enableSorting: false,
        meta: { label: '路径或地址', mono: true, cellClassName: 'admin-long' },
        cell: ({ row }) => <code>{row.original.item.frameSrc || row.original.item.path || '—'}</code>,
      },
      {
        id: 'permissions',
        accessorFn: (r) => r.item.permissions || '',
        header: '权限标识',
        size: 220,
        enableSorting: false,
        meta: { label: '权限标识', mono: true, cellClassName: 'admin-long' },
        cell: ({ row }) => <code>{row.original.item.permissions || '—'}</code>,
      },
      {
        id: 'status',
        accessorFn: (r) => r.item.status,
        header: '状态',
        size: 120,
        enableSorting: false,
        meta: { label: '状态', exportValue: (r) => (r.item.status === 1 ? '启用' : '停用') },
        cell: ({ row }) => (
          <div className="admin-actions">
            <Status status={row.original.item.status} />
            {row.original.item.hidden === 1 && <Badge pill tone="neutral">隐藏</Badge>}
          </div>
        ),
      },
    ];
    if (editMenu || canDelete) {
      base.push({
        id: 'actions',
        header: '操作',
        size: 230,
        enableSorting: false,
        enableHiding: false,
        meta: { label: '操作', align: 'right', pin: 'right', excludeFromExport: true },
        cell: ({ row }) => {
          const { item, hasChildren } = row.original;
          return (
            <div className="admin-actions justify-end">
              {editMenu && !item.builtin && !item.protected && <Button onClick={() => { setNotice(''); setTarget({ value: item }); }}>编辑</Button>}
              {editMenu && item.type === 1 && <Button onClick={() => { setNotice(''); setTarget({ value: null, pid: item.id, parent: item.title }); }}>新增子项</Button>}
              {editMenu && item.type === 2 && !item.frameSrc && (
                <Button onClick={() => { setNotice(''); setTarget({ value: null, pid: item.id, parent: item.title, buttonOnly: true }); }}>
                  新增按钮权限
                </Button>
              )}
              {canDelete && item.builtin === false && item.protected === false && !hasChildren && (
                <Button kind="destructive" onClick={() => { setNotice(''); setDeleting(item); }}>删除</Button>
              )}
            </div>
          );
        },
      });
    }
    return base;
  }, [canDelete, collapsed, editMenu, keyword]);

  return <Panel title="菜单管理" subtitle="按层级管理菜单、外部入口和按钮权限。"
    actions={editMenu && <Button kind="primary" onClick={() => { setTarget({ value: null, parent: '根目录' }); setNotice(''); }}>新增菜单</Button>}>
    {notice && <AlertBanner tone="success" icon={<Icon name="check" size={14} />}>{notice}</AlertBanner>}
    {target && editMenu && session && <MenuEditor key={target.value?.id ?? 'new:' + target.pid} target={target} token={session.token}
      cancel={() => setTarget(null)} done={() => changed('菜单已保存。')} />}
    {deleting && canDelete && session && <MenuDelete value={deleting} token={session.token}
      cancel={() => setDeleting(null)} done={() => changed('菜单已删除。')} />}
    {!allowed ? <Unavailable /> : (
      <DataTable
        data={rows}
        columns={columns}
        getRowId={(r) => String(r.item.id)}
        ariaLabel="菜单层级表格"
        storageKey="admin-menus-table"
        enableColumnResizing
        exportFileName="auroraops-menus"
        minWidthClassName="min-w-[820px]"
        loading={result.isPending}
        refreshing={result.isFetching}
        onRefresh={() => void result.refetch()}
        error={result.error ? <Failed error={result.error} retry={() => void result.refetch()} /> : undefined}
        empty={{ title: keyword.trim() ? '没有匹配的菜单' : '暂无菜单', filtered: Boolean(keyword.trim()) }}
        toolbar={
          <FilterBar onSubmit={(e) => e.preventDefault()}>
            <SearchField
              value={keyword}
              onChange={setKeyword}
              onClear={() => setKeyword('')}
              placeholder="名称、路径或权限…"
              ariaLabel="搜索菜单"
            />
            <Button onClick={() => setCollapsed(new Set())} disabled={Boolean(keyword.trim()) || collapsed.size === 0}>
              全部展开
            </Button>
            <Button
              onClick={() => setCollapsed(new Set(api.flatten(data).filter(({ item }) => item.children?.length).map(({ item }) => item.id)))}
              disabled={Boolean(keyword.trim())}
            >
              全部折叠
            </Button>
          </FilterBar>
        }
      />
    )}
  </Panel>;
}

function Toggle({ label, checked, disabled, onChange }: {
  label: string; checked: boolean; disabled?: boolean; onChange(value: number): void;
}) {
  return <label className="ao-admin-toggle"><input type="checkbox" role="switch" disabled={disabled} checked={checked}
    onChange={(e) => onChange(Number(e.target.checked))} /><span>{label}</span></label>;
}

const FRAME_MODE_OPTIONS: readonly SingleSelectOption<number>[] = [
  { value: 0, label: '新窗口' },
  { value: 1, label: '沙盒嵌入' },
];

export function MenuEditor({ target, token, cancel, done }: { target: Target; token: string; cancel(): void; done(): void }) {
  const { value } = target;
  const original = useRef({ ...menuDraft(value, target.pid), ...(target.buttonOnly ? { type: 3 } : {}) });
  const [draft, setDraft] = useState(original.current);
  const [validation, setValidation] = useState('');
  const [uploading, setUploading] = useState(false);
  const save = useMutation({ mutationFn: (payload: object) => api.writeMenu(token, payload), onSuccess: done });
  useExpired(save.error);
  const current = Boolean(value?.builtin || value?.protected);
  const protectedMenu = value?.protected ?? false;
  const editLink = draft.type === 2 && !current && (!value || Boolean(value.frameSrc));
  function assign<K extends keyof MenuDraft>(field: K, next: MenuDraft[K]) {
    setValidation('');
    setDraft((prev) => ({ ...prev, [field]: next }));
  }
  async function upload(file: File | undefined) {
    if (!file) return;
    setValidation(''); setUploading(true);
    try {
      const dataURL = await readMenuIcon(file);
      setDraft((prev) => ({ ...prev, icon: '', iconData: dataURL }));
    } catch (error) {
      setValidation(error instanceof Error ? error.message : '读取图标失败。');
    } finally {
      setUploading(false);
    }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (save.isPending || uploading) return;
    const result = menuPayload(value, draft);
    if (!result.value) return setValidation(result.error);
    setValidation('');
    save.mutate(result.value);
  }
  const menuTypeOptions: SingleSelectOption<number>[] = [
    { value: 1, label: '目录' },
    { value: 2, label: value && !value.frameSrc ? '内部页面' : '外部页面' },
    ...(Boolean(draft.pid) || draft.type === 3 ? [{ value: 3, label: '按钮权限' }] : []),
  ];
  const busy = save.isPending || uploading;
  return <AdminDialog title={value ? `编辑菜单：${value.title}` : '新增菜单'} wide
    caption={target.parent ? `上级：${target.parent}` : undefined}
    onClose={cancel} pending={busy} dirty={areDraftsDifferent(original.current, draft)}>
    <form className="admin-editor ao-menu-editor" onSubmit={submit}>
      {validation && <p className="ao-admin-error" role="alert">{validation}</p>}
      {save.error && <Failed error={save.error} />}
      <fieldset className="admin-fields ao-menu-details" disabled={busy}>
        <legend>基本信息</legend>
        <label>菜单名称<input value={draft.title} required maxLength={64} onChange={(e) => assign('title', e.target.value)} /></label>
        <SingleSelect
          label="菜单类型"
          value={draft.type}
          options={menuTypeOptions}
          disabled={Boolean(value || target.buttonOnly) || busy}
          onValueChange={(nextType) => assign('type', nextType)}
        />
        <label>菜单标识<input value={draft.name} required={!current} maxLength={64} readOnly={current} onChange={(e) => assign('name', e.target.value)} /></label>
        {draft.type !== 3 && <label>路径<input value={draft.path} maxLength={200} readOnly={current} onChange={(e) => assign('path', e.target.value)} placeholder="release-notes" /></label>}
        <label>排序<input required type="number" min={0} max={999999} value={draft.sort} onChange={(e) => assign('sort', Number(e.target.value))} /></label>
        <StateField value={draft.status} onChange={(status) => assign('status', status)} disabled={protectedMenu || busy} />
        {editLink && <>
          <label className="ao-menu-full-row">HTTPS 地址<input type="url" required maxLength={255} value={draft.frameSrc} onChange={(e) => assign('frameSrc', e.target.value)} placeholder="https://example.com" /></label>
          <SingleSelect
            label="打开方式"
            value={draft.isFrame}
            options={FRAME_MODE_OPTIONS}
            disabled={busy}
            onValueChange={(isFrame) => assign('isFrame', isFrame)}
          />
        </>}
      </fieldset>
      {editLink && draft.isFrame === 1 && <p>部分站点禁止嵌入，遇到拦截时改用新窗口。</p>}
      <fieldset disabled={save.isPending || uploading} className="ao-menu-toggles"><legend>显示与行为</legend>
        <Toggle label="从导航隐藏" checked={draft.hidden === 1} disabled={protectedMenu}
          onChange={(v) => assign('hidden', v)} />
        {draft.type === 1 && <Toggle label="总是显示目录" checked={draft.alwaysShow === 1} onChange={(v) => assign('alwaysShow', v)} />}
      </fieldset>
      <p>{protectedMenu ? '此入口是内置管理入口，不能隐藏或停用。' : '隐藏只影响导航；停用会移除这个条目本身授予的权限。'}</p>
      {!current && draft.type === 3 && <label className="ao-dialog-textfield">接口权限（可选，每行一项）
        <textarea spellCheck={false} value={draft.permissions} maxLength={4096} disabled={save.isPending} onChange={(e) => assign('permissions', e.target.value)} placeholder="GET:/member/list" />
      </label>}
      <details className="ao-menu-advanced"><summary>备注（可选）</summary>
        <label className="ao-dialog-textfield">备注<textarea rows={2} value={draft.remark} maxLength={255} disabled={save.isPending} onChange={(e) => assign('remark', e.target.value)} /></label>
      </details>
      <fieldset className="ao-menu-icon-picker" disabled={save.isPending || uploading}>
        <legend>菜单图标</legend>
        <div className="ao-menu-icon-grid">
          {Object.entries(menuIcons).map(([key, setting]) => <Button key={key} kind="quiet" aria-pressed={!draft.iconData && draft.icon === key}
            onClick={() => setDraft((prev) => ({ ...prev, icon: key, iconData: '' }))}><Icon name={setting.icon} />{setting.label}</Button>)}
        </div>
        <div className="admin-actions">
          {draft.iconData && <span>当前：上传图标</span>}
          {(draft.icon || draft.iconData) && <Button onClick={() => setDraft((prev) => ({ ...prev, icon: '', iconData: '' }))}>清除图标</Button>}
        </div>
        <FilePicker
          ariaLabel="上传菜单图标"
          accept="image/png,image/jpeg"
          placeholder="PNG 或 JPEG，最大 128 × 128、64 KiB"
          statusText={draft.iconData ? '已上传图标' : undefined}
          busy={uploading}
          showReset={false}
          clearInputAfterSelect
          onChange={(file) => { if (file) void upload(file); }}
        />
      </fieldset>
      <FormActions saving={save.isPending || uploading} cancel={cancel} text="保存菜单" />
    </form>
  </AdminDialog>;
}

function MenuDelete({ value, token, cancel, done }: { value: api.Menu; token: string; cancel(): void; done(): void }) {
  const action = useMutation({ mutationFn: () => api.removeMenu(token, value.id), onSuccess: done });
  useExpired(action.error);
  return <AdminDialog title={`删除菜单：${value.title}`} onClose={cancel} pending={action.isPending}>
    <section className="admin-editor">
      <p>此操作无法撤回。仍被角色引用或包含子项的菜单无法删除。</p>
      {action.error && <Failed error={action.error} />}
      <div className="admin-actions ao-dialog-footer">
        <Button data-dialog-focus onClick={cancel} disabled={action.isPending}>取消</Button>
        <Button kind="primary" className={cn('ao-menu-delete')} onClick={() => action.mutate()} disabled={action.isPending}>确认删除</Button>
      </div>
    </section>
  </AdminDialog>;
}
